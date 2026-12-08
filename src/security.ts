import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Env } from './types';

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
export async function validateAdmin(token: string, env: Env, keyOverride?: JWTVerifyGetKey) {
  if (!env.ACCESS_AUD || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN) || !env.ADMIN_EMAILS) throw new Error('Access not configured');
  let keys = keyOverride ?? keySets.get(env.ACCESS_TEAM_DOMAIN);
  if (!keys) {
    const remote = createRemoteJWKSet(new URL(`${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`), { timeoutDuration: 5000 });
    keySets.set(env.ACCESS_TEAM_DOMAIN, remote);
    keys = remote;
  }
  const { payload } = await jwtVerify(token, keys, {
    issuer: env.ACCESS_TEAM_DOMAIN, audience: env.ACCESS_AUD, algorithms: ['RS256'],
    requiredClaims: ['exp', 'iat', 'sub', 'email'], maxTokenAge: '24h', clockTolerance: 5
  });
  if (typeof payload.email !== 'string' || !env.ADMIN_EMAILS.split(',').map(s => s.trim().toLowerCase()).includes(payload.email.toLowerCase())) throw new Error('Forbidden');
  return payload;
}
export async function digest(value: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}
function hex(value: ArrayBuffer) { return [...new Uint8Array(value)].map(x => x.toString(16).padStart(2, '0')).join(''); }
export async function ipKey(ip: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ip)));
}

// D1 serializes these atomic updates across all Worker locations. Counters saturate
// at the limit so denied traffic does not keep updating rows.
export async function consumeLimit(db: D1Database, key: string, max: number, seconds: number, now = Math.floor(Date.now() / 1000)) {
  const window = Math.floor(now / seconds);
  const row = await db.prepare(`INSERT INTO rate_limits (key, window, hits, expires_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET hits = CASE WHEN window = excluded.window THEN hits + 1 ELSE 1 END,
      window = excluded.window, expires_at = excluded.expires_at
    WHERE window != excluded.window OR hits < ? RETURNING hits`).bind(key, window, (window + 1) * seconds, max).first();
  return Boolean(row);
}
export async function verifyTurnstile(secret: string, token: string, ip: string, hostname: string, action: string): Promise<'valid' | 'invalid' | 'unavailable'> {
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token, remoteip: ip }), signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return 'unavailable';
    const data = await response.json() as { success?: boolean; hostname?: string; action?: string; 'error-codes'?: string[] };
    if (data['error-codes']?.some(c => ['internal-error', 'invalid-input-secret', 'missing-input-secret'].includes(c))) return 'unavailable';
    return data.success === true && data.hostname === hostname && data.action === action ? 'valid' : 'invalid';
  } catch { return 'unavailable'; }
}
export function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  // Neutralize spreadsheet formulas, including those hidden behind whitespace.
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
