import { describe, expect, it } from 'vitest';

import {
  formatCount,
  formatDurationMs,
  formatMinutes,
  formatRate,
  formatRelative,
  formatScore,
  shortSha,
} from './format';

describe('format (spec §11)', () => {
  it('scores are integers', () => {
    expect(formatScore(72)).toBe('72');
    expect(formatScore(71.6)).toBe('72');
    expect(formatScore(null)).toBe('—');
  });

  it('rates: 0 decimals, 1 decimal below 10% unless whole', () => {
    expect(formatRate(0.18, 'en-US')).toBe('18%');
    expect(formatRate(0.09, 'en-US')).toBe('9%');
    expect(formatRate(0.094, 'en-US')).toBe('9.4%');
    expect(formatRate(0.1849, 'en-US')).toBe('18%');
    expect(formatRate(0, 'en-US')).toBe('0%');
    expect(formatRate(1, 'en-US')).toBe('100%');
    expect(formatRate(null)).toBe('—');
  });

  it('minutes switch to hours at 120', () => {
    expect(formatMinutes(119, 'en-US')).toBe('119 min');
    expect(formatMinutes(1840, 'en-US')).toBe('30.7 h');
    expect(formatMinutes(null)).toBe('—');
  });

  it('counts, durations and SHAs', () => {
    expect(formatCount(1204, 'en-US')).toBe('1,204');
    expect(formatDurationMs(36100, 'en-US')).toBe('36.1 s');
    expect(shortSha('9f2c4e1aa0b3')).toBe('9f2c4e1');
    expect(shortSha(null)).toBe('—');
  });

  it('relative times against an injected now', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    expect(formatRelative('2026-12-01T11:55:00Z', now)).toBe('5 min ago');
    expect(formatRelative('2026-12-01T11:59:50Z', now)).toBe('just now');
    expect(formatRelative('2026-11-29T12:00:00Z', now)).toBe('2 days ago');
    expect(formatRelative(null, now)).toBe('—');
  });
});
