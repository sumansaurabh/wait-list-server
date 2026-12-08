import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Env, ProjectRow, SubscriberRow } from './types';
import { fail, object, projectInput, signupInput, slug } from './validation';
import { consumeLimit, csvCell, digest, ipKey, validateAdmin, verifyTurnstile } from './security';
import { encodeCursor, subscriberQuery } from './query';
import dashboard from './ui/index.html';
import styles from './ui/styles.css';
import dashboardJS from './ui/dashboard.txt';
import specification from '../openapi.json';

export function createApp(authenticateAdmin: typeof validateAdmin = validateAdmin) {
  const app = new Hono<{ Bindings: Env }>();
  const success = { success: true, message: 'You’re on the list. Thank you for your interest!' };
  const projectJSON = (p: ProjectRow) => ({ ...p, allowed_origins: JSON.parse(p.allowed_origins), metadata: JSON.parse(p.metadata) });
  const subscriberJSON = (s: SubscriberRow) => ({ ...s, metadata: JSON.parse(s.metadata) });

  async function readJSON(request: Request): Promise<unknown> {
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new HTTPException(415, { message: 'Use application/json' });
    const max = 16_384;
    if (Number(request.headers.get('Content-Length')) > max) throw new HTTPException(413, { message: 'Payload exceeds 16 KiB' });
    const reader = request.body?.getReader();
    if (!reader) return fail('JSON body required');
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) { await reader.cancel(); throw new HTTPException(413, { message: 'Payload exceeds 16 KiB' }); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)); }
    catch { return fail('Invalid JSON'); }
  }

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Strict-Transport-Security', 'max-age=31536000');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    c.header('X-Request-Id', crypto.randomUUID());
    if (c.req.path === '/admin' || c.req.path.startsWith('/admin/')) {
      if (!c.env.ACCESS_AUD || !c.env.ACCESS_TEAM_DOMAIN || !c.env.ADMIN_EMAILS) return c.json({ error: 'Admin authentication is not configured' }, 503);
      const token = c.req.header('Cf-Access-Jwt-Assertion');
      if (!token) return c.json({ error: 'Cloudflare Access authentication required' }, 401);
      try { await authenticateAdmin(token, c.env); }
      catch { return c.json({ error: 'Access denied' }, 403); }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
        if (c.req.header('Origin') !== new URL(c.req.url).origin || c.req.header('X-Admin-Request') !== '1') return c.json({ error: 'Invalid request origin' }, 403);
      }
    }
    await next();
  });

  app.get('/', c => c.redirect('/admin/'));
  app.get('/health', c => c.json({ status: 'ok', service: 'central-waitlist' }));
  app.get('/openapi.json', c => c.json(specification));
  app.get('/admin', c => c.redirect('/admin/'));
  app.get('/admin/', c => c.html(dashboard));
  app.get('/admin/styles.css', c => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8' }));
  app.get('/admin/dashboard.js', c => c.body(dashboardJS, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }));

  // Resolve CORS before parsing the body, and preserve it on validation/error responses.
  app.use('/v1/waitlist/:project', async (c, next) => {
    c.header('Vary', 'Origin');
    const project = slug(c.req.param('project'));
    const p = await c.env.DB.prepare('SELECT * FROM projects WHERE slug = ? AND status = ?').bind(project, 'active').first<ProjectRow>();
    if (!p) return c.json({ error: 'Project not available' }, 404);
    const requestOrigin = c.req.header('Origin');
    if (!requestOrigin || !(JSON.parse(p.allowed_origins) as string[]).includes(requestOrigin)) return c.json({ error: 'Origin not allowed' }, 403);
    c.header('Access-Control-Allow-Origin', requestOrigin);
    c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
    c.header('Access-Control-Allow-Headers', 'Content-Type');
    c.header('Access-Control-Max-Age', '600');
    if (c.req.method === 'OPTIONS') {
      if (c.req.header('Access-Control-Request-Method') !== 'POST' ||
        (c.req.header('Access-Control-Request-Headers') ?? '').split(',').some(h => h.trim() && h.trim().toLowerCase() !== 'content-type')) return c.json({ error: 'Preflight not allowed' }, 403);
      return c.body(null, 204);
    }
    await next();
  });

  app.post('/v1/waitlist/:project', async c => {
    const project = c.req.param('project');
    const ip = c.req.header('CF-Connecting-IP');
    if (!ip || !c.env.IP_HASH_SECRET || c.env.IP_HASH_SECRET.length < 32 || !c.env.TURNSTILE_SECRET_KEY) return c.json({ error: 'Service temporarily unavailable' }, 503);
    const key = await ipKey(ip, c.env.IP_HASH_SECRET);
    // Sequential limits avoid needlessly writing later counters after a rejection.
    const allowed = await consumeLimit(c.env.DB, `ip:${key}`, 30, 600) &&
      await consumeLimit(c.env.DB, `ip-project:${project}:${key}`, 10, 600) &&
      await consumeLimit(c.env.DB, `project:${project}`, 1000, 60);
    if (!allowed) { c.header('Retry-After', '600'); return c.json({ error: 'Too many requests. Try again later.' }, 429); }
    const v = signupInput(await readJSON(c.req.raw));
    const verification = await verifyTurnstile(c.env.TURNSTILE_SECRET_KEY, v.token, ip, new URL(c.req.header('Origin')!).hostname, `waitlist-${project}`);
    if (verification === 'unavailable') return c.json({ error: 'Verification temporarily unavailable' }, 503);
    if (verification !== 'valid') return c.json({ error: 'Invalid verification. Please try again.' }, 400);
    const consumed = await c.env.DB.prepare('INSERT INTO captcha_tokens (hash, expires_at) VALUES (?, ?) ON CONFLICT(hash) DO NOTHING RETURNING hash')
      .bind(await digest(v.token), Math.floor(Date.now() / 1000) + 600).first();
    if (!consumed) return c.json({ error: 'Invalid verification. Please try again.' }, 400);
    // Recheck active status in the insert to handle concurrent archive operations.
    await c.env.DB.prepare(`INSERT INTO subscribers (id, project, email, name, metadata, source, origin)
      SELECT ?, slug, ?, ?, ?, ?, ? FROM projects WHERE slug = ? AND status = 'active'
      ON CONFLICT(project, email) DO NOTHING`).bind(crypto.randomUUID(), v.email, v.name, v.metadata, v.source, c.req.header('Origin')!, project).run();
    return c.json(success, 200);
  });

  app.get('/admin/api/config', c => c.json({
    api_base: new URL(c.req.url).origin,
    turnstile_site_key: c.env.TURNSTILE_SITE_KEY,
    turnstile_hostnames: (c.env.TURNSTILE_HOSTNAMES || '').split(',').filter(Boolean)
  }));
  app.get('/admin/api/stats', async c => {
    const stats = await c.env.DB.prepare(`SELECT COALESCE(SUM(signup_count), 0) AS subscribers,
      COUNT(*) AS projects, COALESCE(SUM(status = 'active'), 0) AS active_projects FROM projects`).first();
    return c.json(stats);
  });
  app.get('/admin/api/projects', async c => {
    const limit = Number(c.req.query('limit') || 100);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail('Limit must be 1–200');
    const after = c.req.query('after');
    if (after) slug(after);
    const rows = await c.env.DB.prepare('SELECT * FROM projects WHERE slug > ? ORDER BY slug LIMIT ?').bind(after || '', limit + 1).all<ProjectRow>();
    return c.json({ projects: rows.results.slice(0, limit).map(projectJSON), next: rows.results.length > limit ? rows.results[limit - 1].slug : null });
  });
  app.post('/admin/api/projects', async c => {
    const body = object(await readJSON(c.req.raw));
    const v = projectInput(body);
    const result = await c.env.DB.prepare(`INSERT INTO projects (slug, name, description, allowed_origins, metadata) VALUES (?, ?, ?, ?, ?) ON CONFLICT(slug) DO NOTHING RETURNING *`)
      .bind(slug(body.slug), v.name, v.description, v.allowed_origins, v.metadata).first<ProjectRow>();
    if (!result) return c.json({ error: 'Project slug already exists' }, 409);
    return c.json(projectJSON(result), 201);
  });
  app.get('/admin/api/projects/:slug', async c => {
    const row = await c.env.DB.prepare('SELECT * FROM projects WHERE slug = ?').bind(slug(c.req.param('slug'))).first<ProjectRow>();
    return row ? c.json(projectJSON(row)) : c.json({ error: 'Project not found' }, 404);
  });
  app.patch('/admin/api/projects/:slug', async c => {
    const v = projectInput(await readJSON(c.req.raw), true);
    // Column names come exclusively from the validated allowlist in projectInput.
    const assignments = Object.keys(v).map(k => `${k} = ?`).join(', ');
    const row = await c.env.DB.prepare(`UPDATE projects SET ${assignments}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE slug = ? RETURNING *`)
      .bind(...Object.values(v), slug(c.req.param('slug'))).first<ProjectRow>();
    return row ? c.json(projectJSON(row)) : c.json({ error: 'Project not found' }, 404);
  });

  app.get('/admin/api/subscribers', async c => {
    const q = subscriberQuery(new URL(c.req.url).searchParams);
    const rows = await c.env.DB.prepare(`SELECT * FROM subscribers${q.clause} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...q.values, q.limit + 1).all<SubscriberRow>();
    const page = rows.results.slice(0, q.limit);
    return c.json({ subscribers: page.map(subscriberJSON), next_cursor: rows.results.length > q.limit ? encodeCursor(page[page.length - 1]) : null });
  });
  app.get('/admin/api/subscribers/export', async c => {
    const params = new URL(c.req.url).searchParams;
    const format = params.get('format') || 'csv';
    if (!['csv', 'json'].includes(format)) fail('Format must be csv or json');
    params.set('limit', params.get('limit') || '500');
    const snapshot = params.get('until') || new Date().toISOString();
    params.set('until', snapshot);
    const q = subscriberQuery(params);
    const rows = await c.env.DB.prepare(`SELECT * FROM subscribers${q.clause} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...q.values, q.limit + 1).all<SubscriberRow>();
    const page = rows.results.slice(0, q.limit);
    c.header('X-Export-Until', snapshot);
    if (rows.results.length > q.limit) c.header('X-Next-Cursor', encodeCursor(page[page.length - 1]));
    c.header('Content-Disposition', `attachment; filename="waitlist.${format}"`);
    if (format === 'json') return c.json(page.map(subscriberJSON));
    const columns: (keyof SubscriberRow)[] = ['id', 'project', 'email', 'name', 'metadata', 'source', 'origin', 'created_at'];
    const csv = [columns.join(','), ...page.map(row => columns.map(k => csvCell(row[k])).join(','))].join('\r\n') + '\r\n';
    return c.body(csv, 200, { 'Content-Type': 'text/csv; charset=utf-8' });
  });
  app.delete('/admin/api/subscribers/:id', async c => {
    const id = c.req.param('id');
    if (!/^[a-f0-9-]{36}$/.test(id)) fail('Invalid subscriber ID');
    await c.env.DB.prepare('DELETE FROM subscribers WHERE id = ?').bind(id).run();
    return c.body(null, 204);
  });

  app.notFound(c => c.json({ error: 'Not found' }, 404));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    // Do not log SQL errors: bound values may contain subscriber data.
    return c.json({ error: 'Service temporarily unavailable' }, 503);
  });
  return app;
}

const app = createApp();

export async function cleanup(db: D1Database, now = Math.floor(Date.now() / 1000)) {
  await db.batch([
    db.prepare('DELETE FROM rate_limits WHERE key IN (SELECT key FROM rate_limits WHERE expires_at < ? LIMIT 5000)').bind(now),
    db.prepare('DELETE FROM captcha_tokens WHERE hash IN (SELECT hash FROM captcha_tokens WHERE expires_at < ? LIMIT 5000)').bind(now)
  ]);
}
export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) { ctx.waitUntil(cleanup(env.DB)); }
} satisfies ExportedHandler<Env>;
