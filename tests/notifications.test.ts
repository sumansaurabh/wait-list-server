import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/index';
import { deliverNotifications } from '../src/notifications';
import type { Env } from '../src/types';

const base = 'https://service.example.com', e = env as unknown as Env;
const app = createApp(async jwt => { if (jwt !== 'test-admin') throw new Error('Denied'); return { email: 'admin@example.com' }; });
let send: ReturnType<typeof vi.fn>, configured: Env;
beforeEach(async () => {
  send = vi.fn(async () => ({ messageId: 'fixture-message' }));
  configured = { ...e, SIGNUP_EMAIL: { send } as SendEmail, NOTIFY_EMAIL_TO: 'owner@example.com', NOTIFY_EMAIL_FROM: 'waitlist@notify.example.com', NOTIFY_ADMIN_URL: base + '/admin/' };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ success: true, hostname: 'example.com', action: 'waitlist-alpha' }));
  await e.DB.prepare('INSERT INTO projects (slug, name, allowed_origins) VALUES (?, ?, ?)').bind('alpha', 'Alpha', '["https://example.com"]').run();
});
afterEach(() => vi.restoreAllMocks());
async function signup(email = 'person@example.com', bindings = configured) {
  const ctx = createExecutionContext();
  const response = await app.fetch(new Request(base + '/v1/waitlist/alpha', { method: 'POST', headers: { Origin: 'https://example.com', 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' }, body: JSON.stringify({ email, name: 'Fixture', source: '/launch', turnstile_token: crypto.randomUUID() }) }), bindings, ctx);
  await waitOnExecutionContext(ctx); return response;
}
const jobs = () => e.DB.prepare('SELECT * FROM signup_notifications').all();
const admin = (path = '', method = 'GET', extra = {}) => app.fetch(new Request(base + '/admin/api/notifications' + path, { method, headers: { 'Cf-Access-Jwt-Assertion': 'test-admin', Origin: base, 'X-Admin-Request': '1', ...extra } }), configured, createExecutionContext());

describe('new signup notifications', () => {
  it('emails the fixed admin recipient once and retains identical duplicate responses', async () => {
    const first = await signup(' Person@Example.com '), duplicate = await signup();
    expect(first.status).toBe(200); expect(await first.json()).toEqual(await duplicate.json());
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0][0];
    expect(message.to).toBe('owner@example.com'); expect(message.from).toBe('waitlist@notify.example.com');
    expect(message.subject).toBe('[Waitroom] New signup: alpha'); expect(message.text).toContain('person@example.com'); expect(message.text).toContain(base + '/admin/'); expect(message.html).toBeUndefined();
    expect((await jobs()).results[0].status).toBe('sent');
  });
  it('deduplicates concurrent registrations before queueing email', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => signup()));
    expect(results.every(r => r.status === 200)).toBe(true); expect(send).toHaveBeenCalledTimes(1); expect((await jobs()).results).toHaveLength(1);
  });
  it('keeps signups available when mail fails and retries without logging addresses', async () => {
    send.mockRejectedValue(new Error('provider echoed PRIVATE-ADDRESS@example.com'));
    expect((await signup()).status).toBe(200);
    const pending = (await jobs()).results[0]; expect(pending.status).toBe('pending'); expect(pending.attempts).toBe(1); expect(pending.last_error).toBe('EMAIL_DELIVERY_FAILED'); expect(JSON.stringify(pending)).not.toContain('PRIVATE-ADDRESS');
    send.mockResolvedValue({ messageId: 'retry-message' });
    await deliverNotifications(configured, undefined, Number(pending.next_attempt_at));
    expect((await jobs()).results[0].status).toBe('sent'); expect(send).toHaveBeenCalledTimes(2);
    await deliverNotifications(configured, undefined, Number(pending.next_attempt_at) + 1000); expect(send).toHaveBeenCalledTimes(2);
  });
  it('does not queue email when alerts are disabled or signup verification fails', async () => {
    expect((await signup('local@example.com', { ...configured, SIGNUP_EMAIL: undefined })).status).toBe(200);
    vi.mocked(fetch).mockResolvedValue(Response.json({ success: false })); expect((await signup()).status).toBe(400);
    expect(send).not.toHaveBeenCalled(); expect((await jobs()).results).toHaveLength(0);
  });
  it('rolls back the signup if its durable notification cannot be queued', async () => {
    await e.DB.exec("CREATE TRIGGER reject_notification BEFORE INSERT ON signup_notifications BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;");
    try { expect((await signup()).status).toBe(503); expect(await e.DB.prepare('SELECT COUNT(*) AS n FROM subscribers').first()).toEqual({ n: 0 }); expect(send).not.toHaveBeenCalled(); }
    finally { await e.DB.exec('DROP TRIGGER reject_notification;'); }
  });
});
describe('delivery leases and admin controls', () => {
  it('leases a pending message to one sender when cron invocations overlap', async () => {
    const id = crypto.randomUUID(); await e.DB.prepare('INSERT INTO signup_notifications (id) VALUES (?)').bind(id).run();
    await Promise.all([deliverNotifications(configured), deliverNotifications(configured)]);
    expect(send).toHaveBeenCalledTimes(1); expect((await jobs()).results[0].status).toBe('sent');
  });
  it('recovers expired leases and stops after eight failed attempts', async () => {
    send.mockRejectedValue(new Error('outage'));
    const id = crypto.randomUUID(); await e.DB.prepare('INSERT INTO signup_notifications (id, attempts, lease_until) VALUES (?, 7, 10)').bind(id).run();
    await deliverNotifications(configured, undefined, 20);
    expect((await jobs()).results[0].status).toBe('failed');
    await deliverNotifications(configured, undefined, 100000); expect(send).toHaveBeenCalledTimes(1);
  });
  it('deleting a subscriber cancels its pending notification', async () => {
    send.mockRejectedValue(new Error('outage')); await signup();
    await e.DB.prepare('DELETE FROM subscribers').run(); expect((await jobs()).results).toHaveLength(0);
  });
  it('protects settings and test mail behind Access and mutation CSRF checks', async () => {
    expect((await app.request(base + '/admin/api/notifications', {}, configured)).status).toBe(401);
    expect((await admin('/test', 'POST', { Origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await admin()).status).toBe(200);
    const result = await admin('/test', 'POST'); expect(result.status).toBe(202); expect(await result.json()).toEqual({ status: 'sent' }); expect(send).toHaveBeenCalledTimes(1);
    await admin('/test', 'POST'); await admin('/test', 'POST'); expect((await admin('/test', 'POST')).status).toBe(429);
  });
});
