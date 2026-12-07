// Small helpers shared by the dashboard handlers: opaque cursors, week buckets, rates and validation errors.
import { createHash } from 'node:crypto';

import { HttpProblem } from '../../problem.js';

/** An opaque cursor: base64url of a small JSON object (Contract.md §1 "Pagination"). */
export const encodeCursor = (value: Record<string, unknown>): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/** Decodes a cursor this API issued; anything else is 422 validation_failed. */
export function decodeCursor(cursor: string): Record<string, unknown> {
  try {
    // Node's base64 decoder accepts both the standard and the URL-safe alphabet.
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64').toString('utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // falls through
  }
  throw invalidField('cursor', 'Invalid cursor');
}

export const invalidField = (path: string, message: string) =>
  new HttpProblem('validation_failed', `${path}: ${message}`, { errors: [{ path, message }] });

/** Rates are fractions rounded to 4 decimals. */
export const rate = (num: number, den: number): number =>
  den === 0 ? 0 : Math.round((num / den) * 10_000) / 10_000;

const DAY_MS = 24 * 3600_000;

/** The Monday (UTC) of the week containing `d`, as YYYY-MM-DD. */
export function weekStart(d: Date): string {
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const monday = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - day * DAY_MS,
  );
  return monday.toISOString().slice(0, 10);
}

/** Every week start from the week of `from` to the week of `to`, ascending. */
export function weeksBetween(from: Date, to: Date): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${weekStart(from)}T00:00:00Z`); t <= to.getTime(); t += 7 * DAY_MS)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** The current time to the second, as the contract's timestamps. */
export const isoSeconds = (d: Date): string => `${d.toISOString().slice(0, 19)}Z`;

/** First day of the month (UTC) of `d`. */
export const monthStart = (d: Date): Date =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

/** A strong ETag over a JSON-serialisable value. */
export const etagOf = (value: unknown): string =>
  `"${createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('base64url')
    .slice(0, 27)}"`;

/** Whether an `If-None-Match` / `If-Match` header value matches `etag` (`*`, lists and weak tags included). */
export function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const values = (Array.isArray(header) ? header.join(',') : header)
    .split(',')
    .map((v) => v.trim());
  const strip = (v: string) => v.replace(/^W\//, '');
  return values.some((v) => v === '*' || strip(v) === strip(etag));
}

/** Code-point string order (locale-independent). */
export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
