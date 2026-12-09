import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, lstat, chmod, symlink, rm, mkdir, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { PassThrough, Writable } from 'node:stream';
import { askSecret, inspectSetup, setup } from '../scripts/setup.mjs';
import { loadConfiguration, readConfiguration, saveConfiguration, validateConfiguration } from '../scripts/configuration.mjs';

const values = {
  CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
  CLOUDFLARE_API_TOKEN: 'PRIVATE-FIXTURE-TOKEN-NEVER-LOG-THIS',
  ADMIN_EMAILS: 'owner@example.com', TURNSTILE_HOSTNAMES: 'example.com'
};
const probe = () => ({ status: 0, stdout: '11.6.2' });
async function fixture(fn) {
  const directory = await mkdtemp(resolve(tmpdir(), 'waitroom-setup-'));
  try { await fn(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
const defaults = directory => ({ directory, env: {}, probe, interactive: false, nodeVersion: '22.20.0' });

test('hidden token input enables terminal protection before an immediate or bracketed paste', async () => {
  for (const pasted of ['IMMEDIATE-SECRET', '\u001b[200~BRACKETED-SECRET\u001b[201~']) {
    const input = new PassThrough(); input.isTTY = true;
    input.setRawMode = value => { input.isRaw = value; };
    let visible = '', sent = false;
    const output = new Writable({ write(chunk, _encoding, callback) {
      visible += String(chunk);
      if (!sent) {
        sent = true;
        if (!input.isRaw) visible += pasted; // Simulate OS terminal echo before raw mode.
        input.write(pasted + '\r');
      }
      callback();
    } });
    const result = await askSecret('Token: ', { input, output });
    assert.equal(result, pasted.includes('BRACKETED') ? 'BRACKETED-SECRET' : 'IMMEDIATE-SECRET');
    assert(!visible.includes('SECRET')); assert.equal(Boolean(input.isRaw), false);
    input.destroy(); output.end();
  }
});

test('cancelling secret input restores terminal mode and rejects setup', async () => {
  const input = new PassThrough(); input.isTTY = true;
  input.setRawMode = value => { input.isRaw = value; };
  let sent = false;
  const output = new Writable({ write(_chunk, _encoding, callback) { if (!sent) { sent = true; input.write('\u0003'); } callback(); } });
  await assert.rejects(askSecret('Token: ', { input, output }), /Setup cancelled/);
  assert.equal(Boolean(input.isRaw), false); input.destroy(); output.end();
});

test('diagnostics work before dependencies and never disclose configuration values', () => fixture(async directory => {
  await saveConfiguration(values, { directory });
  const output = [];
  const code = await setup(['--check', '--json'], { ...defaults(directory), log: s => output.push(s), execute: () => assert.fail('Read-only diagnostics must not execute setup') });
  const report = JSON.parse(output.join(''));
  assert.equal(code, 0); assert.equal(report.ready, true); assert.equal(report.dependencies_installed, false);
  assert(report.configuration.present.includes('CLOUDFLARE_API_TOKEN'));
  for (const value of Object.values(values)) assert(!output.join('').includes(value));
}));

test('non-interactive setup reports missing inputs without creating files or starting deployment', () => fixture(async directory => {
  const output = [];
  const code = await setup(['--deploy'], { ...defaults(directory), log: s => output.push(s), execute: () => assert.fail('Incomplete setup must not install or deploy') });
  assert.equal(code, 2); assert(!existsSync(resolve(directory, '.env')));
  assert(output.join('').includes('CLOUDFLARE_API_TOKEN')); assert(output.join('').includes('setup-ui.mjs'));
}));

test('configure saves exported secrets privately and preserves unrelated values and comments', () => fixture(async directory => {
  await writeFile(resolve(directory, '.env'), '# Existing file\nCUSTOM_SETTING="keep this"\nWORKER_NAME="my-waitroom"\n');
  const output = [];
  const code = await setup(['--configure'], { ...defaults(directory), env: values, log: s => output.push(s), execute: () => assert.fail('Configure must not deploy') });
  assert.equal(code, 0);
  const text = await readFile(resolve(directory, '.env'), 'utf8');
  const parsed = parseEnv(text);
  assert.equal(parsed.CLOUDFLARE_API_TOKEN, values.CLOUDFLARE_API_TOKEN);
  assert.equal(parsed.CUSTOM_SETTING, 'keep this'); assert.equal(parsed.WORKER_NAME, 'my-waitroom'); assert(text.includes('# Existing file'));
  if (process.platform !== 'win32') assert.equal((await lstat(resolve(directory, '.env'))).mode & 0o777, 0o600);
  assert(!output.join('').includes(values.CLOUDFLARE_API_TOKEN));
}));

test('rerunning configure does not duplicate fields and tightens existing permissions', () => fixture(async directory => {
  await saveConfiguration(values, { directory });
  const before = await readFile(resolve(directory, '.env'), 'utf8');
  await chmod(resolve(directory, '.env'), 0o644);
  assert.deepEqual(await saveConfiguration(values, { directory }), []);
  assert.equal(await readFile(resolve(directory, '.env'), 'utf8'), before);
  if (process.platform !== 'win32') assert.equal((await lstat(resolve(directory, '.env'))).mode & 0o777, 0o600);
}));

test('token rotation removes old assignments while preserving unrelated multiline configuration', () => fixture(async directory => {
  await writeFile(resolve(directory, '.env'), '# Keep this comment\nMULTILINE="first\nCLOUDFLARE_API_TOKEN=not-an-assignment\nlast"\n' +
    'CLOUDFLARE_API_TOKEN="old-secret-one"\nexport CLOUDFLARE_API_TOKEN="old-secret-two"\n');
  await saveConfiguration(values, { directory });
  const text = await readFile(resolve(directory, '.env'), 'utf8');
  assert(!text.includes('old-secret-one')); assert(!text.includes('old-secret-two'));
  assert(text.includes('# Keep this comment')); assert(text.includes('CLOUDFLARE_API_TOKEN=not-an-assignment'));
  assert.equal(parseEnv(text).MULTILINE, 'first\nCLOUDFLARE_API_TOKEN=not-an-assignment\nlast');
  assert.equal(parseEnv(text).CLOUDFLARE_API_TOKEN, values.CLOUDFLARE_API_TOKEN);
}));

test('explicit empty overrides persist when switching away from manual Access', () => fixture(async directory => {
  await saveConfiguration({ ...values, ACCESS_MANUAL: '1', ACCESS_TEAM_DOMAIN: 'https://manual.cloudflareaccess.com', ACCESS_AUD: 'audience' }, { directory });
  await saveConfiguration({ ...values, ACCESS_MANUAL: '' }, { directory });
  const fresh = await readConfiguration({ directory, env: {} });
  assert.equal(fresh.ACCESS_MANUAL, ''); assert.equal(validateConfiguration(fresh).invalid.length, 0);
}));

test('configuration loading uses exported values first and only loads known deployment keys', () => fixture(async directory => {
  await saveConfiguration({ ...values, ACCESS_MANUAL: '1', ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com', ACCESS_AUD: 'audience' }, { directory });
  await writeFile(resolve(directory, '.env'), (await readFile(resolve(directory, '.env'), 'utf8')) + 'UNRELATED_SECRET="private"\n');
  const env = { CLOUDFLARE_ACCOUNT_ID: 'b'.repeat(32), ADMIN_EMAILS: '' };
  await loadConfiguration({ directory, env });
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, 'b'.repeat(32)); assert.equal(env.ADMIN_EMAILS, '');
  assert.equal(env.CLOUDFLARE_API_TOKEN, values.CLOUDFLARE_API_TOKEN); assert.equal(env.ACCESS_MANUAL, '1');
  assert.equal(env.UNRELATED_SECRET, undefined);
}));

test('wizard asks only for missing fields, using the token-specific input path', () => fixture(async directory => {
  await saveConfiguration({ CLOUDFLARE_ACCOUNT_ID: values.CLOUDFLARE_ACCOUNT_ID, TURNSTILE_HOSTNAMES: values.TURNSTILE_HOSTNAMES }, { directory });
  const asked = [];
  const code = await setup(['--configure'], { ...defaults(directory), interactive: true, log: () => {}, prompt: async key => { asked.push(key); return values[key]; } });
  assert.equal(code, 0); assert.deepEqual(asked, ['CLOUDFLARE_API_TOKEN', 'ADMIN_EMAILS']);
  assert.equal((await readConfiguration({ directory, env: {} })).CLOUDFLARE_API_TOKEN, values.CLOUDFLARE_API_TOKEN);
}));

test('bootstrap installs the lockfile before launching the actual deployment entry', () => fixture(async directory => {
  await saveConfiguration(values, { directory });
  const calls = [], output = [];
  const code = await setup(['--deploy'], { ...defaults(directory), log: s => output.push(s), execute: (command, args, options) => calls.push({ command, args, options }) });
  assert.equal(code, 0); assert.equal(calls.length, 2);
  assert.equal(calls[0].command, 'npm'); assert.deepEqual(calls[0].args, ['ci']);
  assert.equal(calls[1].command, process.execPath); assert.deepEqual(calls[1].args, [resolve(directory, 'scripts/deploy.mjs')]);
  assert.equal(calls[1].options.env.CLOUDFLARE_API_TOKEN, values.CLOUDFLARE_API_TOKEN);
  assert(!JSON.stringify(calls.map(c => c.args)).includes(values.CLOUDFLARE_API_TOKEN)); assert(!output.join('').includes(values.CLOUDFLARE_API_TOKEN));
}));

test('an installation failure prevents any deployment attempt', () => fixture(async directory => {
  await saveConfiguration(values, { directory }); let calls = 0;
  await assert.rejects(setup(['--deploy'], { ...defaults(directory), log: () => {}, execute: () => { calls++; throw new Error('npm failed'); } }), /npm failed/);
  assert.equal(calls, 1);
}));

test('secret serialization treats shell syntax as data and round-trips quotes', () => fixture(async directory => {
  const secret = "token-$()-`literal`-\\-\"-characters-long";
  await saveConfiguration({ ...values, CLOUDFLARE_API_TOKEN: secret }, { directory });
  assert.equal((await readConfiguration({ directory, env: {} })).CLOUDFLARE_API_TOKEN, secret);
  const ordinary = "token-$()-\\-o'connor-characters-long";
  await saveConfiguration({ ...values, CLOUDFLARE_API_TOKEN: ordinary }, { directory });
  assert.equal((await readConfiguration({ directory, env: {} })).CLOUDFLARE_API_TOKEN, ordinary);
}));

test('the actual CLI configures and diagnoses a fresh checkout without node_modules', () => fixture(async directory => {
  await mkdir(resolve(directory, 'scripts'));
  for (const file of ['setup.mjs', 'configuration.mjs', 'notification-config.mjs', 'lib.mjs']) await copyFile(new URL('../scripts/' + file, import.meta.url), resolve(directory, 'scripts', file));
  const env = { ...process.env };
  for (const key of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'ADMIN_EMAILS', 'TURNSTILE_HOSTNAMES', 'ACCESS_MANUAL', 'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD', 'CUSTOM_DOMAIN', 'CUSTOM_DOMAIN_ZONE_ID']) delete env[key];
  const options = { cwd: directory, env, encoding: 'utf8', timeout: 20000 };
  const incomplete = spawnSync(process.execPath, ['scripts/setup.mjs', '--check', '--json'], options);
  assert.equal(incomplete.status, 2); assert.equal(JSON.parse(incomplete.stdout).dependencies_installed, false);
  assert(!existsSync(resolve(directory, '.env')));
  const configured = spawnSync(process.execPath, ['scripts/setup.mjs', '--configure'], { ...options, env: { ...env, ...values } });
  assert.equal(configured.status, 0); assert(!configured.stdout.includes(values.CLOUDFLARE_API_TOKEN));
  const ready = spawnSync(process.execPath, ['scripts/setup.mjs', '--check', '--json'], options);
  assert.equal(ready.status, 0); assert.equal(JSON.parse(ready.stdout).ready, true);
  assert(!ready.stdout.includes(values.CLOUDFLARE_API_TOKEN)); assert(!existsSync(resolve(directory, 'node_modules')));
}));

test('symlink and tracked credential targets are rejected', () => fixture(async directory => {
  const target = resolve(directory, 'target'); await writeFile(target, 'original');
  await symlink(target, resolve(directory, '.env'));
  await assert.rejects(saveConfiguration(values, { directory }), /symlink/);
  await assert.rejects(readConfiguration({ directory, env: {} }), /symlink/);
  assert.equal(await readFile(target, 'utf8'), 'original');
  await rm(resolve(directory, '.env'));
  assert.equal(spawnSync('git', ['init', '--quiet'], { cwd: directory }).status, 0);
  await writeFile(resolve(directory, '.env'), 'TRACKED=1\n');
  assert.equal(spawnSync('git', ['add', '.env'], { cwd: directory }).status, 0);
  await writeFile(resolve(directory, '.gitignore'), '.env\n');
  await assert.rejects(saveConfiguration(values, { directory }), /untracked and gitignored/);
}));

test('invalid configuration is reported by key without echoing the invalid value', () => fixture(async directory => {
  const output = [];
  const bad = 'PRIVATE-invalid\n-token';
  const code = await setup(['--check', '--json'], { ...defaults(directory), env: { ...values, CLOUDFLARE_API_TOKEN: bad }, log: s => output.push(s) });
  assert.equal(code, 2); assert(!output.join('').includes(bad));
  assert(JSON.parse(output.join('')).configuration.invalid.some(i => i.key === 'CLOUDFLARE_API_TOKEN'));
  assert(validateConfiguration({ ...values, TURNSTILE_HOSTNAMES: 'https://example.com' }).invalid.some(i => i.key === 'TURNSTILE_HOSTNAMES'));
  assert(validateConfiguration({ ...values, ACCESS_MANUAL: '1' }).invalid.some(i => i.key === 'ACCESS_AUD'));
  assert(validateConfiguration({ ...values, CUSTOM_DOMAIN: 'waitlist.example.com' }).invalid.some(i => i.key === 'CUSTOM_DOMAIN_ZONE_ID'));
}));

test('unsupported Node or missing npm stops installation with a clear prerequisite', () => fixture(async directory => {
  const report = await inspectSetup({ ...defaults(directory), nodeVersion: '22.11.0', env: values });
  assert.equal(report.ready, false); assert.equal(report.node.supported, false);
  await assert.rejects(setup(['--deploy'], { ...defaults(directory), nodeVersion: '22.11.0', env: values, execute: () => assert.fail('Must not install') }), /Node 22.12/);
  await assert.rejects(setup(['--deploy'], { ...defaults(directory), env: values, probe: () => ({ status: null }), execute: () => assert.fail('Must not install') }), /npm/);
}));
