// @ahal/history — git mining (B3): co-change with noise filters, revert/hotfix detection, SZZ.
// Rule: history used for a PR's prediction must predate its base commit (`cutoffSha`).
import { NotImplementedError } from '@ahal/errors';

export interface CoChangePair {
  fileA: string;
  fileB: string;
  support: number;
  confidence: number;
}

export interface BugLink {
  fixSha: string;
  inducingSha: string;
  files: string[];
  method: 'szz' | 'revert' | 'hotfix';
}

export interface MineOptions {
  /** Local clone path (worker temp dir). */
  repoPath: string;
  /** Only commits strictly before this SHA are considered. */
  cutoffSha: string;
}

export interface HistoryMiner {
  mineCoChange(options: MineOptions): Promise<CoChangePair[]>;
  detectRevertsAndHotfixes(options: MineOptions): Promise<BugLink[]>;
  runSzz(options: MineOptions & { fixShas: string[] }): Promise<BugLink[]>;
}

export function createHistoryMiner(): HistoryMiner {
  return {
    mineCoChange: () => Promise.reject(new NotImplementedError('B3', 'mineCoChange')),
    detectRevertsAndHotfixes: () =>
      Promise.reject(new NotImplementedError('B3', 'detectRevertsAndHotfixes')),
    runSzz: () => Promise.reject(new NotImplementedError('B3', 'runSzz')),
  };
}
