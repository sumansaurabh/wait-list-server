import { Hono } from 'hono';
import type { Env, SubscriberRow } from './types';
import { consumeLimit } from './security';

export function notificationsEnabled(env: Env): boolean {
  return !!(env.SIGNUP_EMAIL && env.NOTIFY_EMAIL_TO && env.NOTIFY_EMAIL_FROM);
}
const maxAttempts = 8;
interface Job { id: string; subscriber_id: string | null; attempts: number }

export async function deliverNotifications(env: Env, onlyId?: string, now = Math.floor(Date.now() / 1000)) {
  if (!notificationsEnabled(env)) return;
  const owner = crypto.randomUUID();
  // The atomic lease prevents signup requests and cron invocations from sending
  // the same pending job concurrently. A terminated Worker leaves a retryable job.
  const jobs = await env.DB.prepare(`UPDATE signup_notifications SET lease_owner = ?, lease_until = ?, attempts = attempts + 1
    WHERE id IN (SELECT id FROM signup_notifications WHERE status = 'pending' AND next_attempt_at <= ? AND lease_until <= ?${onlyId ? ' AND id = ?' : ''} ORDER BY next_attempt_at, created_at LIMIT 5)
    RETURNING id, subscriber_id, attempts`).bind(owner, now + 120, now, now, ...(onlyId ? [onlyId] : [])).all<Job>();
  await Promise.all(jobs.results.map(async job => {
    try {
      const subscriber = job.subscriber_id ? await env.DB.prepare('SELECT * FROM subscribers WHERE id = ?').bind(job.subscriber_id).first<SubscriberRow>() : null;
      if (job.subscriber_id && !subscriber) { await env.DB.prepare('DELETE FROM signup_notifications WHERE id = ? AND lease_owner = ?').bind(job.id, owner).run(); return; }
      const text = subscriber
        ? [`New waitlist signup`, '', `Project: ${subscriber.project}`, `Email: ${subscriber.email}`, `Name: ${subscriber.name || 'Not provided'}`, `Source: ${subscriber.source || 'Not provided'}`, `Signed up: ${subscriber.created_at}`, '', `Dashboard: ${env.NOTIFY_ADMIN_URL || '(open your Waitroom dashboard)'}`].join('\n')
        : 'This is a Waitroom notification test. New waitlist signups will be emailed to this address. Duplicate registrations do not create another notification.';
      await env.SIGNUP_EMAIL!.send({ from: env.NOTIFY_EMAIL_FROM!, to: env.NOTIFY_EMAIL_TO!, subject: subscriber ? `[Waitroom] New signup: ${subscriber.project}` : '[Waitroom] Signup email test', text });
      await env.DB.prepare("UPDATE signup_notifications SET status = 'sent', sent_at = ?, lease_until = 0, lease_owner = NULL, last_error = NULL WHERE id = ? AND lease_owner = ?").bind(new Date(now * 1000).toISOString(), job.id, owner).run();
    } catch {
      // Provider errors can contain addresses or message contents. Store a fixed
      // error code only; signup success never depends on provider availability.
      await env.DB.prepare('UPDATE signup_notifications SET status = ?, next_attempt_at = ?, lease_until = 0, lease_owner = NULL, last_error = ? WHERE id = ? AND lease_owner = ?')
        .bind(job.attempts >= maxAttempts ? 'failed' : 'pending', now + Math.min(3600, 60 * 2 ** job.attempts), 'EMAIL_DELIVERY_FAILED', job.id, owner).run();
    }
  }));
}

export const notificationAdmin = new Hono<{ Bindings: Env }>();
notificationAdmin.get('/', async c => {
  const counts = await c.env.DB.prepare("SELECT COALESCE(SUM(status = 'pending'), 0) AS pending, COALESCE(SUM(status = 'failed'), 0) AS failed FROM signup_notifications").first();
  return c.json({ enabled: notificationsEnabled(c.env), recipient: c.env.NOTIFY_EMAIL_TO || null, sender: c.env.NOTIFY_EMAIL_FROM || null, ...counts });
});
notificationAdmin.post('/test', async c => {
  if (!notificationsEnabled(c.env)) return c.json({ error: 'Email alerts are not configured. Verify the recipient and configure a sender domain first.' }, 503);
  if (!await consumeLimit(c.env.DB, 'notification-test', 3, 600)) { c.header('Retry-After', '600'); return c.json({ error: 'Wait before sending another test email.' }, 429); }
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO signup_notifications (id) VALUES (?)').bind(id).run();
  await deliverNotifications(c.env, id);
  const job = await c.env.DB.prepare('SELECT status FROM signup_notifications WHERE id = ?').bind(id).first<{ status: string }>();
  return c.json({ status: job?.status || 'pending' }, 202);
});
