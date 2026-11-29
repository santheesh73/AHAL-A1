import { describe, expect, it } from 'vitest';

import { createOutcomeLinker } from './index.js';

describe('@ahal/outcomes', () => {
  it('is a B8 stub', async () => {
    const linker = createOutcomeLinker();
    await expect(linker.ingestWorkflowRun({ repoId: 'repo_x', workflowRunId: 1 })).rejects.toThrow(
      /B8/,
    );
    await expect(
      linker.trackOutcomes({ repoId: 'repo_x', predictionId: 'pred_x' }),
    ).rejects.toThrow(/B8/);
  });
});
