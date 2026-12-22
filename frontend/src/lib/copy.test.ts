import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  COPY,
  REPO_MODE_LABEL,
  RISK_TERM_LABEL,
  TIER_LABEL,
  TIER_TOOLTIP,
  UNRESOLVED_REASON_LABEL,
} from './labels';

// F6 copy review: labels and standard copy must match docs/frontend-spec.md §11 word for word.
const spec = readFileSync(join(__dirname, '../../../docs/frontend-spec.md'), 'utf8');
const s11 = spec.slice(spec.indexOf('## 11. Formatting and copy'), spec.indexOf('## 12.'));

/** `| \`a\` / \`b\` | A / B |` rows of the §11 label table → { a: 'A', b: 'B' }. */
function specLabels(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of s11.split('\n')) {
    const m = /^\| (`[^|]+`) \| ([^|]+) \|$/.exec(line.trim());
    if (!m) continue;
    const keys = [...m[1]!.matchAll(/`([^`]+)`/g)].map((k) => k[1]!);
    const labels = m[2]!.trim().split(' / ');
    keys.forEach((k, i) => (out[k] = labels.length === keys.length ? labels[i]! : labels[0]!));
  }
  return out;
}

const quoted = (name: string) => {
  const m = new RegExp(`\\*\\*${name}:\\*\\* "([^"]+)"`).exec(s11);
  if (!m) throw new Error(`§11 has no ${name}`);
  return m[1];
};

describe('copy matches spec §11', () => {
  const labels = specLabels();

  it('risk term, unresolved reason and mode labels', () => {
    const ours: Record<string, string> = {
      ...RISK_TERM_LABEL,
      ...UNRESOLVED_REASON_LABEL,
      low_history: TIER_LABEL.low_history,
      required_high: REPO_MODE_LABEL.required_high,
    };
    expect(Object.keys(labels).length).toBeGreaterThan(10);
    for (const [key, label] of Object.entries(labels)) expect(ours[key], key).toBe(label);
  });

  it('standard copy strings', () => {
    expect(COPY.uncalibratedTooltip).toBe(quoted('Uncalibrated tooltip'));
    expect(COPY.unresolvedExplanation).toBe(quoted('UNRESOLVED explanation'));
    expect(COPY.sourceTooltip).toBe(quoted('STATIC / HISTORY / BOTH tooltip'));
  });

  it('tier tooltips', () => {
    const line = /\*\*Tier tooltips:\*\* (.+)/.exec(s11)![1]!;
    expect(line).toContain(`Full history: "${TIER_TOOLTIP.full}"`);
    expect(line).toContain(`Standard: "${TIER_TOOLTIP.standard}"`);
    expect(line).toContain(`Low history: "${TIER_TOOLTIP.low_history}"`);
  });
});
