import { writeFileSync } from 'node:fs';
const str = { type: 'string' };
const ref = name => ({ $ref: '#/components/schemas/' + name });
const param = (name, schema = str, location = 'query', required = false) => ({ name, in: location, required, schema });
const response = schema => ({ description: 'OK', content: { 'application/json': { schema } } });
const error = { ...response(ref('Error')), description: 'Request rejected' };
const metadata = { type: 'object', additionalProperties: true, description: 'Maximum 4096 UTF-8 bytes, depth 5, 50 keys per object or array.' };
const slug = { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$', maxLength: 48 };
const projectFields = {
  slug, name: { type: 'string', minLength: 1, maxLength: 100 }, description: { type: 'string', maxLength: 500 },
  allowed_origins: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', format: 'uri' }, description: 'Exact HTTPS origins without paths or trailing slash; HTTP only on loopback.' }, metadata
};
const project = { type: 'object', required: [...Object.keys(projectFields), 'status', 'signup_count', 'created_at', 'updated_at'], properties: {
  ...projectFields, status: { enum: ['active', 'archived'] }, signup_count: { type: 'integer' }, created_at: { type: 'string', format: 'date-time' }, updated_at: { type: 'string', format: 'date-time' }
} };
const subscriber = { type: 'object', required: ['id', 'project', 'email', 'name', 'metadata', 'source', 'origin', 'created_at'], properties: {
  id: { type: 'string', format: 'uuid' }, project: str, email: { type: 'string', format: 'email' }, name: { type: ['string', 'null'] }, metadata, source: { type: ['string', 'null'] }, origin: str, created_at: { type: 'string', format: 'date-time' }
} };
const filters = [param('project'), param('q', { type: 'string', maxLength: 200, description: 'Literal substring search of email and name' }), param('source'), param('from', { type: 'string', format: 'date-time' }), param('until', { type: 'string', format: 'date-time' }), param('cursor'), param('limit', { type: 'integer', minimum: 1, maximum: 500, default: 50 })];
function op(summary, schema, { admin = true, parameters, body, code = '200', errors = [] } = {}) {
  const result = { tags: [admin ? 'Admin' : 'Public'], summary, responses: { [code]: code === '204' ? { description: 'Deleted or already absent' } : response(schema), ...Object.fromEntries([400, 403, 503, ...errors].map(n => [n, error])) } };
  if (admin) { result.security = [{ CloudflareAccess: [] }]; result.responses['401'] = error; }
  if (parameters) result.parameters = [...parameters];
  if (body) result.requestBody = { required: true, content: { 'application/json': { schema: body } } };
  return result;
}
const paths = {
  '/health': { get: op('Liveness only; contains no subscriber information', { type: 'object', properties: { status: { const: 'ok' }, service: { const: 'central-waitlist' } } }, { admin: false }) },
  '/v1/waitlist/{project}': {
    post: op('Register interest; new and duplicate emails receive identical success', ref('SignupSuccess'), { admin: false, parameters: [param('project', slug, 'path', true), param('Origin', str, 'header', true)], body: ref('Signup'), errors: [404, 413, 415, 429] }),
    options: { summary: 'Project-specific CORS preflight', parameters: [param('project', slug, 'path', true), param('Origin', str, 'header', true), param('Access-Control-Request-Method', { const: 'POST' }, 'header', true)], responses: { '204': { description: 'Exact Access-Control-Allow-Origin, POST and Content-Type only' }, '403': error, '404': error, '503': error } }
  },
  '/admin/api/config': { get: op('Integration configuration without secrets', { type: 'object', properties: { api_base: str, turnstile_site_key: str, turnstile_hostnames: { type: 'array', items: str } } }) },
  '/admin/api/stats': { get: op('Global subscriber and project totals', { type: 'object', properties: Object.fromEntries(['subscribers', 'projects', 'active_projects'].map(k => [k, { type: 'integer' }])) }) },
  '/admin/api/projects': {
    get: op('List projects in slug order', { type: 'object', properties: { projects: { type: 'array', items: ref('Project') }, next: { type: ['string', 'null'] } } }, { parameters: [param('after'), param('limit', { type: 'integer', minimum: 1, maximum: 200, default: 100 })] }),
    post: op('Create a project', ref('Project'), { body: ref('CreateProject'), code: '201', errors: [409, 413, 415] })
  },
  '/admin/api/projects/{slug}': {
    get: op('Read a project', ref('Project'), { parameters: [param('slug', slug, 'path', true)], errors: [404] }),
    patch: op('Update, archive, or reactivate a project; slug is immutable', ref('Project'), { parameters: [param('slug', slug, 'path', true)], body: ref('UpdateProject'), errors: [404, 413, 415] })
  },
  '/admin/api/subscribers': { get: op('Search and filter subscribers using keyset pagination', { type: 'object', properties: { subscribers: { type: 'array', items: ref('Subscriber') }, next_cursor: { type: ['string', 'null'] } } }, { parameters: filters }) },
  '/admin/api/subscribers/export': { get: op('Download one export page (default 500); follow X-Next-Cursor with X-Export-Until', { type: 'array', items: ref('Subscriber') }, { parameters: [...filters.map(p => p.name === 'limit' ? param('limit', { ...p.schema, default: 500 }) : p), param('format', { enum: ['csv', 'json'], default: 'csv' })] }) },
  '/admin/api/subscribers/{id}': { delete: op('Permanently delete a subscriber', null, { parameters: [param('id', { type: 'string', format: 'uuid' }, 'path', true)], code: '204' }) }
};
const tokenProperties = { id: { type: 'string', format: 'uuid' }, name: { type: 'string', maxLength: 100 }, project: { type: ['string', 'null'] }, expires_at: { type: 'integer', description: 'Expiry as Unix seconds' }, created_at: { type: 'string', format: 'date-time' } };
const connectorFilters = [param('project', slug), param('since', { type: 'string', format: 'date-time', description: 'Inclusive UTC lower bound; deduplicate IDs when polling' }), param('until', { type: 'string', format: 'date-time', description: 'Preserve response until on following pages' }), param('cursor'), param('limit', { type: 'integer', minimum: 1, maximum: 100, default: 50 })];
const recentPage = { type: 'object', required: ['subscribers', 'next_cursor', 'until'], properties: { subscribers: { type: 'array', items: ref('Subscriber') }, next_cursor: { type: ['string', 'null'] }, until: { type: 'string', format: 'date-time' } } };
paths['/admin/api/connector-tokens'] = {
  get: op('List up to 100 connector token records; never returns tokens or hashes', { type: 'object', properties: { tokens: { type: 'array', items: { type: 'object', properties: tokenProperties } }, truncated: { type: 'boolean' } } }),
  post: op('Issue a read-only connector token; returned once, optionally project-scoped', { type: 'object', properties: { ...tokenProperties, token: { type: 'string', description: 'Secret bearer token. Store privately; never put in frontend code.' } } }, { code: '201', errors: [404, 413, 415], body: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: tokenProperties.name, project: slug, expires_in_days: { type: 'integer', minimum: 1, maximum: 365, default: 90 } } } })
};
paths['/admin/api/connector-tokens/{id}'] = { delete: op('Revoke a connector token immediately', null, { parameters: [param('id', { type: 'string', format: 'uuid' }, 'path', true)], code: '204' }) };
paths['/admin/api/notifications'] = { get: op('Read signup email configuration and pending/failed delivery counts', { type: 'object', properties: { enabled: { type: 'boolean' }, recipient: { type: ['string', 'null'], format: 'email' }, sender: { type: ['string', 'null'], format: 'email' }, pending: { type: 'integer' }, failed: { type: 'integer' } } }) };
paths['/admin/api/notifications/test'] = { post: op('Queue and attempt one email to the configured notification recipient; 3 tests per 10 minutes', { type: 'object', properties: { status: { enum: ['pending', 'sent', 'failed'] } } }, { code: '202', errors: [429] }) };
paths['/v1/connector/subscribers'] = { get: op('Read newest signups within the token scope; newest first, max 100 per page', recentPage, { admin: false, parameters: connectorFilters, errors: [401, 429] }) };
paths['/v1/connector/projects'] = { get: op('Read accessible project names, status and counts', { type: 'object', properties: { projects: { type: 'array', items: { type: 'object', properties: Object.fromEntries(['slug', 'name', 'status', 'signup_count', 'created_at'].map(k => [k, project.properties[k]])) } }, next: { type: ['string', 'null'] } } }, { admin: false, parameters: [param('after', slug), connectorFilters.at(-1)], errors: [401, 429] }) };
paths['/v1/connector/stats'] = { get: op('Read subscriber and project totals within the token scope', { type: 'object', properties: Object.fromEntries(['subscribers', 'projects', 'active_projects'].map(k => [k, { type: 'integer' }])) }, { admin: false, parameters: [param('project', slug)], errors: [401, 429] }) };
paths['/mcp'] = { post: op('Read-only MCP over stateless Streamable HTTP (JSON responses)', { type: 'object', properties: { jsonrpc: { const: '2.0' }, id: { type: ['string', 'number', 'null'] }, result: { type: 'object' }, error: { type: 'object' } } }, { admin: false, parameters: [param('MCP-Protocol-Version', { enum: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'] }, 'header'), param('Mcp-Method', str, 'header'), param('Mcp-Name', str, 'header'), param('Accept', { const: 'application/json, text/event-stream' }, 'header', true)], body: { type: 'object', required: ['jsonrpc', 'method'], properties: { jsonrpc: { const: '2.0' }, id: { type: ['string', 'number'] }, method: str, params: { type: 'object', additionalProperties: true } } }, errors: [401, 404, 406, 413, 415, 429] }) };
paths['/mcp'].post.responses['202'] = { description: 'Notification accepted; empty body' };
for (const status of [400, 404, 413, 415]) paths['/mcp'].post.responses[status] = { ...paths['/mcp'].post.responses['200'], description: 'JSON-RPC protocol error' };
paths['/mcp'].post.description = 'Tools: list_recent_signups, list_projects, get_signup_stats. No sessions or GET/SSE stream. Modern requests require matching MCP-Protocol-Version, Mcp-Method, Mcp-Name (tools/call), and per-request _meta. Legacy clients use initialize and notifications/initialized. See MCP.md for schemas and client configuration.';
for (const [path, methods] of Object.entries(paths)) {
  if (path !== '/mcp' && !path.startsWith('/v1/connector/')) continue;
  for (const operation of Object.values(methods)) {
    operation.tags = ['Connector']; operation.security = [{ ConnectorBearer: [] }];
    operation.description = (operation.description || '') + ' Requires an unexpired, unrevoked read-only connector token. Project scope is enforced server-side. No cross-origin browser access. Limit: 60 requests/token/minute. Responses use Cache-Control: no-store.';
  }
}
for (const [path, methods] of Object.entries(paths)) {
  if (!path.startsWith('/admin')) continue;
  for (const [method, operation] of Object.entries(methods)) {
    operation.description = 'Requires a signed Access application JWT and an allowlisted admin email.';
    if (['post', 'patch', 'delete'].includes(method)) operation.parameters = [...(operation.parameters || []), param('Origin', str, 'header', true), param('X-Admin-Request', { const: '1' }, 'header', true)];
  }
}
paths['/v1/waitlist/{project}'].post.responses['429'] = { ...error, headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Seconds to wait' } } };
const exp = paths['/admin/api/subscribers/export'].get.responses['200'];
exp.headers = Object.fromEntries(['X-Next-Cursor', 'X-Export-Until'].map(k => [k, { schema: str, description: k === 'X-Next-Cursor' ? 'Next cursor; absent when complete' : 'Snapshot upper bound; preserve as until on following pages' }]));
exp.content['text/csv'] = { schema: str };
const spec = {
  openapi: '3.1.0', info: { title: 'Central Waitlist API', version: '1.1.0', description: 'JSON payload limit 16 KiB. Public signup requires an exact allowed Origin and Turnstile action waitlist-{project}. Emails are trimmed and lowercased; provider aliases are preserved. Fixed-window limits: 30/IP/10min, 10/IP+project/10min, 1000/project/min. Read-only MCP and connector REST access require a separate expiring bearer token.' },
  servers: [{ url: '/' }], paths,
  components: {
    securitySchemes: { ConnectorBearer: { type: 'http', scheme: 'bearer', description: 'Read-only wrm_ token issued by an admin or the installation operator. Stored hashed in D1, expires by default after 90 days, optionally scoped to one project. Never expose it to frontends.' }, CloudflareAccess: { type: 'apiKey', in: 'header', name: 'Cf-Access-Jwt-Assertion', description: 'Forwarded by Access after login. RS256 signature, issuer, audience, expiry, iat, sub and email are validated. Mutations require same-origin Origin and X-Admin-Request: 1.' } },
    schemas: {
      Error: { type: 'object', required: ['error'], properties: { error: str } }, Project: project, Subscriber: subscriber,
      CreateProject: { type: 'object', additionalProperties: false, required: ['slug', 'name', 'allowed_origins'], properties: projectFields },
      UpdateProject: { type: 'object', additionalProperties: false, minProperties: 1, properties: Object.fromEntries(Object.entries(project.properties).filter(([k]) => ['name', 'description', 'allowed_origins', 'metadata', 'status'].includes(k))) },
      Signup: { type: 'object', additionalProperties: false, required: ['email', 'turnstile_token'], properties: { email: { type: 'string', format: 'email', maxLength: 254 }, name: { type: 'string', maxLength: 120 }, metadata, source: { type: 'string', maxLength: 200 }, turnstile_token: { type: 'string', minLength: 1, maxLength: 2048 } } },
      SignupSuccess: { type: 'object', required: ['success', 'message'], properties: { success: { const: true }, message: { const: 'You’re on the list. Thank you for your interest!' } } }
    }
  }
};
writeFileSync(new URL('../openapi.json', import.meta.url), JSON.stringify(spec, null, 2) + '\n');
