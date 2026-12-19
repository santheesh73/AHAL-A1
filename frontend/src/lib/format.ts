import { format as formatDate, formatDistanceStrict } from 'date-fns';

/** Formatting rules from docs/frontend-spec.md §11. Pure: `now` and `locale` are injectable for tests. */

const DASH = '—';

/** Risk score: integer. */
export function formatScore(score: number | null | undefined): string {
  return score === null || score === undefined ? DASH : String(Math.round(score));
}

/** Count with locale separators. */
export function formatCount(n: number | null | undefined, locale?: string): string {
  return n === null || n === undefined ? DASH : new Intl.NumberFormat(locale).format(n);
}

/**
 * Rate in [0, 1] as a percent: 0 decimals; 1 decimal below 10% unless whole.
 * 0.18 → "18%", 0.09 → "9%", 0.094 → "9.4%".
 */
export function formatRate(rate: number | null | undefined, locale?: string): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return DASH;
  const pct = rate * 100;
  const rounded1 = Math.round(pct * 10) / 10;
  const decimals = Math.abs(rounded1) < 10 && !Number.isInteger(rounded1) ? 1 : 0;
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(decimals ? rounded1 : Math.round(pct))}%`;
}

/** Minutes: integer with separators; hours with 1 decimal when ≥ 120. 1840 → "30.7 h". */
export function formatMinutes(minutes: number | null | undefined, locale?: string): string {
  if (minutes === null || minutes === undefined) return DASH;
  if (minutes >= 120) {
    return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(minutes / 60)} h`;
  }
  return `${new Intl.NumberFormat(locale).format(Math.round(minutes))} min`;
}

/** `durationMs` → seconds with 1 decimal. 36100 → "36.1 s". */
export function formatDurationMs(ms: number | null | undefined, locale?: string): string {
  if (ms === null || ms === undefined) return DASH;
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / 1000)} s`;
}

/** Commit SHA: first 7 characters. */
export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : DASH;
}

/** "5 min ago". `now` is injectable for deterministic tests. */
export function formatRelative(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return DASH;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return DASH;
  if (Math.abs(now.getTime() - date.getTime()) < 45_000) return 'just now';
  return formatDistanceStrict(date, now, { addSuffix: true, roundingMethod: 'floor' }).replace(
    / minutes?\b/,
    ' min',
  );
}

/** Absolute time for tooltips, in the user's locale and time zone. */
export function formatAbsolute(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? DASH : formatDate(date, 'PPpp');
}
