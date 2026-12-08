import { env, exports } from 'cloudflare:workers';
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Env } from '../src/types';
import { cleanup } from '../src/index';
import { consumeLimit } from '../src/security';

const e = env as unknown as Env;
const base = 'https://service.example.com';
let jwt: string, jwks: unknown;
let captcha: Record<string, unknown>;
let upstreamStatus = 200;
let fetchSpy: ReturnType<typeof vi.spyOn>;
const request = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => exports.default.fetch(base + path, {
  method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
});
const admin = (path: string, method = 'GET', body?: unknown, headers = {}) => request('/admin/api' + path, method, body, { 'Cf-Access-Jwt-Assertion': jwt, Origin: base, 'X-Admin-Request': '1', ...headers });
const signup = (body: Record<string, unknown> = {}, project = 'alpha', headers = {}) => request('/v1/waitlist/' + project, 'POST', { email: 'person@example.com', turnstile_token: crypto.randomUUID(), ...body }, { Origin: 'https://example.com', 'CF-Connecting-IP': '192.0.2.1', ...headers });
async function seed(slug = 'alpha') { await e.DB.prepare('INSERT INTO projects (slug, name, allowed_origins) VALUES (?, ?, ?)').bind(slug, slug, '["https://example.com"]').run(); }
async function count(table = 'subscribers') { return (await e.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<{ count: number }>())!.count; }
beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  jwks = { keys: [{ ...await exportJWK(pair.publicKey), kid: 'integration-key', alg: 'RS256' }] };
  jwt = await new SignJWT({ email: 'admin@example.com' }).setProtectedHeader({ alg: 'RS256', kid: 'integration-key' }).setIssuer(e.ACCESS_TEAM_DOMAIN).setAudience(e.ACCESS_AUD).setSubject('admin-user').setIssuedAt().setExpirationTime('1h').sign(pair.privateKey);
});
beforeEach(async () => {
  captcha = { success: true, hostname: 'example.com', action: 'waitlist-alpha' }; upstreamStatus = 200;
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.includes('/cdn-cgi/access/certs')) return Response.json(jwks);
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return Response.json(captcha, { status: upstreamStatus });
    throw new Error('Unexpected network request');
  });
  await seed();
});
afterEach(() => vi.restoreAllMocks());

