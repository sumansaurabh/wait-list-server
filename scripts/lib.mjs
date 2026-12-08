import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile, open, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const statePath = resolve(root, '.deploy/resources.json');
export async function readJSON(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT' && fallback !== undefined) return fallback; throw e; }
}
export async function saveJSON(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.tmp';
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, path);
}
export async function lockDeployment() {
  const path = resolve(root, '.deploy/deploy.lock');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try { const handle = await open(path, 'wx', 0o600); await handle.writeFile(String(process.pid)); await handle.close(); }
  catch (e) { if (e.code === 'EEXIST') throw new Error('Another deployment holds .deploy/deploy.lock. If its process is no longer running, remove that lock and rerun.'); throw e; }
  return () => unlink(path);
}
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' }, ...options });
  if (result.error || result.status !== 0) throw new Error(`${command} ${args[0] || ''} failed (${result.status ?? 'spawn error'})`);
  return result;
}
export function wrangler(args, options) { return run(process.execPath, [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), ...args], options); }
export function credentials(env = process.env) {
  const missing = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'].filter(k => !env[k]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}. Export them in the process that launches Codex, or use a local gitignored .env with node --env-file=.env scripts/deploy.mjs. Do not paste API tokens into chat.`);
  if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID)) throw new Error('CLOUDFLARE_ACCOUNT_ID must be a 32-character account ID.');
  return { token: env.CLOUDFLARE_API_TOKEN, account: env.CLOUDFLARE_ACCOUNT_ID };
}
export class Cloudflare {
  constructor({ token, account }, fetcher = fetch) { this.token = token; this.account = account; this.fetcher = fetcher; }
  async request(path, { method = 'GET', body, permission = 'the documented account permission', optional = false } = {}) {
    const response = await this.fetcher('https://api.cloudflare.com/client/v4' + path, {
      method, headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000)
    });
    if (optional && response.status === 404) return null;
    let data; try { data = await response.json(); } catch { throw new Error(`Cloudflare ${method} ${path} returned a non-JSON response (${response.status}).`); }
    if (!response.ok || data.success === false) {
      // API messages can echo input, so log codes and the needed permission only.
      const e = new Error(`Cloudflare ${method} ${path} failed (HTTP ${response.status}; codes ${(data.errors || []).map(e => e.code).join(',') || 'unknown'}). Required: ${permission}.`);
      e.status = response.status; throw e;
    }
    return data;
  }
  async api(path, options) { return (await this.request(path, options))?.result ?? null; }
  async list(path, permission) {
    // Billing rejects per_page=100 even though other APIs accept it.
    const perPage = 20;
    const results = []; let page = 1;
    while (true) {
      const data = await this.request(path + (path.includes('?') ? '&' : '?') + `page=${page}&per_page=${perPage}`, { permission });
      if (!Array.isArray(data.result)) throw new Error(`Unexpected list response from ${path}`);
      results.push(...data.result);
      const pages = data.result_info?.total_pages;
      if (pages ? page >= pages : data.result.length < perPage) return results;
      if (++page > 1000) throw new Error('Cloudflare pagination exceeded safety limit');
    }
  }
}
export function assertFreeSubscriptions(subscriptions) {
  for (const sub of subscriptions) {
    const plan = sub.rate_plan || {};
    const label = `${plan.id || ''} ${plan.public_name || ''}`.toLowerCase();
    if (/workers|teams|zero.?trust|access/.test(label) && (!/free/.test(label) || Number(sub.price || plan.price || 0) > 0)) {
      throw new Error('An existing Workers or Zero Trust subscription is not identifiable as Free. Deployment stopped to avoid usage charges. No subscription was changed.');
    }
  }
}
export function hostnames(value) {
  const list = [...new Set((value || '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean))];
  if (list.some(h => h.length > 253 || !h.includes('.') || h.split('.').some(p => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)))) throw new Error('TURNSTILE_HOSTNAMES must contain comma-separated DNS hostnames, without protocols, paths, wildcards, or ports.');
  return list;
}
