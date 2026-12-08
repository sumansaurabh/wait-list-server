import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.json' },
    miniflare: { bindings: {
      TEST_MIGRATIONS: await readD1Migrations('./migrations'),
      ACCESS_TEAM_DOMAIN: 'https://test-team.cloudflareaccess.com', ACCESS_AUD: 'test-audience',
      ADMIN_EMAILS: 'admin@example.com', TURNSTILE_SECRET_KEY: 'test-secret',
      TURNSTILE_SITE_KEY: 'test-site-key', TURNSTILE_HOSTNAMES: 'example.com',
      IP_HASH_SECRET: 'unit-test-secret-at-least-32-characters-long'
    } }
  })],
  test: { include: ['tests/**/*.test.ts'], setupFiles: ['./tests/setup.ts'], fileParallelism: false }
});
