import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach } from 'vitest';

beforeEach(async () => {
  const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
  await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);
  await e.DB.batch(['DELETE FROM signup_notifications', 'DELETE FROM connector_tokens', 'DELETE FROM subscribers', 'DELETE FROM projects', 'DELETE FROM rate_limits', 'DELETE FROM captcha_tokens'].map(sql => e.DB.prepare(sql)));
});
