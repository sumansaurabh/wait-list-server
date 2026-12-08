import { fail, slug, string } from './validation';
import type { SubscriberRow } from './types';

export function encodeCursor(row: SubscriberRow): string {
  return btoa(JSON.stringify([row.created_at, row.id]));
}
export function subscriberQuery(params: URLSearchParams) {
  const where: string[] = [];
  const values: (string | number)[] = [];
  const add = (condition: string, ...v: (string | number)[]) => { where.push(condition); values.push(...v); };
  if (params.has('project')) add('project = ?', slug(params.get('project')));
  if (params.has('q')) {
    const q = string(params.get('q'), 200).replace(/[\\%_]/g, '\\$&');
    add("(email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')", `%${q}%`, `%${q}%`);
  }
  if (params.has('source')) add('source = ?', string(params.get('source'), 200));
  for (const [key, op] of [['from', '>='], ['until', '<=']] as const) {
    const value = params.get(key);
    if (value !== null) {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) fail(`Invalid ${key} date`);
      add(`created_at ${op} ?`, date.toISOString());
    }
  }
  if (params.has('cursor')) {
    try {
      const raw = params.get('cursor')!;
      if (raw.length > 300) fail('Invalid cursor');
      const [time, id] = JSON.parse(atob(raw));
      if (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time) || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) fail('Invalid cursor');
      add('(created_at < ? OR (created_at = ? AND id < ?))', time, time, id);
    } catch { fail('Invalid cursor'); }
  }
  const rawLimit = params.get('limit') ?? '50';
  if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 500) fail('Limit must be 1–500');
  return { clause: where.length ? ` WHERE ${where.join(' AND ')}` : '', values, limit: Number(rawLimit) };
}
