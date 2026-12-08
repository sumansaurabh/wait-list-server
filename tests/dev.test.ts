import { env } from 'cloudflare:workers';
import { createExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import development from '../src/dev';
import production from '../src/index';
import type { Env } from '../src/types';

const e = env as unknown as Env;
const local = (path = '/admin/', init: RequestInit = {}) => development.fetch(new Request('http://127.0.0.1:8787' + path, init), e, createExecutionContext());

describe('separate local development entry', () => {
  it('serves a labelled local dashboard without Cloudflare credentials', async () => {
    const response = await local();
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('Local development · data is stored on this computer');
    expect(text).not.toContain('Cloudflare Access secured');
    expect(text).not.toContain('Sign out ↗');
  });
  it('rejects external hostnames, HTTPS hosts and cross-site browser requests', async () => {
    for (const url of ['https://central-waitlist.example.workers.dev/admin/', 'http://remote.example/admin/', 'https://localhost/admin/']) {
      expect((await development.fetch(new Request(url), e, createExecutionContext())).status).toBe(403);
    }
    expect((await local('/admin/', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
  });
  it('persists local projects and preserves mutation CSRF protections', async () => {
    const body = JSON.stringify({ slug: 'local-project', name: 'Local Project', allowed_origins: ['http://localhost:3000'] });
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Request': '1', Origin: 'http://127.0.0.1:8787' }, body };
    expect((await local('/admin/api/projects', { ...init, headers: { ...init.headers, Origin: 'https://attacker.example' } })).status).toBe(403);
    expect((await local('/admin/api/projects', init)).status).toBe(201);
    const projects = await (await local('/admin/api/projects')).json() as { projects: { slug: string }[] };
    expect(projects.projects[0].slug).toBe('local-project');
  });
  it('cannot authenticate to the production entry with the local development token', async () => {
    const response = await production.fetch(new Request('http://127.0.0.1:8787/admin/', { headers: { 'Cf-Access-Jwt-Assertion': 'loopback-development' } }), e, createExecutionContext());
    expect(response.status).toBe(403);
  });
});
