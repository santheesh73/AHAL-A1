import { describe, expect, it } from 'vitest';

import {
  calibrationRow,
  fnv32,
  jsonLine,
  labelsFor,
  sampleCalibrationPrs,
  splitSizes,
  splitWindows,
} from '../index.js';
import { commit, link, mined } from './helpers.js';

// 200 code commits a day apart; PR 20 is later fixed (SZZ at 30) and PR 25 reverted within 14 days (at 27).
const line = Array.from({ length: 200 }, (_, i) => commit(i, [`src/f${i % 7}.ts`]));
const data = mined(line, [link(line[30]!, line[20]!), link(line[27]!, line[25]!, 'revert')]);
const windows = splitWindows(data, { fitShare: 0.7, maturityDays: 10 });

describe('calibration dataset (B10)', () => {
  it('splits a total into fit and evaluation sizes, each at least 1', () => {
    expect(splitSizes(300, 0.7)).toEqual({ fit: 210, evaluation: 90 });
    expect(splitSizes(2, 0.7)).toEqual({ fit: 1, evaluation: 1 });
    expect(splitSizes(3, 0.99)).toEqual({ fit: 2, evaluation: 1 });
    expect(() => splitSizes(1, 0.7)).toThrow(RangeError);
  });

  it('samples both windows uniformly in FNV order, labelled or not, fit rows first', () => {
    const s = sampleCalibrationPrs(data, windows, { fit: 50, evaluation: 20 });
    expect(s.eligible).toEqual({ fit: windows.fit.length, evaluation: windows.evaluation.length });
    expect(s.prs.slice(0, 50).every((p) => p.split === 'fit')).toBe(true);
    expect(s.prs.slice(50).every((p) => p.split === 'evaluation')).toBe(true);
    const fit = s.prs.slice(0, 50).map((p) => p.sha);
    const expected = [...windows.fit]
      .sort((a, b) => fnv32(a.sha) - fnv32(b.sha) || (a.sha < b.sha ? -1 : 1))
      .slice(0, 50)
      .map((p) => p.sha);
    expect(fit).toEqual(expected);
    // Unlike samplePrs, unlabelled PRs are kept.
    expect(s.prs.some((p) => p.labels.fixes.length === 0)).toBe(true);
    // Deterministic.
    expect(sampleCalibrationPrs(data, windows, { fit: 50, evaluation: 20 })).toEqual(s);
  });

  it('labels a row 1 when the change later needed a fix, with its sources, and sorts term keys', () => {
    const risk = {
      score: 40,
      weightsVersion: 'v0-handset',
      terms: [
        { name: 'size', normalized: 0.2 },
        { name: 'fan_in', normalized: 0.5 },
      ],
    };
    const fixed = calibrationRow({
      repo: 'trpc',
      pr: { sha: line[20]!.sha, split: 'fit', labels: labelsFor(data, line[20]!) },
      risk,
    });
    expect(fixed).toMatchObject({ label: 1, labelSources: { szz: 1, revert: 0, hotfix: 0 } });
    expect(Object.keys(fixed.terms)).toEqual(['fan_in', 'size']);
    const reverted = calibrationRow({
      repo: 'trpc',
      pr: { sha: line[25]!.sha, split: 'fit', labels: labelsFor(data, line[25]!) },
      risk,
    });
    expect(reverted.labelSources).toEqual({ szz: 0, revert: 1, hotfix: 0 });
    const clean = calibrationRow({
      repo: 'trpc',
      pr: { sha: line[40]!.sha, split: 'evaluation', labels: labelsFor(data, line[40]!) },
      risk,
    });
    expect(clean.label).toBe(0);
    // One canonical line per row.
    expect(jsonLine(clean)).not.toContain('\n');
    expect(jsonLine(clean).startsWith('{"label":0,')).toBe(true);
  });
});
