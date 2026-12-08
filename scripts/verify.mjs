import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Cloudflare, credentials, readJSON, statePath } from './lib.mjs';
import { loadConfiguration } from './configuration.mjs';

const assert = (condition, message) => { if (!condition) throw new Error('Verification failed: ' + message); };
export async function verify(state, { fetcher = fetch, client, log = console.log } = {}) {
  assert(state.api_base && state.worker_url, 'no deployed URL recorded');
  const bases = [...new Set([state.worker_url, state.api_base])];
  for (const base of bases) {
    const get = (path, options = {}) => fetcher(base + path, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const health = await get('/health');
    assert(health.status === 200 && (await health.json()).status === 'ok', base + ' health endpoint');
    const spec = await get('/openapi.json'); assert(spec.status === 200 && (await spec.json()).openapi === '3.1.0', 'OpenAPI endpoint');
    for (const path of ['/admin', '/admin/', '/admin/api/stats', '/admin/dashboard.js', '/admin/styles.css']) {
      const response = await get(path, { headers: { 'Cf-Access-Authenticated-User-Email': 'spoofed@example.invalid' } });
      let location; try { location = new URL(response.headers.get('Location')); } catch {}
      assert([302, 303, 307].includes(response.status) && location?.origin === state.access_team_domain, 'Access must require login for ' + path + ' on ' + base);
    }
    const missing = await get('/v1/waitlist/missing-' + randomUUID().slice(0, 8), { method: 'POST', headers: { Origin: 'https://not-allowed.invalid', 'Content-Type': 'application/json' }, body: '{}' });
    assert(missing.status === 404 && !missing.headers.has('Access-Control-Allow-Origin'), 'missing project must not expose data');
    log('Verified public health, OpenAPI, and Access protection on ' + base);
  }
  client ||= new Cloudflare(credentials());
  const query = (sql, params) => client.api(`/accounts/${client.account}/d1/database/${state.database_id}/query`, { method: 'POST', body: { sql, params }, permission: 'D1 > Edit' });
  const project = 'smoke-' + randomUUID().slice(0, 8);
  const allowed = new URL(state.worker_url).origin;
  try {
    await query('INSERT INTO projects (slug, name, allowed_origins) VALUES (?, ?, ?)', [project, 'Temporary deployment verification', JSON.stringify([allowed])]);
    const call = (origin, method, body) => fetcher(state.worker_url + '/v1/waitlist/' + project, { method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(method === 'OPTIONS' ? { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type' } : {}) }, body: method === 'POST' ? JSON.stringify(body) : undefined, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const preflight = await call(allowed, 'OPTIONS');
    assert(preflight.status === 204 && preflight.headers.get('Access-Control-Allow-Origin') === allowed, 'project CORS preflight');
    const blocked = await call('https://not-allowed.invalid', 'POST', {});
    assert(blocked.status === 403 && !blocked.headers.has('Access-Control-Allow-Origin'), 'unauthorized origins must be rejected');
    const captcha = await call(allowed, 'POST', { email: 'smoke@example.invalid', turnstile_token: 'deliberately-invalid-token' });
    assert(captcha.status === 400 && (await captcha.json()).error?.startsWith('Invalid verification'), 'invalid CAPTCHA must be rejected by the deployed verifier');
    const result = await query('SELECT COUNT(*) AS count FROM subscribers WHERE project = ?', [project]);
    assert(result[0]?.results[0]?.count === 0, 'rejected signup must not create a subscriber');
    log('Verified project CORS and mandatory CAPTCHA rejection; no subscriber was stored.');
  } finally {
    await query('DELETE FROM projects WHERE slug = ?', [project]);
    await query('DELETE FROM rate_limits WHERE key = ? OR key LIKE ?', ['project:' + project, 'ip-project:' + project + ':%']);
  }
  if (process.env.ADMIN_ACCESS_JWT) {
    const response = await fetcher(state.api_base + '/admin/api/stats', { headers: { 'Cf-Access-Jwt-Assertion': process.env.ADMIN_ACCESS_JWT }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    assert(response.status === 200, 'authenticated admin request');
    log('Verified authenticated admin access.');
  }
  log('Live checks passed. A real browser signup still requires a human Turnstile challenge on an authorized frontend.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadConfiguration().then(() => readJSON(statePath)).then(s => verify(s)).catch(e => { console.error(e.code === 'ENOENT' ? 'No deployment state. Run npm run deploy first.' : e.message); process.exitCode = 1; });
}
