import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertFreeSubscriptions, Cloudflare, credentials, hostnames } from '../scripts/lib.mjs';
import { provision, finalizeWorkerAccess } from '../scripts/provision.mjs';
import { waitForReady } from '../scripts/verify.mjs';
import { notificationConfig } from '../scripts/notification-config.mjs';

class Account {
  account = 'a'.repeat(32);
  writes = [];
  subscriptions = [];
  workers = [];
  databases = [];
  widgets = [];
  idps = [];
  policies = [];
  apps = [];
  org = { auth_domain: 'my-team.cloudflareaccess.com' };
  marker = null;
  async list(path) {
    for (const [suffix, key] of [['/subscriptions', 'subscriptions'], ['/workers/scripts', 'workers'], ['/d1/database', 'databases'], ['/challenges/widgets', 'widgets'], ['/access/identity_providers', 'idps'], ['/access/policies', 'policies'], ['/access/apps', 'apps']]) if (path.endsWith(suffix)) return structuredClone(this[key]);
    throw new Error('Unexpected list ' + path);
  }
  async api(path, { method = 'GET', body } = {}) {
    if (method !== 'GET') this.writes.push({ path, method, body: structuredClone(body) });
    if (path.endsWith('/workers/subdomain')) return { subdomain: 'owner' };
    if (path.endsWith('/settings')) return { bindings: [{ name: 'WAITLIST_INSTALLATION_ID', text: this.marker }] };
    if (path.endsWith('/access/organizations')) { if (method === 'POST') this.org = { ...body }; return this.org; }
    for (const [suffix, key, idKey] of [['/d1/database', 'databases', 'uuid'], ['/challenges/widgets', 'widgets', 'sitekey'], ['/access/identity_providers', 'idps', 'id'], ['/access/policies', 'policies', 'id'], ['/access/apps', 'apps', 'id']]) {
      const start = path.indexOf(suffix);
      if (start < 0) continue;
      const id = path.slice(start + suffix.length + 1);
      if (!id && method === 'POST') { const obj = { ...body, [idKey]: key + '-id', ...(key === 'widgets' ? { secret: 'SECRET-SHOULD-NEVER-BE-SAVED' } : {}), ...(key === 'apps' ? { aud: 'application-audience' } : {}) }; this[key].push(obj); return structuredClone(obj); }
      const found = this[key].find(o => o[idKey] === id);
      if (!found) throw new Error('Not found ' + path);
      if (method === 'PUT') Object.assign(found, body);
      return structuredClone(found);
    }
    throw new Error('Unexpected API ' + path);
  }
}
const environment = { ADMIN_EMAILS: 'owner@example.com', TURNSTILE_HOSTNAMES: 'example.com' };
test('email bindings are optional, validate configuration and restrict the recipient', () => {
  assert.equal(notificationConfig({}, 'https://service.example.com'), null);
  const configured = notificationConfig({ NOTIFY_EMAIL_TO: 'Owner@Example.com', NOTIFY_EMAIL_FROM: 'waitlist@notify.example.com' }, 'https://service.example.com');
  assert.deepEqual(configured.send_email, [{ name: 'SIGNUP_EMAIL', destination_address: 'owner@example.com' }]);
  assert.equal(configured.vars.NOTIFY_ADMIN_URL, 'https://service.example.com/admin/');
  for (const values of [{ NOTIFY_EMAIL_TO: 'owner@example.com' }, { NOTIFY_EMAIL_FROM: 'waitlist@example.com' }, { NOTIFY_EMAIL_TO: 'owner@example.com\r\nBcc:evil@example.com', NOTIFY_EMAIL_FROM: 'waitlist@example.com' }]) assert.throws(() => notificationConfig(values, 'https://service.example.com'));
});
const setup = () => {
  const client = new Account(), state = {}, snapshots = [], logs = [];
  const args = { client, state, env: { ...environment }, save: async s => snapshots.push(structuredClone(s)), log: line => logs.push(line) };
  return { client, state, snapshots, logs, args };
};
test('deployment reruns reuse resources, preserve domains, and never save secrets', async () => {
  const { client, state, snapshots, logs, args } = setup();
  const first = await provision(args);
  assert.equal(first.secret, 'SECRET-SHOULD-NEVER-BE-SAVED');
  client.workers.push({ id: state.worker_name }); client.marker = state.installation_id;
  args.env.TURNSTILE_HOSTNAMES = 'new.example.com';
  const second = await provision(args);
  assert.equal(second.existingWorker, true);
  for (const key of ['databases', 'widgets', 'idps', 'policies', 'apps']) assert.equal(client[key].length, 1, key);
  assert.deepEqual(state.turnstile_hostnames, ['example.com', 'new.example.com']);
  assert.equal(client.writes.filter(w => w.method === 'DELETE').length, 0);
  assert(!JSON.stringify({ snapshots, logs, state }).includes('SECRET-SHOULD-NEVER-BE-SAVED'));
  assert.deepEqual(client.apps[0].destinations, [{ type: 'public', uri: 'central-waitlist.owner.workers.dev/admin' }]);
  assert.deepEqual(client.policies[0].include, [{ email: { email: 'owner@example.com' } }]);
});
test('a crash after a create is recovered from recorded intent without duplication', async () => {
  const { client, state, args } = setup(); let crashed = false;
  args.save = async s => { if (s.database_id && !crashed) { crashed = true; delete s.database_id; throw new Error('simulated crash'); } };
  await assert.rejects(provision(args), /simulated crash/);
  args.save = async () => {};
  await provision(args);
  assert.equal(client.databases.length, 1); assert.equal(client.apps.length, 1); assert.equal(client.policies.length, 1);
  assert.equal(state.database_id, client.databases[0].uuid);
});
test('Access attaches only to the owned Worker, keeps public paths, and survives redeployment', async () => {
  const { client, state, args } = setup(); await provision(args);
  client.workers.push({ id: state.worker_name, tag: 'b'.repeat(32) }); client.marker = state.installation_id;
  await finalizeWorkerAccess(args);
  const destination = client.apps[0].destinations[0];
  assert.equal(destination.type, 'worker'); assert.equal(destination.worker_id, 'b'.repeat(32));
  assert.deepEqual(destination.overrides, ['/health', '/openapi.json', '/v1/waitlist/*', '/mcp', '/v1/connector/subscribers', '/v1/connector/projects', '/v1/connector/stats'].map(path_pattern => ({ behavior: 'public', path_pattern })));
  assert(!Object.hasOwn(client.writes.at(-1).body, 'domain'));
  await provision(args);
  assert.deepEqual(client.apps[0].destinations, [destination]);
  assert.equal(client.apps.length, 1);
  client.marker = 'another-installation'; const before = client.writes.length;
  await assert.rejects(finalizeWorkerAccess(args), /ownership mismatch/);
  assert.equal(client.writes.length, before);
});
test('paid or unidentifiable Workers subscriptions stop all resource writes', async () => {
  for (const label of ['WORKERS_PAID', 'workers_standard', 'TEAMS_ENT']) {
    const { client, args } = setup(); client.subscriptions = [{ rate_plan: { id: label } }];
    await assert.rejects(provision(args), /avoid usage charges/); assert.deepEqual(client.writes, []);
  }
  assert.doesNotThrow(() => assertFreeSubscriptions([{ rate_plan: { id: 'TEAMS_FREE' } }]));
});
test('an unrelated Worker name collision cannot be overwritten', async () => {
  const { client, args } = setup(); client.workers = [{ id: 'central-waitlist' }]; client.marker = 'someone-else';
  await assert.rejects(provision(args), /unrelated resource/); assert.deepEqual(client.writes, []);
});
test('missing recorded databases are never silently recreated', async () => {
  const { client, state, args } = setup(); await provision(args); const before = client.writes.length;
  client.databases = [];
  await assert.rejects(provision(args), /Recorded D1 database/);
  assert.equal(client.writes.slice(before).filter(w => w.path.endsWith('/d1/database')).length, 0);
});
test('free widget hostname cap preserves all existing hostnames', async () => {
  const { client, args } = setup(); await provision(args);
  const domains = Array.from({ length: 10 }, (_, i) => `host${i}.example.com`); client.widgets[0].domains = domains;
  args.env.TURNSTILE_HOSTNAMES = 'another.example.com';
  await assert.rejects(provision(args), /exceeds the free Turnstile limit/);
  assert.deepEqual(client.widgets[0].domains, domains);
});
test('manual Access setup does not mutate any Access resources', async () => {
  const { client, args } = setup();
  args.env = { ...environment, ACCESS_MANUAL: '1', ACCESS_TEAM_DOMAIN: 'https://manual.cloudflareaccess.com', ACCESS_AUD: 'manual-audience' };
  await provision(args);
  assert.equal(client.writes.filter(w => w.path.includes('/access/')).length, 0);
});
test('API errors never echo tokens, secrets or raw response messages', async () => {
  const client = new Cloudflare({ token: 'PRIVATE-TOKEN', account: 'a'.repeat(32) }, async () => Response.json({ success: false, errors: [{ code: 10000, message: 'PRIVATE-TOKEN secret subscriber@example.com' }] }, { status: 403 }));
  await assert.rejects(client.api('/accounts/a/d1/database', { permission: 'D1 > Edit' }), e => e.message.includes('D1 > Edit') && !/PRIVATE|secret|subscriber/.test(e.message));
});
test('API lists use billing-compatible page sizes and collect every page', async () => {
  const requested = [];
  const client = new Cloudflare({ token: 'private', account: 'a'.repeat(32) }, async url => {
    const query = new URL(url).searchParams;
    assert.equal(query.get('per_page'), '20');
    const page = Number(query.get('page')); requested.push(page);
    return Response.json({ success: true, result: page === 1 ? Array.from({ length: 20 }, (_, id) => ({ id })) : [{ id: 20 }], result_info: { total_pages: 2 } });
  });
  const result = await client.list('/accounts/a/subscriptions', 'Billing > Read');
  assert.deepEqual(requested, [1, 2]);
  assert.equal(result.length, 21);
  assert.equal(result[20].id, 20);
});
test('credentials and hostname validation fail before provisioning', () => {
  assert.throws(() => credentials({}), /Missing environment variables/);
  assert.throws(() => credentials({ CLOUDFLARE_API_TOKEN: 'private', CLOUDFLARE_ACCOUNT_ID: 'bad' }), /32-character/);
  for (const value of ['https://example.com', '*.example.com', 'example.com/path', 'example.com:443']) assert.throws(() => hostnames(value));
});
test('readiness waits for routing and Access, and never accepts an unprotected admin response', async () => {
  const state = { worker_url: 'https://service.example.com', api_base: 'https://service.example.com', access_team_domain: 'https://team.cloudflareaccess.com' };
  let round = 0, pauses = 0;
  const fetcher = async url => {
    const path = new URL(url).pathname;
    if (path === '/health') round++;
    if (round === 1) return new Response(null, { status: 404 });
    if (path !== '/admin/') return new Response(null, { status: 200 });
    return new Response(null, round === 2 ? { status: 401 } : { status: 302, headers: { Location: state.access_team_domain + '/login' } });
  };
  await waitForReady(state, { fetcher, attempts: 3, pause: async () => { pauses++; }, log: () => {} });
  assert.equal(pauses, 2);
  await assert.rejects(waitForReady(state, { fetcher: async () => new Response(null, { status: 200 }), attempts: 1, log: () => {} }), /Access login did not become ready/);
  await assert.rejects(waitForReady(state, { fetcher: async url => new Response(null, new URL(url).pathname === '/admin/' ? { status: 302, headers: { Location: 'https://untrusted.example.com/login' } } : { status: 200 }), attempts: 1, log: () => {} }), /Access login did not become ready/);
});
