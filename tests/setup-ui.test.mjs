import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, lstat, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { request as httpRequest } from 'node:http';
import { startSetupForm } from '../scripts/setup-ui.mjs';

const config = {
  CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'PRIVATE-SETUP-UI-FIXTURE-NEVER-RETURN',
  ADMIN_EMAILS: 'owner@example.com', TURNSTILE_HOSTNAMES: 'example.com'
};
async function withForm(fn, env = {}) {
  const directory = await mkdtemp(resolve(tmpdir(), 'waitroom-form-'));
  let savedArgs;
  const form = await startSetupForm({ directory, env, onSaved: (...args) => { savedArgs = args; } });
  const origin = new URL(form.url).origin;
  const post = (values, headers = {}) => fetch(form.url + '/save', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(values) });
  try { await fn({ ...form, directory, origin, post, savedArgs: () => savedArgs }); }
  finally { form.close(); await rm(directory, { recursive: true, force: true }); }
}

test('local setup form shows missing fields, hides saved secrets, and sets a strict CSP', () => withForm(async ({ url }) => {
  const response = await fetch(url); const html = await response.text();
  assert.equal(response.status, 200); assert(response.headers.get('Content-Security-Policy').includes("script-src 'self'"));
  assert.equal(response.headers.get('Cache-Control'), 'no-store'); assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert(html.includes('name="TURNSTILE_HOSTNAMES"')); assert(!html.includes('name="CLOUDFLARE_API_TOKEN"'));
  for (const value of Object.values(config)) assert(!html.includes(value));
}, { ...config, TURNSTILE_HOSTNAMES: '' }));

test('saving from the form writes a private .env and returns no credential values', () => withForm(async ({ post, directory, savedArgs }) => {
  const response = await post(config); const text = await response.text();
  assert.equal(response.status, 200); assert.deepEqual(JSON.parse(text), { saved: true });
  for (const value of Object.values(config)) assert(!text.includes(value));
  const file = parseEnv(await readFile(resolve(directory, '.env'), 'utf8'));
  assert.equal(file.CLOUDFLARE_API_TOKEN, config.CLOUDFLARE_API_TOKEN);
  if (process.platform !== 'win32') assert.equal((await lstat(resolve(directory, '.env'))).mode & 0o777, 0o600);
  assert.deepEqual(savedArgs(), []);
}));

test('form rejects cross-origin, cross-site, wrong-host, and guessed-path requests', () => withForm(async ({ url, origin, post, directory }) => {
  assert.equal((await post(config, { Origin: 'https://attacker.example' })).status, 403);
  assert.equal((await fetch(url, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const wrongHost = await new Promise((resolveStatus, reject) => {
    const req = httpRequest(url, { headers: { Host: 'attacker.example' } }, response => { response.resume(); resolveStatus(response.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(wrongHost, 403);
  assert.equal((await fetch(origin + '/setup/guessed')).status, 404);
  assert(!existsSync(resolve(directory, '.env')));
}));

test('form rejects invalid values without reflecting secrets or saving partial configuration', () => withForm(async ({ post, directory }) => {
  const response = await post({ ...config, TURNSTILE_HOSTNAMES: 'https://example.com' });
  const text = await response.text(); assert.equal(response.status, 400);
  assert(text.includes('TURNSTILE_HOSTNAMES')); assert(!text.includes(config.CLOUDFLARE_API_TOKEN)); assert(!existsSync(resolve(directory, '.env')));
  const extra = await post({ ...config, TOKEN_DEBUG: config.CLOUDFLARE_API_TOKEN });
  assert.equal(extra.status, 400); assert(!(await extra.text()).includes(config.CLOUDFLARE_API_TOKEN));
}));

test('form bounds payloads and rejects unsupported content types and methods', () => withForm(async ({ post, url, directory }) => {
  assert.equal((await post(config, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ ...config, CLOUDFLARE_API_TOKEN: 'x'.repeat(17000) })).status, 413);
  assert.equal((await fetch(url + '/save')).status, 405);
  assert(!existsSync(resolve(directory, '.env')));
}));
