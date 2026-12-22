import type { RepoSettings as Full, RepoSettingsPatch } from '@ahal/contracts';

type RepoSettings = Pick<Full, 'mode' | 'commentThreshold' | 'enforceTestSelection' | 'llmSummary' | 'budget'>;

/** The writable fields of E16, in contract order. */
const TOP = ['mode', 'commentThreshold', 'enforceTestSelection', 'llmSummary'] as const;
const BUDGET = ['computeMinutesPerMonth', 'llmTokensPerMonth'] as const;

/**
 * E16 patch from the settings the form was built from and the form's values: only fields that
 * changed, `budget` only with its changed keys. `null` when nothing changed.
 */
export function diffPatch(initial: RepoSettings, values: RepoSettings): RepoSettingsPatch | null {
  const patch: Record<string, unknown> = {};
  for (const key of TOP) if (values[key] !== initial[key]) patch[key] = values[key];
  const budget: Record<string, number> = {};
  for (const key of BUDGET) if (values.budget[key] !== initial.budget[key]) budget[key] = values.budget[key];
  if (Object.keys(budget).length > 0) patch.budget = budget;
  return Object.keys(patch).length > 0 ? (patch) : null;
}
