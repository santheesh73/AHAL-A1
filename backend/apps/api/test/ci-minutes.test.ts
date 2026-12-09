import { describe, expect, it } from 'vitest';

import type { PredictionStat } from '@ahal/db';

import { ciMinutesSaved } from '../src/routes/v1/repos.js';

const stat = (estMinutesSaved: number | null): PredictionStat => ({
  createdAt: new Date('2026-12-01T00:00:00Z'),
  band: 'low',
  calibrated: false,
  shownItems: 0,
  dismissedItems: 0,
  unresolved: 0,
  resolvedEdges: 0,
  estMinutesSaved,
});

describe('E07 ciMinutesSaved (B8)', () => {
  it('is null until CI data is ingested', () => {
    expect(ciMinutesSaved([stat(3)], { ingested: false, runAllMinutes: 0 })).toBeNull();
  });

  it('sums estimates and compares them with running every test for each estimated prediction', () => {
    expect(
      ciMinutesSaved([stat(3), stat(1.5), stat(null)], { ingested: true, runAllMinutes: 10 }),
    ).toEqual({ total: 4.5, percentVsRunAll: 0.225, enforced: false });
    expect(ciMinutesSaved([stat(null)], { ingested: true, runAllMinutes: 10 })).toEqual({
      total: 0,
      percentVsRunAll: 0,
      enforced: false,
    });
    // Stale full-suite minutes cannot push the share over 1.
    expect(ciMinutesSaved([stat(30)], { ingested: true, runAllMinutes: 10 })?.percentVsRunAll).toBe(
      1,
    );
  });
});