describe('public signup and CORS', () => {
  it('stores normalized data; returns identical success for duplicates without overwriting', async () => {
    const first = await signup({ email: ' Person@EXAMPLE.com ', name: 'Person', metadata: { ref: 'launch' }, source: '/landing' });
    const duplicate = await signup({ email: 'person@example.com', name: 'Changed' });
    expect(first.status).toBe(200); expect(duplicate.status).toBe(200); expect(await duplicate.json()).toEqual(await first.json());
    expect(await count()).toBe(1);
    const row = await e.DB.prepare('SELECT * FROM subscribers').first();
    expect(row).toMatchObject({ project: 'alpha', email: 'person@example.com', name: 'Person', metadata: '{"ref":"launch"}', source: '/landing', origin: 'https://example.com' });
    expect(await e.DB.prepare('SELECT signup_count FROM projects').first()).toEqual({ signup_count: 1 });
    const calls = fetchSpy.mock.calls.filter(([input]) => String(input).includes('siteverify'));
    expect(calls).toHaveLength(2); expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({ secret: 'test-secret', remoteip: '192.0.2.1' });
  });
  it('allows the same email in a different project', async () => {
    await seed('beta'); expect((await signup()).status).toBe(200); captcha.action = 'waitlist-beta'; expect((await signup({}, 'beta')).status).toBe(200); expect(await count()).toBe(2);
  });
  it('allows exact-origin preflight and rejects unsupported headers/methods', async () => {
    const headers = { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' };
    const response = await request('/v1/waitlist/alpha', 'OPTIONS', undefined, headers);
    expect(response.status).toBe(204); expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com'); expect(response.headers.get('Vary')).toBe('Origin'); expect(response.headers.has('Access-Control-Allow-Credentials')).toBe(false);
    expect((await request('/v1/waitlist/alpha', 'OPTIONS', undefined, { ...headers, 'Access-Control-Request-Headers': 'authorization' })).status).toBe(403);
    expect((await request('/v1/waitlist/alpha', 'OPTIONS', undefined, { ...headers, 'Access-Control-Request-Method': 'DELETE' })).status).toBe(403);
  });
  it('rejects missing, null, lookalike and unauthorized origins before verification', async () => {
    for (const origin of ['', 'null', 'https://evil.example.com', 'https://example.com.evil.test']) { const res = await signup({}, 'alpha', { Origin: origin }); expect(res.status).toBe(403); expect(res.headers.has('Access-Control-Allow-Origin')).toBe(false); }
    expect(fetchSpy).not.toHaveBeenCalled(); expect(await count()).toBe(0);
  });
  it('rejects archived and missing projects', async () => {
    expect((await signup({}, 'missing')).status).toBe(404);
    await e.DB.prepare("UPDATE projects SET status = 'archived'").run(); expect((await signup()).status).toBe(404); expect(await count()).toBe(0);
  });
  it.each([{ success: false }, { hostname: 'evil.example.com' }, { action: 'waitlist-beta' }, { success: 'true' }])('rejects an invalid CAPTCHA result %j', async invalid => {
    Object.assign(captcha, invalid); const response = await signup(); expect(response.status).toBe(400); expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com'); expect(await count()).toBe(0);
  });
  it('fails closed on CAPTCHA upstream errors and invalid secrets', async () => {
    upstreamStatus = 500; expect((await signup()).status).toBe(503); upstreamStatus = 200;
    captcha = { success: false, 'error-codes': ['invalid-input-secret'] }; expect((await signup()).status).toBe(503); expect(await count()).toBe(0);
  });
  it('rejects CAPTCHA replay even if Siteverify accepts it twice', async () => {
    const token = crypto.randomUUID(); expect((await signup({ turnstile_token: token })).status).toBe(200);
    expect((await signup({ turnstile_token: token, email: 'other@example.com' })).status).toBe(400); expect(await count()).toBe(1);
  });
  it('bounds payloads including streamed requests with no Content-Length', async () => {
    expect((await signup({ email: 'bad' })).status).toBe(400);
    expect((await signup({ metadata: { large: 'x'.repeat(5000) } })).status).toBe(400);
    expect((await signup({ name: 'x'.repeat(17000) })).status).toBe(413);
    const malformed = await exports.default.fetch(base + '/v1/waitlist/alpha', { method: 'POST', headers: { Origin: 'https://example.com', 'CF-Connecting-IP': '192.0.2.2', 'Content-Type': 'application/json' }, body: '{' });
    expect(malformed.status).toBe(400);
    expect((await signup({}, 'alpha', { 'Content-Type': 'text/plain' })).status).toBe(415); expect(await count()).toBe(0);
  });
  it('enforces project+IP limits and includes retry guidance', async () => {
    const responses = await Promise.all(Array.from({ length: 12 }, () => signup()));
    expect(responses.filter(r => r.status === 200)).toHaveLength(10); expect(responses.filter(r => r.status === 429)).toHaveLength(2); expect(responses.find(r => r.status === 429)!.headers.get('Retry-After')).toBe('600');
  });
  it('enforces the global IP and aggregate project limits', async () => {
    const { ipKey } = await import('../src/security'); const key = await ipKey('192.0.2.1', e.IP_HASH_SECRET);
    await e.DB.prepare('INSERT INTO rate_limits VALUES (?, ?, ?, ?)').bind('ip:' + key, Math.floor(Date.now() / 600000), 30, Math.floor(Date.now() / 1000) + 600).run();
    expect((await signup()).status).toBe(429);
    await e.DB.prepare('DELETE FROM rate_limits').run();
    await e.DB.prepare('INSERT INTO rate_limits VALUES (?, ?, ?, ?)').bind('project:alpha', Math.floor(Date.now() / 60000), 1000, Math.floor(Date.now() / 1000) + 60).run();
    expect((await signup()).status).toBe(429); expect(await count()).toBe(0);
  });
  it('does not expose subscribers through public paths', async () => {
    await signup(); for (const path of ['/subscribers', '/v1/waitlist/alpha/subscribers', '/v1/projects', '/v1/waitlist/alpha']) { const res = await request(path, 'GET', undefined, { Origin: 'https://example.com' }); expect(res.status).toBe(404); expect(await res.text()).not.toContain('person@example.com'); }
  });
});

describe('admin authentication and management', () => {
  it('protects every admin path, including HTML and assets', async () => {
    for (const path of ['/admin', '/admin/', '/admin/dashboard.js', '/admin/styles.css', '/admin/api/stats']) { const res = await request(path); expect(res.status).toBe(401); expect(await res.text()).not.toContain('person@example.com'); }
    expect((await admin('/stats', 'GET', undefined, { 'Cf-Access-Jwt-Assertion': 'forged' })).status).toBe(403);
    const html = await request('/admin/', 'GET', undefined, { 'Cf-Access-Jwt-Assertion': jwt }); expect(html.status).toBe(200); expect(await html.text()).toContain('waitroom');
    expect(html.headers.get('Content-Security-Policy')).toContain("script-src 'self'"); expect(html.headers.get('Cache-Control')).toBe('no-store');
  });
  it('rejects CSRF and allows an authenticated project lifecycle', async () => {
    const body = { slug: 'beta', name: 'Beta', allowed_origins: ['https://beta.example.com'], metadata: { owner: 'me' } };
    expect((await admin('/projects', 'POST', body, { Origin: 'https://evil.test' })).status).toBe(403);
    expect((await admin('/projects', 'POST', body, { 'X-Admin-Request': '' })).status).toBe(403);
    const created = await admin('/projects', 'POST', body); expect(created.status).toBe(201); expect((await created.json()).metadata).toEqual({ owner: 'me' });
    expect((await admin('/projects', 'POST', body)).status).toBe(409);
    expect((await admin('/projects/beta', 'PATCH', { status: 'archived', name: 'Beta updated' })).status).toBe(200);
    expect((await (await admin('/projects/beta')).json()).status).toBe('archived');
    expect((await admin('/projects/beta', 'PATCH', { status: 'active', allowed_origins: ['https://example.com'] })).status).toBe(200);
    expect((await admin('/projects/beta', 'PATCH', { slug: 'renamed' })).status).toBe(400);
  });
  it('paginates projects and maintains total counts under concurrent duplicate inserts and deletion', async () => {
    await seed('beta'); await Promise.all(Array.from({ length: 8 }, () => signup()));
    const stats = await (await admin('/stats')).json(); expect(stats).toEqual({ subscribers: 1, projects: 2, active_projects: 2 });
    const first = await (await admin('/projects?limit=1')).json(); expect(first.projects[0].slug).toBe('alpha'); expect(first.next).toBe('alpha');
    const next = await (await admin('/projects?after=alpha&limit=1')).json(); expect(next.projects[0].slug).toBe('beta'); expect(next.next).toBeNull();
    const id = (await e.DB.prepare('SELECT id FROM subscribers').first<{ id: string }>())!.id;
    expect((await admin('/subscribers/' + id, 'DELETE')).status).toBe(204); expect((await admin('/subscribers/' + id, 'DELETE')).status).toBe(204);
    expect((await (await admin('/stats')).json()).subscribers).toBe(0);
  });
  it('filters and keyset-paginates subscribers without leaking other projects', async () => {
    await signup({ email: 'one@example.com', name: 'One', source: 'launch' }); await signup({ email: 'two@example.com', source: 'other' }); await seed('beta');
    captcha.action = 'waitlist-beta'; await signup({ email: 'three@example.com' }, 'beta');
    const first = await (await admin('/subscribers?project=alpha&limit=1')).json(); expect(first.subscribers).toHaveLength(1); expect(first.next_cursor).toBeTruthy();
    const second = await (await admin('/subscribers?project=alpha&limit=1&cursor=' + encodeURIComponent(first.next_cursor))).json(); expect(second.subscribers).toHaveLength(1); expect(second.next_cursor).toBeNull(); expect(second.subscribers[0].id).not.toBe(first.subscribers[0].id);
    const filtered = await (await admin('/subscribers?project=alpha&source=launch&q=one')).json(); expect(filtered.subscribers.map((s: any) => s.email)).toEqual(['one@example.com']);
    expect((await (await admin('/subscribers?q=%25')).json()).subscribers).toHaveLength(0);
    expect((await (await admin('/subscribers?q=' + encodeURIComponent("' OR 1=1 --"))).json()).subscribers).toHaveLength(0);
  });
  it('exports valid JSON and formula-safe CSV with continuation headers', async () => {
    await signup({ name: '=HYPERLINK("evil")', metadata: { custom: 'value' } }); await signup({ email: 'two@example.com' });
    const csv = await admin('/subscribers/export?format=csv&limit=1'); expect(csv.headers.get('Content-Type')).toContain('text/csv'); expect(csv.headers.get('Content-Disposition')).toContain('attachment'); expect(csv.headers.get('X-Next-Cursor')).toBeTruthy();
    const text = await (await admin('/subscribers/export?format=csv')).text(); expect(text).toContain('"\'=HYPERLINK(""evil"")"');
    const json = await admin('/subscribers/export?format=json&limit=1'); const page = await json.json(); expect(page).toHaveLength(1); expect(typeof page[0].metadata).toBe('object');
    const params = new URLSearchParams({ format: 'json', limit: '1', cursor: json.headers.get('X-Next-Cursor')!, until: json.headers.get('X-Export-Until')! });
    const next = await admin('/subscribers/export?' + params); expect((await next.json())[0].id).not.toBe(page[0].id); expect(next.headers.has('X-Next-Cursor')).toBe(false);
  });
});
describe('database housekeeping', () => {
  it('atomically caps concurrent limit consumers and resets expired windows', async () => {
    const result = await Promise.all(Array.from({ length: 20 }, () => consumeLimit(e.DB, 'test', 3, 60, 100)));
    expect(result.filter(Boolean)).toHaveLength(3); expect(await consumeLimit(e.DB, 'test', 3, 60, 180)).toBe(true);
  });
  it('removes expired abuse records while retaining live ones and subscribers', async () => {
    await signup(); await e.DB.prepare('INSERT INTO rate_limits VALUES (?, 1, 1, 1)').bind('expired').run(); await e.DB.prepare('INSERT INTO captcha_tokens VALUES (?, 1)').bind('expired').run();
    await cleanup(e.DB, 2); expect(await count()).toBe(1); expect(await e.DB.prepare('SELECT * FROM rate_limits WHERE key = ?').bind('expired').first()).toBeNull(); expect(await count('captcha_tokens')).toBe(1);
  });
});
