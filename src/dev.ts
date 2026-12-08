// Separate local-only entry point. Production wrangler.json uses src/index.ts.
import { createApp } from './index';
import type { Env } from './types';

const localToken = 'loopback-development';
const localApp = createApp(async token => {
  if (token !== localToken) throw new Error('Local development only');
  return { sub: 'local-developer', email: 'developer@localhost' };
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
      return new Response('Local development is available only on loopback HTTP.', { status: 403 });
    }
    const headers = new Headers(request.headers);
    headers.set('Cf-Access-Jwt-Assertion', localToken);
    const response = await localApp.fetch(new Request(request, { headers }), {
      ...env, ACCESS_AUD: 'local-development', ACCESS_TEAM_DOMAIN: 'https://local-development.cloudflareaccess.com', ADMIN_EMAILS: 'developer@localhost'
    }, ctx);
    if (url.pathname === '/admin/') {
      const html = (await response.text())
        .replace('<body>', '<body><div class="notice" role="status">Local development · data is stored on this computer. Cloudflare deployment is not configured yet.</div>')
        .replace('Cloudflare Access secured', 'Local development')
        .replace('<a class="quiet" href="/cdn-cgi/access/logout">Sign out ↗</a>', '<span class="quiet">Local workspace</span>');
      return new Response(html, { status: response.status, headers: response.headers });
    }
    return response;
  }
} satisfies ExportedHandler<Env>;
