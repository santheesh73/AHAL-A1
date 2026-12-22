import { zodResolver } from '@hookform/resolvers/zod';
import type { Resolver } from 'react-hook-form';

import { RepoSettingsPatchSchema, type RepoSettings, type RepoSettingsPatch } from '@ahal/contracts';

import { diffPatch } from './diffPatch';

import type { RepoSettingsData } from '@/lib/types';

const resolvePatch = zodResolver(RepoSettingsPatchSchema);

/**
 * Validates what Save would send: the fields changed from the form's settings (`context`), with the
 * contract's E16 rules. The rest of the E15 body is not checked, because a field or enum value newer
 * than this build is non-breaking (Contract.md §1) and must not block saving something else.
 */
export const settingsResolver: Resolver<RepoSettings, RepoSettingsData> = async (
  values,
  base,
  options,
) => {
  const patch = base ? diffPatch(base, values) : null;
  if (!patch) return { values, errors: {} };
  const checked: RepoSettingsPatch = { ...patch };
  // "LLM summary needs tokens" is a rule on the result, so give it both fields when either changed.
  if (patch.llmSummary !== undefined || patch.budget?.llmTokensPerMonth !== undefined) {
    checked.llmSummary = values.llmSummary;
    checked.budget = { ...patch.budget, llmTokensPerMonth: values.budget.llmTokensPerMonth };
  }
  const { errors } = await resolvePatch(checked, undefined, options as never);
  return Object.keys(errors).length > 0
    ? { values: {}, errors: errors as never }
    : { values, errors: {} };
};
