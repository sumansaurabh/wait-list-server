import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { connectorOptions, saveConnectorFiles } from '../scripts/connector.mjs';
import { forwardMessage, validateConnector } from '../scripts/mcp-stdio.mjs';

const record = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'wrm_' + 'a'.repeat(43), api_base: 'https://waitroom.example.com', project: 'alpha', expires_at: 2000000000 };
test('connector creation validates scope and lifetime before any network call', () => {
  assert.deepEqual(connectorOptions(['--name', 'Claude Code', '--project', 'alpha', '--days', '7']), { name: 'Claude Code', project: 'alpha', days: 7 });
  assert.equal(connectorOptions(['--name', 'Codex']).days, 90);
  for (const args of [[], ['--name', 'x', '--days', '0'], ['--name', 'x', '--days', '366'], ['--name', 'x', '--project', '../alpha'], ['--name', 'x', '--unknown', 'x'], ['--name', 'x', '--name', 'again']]) assert.throws(() => connectorOptions(args));
});
test('local credentials are private and generated client configs contain paths, never the token', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'waitroom-connector-'));
  try {
    const files = await saveConnectorFiles(record, directory);
    assert.equal((await stat(files.credential_file)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(files.credential_file, 'utf8')), record);
    const claude = await readFile(files.claude_config, 'utf8'), codex = await readFile(files.codex_config, 'utf8');
    assert(!claude.includes(record.token)); assert(!codex.includes(record.token));
    const parsed = JSON.parse(claude); assert.equal(parsed.mcpServers.waitroom.type, 'stdio'); assert.equal(parsed.mcpServers.waitroom.args[1], files.credential_file);
    await assert.rejects(saveConnectorFiles(record, directory), /EEXIST/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test('stdio forwards bearer auth privately, blocks redirects, and preserves JSON-RPC responses', async () => {
  const result = await forwardMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, record, async (url, options) => {
    assert.equal(String(url), record.api_base + '/mcp'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + record.token); assert(!options.body.includes(record.token));
    return Response.json({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25' } });
  });
  assert.equal(result.id, 1);
  assert.equal(await forwardMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, record, async () => new Response(null, { status: 202 })), null);
  await assert.rejects(forwardMessage({ id: 1, method: 'tools/list' }, record, async () => Response.json({ error: record.token }, { status: 401 })), e => !e.message.includes(record.token) && /expired or revoked/.test(e.message));
});
test('stdio mirrors modern metadata and refuses insecure credential destinations', async () => {
  await forwardMessage({ id: 1, method: 'tools/call', params: { name: 'get_signup_stats', _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } }, record, async (_url, options) => {
    assert.equal(options.headers['Mcp-Method'], 'tools/call'); assert.equal(options.headers['Mcp-Name'], 'get_signup_stats');
    return Response.json({ jsonrpc: '2.0', id: 1, result: {} });
  });
  for (const api_base of ['http://waitroom.example.com', 'https://user:password@waitroom.example.com', 'https://waitroom.example.com/path', 'https://waitroom.example.com?token=private']) assert.throws(() => validateConnector({ ...record, api_base }));
});
test('the actual stdio process never prints invalid credential contents', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'waitroom-stdio-'));
  try {
    const path = resolve(directory, 'credential.json'); await writeFile(path, JSON.stringify({ token: 'PRIVATE-SECRET', api_base: record.api_base }), { mode: 0o600 });
    const child = spawnSync(process.execPath, ['scripts/mcp-stdio.mjs', path], { encoding: 'utf8', input: '' });
    assert.equal(child.status, 1); assert(!child.stdout); assert(!child.stderr.includes('PRIVATE-SECRET')); assert(child.stderr.includes('Unable to start Waitroom MCP'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
