import { HTTPException } from 'hono/http-exception';

export const fail = (message: string): never => { throw new HTTPException(400, { message }); };
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Expected an object');
  return value as Record<string, unknown>;
}
export function fields(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(k => !allowed.includes(k))) fail('Unknown field');
}
export function string(value: unknown, max: number, required = true): string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) return fail('Invalid text field');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return fail('Invalid control character');
  return value.trim();
}
export function slug(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(value)) return fail('Slug must be 1–48 lowercase letters, digits or hyphens');
  return value;
}
export function email(value: unknown): string {
  const result = string(value, 254).toLowerCase();
  const [local, domain, extra] = result.split('@');
  if (extra !== undefined || !local || local.length > 64 || !domain ||
    !/^[a-z0-9!#$%&'*+\-/=?^_`{|}~.]+$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
    domain.length > 253 || !domain.includes('.') || domain.split('.').some(s => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) {
    return fail('Invalid email address');
  }
  return result;
}
export function metadata(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  const result = object(value);
  const visit = (v: unknown, depth: number) => {
    if (depth > 5) fail('Metadata is too deeply nested');
    if (v && typeof v === 'object') {
      if (Object.keys(v).length > 50) fail('Too many metadata entries');
      Object.values(v).forEach(x => visit(x, depth + 1));
    }
  };
  visit(result, 0);
  if (new TextEncoder().encode(JSON.stringify(result)).length > 4096) fail('Metadata exceeds 4096 bytes');
  return result;
}
export function origin(value: unknown): string {
  const text = string(value, 300);
  let url: URL;
  try { url = new URL(text); } catch { return fail('Invalid origin'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.origin !== text || url.username || url.password) {
    return fail('Use an exact HTTPS origin without a path or trailing slash (HTTP allowed only for loopback)');
  }
  return url.origin;
}
export function origins(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) return fail('Provide 1–50 allowed origins');
  return [...new Set(value.map(origin))];
}
export function projectInput(value: unknown, partial = false) {
  const v = object(value);
  fields(v, partial ? ['name', 'description', 'allowed_origins', 'metadata', 'status'] : ['slug', 'name', 'description', 'allowed_origins', 'metadata']);
  if (!partial) slug(v.slug);
  const result: Record<string, unknown> = {};
  if (!partial || v.name !== undefined) result.name = string(v.name, 100);
  if (!partial || v.description !== undefined) result.description = string(v.description, 500, false);
  if (!partial || v.allowed_origins !== undefined) result.allowed_origins = JSON.stringify(origins(v.allowed_origins));
  if (!partial || v.metadata !== undefined) result.metadata = JSON.stringify(metadata(v.metadata));
  if (v.status !== undefined) {
    if (!['active', 'archived'].includes(v.status as string)) fail('Invalid status');
    result.status = v.status;
  }
  if (partial && !Object.keys(result).length) fail('No changes provided');
  return result;
}
export function signupInput(value: unknown) {
  const v = object(value);
  fields(v, ['email', 'name', 'metadata', 'source', 'turnstile_token']);
  return {
    email: email(v.email), name: string(v.name, 120, false) || null,
    metadata: JSON.stringify(metadata(v.metadata)), source: string(v.source, 200, false) || null,
    token: string(v.turnstile_token, 2048)
  };
}
