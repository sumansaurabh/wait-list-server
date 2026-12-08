import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Cloudflare, credentials, readJSON, statePath, root, lockDeployment } from './lib.mjs';
import { loadConfiguration } from './configuration.mjs';
import { validateConnector } from './mcp-stdio.mjs';

export function connectorOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!['--name', '--project', '--days'].includes(key) || !args[i + 1] || options[key] !== undefined) throw new Error('Create options: --name <client> [--project <slug>] [--days <1-365>].');
    options[key] = args[i + 1];
  }
  const name = options['--name'], project = options['--project'] || null, days = options['--days'] === undefined ? 90 : Number(options['--days']);
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('A client name of 1–100 characters is required.');
  if (project && !/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(project)) throw new Error('Invalid project slug.');
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Token lifetime must be 1–365 days.');
  return { name: name.trim(), project, days };
}

export async function saveConnectorFiles(record, directory = resolve(root, '.deploy/connectors')) {
  if (!/^[a-f0-9-]{36}$/.test(record.id)) throw new Error('Invalid connector ID.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const credentialPath = resolve(directory, record.id + '.json');
  // Exclusive creation prevents overwriting a different local credential.
  await writeFile(credentialPath, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  const args = [resolve(root, 'scripts/mcp-stdio.mjs'), credentialPath];
  const claudePath = resolve(directory, record.id + '.claude.json');
  const codexPath = resolve(directory, record.id + '.codex.toml');
  await writeFile(claudePath, JSON.stringify({ mcpServers: { waitroom: { type: 'stdio', command: process.execPath, args } } }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await writeFile(codexPath, '[mcp_servers.waitroom]\ncommand = ' + JSON.stringify(process.execPath) + '\nargs = ' + JSON.stringify(args) + '\n', { mode: 0o600, flag: 'wx' });
  return { credential_file: credentialPath, claude_config: claudePath, codex_config: codexPath };
}

async function main() {
  process.umask(0o077);
  const command = process.argv[2], args = process.argv.slice(3);
  if (!['create', 'list', 'revoke'].includes(command)) throw new Error('Usage: npm run connector -- create --name <client> [--project <slug>] [--days <1-365>] | list | revoke <id>');
  const options = command === 'create' ? connectorOptions(args) : null;
  if (command === 'list' && args.length || command === 'revoke' && (args.length !== 1 || !/^[a-f0-9-]{36}$/.test(args[0]))) throw new Error('Use list without arguments or revoke with one token UUID.');
  await loadConfiguration();
  const auth = credentials(), state = await readJSON(statePath), client = new Cloudflare(auth);
  if (state.account_id !== auth.account || !state.database_id || !state.deployed_at) throw new Error('Use this installation’s deployed account and state.');
  const release = await lockDeployment();
  try {
    const settings = await client.api(`/accounts/${auth.account}/workers/scripts/${state.worker_name}/settings`, { permission: 'Workers Scripts > Edit' });
    if (!settings.bindings?.some(b => b.name === 'WAITLIST_INSTALLATION_ID' && b.text === state.installation_id) || !settings.bindings?.some(b => b.type === 'd1' && b.id === state.database_id)) throw new Error('Worker/database ownership does not match this installation.');
    const query = async (sql, params = []) => {
      const result = await client.api(`/accounts/${auth.account}/d1/database/${state.database_id}/query`, { method: 'POST', body: { sql, params }, permission: 'D1 > Edit' });
      if (!result?.every(row => row.success !== false)) throw new Error('Connector database query failed. Deploy the connector migration first.');
      return result[0]?.results || [];
    };
    if (!(await query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'connector_tokens'")).length) throw new Error('Deploy the connector migration before creating or managing tokens.');
    if (command === 'list') { console.log(JSON.stringify(await query('SELECT id, name, project, expires_at, created_at FROM connector_tokens ORDER BY created_at DESC'), null, 2)); return; }
    if (command === 'revoke') {
      await query('DELETE FROM connector_tokens WHERE id = ?', [args[0]]);
      for (const suffix of ['.json', '.claude.json', '.codex.toml']) await unlink(resolve(root, '.deploy/connectors', args[0] + suffix)).catch(e => { if (e.code !== 'ENOENT') throw e; });
      console.log('Connector token revoked.'); return;
    }
    if (options.project && !(await query('SELECT slug FROM projects WHERE slug = ?', [options.project])).length) throw new Error('Project not found.');
    const token = 'wrm_' + randomBytes(32).toString('base64url');
    const record = { id: randomUUID(), name: options.name, project: options.project, expires_at: Math.floor(Date.now() / 1000) + options.days * 86400, api_base: state.api_base, token };
    validateConnector(record);
    // Preserve the secret privately before registering its digest; a crash cannot
    // leave an active token whose secret was never saved.
    const files = await saveConnectorFiles(record);
    await query('INSERT INTO connector_tokens (id, name, token_hash, project, expires_at) VALUES (?, ?, ?, ?, ?)', [record.id, record.name, createHash('sha256').update(token).digest('hex'), record.project, record.expires_at]);
    console.log(JSON.stringify({ id: record.id, project: record.project, expires_at: record.expires_at, mcp_url: state.api_base + '/mcp', ...files }, null, 2));
  } finally { await release(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e.code === 'ENOENT' ? 'Deploy this installation before creating a connector.' : e.message); process.exitCode = 1; });
