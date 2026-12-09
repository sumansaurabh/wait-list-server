import { lstat, readFile, writeFile, rename, chmod, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { hostnames, root } from './lib.mjs';
import { notificationConfig } from './notification-config.mjs';

export const configKeys = [
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'ADMIN_EMAILS', 'TURNSTILE_HOSTNAMES',
  'WORKER_NAME', 'ACCESS_TEAM_NAME', 'ACCESS_MANUAL', 'ACCESS_TEAM_DOMAIN', 'ACCESS_AUD',
  'ACCESS_APPLICATION_ID', 'CUSTOM_DOMAIN', 'CUSTOM_DOMAIN_ZONE_ID', 'NOTIFY_EMAIL_TO', 'NOTIFY_EMAIL_FROM'
];
export const requiredKeys = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'ADMIN_EMAILS', 'TURNSTILE_HOSTNAMES'];

export async function readConfiguration({ directory = root, env = process.env } = {}) {
  const path = resolve(directory, '.env');
  let text = '';
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new Error('Refusing a symlink at .env. Use a regular private file.');
    text = await readFile(path, 'utf8');
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const file = parseEnv(text);
  const config = {};
  for (const key of configKeys) {
    // Match Node --env-file: an exported value, including an empty one, takes precedence.
    const value = env[key] !== undefined ? env[key] : file[key];
    if (value !== undefined) config[key] = value;
  }
  return config;
}

export async function loadConfiguration(options = {}) {
  const env = options.env || process.env;
  const config = await readConfiguration({ ...options, env });
  for (const [key, value] of Object.entries(config)) if (env[key] === undefined) env[key] = value;
  return config;
}

export function validateConfiguration(config) {
  const missing = requiredKeys.filter(key => !config[key]?.trim());
  const invalid = [];
  const reject = (key, message) => invalid.push({ key, message });
  for (const [key, value] of Object.entries(config)) {
    if (!configKeys.includes(key)) continue;
    if (typeof value !== 'string' || /[\r\n\u0000]/.test(value)) reject(key, 'Use a single-line value.');
  }
  if (invalid.length) return { missing, invalid };
  if (config.CLOUDFLARE_ACCOUNT_ID && !/^[a-f0-9]{32}$/i.test(config.CLOUDFLARE_ACCOUNT_ID)) reject('CLOUDFLARE_ACCOUNT_ID', 'Use the 32-character Cloudflare account ID.');
  if (config.CLOUDFLARE_API_TOKEN && (/\s/.test(config.CLOUDFLARE_API_TOKEN) || config.CLOUDFLARE_API_TOKEN.length < 20)) reject('CLOUDFLARE_API_TOKEN', 'Use a Cloudflare API token, without whitespace.');
  if (config.ADMIN_EMAILS) {
    const emails = config.ADMIN_EMAILS.split(',').map(s => s.trim());
    if (emails.length > 10 || emails.some(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) reject('ADMIN_EMAILS', 'Use 1–10 exact emails, comma-separated.');
  }
  if (config.TURNSTILE_HOSTNAMES) {
    try {
      const domains = hostnames(config.TURNSTILE_HOSTNAMES);
      if (!domains.length || domains.length > 10) reject('TURNSTILE_HOSTNAMES', 'Use 1–10 frontend DNS names for the shared free widget.');
    } catch { reject('TURNSTILE_HOSTNAMES', 'Use DNS names only, without protocols, paths, ports, or wildcards.'); }
  }
  if (config.WORKER_NAME && !/^[a-z][a-z0-9-]{0,49}$/.test(config.WORKER_NAME)) reject('WORKER_NAME', 'Use 1–50 lowercase letters, digits, or hyphens, starting with a letter.');
  if (config.ACCESS_TEAM_NAME && !/^[a-z0-9-]{3,50}$/.test(config.ACCESS_TEAM_NAME)) reject('ACCESS_TEAM_NAME', 'Use a 3–50 character team slug.');
  if (config.ACCESS_MANUAL && !['0', '1'].includes(config.ACCESS_MANUAL)) reject('ACCESS_MANUAL', 'Use 1 for manual Access, otherwise omit this value.');
  if (config.ACCESS_MANUAL === '1') {
    if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(config.ACCESS_TEAM_DOMAIN || '')) reject('ACCESS_TEAM_DOMAIN', 'Manual Access requires the HTTPS team domain.');
    if (!config.ACCESS_AUD?.trim()) reject('ACCESS_AUD', 'Manual Access requires the application AUD tag.');
  }
  if (config.CUSTOM_DOMAIN) {
    try { if (hostnames(config.CUSTOM_DOMAIN).length !== 1 || config.CUSTOM_DOMAIN !== hostnames(config.CUSTOM_DOMAIN)[0]) throw new Error(); }
    catch { reject('CUSTOM_DOMAIN', 'Use one lowercase DNS hostname.'); }
    if (!/^[a-f0-9]{32}$/i.test(config.CUSTOM_DOMAIN_ZONE_ID || '')) reject('CUSTOM_DOMAIN_ZONE_ID', 'A custom domain requires its 32-character zone ID.');
  }
  try { notificationConfig(config, 'https://waitroom.example.com'); }
  catch (e) { reject('NOTIFY_EMAIL_TO/NOTIFY_EMAIL_FROM', e.message); }
  return { missing, invalid };
}

