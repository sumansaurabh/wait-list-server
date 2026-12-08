import { describe, expect, it, beforeAll } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { email, metadata, origin, projectInput, signupInput, slug } from '../src/validation';
import { csvCell, digest, ipKey, validateAdmin } from '../src/security';
import { subscriberQuery } from '../src/query';
import { env } from 'cloudflare:workers';
import type { Env } from '../src/types';

describe('validation and normalization', () => {
  it('normalizes email without stripping provider aliases', () => {
    expect(email('  Person+Launch@Example.COM ')).toBe('person+launch@example.com');
    expect(email('first.last@example.com')).toBe('first.last@example.com');
  });
  it.each(['no-at', 'x@y', 'a..b@example.com', '.a@example.com', 'a@-bad.com', 'x@example..com', 'a@b.c@d.e', 'a\n@example.com', 'ü@example.com'])('rejects malformed email %s', value => expect(() => email(value)).toThrow());
  it('requires exact origins and permits HTTP only on loopback', () => {
    expect(origin('https://app.example.com:8443')).toBe('https://app.example.com:8443');
    expect(origin('http://localhost:5173')).toBe('http://localhost:5173');
    for (const value of ['*', 'null', 'https://example.com/', 'https://example.com/path', 'http://example.com', 'https://user@example.com', 'https://EXAMPLE.com']) expect(() => origin(value)).toThrow();
  });
  it('validates slug and restricts object inputs', () => {
    expect(slug('alpha-123')).toBe('alpha-123');
    for (const value of ['-alpha', 'alpha-', 'Alpha', 'a'.repeat(49), '../admin']) expect(() => slug(value)).toThrow();
    expect(() => projectInput({ name: 'p', slug: 'p', allowed_origins: ['*'] })).toThrow();
    expect(() => projectInput({ slug: 'new' }, true)).toThrow();
    expect(() => projectInput({}, true)).toThrow();
    expect(() => signupInput({ email: 'a@example.com', turnstile_token: 'x', admin: true })).toThrow();
    expect(() => signupInput({ email: 'a@example.com' })).toThrow();
  });
  it('bounds metadata by size, structure and depth', () => {
    expect(metadata({ campaign: 'launch', tags: ['one'] })).toEqual({ campaign: 'launch', tags: ['one'] });
    for (const value of [[], null, { x: 'x'.repeat(4097) }, { a: { b: { c: { d: { e: { f: 1 } } } } } }, Object.fromEntries(Array.from({ length: 51 }, (_, i) => [i, i]))]) expect(() => metadata(value)).toThrow();
  });
  it('escapes SQL LIKE wildcards and rejects invalid pagination', () => {
    const q = subscriberQuery(new URLSearchParams({ q: "100%_O'Reilly", limit: '20' }));
    expect(q.values).toEqual(["%100\\%\\_O'Reilly%", "%100\\%\\_O'Reilly%"]);
    for (const params of [{ limit: '501' }, { limit: '-1' }, { limit: '1.2' }, { cursor: 'broken' }, { from: 'yesterday' }]) expect(() => subscriberQuery(new URLSearchParams(params))).toThrow();
  });
});
describe('export and privacy primitives', () => {
  it('quotes CSV and neutralizes formula injection', () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    for (const value of ['=HYPERLINK("evil")', '+1', '-1', '@SUM(A1)', '  =1', '\t=1', '\rhello']) expect(csvCell(value).startsWith('"\'')).toBe(true);
    expect(csvCell(null)).toBe('""');
  });
  it('hashes IPs with a secret and produces stable token digests', async () => {
    const a = await ipKey('192.0.2.1', 'secret-one');
    expect(a).toHaveLength(64); expect(a).toBe(await ipKey('192.0.2.1', 'secret-one'));
    expect(a).not.toBe(await ipKey('192.0.2.1', 'secret-two'));
    expect(await digest('token')).toBe(await digest('token'));
  });
});
describe('Access JWT verification', () => {
  let privateKey: CryptoKey, keys: ReturnType<typeof createLocalJWKSet>;
  const e = env as unknown as Env;
  beforeAll(async () => { const pair = await generateKeyPair('RS256', { extractable: true }); privateKey = pair.privateKey; keys = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), kid: 'unit-key', alg: 'RS256' }] }); });
  const token = (claims = {}, issuer = e.ACCESS_TEAM_DOMAIN, aud = e.ACCESS_AUD, exp: string | number = '5m') => new SignJWT({ email: 'admin@example.com', ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'unit-key' }).setIssuer(issuer).setAudience(aud).setSubject('admin-id').setIssuedAt().setExpirationTime(exp).sign(privateKey);
  it('accepts a correctly signed application token for the admin', async () => expect((await validateAdmin(await token(), e, keys)).email).toBe('admin@example.com'));
  it('rejects wrong issuer, audience, expiration, email and future nbf', async () => {
    for (const jwt of [await token({}, 'https://evil.cloudflareaccess.com'), await token({}, e.ACCESS_TEAM_DOMAIN, 'other'), await token({}, e.ACCESS_TEAM_DOMAIN, e.ACCESS_AUD, 1), await token({ email: 'intruder@example.com' }), await token({ nbf: Math.floor(Date.now() / 1000) + 600 })]) await expect(validateAdmin(jwt, e, keys)).rejects.toThrow();
  });
  it('requires exp and email and refuses unsecured tokens and missing configuration', async () => {
    const missing = await new SignJWT({ email: 'admin@example.com' }).setProtectedHeader({ alg: 'RS256', kid: 'unit-key' }).setIssuer(e.ACCESS_TEAM_DOMAIN).setAudience(e.ACCESS_AUD).setSubject('id').setIssuedAt().sign(privateKey);
    await expect(validateAdmin(missing, e, keys)).rejects.toThrow();
    await expect(validateAdmin('eyJhbGciOiJub25lIn0.eyJlbWFpbCI6ImFkbWluQGV4YW1wbGUuY29tIn0.', e, keys)).rejects.toThrow();
    await expect(validateAdmin(await token(), { ...e, ACCESS_AUD: '' }, keys)).rejects.toThrow();
  });
});
