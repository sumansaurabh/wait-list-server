import { mkdir, chmod, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertFreeSubscriptions, Cloudflare, credentials, readJSON, root, statePath, wrangler, saveJSON } from './lib.mjs';
import { loadConfiguration } from './configuration.mjs';

process.umask(0o077);
async function main() {
  await loadConfiguration();
  const auth = credentials();
  const state = await readJSON(statePath);
  if (state.account_id !== auth.account) throw new Error('Account differs from the recorded deployment.');
  const configPath = resolve(root, '.deploy/wrangler.json');
  const command = process.argv[2];
  if (command === 'backup') {
    await mkdir(resolve(root, 'backups'), { recursive: true, mode: 0o700 });
    const path = resolve(root, 'backups', `${state.worker_name}-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}.sql`);
    wrangler(['d1', 'export', 'DB', '--remote', '--skip-confirmation', '--output', path, '--config', configPath]);
    await chmod(path, 0o600);
    console.log('Private SQL backup saved: ' + path);
    return;
  }
  if (command === 'restore') {
    const file = process.argv[3];
    if (!file || process.argv.length > 4) throw new Error('Usage: npm run restore -- /absolute/path/to/trusted-backup.sql. Restore always creates a NEW database.');
    const path = resolve(file);
    if (!(await stat(path)).isFile()) throw new Error('Backup must be a local SQL file.');
    const client = new Cloudflare(auth);
    assertFreeSubscriptions(await client.list(`/accounts/${auth.account}/subscriptions`, 'Billing > Read'));
    const name = `${state.worker_name}-restore-${randomUUID().slice(0, 8)}`;
    const db = await client.api(`/accounts/${auth.account}/d1/database`, { method: 'POST', body: { name }, permission: 'D1 > Edit' });
    const recovery = { created_at: new Date().toISOString(), database_id: db.uuid, database_name: name, source: path };
    await saveJSON(resolve(root, '.deploy/last-restore.json'), recovery);
    // A new target prevents destructive imports and gives D1 its usual SQL import
    // behavior without disabling foreign keys on the production database.
    wrangler(['d1', 'execute', name, '--remote', '--file', path, '--config', configPath]);
    const check = wrangler(['d1', 'execute', name, '--remote', '--command', 'PRAGMA foreign_key_check; PRAGMA quick_check;', '--json', '--config', configPath], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
    const checks = JSON.parse(check.stdout);
    if (checks[0]?.results?.length || checks[1]?.results?.[0]?.quick_check !== 'ok') throw new Error(`Restored database ${db.uuid} failed integrity checks. Production was not changed.`);
    console.log(`Restored into new database ${name} (${db.uuid}). Production was not changed. Validate the data, then follow README recovery cutover instructions.`);
    return;
  }
  throw new Error('Usage: node scripts/database.mjs backup | restore /path/to/backup.sql');
}
main().catch(e => { console.error(e.code === 'ENOENT' ? 'Deployment state or backup file is missing.' : e.message); process.exitCode = 1; });