export async function saveConfiguration(config, { directory = root } = {}) {
  const path = resolve(directory, '.env');
  if (existsSync(resolve(directory, '.git'))) {
    const ignored = spawnSync('git', ['check-ignore', '--quiet', '--', '.env'], { cwd: directory });
    if (ignored.status !== 0) throw new Error('Refusing to save credentials: .env must be untracked and gitignored.');
  }
  let previous = '';
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new Error('Refusing a symlink at .env. Use a regular private file.');
    previous = await readFile(path, 'utf8');
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const old = parseEnv(previous);
  const supplied = configKeys.filter(key => config[key] !== undefined);
  const changed = supplied.filter(key => config[key] !== old[key]);
  const replacements = new Map(supplied.map(key => {
    const value = config[key];
    if (typeof value !== 'string' || /[\r\n\u0000]/.test(value)) throw new Error(`Cannot store a multiline value for ${key}.`);
    // Do not interpolate into a shell. Round-trip quoting through Node's dotenv parser.
    for (const quote of ['"', "'", '`']) {
      const line = `${key}=${quote}${value}${quote}`;
      if (parseEnv(line)[key] === value) return [key, line];
    }
    throw new Error(`Unsupported quoting in ${key}.`);
  }));
  const next = replaceAssignments(previous, replacements, config);
  if (next !== previous || !existsSync(path)) {
    const temporary = resolve(directory, `.env.tmp-${randomUUID()}`);
    try {
      await writeFile(temporary, next, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
    } finally { await unlink(temporary).catch(() => {}); }
  }
  await chmod(path, 0o600);
  return changed;
}

function replaceAssignments(text, replacements, config) {
  const assignments = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*/gm;
  const seen = new Set();
  let result = '', offset = 0, match;
  while ((match = assignments.exec(text))) {
    const start = match.index, valueStart = assignments.lastIndex;
    let valueEnd = valueStart;
    if (['"', "'", '`'].includes(text[valueStart])) {
      valueEnd = text.indexOf(text[valueStart], valueStart + 1);
      if (valueEnd === -1) throw new Error('Unclosed quoted value in .env. Fix its quoting before setup.');
    }
    const newline = text.indexOf('\n', valueEnd);
    const end = newline === -1 ? text.length : newline + 1;
    const statement = text.slice(start, end);
    result += text.slice(offset, start);
    const key = match[1];
    if (!replacements.has(key)) result += statement;
    else if (!seen.has(key)) {
      result += parseEnv(statement)[key] === config[key] ? statement : replacements.get(key) + (statement.endsWith('\n') ? '\n' : '');
      seen.add(key);
    }
    // Duplicate managed assignments are removed, including old rotated tokens.
    offset = end;
    assignments.lastIndex = end;
  }
  result += text.slice(offset);
  const added = [...replacements].filter(([key]) => !seen.has(key)).map(([, line]) => line);
  if (added.length) result = result.replace(/\s*$/, '') + (result.trim() ? '\n' : '# Private Waitroom deployment configuration\n') + added.join('\n') + '\n';
  return result;
}
