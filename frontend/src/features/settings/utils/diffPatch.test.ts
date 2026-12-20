import { describe, expect, it } from 'vitest';

import settings from '../../../../../shared/contracts/mocks/E15/default.json';
import { diffPatch } from './diffPatch';

import type { RepoSettingsData } from '@/lib/types';

const base = settings.body as RepoSettingsData;

describe('diffPatch', () => {
  it('is null when nothing changed', () => {
    expect(diffPatch(base, structuredClone(base))).toBeNull();
  });

  it('holds only the changed top-level fields', () => {
    expect(diffPatch(base, { ...base, mode: 'required_high', commentThreshold: 40 })).toEqual({
      mode: 'required_high',
      commentThreshold: 40,
    });
  });

  it('sends budget with only its changed keys', () => {
    const values = { ...base, llmSummary: true, budget: { ...base.budget, llmTokensPerMonth: 200_000 } };
    expect(diffPatch(base, values)).toEqual({ llmSummary: true, budget: { llmTokensPerMonth: 200_000 } });
  });

  it('ignores read-only fields', () => {
    const values = { ...base, enforceTestSelectionEligible: !base.enforceTestSelectionEligible, repoId: 'repo_other' };
    expect(diffPatch(base, values)).toBeNull();
  });
});
