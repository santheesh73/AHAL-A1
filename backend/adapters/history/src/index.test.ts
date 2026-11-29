import { describe, expect, it } from 'vitest';

import { createHistoryMiner } from './index.js';

describe('@ahal/history', () => {
  it('is a B3 stub', async () => {
    const miner = createHistoryMiner();
    const opts = { repoPath: '/tmp/x', cutoffSha: 'a'.repeat(40) };
    await expect(miner.mineCoChange(opts)).rejects.toThrow(/B3/);
    await expect(miner.detectRevertsAndHotfixes(opts)).rejects.toThrow(/B3/);
    await expect(miner.runSzz({ ...opts, fixShas: [] })).rejects.toThrow(/B3/);
  });
});
