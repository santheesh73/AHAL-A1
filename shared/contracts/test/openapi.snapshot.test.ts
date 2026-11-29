import { describe, expect, it } from 'vitest';

import { renderOutputs } from '../scripts/lib/outputs.js';
import { buildOpenApiDocument } from '../src/index.js';

describe('openapi.yaml', () => {
  it('matches the committed snapshot (run pnpm contracts:build to update)', async () => {
    const outputs = await renderOutputs();
    await expect(outputs['openapi.yaml']).toMatchFileSnapshot('../openapi.yaml');
    await expect(outputs['generated/endpoints.json']).toMatchFileSnapshot(
      '../generated/endpoints.json',
    );
  });

  it('is OpenAPI 3.1 with all 16 dashboard operations and 4 system operations', () => {
    const doc = buildOpenApiDocument();
    expect(doc.openapi).toBe('3.1.0');
    const ops = Object.values(doc.paths ?? {}).flatMap((item) =>
      Object.values(item as Record<string, { 'x-ahal-endpoint-id'?: string }>)
        .map((op) => op['x-ahal-endpoint-id'])
        .filter(Boolean),
    );
    expect(ops.filter((id) => id!.startsWith('E'))).toHaveLength(16);
    expect(ops.filter((id) => id!.startsWith('S'))).toHaveLength(4);
  });

  it('registers stable component names for the Contract.md types', () => {
    const names = Object.keys(buildOpenApiDocument().components?.schemas ?? {});
    for (const n of [
      'User',
      'Installation',
      'Repo',
      'SymbolRef',
      'Evidence',
      'RiskTerm',
      'Risk',
      'AffectedItem',
      'TestSelection',
      'TestGap',
      'Unresolved',
      'AnalysisSummary',
      'PullRequestSummary',
      'PredictionReport',
      'GraphResponse',
      'AccuracyResponse',
      'RepoSettings',
      'CreateDismissalRequest',
      'Dismissal',
      'ProblemDetails',
      'RepoPage',
      'PullRequestSummaryPage',
      'RepoTier',
      'UnresolvedReason',
      'DismissalReason',
      'Window',
    ]) {
      expect(names).toContain(n);
    }
  });
});
