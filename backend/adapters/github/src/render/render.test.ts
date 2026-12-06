import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PredictionReportSchema, type PredictionReport } from '@ahal/contracts';

import {
  COMMENT_MARKER,
  MAX_COMMENT_CHARS,
  renderAcknowledged,
  renderCheck,
  renderComment,
  renderFailedCheck,
  renderNowLow,
  renderSupersededCheck,
} from './index.js';

const MOCKS = join(import.meta.dirname, '../../../../../shared/contracts/mocks/E10');
const reports = readdirSync(MOCKS)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => {
    const body = (JSON.parse(readFileSync(join(MOCKS, f), 'utf8')) as { body: unknown }).body;
    return [f.replace(/\.json$/, ''), PredictionReportSchema.parse(body)] as const;
  });
const ctx = { dashboardUrl: 'https://app.ahal.dev/predictions/pred_01JDA1P9Q8' };
const snap = (name: string) => join(import.meta.dirname, '__snapshots__', name);

describe('PR comment and check renderers', () => {
  it('covers every Contract E10 state', () => {
    expect(reports.map(([n]) => n)).toEqual([
      'high',
      'low-history',
      'low',
      'medium',
      'over-budget',
      'partial',
      'with-summary',
      'zero-unresolved',
    ]);
  });

  for (const [name, report] of reports) {
    it(`renders the ${name} report`, async () => {
      const comment = renderComment(report, ctx);
      expect(comment.startsWith(`${COMMENT_MARKER}\n`)).toBe(true);
      await expect(comment).toMatchFileSnapshot(snap(`comment.${name}.md`));
      const check = renderCheck(report, { mode: 'advisory', ...ctx });
      expect(check.conclusion).toBe('neutral');
      await expect(
        `# ${check.title} (${check.conclusion})\n\n${check.summary}\n`,
      ).toMatchFileSnapshot(snap(`check.${name}.md`));
      // Same report in → same text out.
      expect(renderComment(structuredClone(report), ctx)).toBe(comment);
    });
  }

  const high = reports.find(([n]) => n === 'high')![1];

  it('asks for an acknowledgement on High risk in required_high mode only', async () => {
    const gated = renderCheck(high, { mode: 'required_high' });
    expect(gated.conclusion).toBe('action_required');
    expect(gated.actions).toEqual([
      {
        label: 'Acknowledge',
        description: 'I reviewed the High-risk report',
        identifier: 'acknowledge',
      },
    ]);
    expect(gated.actions[0]!.label.length).toBeLessThanOrEqual(20);
    expect(gated.actions[0]!.description.length).toBeLessThanOrEqual(40);
    await expect(`# ${gated.title} (${gated.conclusion})\n`).toMatchFileSnapshot(
      snap('check.action-required.md'),
    );
    const medium = reports.find(([n]) => n === 'medium')![1];
    expect(renderCheck(medium, { mode: 'required_high' }).conclusion).toBe('neutral');
    const ack = renderAcknowledged(gated.summary, 'octocat');
    expect(ack.conclusion).toBe('neutral');
    expect(ack.summary).toContain('Acknowledged by `octocat`');
  });

  it('renders the failed and now-low states', async () => {
    const failed = renderFailedCheck('git fetch timed out | retry');
    expect(failed.conclusion).toBe('neutral');
    await expect(
      `# ${failed.title} (${failed.conclusion})\n\n${failed.summary}\n`,
    ).toMatchFileSnapshot(snap('check.failed.md'));
    const low = reports.find(([n]) => n === 'low')![1];
    await expect(renderNowLow(low)).toMatchFileSnapshot(snap('comment.now-low.md'));
    const superseded = renderSupersededCheck();
    expect(superseded.conclusion).toBe('skipped');
    await expect(
      `# ${superseded.title} (${superseded.conclusion})\n\n${superseded.summary}\n`,
    ).toMatchFileSnapshot(snap('check.superseded.md'));
  });

  it('escapes Markdown in paths, symbols and messages', () => {
    const r: PredictionReport = structuredClone(high);
    r.items[0]!.ref = { ...r.items[0]!.ref, symbol: 'a|b.ts#x`y', file: 'a|b.ts' };
    r.warnings = [{ code: 'high_unresolved', message: 'many | [x](y)' }];
    const out = renderComment(r);
    expect(out).toContain("`x'y`");
    expect(out).toContain('[a\\|b.ts:');
    expect(out).toContain('many \\| \\[x\\](y)');
  });

  it('percent-encodes link targets so a path cannot end the link or add Markdown', () => {
    const r: PredictionReport = structuredClone(high);
    r.items[0]!.ref = {
      ...r.items[0]!.ref,
      url: 'https://github.com/o/r/blob/abc/a (1)/[x].ts#L3',
    };
    const out = renderComment(r);
    expect(out).toContain('](https://github.com/o/r/blob/abc/a%20%281%29/%5Bx%5D.ts#L3)');
  });

  it("keeps a huge comment under GitHub's limit with the marker and footer", () => {
    const r: PredictionReport = structuredClone(high);
    r.warnings = Array.from({ length: 2_000 }, (_, i) => ({
      code: 'high_unresolved' as const,
      message: `warning ${i} ${'x'.repeat(40)}`,
    }));
    const out = renderComment(r, ctx);
    expect(out.length).toBeLessThanOrEqual(MAX_COMMENT_CHARS);
    expect(out.startsWith(COMMENT_MARKER)).toBe(true);
    expect(out).toContain('The report was shortened');
    expect(out).toContain('[full report](');
  });
});
