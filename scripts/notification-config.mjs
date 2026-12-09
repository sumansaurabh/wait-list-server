import { hostnames } from './lib.mjs';

export function notificationConfig(env, apiBase) {
  const to = env.NOTIFY_EMAIL_TO || '', from = env.NOTIFY_EMAIL_FROM || '';
  if (!to && !from) return null;
  if (!to || !from) throw new Error('Set NOTIFY_EMAIL_TO and NOTIFY_EMAIL_FROM together.');
  for (const [key, value] of [['NOTIFY_EMAIL_TO', to], ['NOTIFY_EMAIL_FROM', from]]) {
    const parts = value.split('@');
    if (parts.length !== 2 || !/^[a-z0-9.!#$%&'*+\-/=?^_`{|}~]{1,64}$/i.test(parts[0]) || parts[0].startsWith('.') || parts[0].endsWith('.') || parts[0].includes('..') || value.length > 254) throw new Error(`Invalid ${key}; use one plain email address.`);
    try { if (hostnames(parts[1]).length !== 1) throw new Error(); } catch { throw new Error(`Invalid ${key} domain.`); }
  }
  return { send_email: [{ name: 'SIGNUP_EMAIL', destination_address: to.toLowerCase() }], vars: { NOTIFY_EMAIL_TO: to.toLowerCase(), NOTIFY_EMAIL_FROM: from.toLowerCase(), NOTIFY_ADMIN_URL: new URL('/admin/', apiBase).href } };
}
