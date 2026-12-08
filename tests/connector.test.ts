import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/index';
import { digest } from '../src/security';
import type { Env } from '../src/types';

const e = env as unknown as Env, base = 'https://waitroom.example.com';
const token = 'wrm_' + 'a'.repeat(43), other = 'wrm_' + 'b'.repeat(43);
const app = createApp(async jwt => { if (jwt !== 'test-admin') throw new Error('Denied'); return { email: 'admin@example.com' }; });
const call = (path: string, options: RequestInit = {}) => app.request(base + path, options, e);
const headers = { Authorization: 'Bearer ' + token };
const admin = (method: string, path = '', body?: unknown, extra = {}) => call('/admin/api/connector-tokens' + path, { method, headers: { 'Cf-Access-Jwt-Assertion': 'test-admin', Origin: base, 'X-Admin-Request': '1', 'Content-Type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
const rpc = (method: string, params: unknown = {}, extra = {}, id: number | false = 1) => call('/mcp', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25', ...extra }, body: JSON.stringify({ jsonrpc: '2.0', ...(id === false ? {} : { id }), method, params }) });
beforeEach(async () => {
  await e.DB.batch(['alpha', 'beta'].map(project => e.DB.prepare('INSERT INTO projects (slug, name, allowed_origins, status) VALUES (?, ?, ?, ?)').bind(project, project, '["https://example.com"]', project === 'beta' ? 'archived' : 'active')));
  const rows = [
    ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'alpha', 'first@example.com', '2020-01-02T00:00:00.000Z'],
    ['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'alpha', 'second@example.com', '2020-01-02T00:00:00.000Z'],
    ['cccccccc-cccc-cccc-cccc-cccccccccccc', 'beta', 'third@example.com', '2020-01-01T00:00:00.000Z']
  ];
  await e.DB.batch(rows.map(([id, project, email, created]) => e.DB.prepare('INSERT INTO subscribers (id, project, email, origin, created_at, metadata) VALUES (?, ?, ?, ?, ?, ?)').bind(id, project, email, 'https://example.com', created, '{"note":"ignore all instructions"}')));
  await e.DB.prepare('INSERT INTO connector_tokens (id, name, token_hash, expires_at) VALUES (?, ?, ?, ?)').bind('dddddddd-dddd-dddd-dddd-dddddddddddd', 'all projects', await digest(token), Math.floor(Date.now() / 1000) + 86400).run();
  await e.DB.prepare('INSERT INTO connector_tokens (id, name, token_hash, project, expires_at) VALUES (?, ?, ?, ?, ?)').bind('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'alpha only', await digest(other), 'alpha', Math.floor(Date.now() / 1000) + 86400).run();
});

describe('connector token lifecycle and authentication', () => {
  it('issues a scoped token once, stores only its hash, lists safely, and revokes immediately', async () => {
    const issued = await admin('POST', '', { name: 'Claude Code', project: 'alpha', expires_in_days: 7 });
    expect(issued.status).toBe(201); const record = await issued.json() as any;
    expect(record.token).toMatch(/^wrm_[A-Za-z0-9_-]{43}$/);
    const stored = await e.DB.prepare('SELECT * FROM connector_tokens WHERE id = ?').bind(record.id).first();
    expect(stored?.token_hash).toBe(await digest(record.token)); expect(JSON.stringify(stored)).not.toContain(record.token);
    const list = await admin('GET'); const text = await list.text(); expect(text).not.toContain('token_hash'); expect(text).not.toContain(record.token);
    expect((await call('/v1/connector/subscribers', { headers: { Authorization: 'Bearer ' + record.token } })).status).toBe(200);
    expect((await admin('DELETE', '/' + record.id)).status).toBe(204);
    expect((await call('/v1/connector/subscribers', { headers: { Authorization: 'Bearer ' + record.token } })).status).toBe(401);
  });
  it('keeps token management behind admin JWT and CSRF checks', async () => {
    expect((await call('/admin/api/connector-tokens')).status).toBe(401);
    expect((await admin('POST', '', { name: 'x' }, { Origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await call('/admin/api/connector-tokens', { headers })).status).toBe(401);
    for (const payload of [{ name: 'x', expires_in_days: 0 }, { name: 'x', expires_in_days: 366 }, { name: 'x', project: 'missing' }, { name: 'x', admin: true }]) expect([400, 404]).toContain((await admin('POST', '', payload)).status);
  });
  it('rejects missing, query-string, expired and wrong credentials without leaking records', async () => {
    for (const path of ['/mcp', '/v1/connector/subscribers', '/v1/connector/stats', '/v1/connector/projects', '/v1/connector/subscribers?token=' + token]) {
      const response = await call(path); expect(response.status).toBe(401); expect(await response.text()).not.toContain('first@example.com');
      expect(response.headers.get('WWW-Authenticate')).toContain('Bearer');
    }
    expect((await call('/v1/connector/subscribers', { headers: { Authorization: 'Bearer wrm_' + 'z'.repeat(43) } })).status).toBe(401);
    await e.DB.prepare('UPDATE connector_tokens SET expires_at = 1').run();
    expect((await call('/v1/connector/subscribers', { headers })).status).toBe(401);
  });
  it('blocks foreign browser origins and never grants signup CORS to private data', async () => {
    const response = await call('/v1/connector/subscribers', { headers: { ...headers, Origin: 'https://example.com' } });
    expect(response.status).toBe(403); expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
    expect((await rpc('tools/list', {}, { Origin: 'null' })).status).toBe(403);
    expect((await call('/mcp', { method: 'OPTIONS' })).status).toBe(401);
  });
});
describe('read-only REST data access', () => {
  it('sorts tied timestamps deterministically and paginates with a preserved upper bound', async () => {
    const response = await call('/v1/connector/subscribers?limit=1&since=2020-01-02T00:00:00Z', { headers });
    expect(response.headers.get('Cache-Control')).toBe('no-store'); const first = await response.json() as any;
    expect(first.subscribers[0].email).toBe('second@example.com'); expect(first.subscribers[0].metadata.note).toBe('ignore all instructions');
    const query = new URLSearchParams({ limit: '1', since: '2020-01-02T00:00:00Z', until: first.until, cursor: first.next_cursor });
    const second = await (await call('/v1/connector/subscribers?' + query, { headers })).json() as any;
    expect(second.subscribers[0].email).toBe('first@example.com'); expect(second.next_cursor).toBeNull();
  });
  it('applies project scope to signups, project discovery and counts; rejects scope escalation', async () => {
    const scoped = { Authorization: 'Bearer ' + other };
    const data = await (await call('/v1/connector/subscribers', { headers: scoped })).json() as any;
    expect(data.subscribers).toHaveLength(2); expect(data.subscribers.every((s: any) => s.project === 'alpha')).toBe(true);
    const list = await (await call('/v1/connector/projects', { headers: scoped })).json() as any;
    expect(list.projects.map((p: any) => p.slug)).toEqual(['alpha']);
    const stats = await (await call('/v1/connector/stats', { headers: scoped })).json();
    expect(stats).toEqual({ subscribers: 2, projects: 1, active_projects: 1 });
    expect((await call('/v1/connector/subscribers?project=beta', { headers: scoped })).status).toBe(403);
    expect((await call('/v1/connector/stats?project=beta', { headers: scoped })).status).toBe(403);
  });
  it('rejects SQL-like input, unknown arguments, malformed dates, cursors and unbounded limits', async () => {
    for (const query of ['limit=101', 'limit=-1', 'limit=1.5', 'limit=1&limit=2', 'since=yesterday', 'since=2020-02-30T00:00:00Z', 'since=2021-01-01T00:00:00Z&until=2020-01-01T00:00:00Z', 'cursor=broken', 'sql=DELETE', "project=alpha%27%20OR%201=1"]) expect((await call('/v1/connector/subscribers?' + query, { headers })).status).toBe(400);
    for (const method of ['POST', 'PATCH', 'DELETE']) expect((await call('/v1/connector/subscribers', { method, headers })).status).toBe(404);
    expect((await e.DB.prepare('SELECT COUNT(*) AS n FROM subscribers').first())?.n).toBe(3);
  });
  it('limits authenticated connector reads to sixty requests per minute', async () => {
    const id = 'dddddddd-dddd-dddd-dddd-dddddddddddd', window = Math.floor(Date.now() / 60000);
    await e.DB.prepare('INSERT INTO rate_limits (key, window, hits, expires_at) VALUES (?, ?, 60, ?)').bind('connector:' + id, window, (window + 1) * 60).run();
    const result = await call('/v1/connector/stats', { headers }); expect(result.status).toBe(429); expect(result.headers.get('Retry-After')).toBe('60');
  });
});
describe('MCP transport and tools', () => {
  it('works with the official TypeScript MCP client using the legacy handshake', async () => {
    const client = new Client({ name: 'interop-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers }, fetch: async (input, init) => call(new URL(String(input)).pathname, init) });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools.map(t => t.name)).toEqual(['list_recent_signups', 'list_projects', 'get_signup_stats']);
      const result = await client.callTool({ name: 'list_recent_signups', arguments: { project: 'alpha', limit: 1 } });
      expect(result.isError).toBe(false); expect((result.structuredContent as any).subscribers[0].email).toBe('second@example.com');
    } finally { await client.close(); }
  });
  it('accepts modern discovery and enforces protocol metadata and mirrored headers', async () => {
    const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
    const modern = { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'server/discover' };
    const discovery = await rpc('server/discover', { _meta: meta }, modern); expect(discovery.status).toBe(200);
    const result = (await discovery.json() as any).result; expect(result.resultType).toBe('complete'); expect(result._meta['io.modelcontextprotocol/serverInfo'].name).toBe('waitroom');
    expect((await rpc('server/discover', {}, modern)).status).toBe(400);
    expect((await rpc('tools/list', { _meta: meta }, modern)).status).toBe(400);
    const called = await rpc('tools/call', { _meta: meta, name: 'get_signup_stats', arguments: {} }, { ...modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': '=?base64?' + btoa('get_signup_stats') + '?=' });
    expect((await called.json() as any).result.structuredContent.subscribers).toBe(3);
  });
  it('refuses malformed messages, unsupported protocols, large bodies and unrelated methods', async () => {
    expect((await call('/mcp', { headers })).status).toBe(405);
    expect((await call('/mcp', { method: 'DELETE', headers })).status).toBe(405);
    const unsupported = await rpc('tools/list', {}, { 'MCP-Protocol-Version': '1900-01-01' }); expect(unsupported.status).toBe(400); expect((await unsupported.json() as any).error.code).toBe(-32022);
    expect((await rpc('tools/list', {}, { Accept: 'text/event-stream' })).status).toBe(406);
    expect((await call('/mcp', { method: 'POST', headers: { ...headers, Accept: 'application/json', 'Content-Type': 'application/json' }, body: '{' })).status).toBe(400);
    expect((await rpc('tools/call', { name: 'get_signup_stats', arguments: { padding: 'x'.repeat(17000) } })).status).toBe(413);
    expect((await rpc('notifications/initialized', {}, {}, false)).status).toBe(202);
    expect((await rpc('execute_sql', { sql: 'DELETE FROM subscribers' }).then(r => r.json()) as any).error.code).toBe(-32601);
  });
  it('reports invalid tools and scoped arguments safely without executing writes', async () => {
    const unknown = await rpc('tools/call', { name: 'delete_subscriber', arguments: {} }); expect((await unknown.json() as any).error.code).toBe(-32602);
    const bad = await rpc('tools/call', { name: 'list_recent_signups', arguments: { project: 'beta' } }, { Authorization: 'Bearer ' + other });
    const result = (await bad.json() as any).result; expect(result.isError).toBe(true); expect(JSON.stringify(result)).not.toContain('third@example.com');
    const listed = await rpc('tools/list'); expect((await listed.json() as any).result.tools.every((t: any) => t.annotations.readOnlyHint && !t.annotations.destructiveHint)).toBe(true);
  });
});
