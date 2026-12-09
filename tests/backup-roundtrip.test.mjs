import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { root, wrangler } from '../scripts/lib.mjs';

test('Wrangler D1 SQL export/import preserves data, foreign keys, triggers and counts', () => runRoundtrip());
async function runRoundtrip() {
  const dir = await mkdtemp(resolve(tmpdir(), 'waitlist-roundtrip-'));
  const configPath = resolve(dir, 'wrangler.json');
  const common = ['--local', '--config', configPath];
  const quiet = { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' };
  const exec = sql => JSON.parse(wrangler(['d1', 'execute', 'DB', ...common, '--command', sql, '--json'], quiet).stdout);
  const config = { name: 'backup-roundtrip', compatibility_date: '2026-12-01', d1_databases: [{ binding: 'DB', database_name: 'source', database_id: randomUUID(), migrations_dir: resolve(root, 'migrations') }] };
  try {
    await writeFile(configPath, JSON.stringify(config));
    wrangler(['d1', 'migrations', 'apply', 'DB', ...common], quiet);
    exec(`INSERT INTO projects (slug, name, allowed_origins) VALUES ('roundtrip', 'Round trip', '["https://example.com"]');
      INSERT INTO subscribers (id, project, email, name, metadata, source, origin) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'roundtrip', 'fixture@example.com', 'Fixture', '{"nested":{"ok":true}}', '/test', 'https://example.com');
      INSERT INTO connector_tokens (id, name, token_hash, project, expires_at) VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'fixture connector', '${'f'.repeat(64)}', 'roundtrip', 2000000000);
      INSERT INTO signup_notifications (id, subscriber_id, attempts, last_error) VALUES ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 3, 'EMAIL_DELIVERY_FAILED');`);
    const dump = resolve(dir, 'backup.sql');
    wrangler(['d1', 'export', 'DB', ...common, '--output', dump], quiet);
    config.d1_databases[0].database_name = 'restored'; config.d1_databases[0].database_id = randomUUID();
    await writeFile(configPath, JSON.stringify(config));
    wrangler(['d1', 'execute', 'DB', ...common, '--file', dump], quiet);
    const [rows, projects, foreign, integrity] = exec('SELECT * FROM subscribers; SELECT signup_count FROM projects; PRAGMA foreign_key_check; PRAGMA quick_check;');
    assert.equal(rows.results[0].email, 'fixture@example.com');
    assert.equal(rows.results[0].metadata, '{"nested":{"ok":true}}'); assert.equal(projects.results[0].signup_count, 1);
    assert.deepEqual(foreign.results, []); assert.equal(integrity.results[0].quick_check, 'ok');
    const connector = exec('SELECT token_hash, project, expires_at FROM connector_tokens;')[0].results[0];
    assert.equal(connector.token_hash, 'f'.repeat(64)); assert.equal(connector.project, 'roundtrip'); assert.equal(connector.expires_at, 2000000000);
    assert.deepEqual(exec('SELECT status, attempts, last_error FROM signup_notifications;')[0].results[0], { status: 'pending', attempts: 3, last_error: 'EMAIL_DELIVERY_FAILED' });
    exec("DELETE FROM subscribers WHERE project = 'roundtrip';");
    assert.equal(exec('SELECT signup_count FROM projects;')[0].results[0].signup_count, 0);
    assert.equal(exec('SELECT COUNT(*) AS n FROM signup_notifications;')[0].results[0].n, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
