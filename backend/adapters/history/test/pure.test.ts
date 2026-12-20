import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { before, knownBefore } from '../src/pure/asof.js';
import { auditCsv, fnv1a, parseCsv, sampleLinks, scoreAudit, toCsv } from '../src/pure/audit.js';
import { cochangePairs, inWindow, missingPartners } from '../src/pure/cochange.js';
import { mineCommits } from '../src/pure/commits.js';
import { compileFilters, DEFAULT_FILTER_CONFIG, filterCommit } from '../src/pure/filters.js';
import { classifyFix, DEFAULT_BUG_LABEL, type IssueFact } from '../src/pure/fixes.js';
import { hotfixLinks, linkCommit, revertLinks, type BugLink } from '../src/pure/links.js';
import { LogParseError, LogStreamParser, parseLog, type RawCommit } from '../src/pure/log.js';
import { mainlineOwners } from '../src/pure/mainline.js';
import { messageFlags } from '../src/pure/messages.js';
import {
  blameRanges,
  isIgnorableLine,
  parseBlamePorcelain,
  removedLines,
  unquoteGitPath,
  szzLinks,
} from '../src/pure/szz.js';
import { historyView } from '../src/pure/view.js';
import { DAY, hc, logRecord, mined, rawM, sha, T0 } from './helpers.js';

const raw = (over: Partial<RawCommit> = {}): RawCommit => ({
  sha: sha(1),
  parents: [],
  committedAt: T0,
  authoredAt: T0,
  authorEmail: 'dev@example.com',
  authorName: 'Dev',
  message: 'change',
  files: [],
  ...over,
});
const file = (path: string, over: Partial<RawCommit['files'][number]> = {}) => ({
  path,
  oldPath: null,
  status: 'M' as const,
  added: 1,
  deleted: 0,
  whitespaceOnly: false,
  ...over,
});

describe('log parser', () => {
  const log =
    logRecord({
      sha: sha(3),
      parents: [sha(2)],
      ct: T0 + 3,
      message: 'del and bin\n\nbody line',
      raw: [':000000 100644 0000000 bdc955b A\0bin.dat', ':100644 000000 afa826f 0000000 D\0x.ts'],
      numstat: ['-\t-\tbin.dat', '0\t2\tx.ts'],
    }) +
    logRecord({
      sha: sha(2),
      parents: [sha(1)],
      ct: T0 + 2,
      message: 'rename+edit',
      raw: [':100644 100644 bca70f3 8a08eba R050\0y.ts\0z.ts'],
      numstat: ['1\t0\t\0y.ts\0z.ts'],
    }) +
    logRecord({ sha: sha(1), ct: T0 + 1, message: 'ws only', raw: [rawM('x.ts')], numstat: [] });

  it('reads headers, statuses, numstat, renames, binaries and whitespace-only files', () => {
    const commits = parseLog(log);
    expect(commits.map((c) => c.sha)).toEqual([sha(3), sha(2), sha(1)]);
    expect(commits[0]!.message).toBe('del and bin\n\nbody line\n');
    expect(commits[0]!.files).toEqual([
      file('bin.dat', { status: 'A', added: null, deleted: null }),
      file('x.ts', { status: 'D', added: 0, deleted: 2 }),
    ]);
    expect(commits[1]!.files).toEqual([
      file('z.ts', { status: 'R', oldPath: 'y.ts', added: 1, deleted: 0 }),
    ]);
    expect(commits[2]!.files).toEqual([file('x.ts', { added: 0, whitespaceOnly: true })]);
    expect(commits[1]!.parents).toEqual([sha(1)]);
  });

  it('streams in arbitrary chunks with the same result', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: log.length - 1 }), { maxLength: 6 }),
        (cuts) => {
          const points = [...new Set(cuts)].sort((a, b) => a - b);
          const parser = new LogStreamParser();
          const out: RawCommit[] = [];
          let from = 0;
          for (const p of [...points, log.length]) {
            out.push(...parser.push(log.slice(from, p)));
            from = p;
          }
          out.push(...parser.end());
          expect(out).toEqual(parseLog(log));
        },
      ),
    );
  });

  it('survives a record separator inside a commit message, in whole and streamed input', () => {
    const log =
      logRecord({
        sha: sha(2),
        message: 'odd \x1e bytes\n\nbody \x1e',
        raw: [rawM('a.ts')],
        numstat: ['1\t1\ta.ts'],
      }) + logRecord({ sha: sha(1), raw: [rawM('b.ts')], numstat: ['1\t0\tb.ts'] });
    const whole = parseLog(log);
    expect(whole.map((c) => [c.sha, c.message, c.files.map((f) => f.path)])).toEqual([
      [sha(2), 'odd \x1e bytes\n\nbody \x1e\n', ['a.ts']],
      [sha(1), 'change\n', ['b.ts']],
    ]);
    const stream = new LogStreamParser();
    const out = [...log].flatMap((ch) => stream.push(ch));
    out.push(...stream.end());
    expect(out).toEqual(whole);
  });

  it('rejects malformed records', () => {
    expect(() => parseLog('\x1enot-a-sha\x1f\x1f1\x1f1\x1fe\x1fn\x1fm\x1f\0')).toThrow(
      LogParseError,
    );
    expect(() => parseLog('\x1eabc')).toThrow(LogParseError);
    expect(() => parseLog(`\x1e${sha(1)}\x1f`)).toThrow(LogParseError);
    expect(() => parseLog(logRecord({ sha: sha(1), numstat: ['garbage'] }))).toThrow(LogParseError);
    expect(parseLog('')).toEqual([]);
  });
});

describe('message flags', () => {
  it('reads PR numbers, reverts, closing references and fix keywords', () => {
    expect(messageFlags('feat: thing (#123)').prNumber).toBe(123);
    expect(messageFlags('Merge pull request #42 from a/b').prNumber).toBe(42);
    expect(messageFlags('chore: release').prNumber).toBeNull();
    const revert = messageFlags('Revert "feat: x"\n\nThis reverts commit abcdef1234567.');
    expect(revert).toMatchObject({
      isRevert: true,
      revertsSha: 'abcdef1234567',
      fixKeyword: false,
    });
    expect(messageFlags('Revert "feat: x"').revertsSha).toBeNull();
    expect(
      messageFlags('fix(api): null check\n\nFixes #12, closes acme/x#13. Fixed #12').closingIssues,
    ).toEqual([12]); // another repository's #13 is not this one's
    expect(messageFlags('fix #7 and fixes #8').fixRefs).toEqual([7, 8]);
    expect(messageFlags('fix: crash').fixKeyword).toBe(true);
    expect(messageFlags('hotfix!: x').fixKeyword).toBe(true);
    expect(messageFlags('Handle crashes in parser').fixKeyword).toBe(true);
    expect(messageFlags('feat: prefix utility').fixKeyword).toBe(false);
    expect(messageFlags('feat: add debugger').fixKeyword).toBe(false);
  });

  it('bug labels are the word itself, not labels that contain it', () => {
    for (const yes of [
      'bug',
      'Bug',
      'Bugs',
      'type: bug',
      'Type: Bug',
      'kind/bug',
      'T-bug',
      '🐛 bug',
      'bug 🐛',
      'regression',
      'area.x/crash',
    ])
      expect(DEFAULT_BUG_LABEL.test(yes), yes).toBe(true);
    for (const no of [
      'not a bug',
      'not-bug',
      'bug-bounty',
      'needs-bug-repro',
      'debug',
      'feature',
      'invalid: not a bug',
    ])
      expect(DEFAULT_BUG_LABEL.test(no), no).toBe(false);
  });
});

describe('filters', () => {
  const filters = compileFilters();

  it('excludes bot authors by [bot] and by configured patterns', () => {
    expect(
      filterCommit(raw({ authorName: 'renovate[bot]', files: [file('a.ts')] }), filters)
        .excludedReason,
    ).toBe('bot');
    expect(
      filterCommit(raw({ authorEmail: 'dependabot@x.io', files: [file('a.ts')] }), filters).isBot,
    ).toBe(true);
    const custom = compileFilters({ ...DEFAULT_FILTER_CONFIG, botPatterns: ['^release-bot$'] });
    expect(
      filterCommit(raw({ authorName: 'release-bot', files: [file('a.ts')] }), custom).isBot,
    ).toBe(true);
    expect(filterCommit(raw({ files: [file('a.ts')] }), filters).excludedReason).toBeNull();
  });

  it('drops lockfiles and generated files and excludes commits with nothing else', () => {
    const c = filterCommit(
      raw({ files: [file('pnpm-lock.yaml'), file('packages/x/dist/index.js'), file('src/a.ts')] }),
      filters,
    );
    expect(c.countedFiles).toEqual(['src/a.ts']);
    expect(c.files.map((f) => f.excluded)).toEqual([true, true, false]);
    expect(filterCommit(raw({ files: [file('yarn.lock')] }), filters).excludedReason).toBe(
      'no_counted_files',
    );
  });

  it('excludes whitespace-only commits but keeps whitespace-only files out of otherwise real commits', () => {
    expect(
      filterCommit(
        raw({ files: [file('a.ts', { whitespaceOnly: true }), file('yarn.lock')] }),
        filters,
      ).excludedReason,
    ).toBe('whitespace_only');
    const mixed = filterCommit(
      raw({ files: [file('a.ts', { whitespaceOnly: true }), file('b.ts')] }),
      filters,
    );
    expect(mixed.excludedReason).toBeNull();
    expect(mixed.countedFiles).toEqual(['b.ts']);
  });

  it('treats a commit with a parent and no listed files as whitespace-only (git >= 2.5x drops them under -w)', () => {
    expect(filterCommit(raw({ files: [], parents: [sha(0)] }), filters).excludedReason).toBe(
      'whitespace_only',
    );
    expect(filterCommit(raw({ files: [], parents: [] }), filters).excludedReason).toBe(
      'no_counted_files',
    );
  });

  it('marks commits with more than 50 counted files as mass commits; excluded paths do not count', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => file(`src/f${i}.ts`));
    expect(filterCommit(raw({ files: many(50) }), filters).excludedReason).toBeNull();
    expect(filterCommit(raw({ files: many(51) }), filters)).toMatchObject({
      isMass: true,
      excludedReason: 'mass',
    });
    const generated = Array.from({ length: 80 }, (_, i) => file(`src/__generated__/g${i}.ts`));
    expect(
      filterCommit(raw({ files: [...generated, file('src/a.ts')] }), filters).excludedReason,
    ).toBeNull();
  });

  it('numbers commits oldest first and keeps no counted files for excluded commits', () => {
    const commits = mineCommits(
      [
        raw({ sha: sha(2), authorName: 'x[bot]', files: [file('a.ts')] }),
        raw({ sha: sha(1), files: [file('a.ts')] }),
      ],
      { startSeq: 10 },
    );
    expect(commits.map((c) => [c.sha, c.seq, c.counted])).toEqual([
      [sha(1), 10, ['a.ts']],
      [sha(2), 11, []],
    ]);
    expect(commits[0]!.authorKey).toBe('dev@example.com');
  });
});

describe('co-change', () => {
  const commits = [
    mined(1, ['a.ts', 'b.ts']),
    mined(2, ['a.ts', 'b.ts', 'c.ts']),
    mined(3, ['a.ts', 'b.ts']),
    mined(4, ['a.ts']),
    mined(5, ['c.ts', 'd.ts']),
  ].map(hc);

  it('computes directional support and confidence with thresholds', () => {
    const pairs = cochangePairs(commits, { windowDays: 730, minSupport: 3, minConfidence: 0.3 });
    expect(pairs).toEqual([
      { from: 'a.ts', to: 'b.ts', support: 3, commitsFrom: 4, confidence: 0.75 },
      { from: 'b.ts', to: 'a.ts', support: 3, commitsFrom: 3, confidence: 1 },
    ]);
    const loose = cochangePairs(commits, { windowDays: 730, minSupport: 1, minConfidence: 0.5 });
    expect(loose.find((p) => p.from === 'c.ts' && p.to === 'a.ts')).toMatchObject({
      confidence: 0.5,
    });
    expect(loose.find((p) => p.from === 'a.ts' && p.to === 'c.ts')).toBeUndefined(); // 1/4 < 0.5
  });

  it('applies renames in line order, not clock order (clock skew)', () => {
    const rename = {
      path: 'b.ts',
      oldPath: 'a.ts',
      status: 'R' as const,
      added: 0,
      deleted: 0,
      whitespaceOnly: false,
      excluded: false,
    };
    const before = hc(mined(1, ['a.ts', 'x.ts'], { committedAt: T0 + 100, seq: 0 }));
    const skewed = hc(
      mined(2, ['b.ts', 'x.ts'], {
        committedAt: T0,
        seq: 1,
        files: [rename, { ...rename, path: 'x.ts', oldPath: null, status: 'M' }],
      }),
    );
    const pairs = cochangePairs([before, skewed], {
      windowDays: 730,
      minSupport: 2,
      minConfidence: 0.3,
    });
    expect(pairs.map((p) => `${p.from}>${p.to}:${p.support}`)).toEqual([
      'b.ts>x.ts:2',
      'x.ts>b.ts:2',
    ]);
  });

  it('follows renames so a moved file keeps its history', () => {
    const renamed = mined(6, ['b2.ts'], {
      files: [
        {
          path: 'b2.ts',
          oldPath: 'b.ts',
          status: 'R',
          added: 0,
          deleted: 0,
          whitespaceOnly: false,
          excluded: false,
        },
      ],
    });
    const pairs = cochangePairs([...commits, hc(renamed)], {
      windowDays: 730,
      minSupport: 3,
      minConfidence: 0.3,
    });
    expect(pairs.map((p) => `${p.from}>${p.to}:${p.support}`)).toEqual([
      'a.ts>b2.ts:3',
      'b2.ts>a.ts:3',
    ]);
  });

  it('keeps only the window before the cutoff', () => {
    expect(inWindow(commits, T0 + 4 * DAY, 2).map((c) => c.seq)).toEqual([2, 3]);
  });

  it('lists usual partners missing from a change, strongest first', () => {
    const pairs = cochangePairs(commits, { windowDays: 730, minSupport: 1, minConfidence: 0.3 });
    expect(missingPartners(pairs, ['b.ts']).map((m) => [m.partner, m.confidence])).toEqual([
      ['a.ts', 1],
      ['c.ts', 1 / 3],
    ]);
    // a→c is 1/4 < 0.3, so only b's partner c is missing.
    expect(missingPartners(pairs, ['a.ts', 'b.ts']).map((m) => `${m.file}>${m.partner}`)).toEqual([
      'b.ts>c.ts',
    ]);
  });
});

describe('cutoff', () => {
  it('keeps commits strictly before the cutoff by time and, when known, by position', () => {
    const asOf = { sha: sha(5), timestamp: T0 + 5 * DAY };
    const keep = before(asOf, 5);
    expect(keep({ sha: sha(4), seq: 4, committedAt: T0 + 4 * DAY })).toBe(true);
    expect(keep({ sha: sha(5), seq: 5, committedAt: T0 + 5 * DAY })).toBe(false);
    expect(keep({ sha: sha(6), seq: 6, committedAt: T0 + 4 * DAY })).toBe(false); // clock skew: later on the line
    expect(keep({ sha: sha(3), seq: 3, committedAt: T0 + 6 * DAY })).toBe(false); // later in time
    expect(before(asOf, undefined)({ sha: sha(9), seq: 9, committedAt: T0 })).toBe(true);
    expect(knownBefore(asOf, T0 + 5 * DAY)).toBe(false);
    expect(knownBefore(asOf, T0 + 5 * DAY - 1)).toBe(true);
  });
});

describe('fix classification', () => {
  const issues = new Map<number, IssueFact>([
    [1, { number: 1, createdAt: T0, isBug: true, bugLabeledAt: T0 + 10 }],
    [2, { number: 2, createdAt: T0 + 5, isBug: false, bugLabeledAt: null }],
    [3, { number: 3, createdAt: T0 + 2, isBug: true, bugLabeledAt: null }],
  ]);

  it('prefers linked issues, then referenced issues, then keywords', () => {
    expect(classifyFix(messageFlags('feat: x'), [1], issues)).toMatchObject({
      tier: 'linked_issue',
      confidence: 'high',
      issues: [1],
      issueCreatedAt: T0,
      labelKnownAt: T0 + 10,
    });
    expect(classifyFix(messageFlags('fix #3 and #1'), [2], issues)).toMatchObject({
      tier: 'referenced_issue',
      issues: [3],
      labelKnownAt: T0 + 2,
    });
    expect(classifyFix(messageFlags('fix: thing, see #2'), [], issues)).toMatchObject({
      tier: 'keyword',
      confidence: 'low',
    });
    expect(classifyFix(messageFlags('feat: thing'), [2], issues)).toBeNull();
    expect(classifyFix(messageFlags('Revert "fix: x"'), [1], issues)).toBeNull();
  });
});

describe('reverts and hotfixes', () => {
  const FEATURE = 'fe'.repeat(20);
  const owners = new Map([
    [sha(2), sha(2)],
    [sha(1), sha(1)],
    [FEATURE, sha(3)],
  ]);

  it('links a revert to the reverted commit by SHA prefix, mapped to its mainline owner', () => {
    const commits = [
      mined(1, ['a.ts']),
      mined(3, ['b.ts'], { message: 'merge' }),
      mined(4, ['b.ts'], { message: `Revert "x"\n\nThis reverts commit ${FEATURE.slice(0, 12)}.` }),
    ];
    expect(revertLinks(commits, owners)).toMatchObject([
      {
        fixSha: sha(4),
        inducingSha: sha(3),
        method: 'revert',
        confidence: 'high',
        files: ['b.ts'],
      },
    ]);
  });

  it('falls back to the title within one run and ignores unresolvable reverts', () => {
    const subjects = new Map([
      [sha(1), 'feat: x'],
      [sha(2), 'Revert "feat: x"'],
      [sha(3), 'Revert "feat: unknown"'],
    ]);
    const commits = [
      mined(1, ['a.ts']),
      mined(2, ['a.ts'], { message: 'Revert "feat: x"' }),
      mined(3, ['a.ts'], { message: 'Revert "feat: unknown"' }),
    ];
    expect(
      revertLinks(commits, owners, subjects).map((l) => [l.inducingSha, l.confidence]),
    ).toEqual([[sha(1), 'medium']]);
  });

  it('matches squash-merged reverts by title and does not blame a revert that is re-landed', () => {
    const subjects = new Map([
      [sha(1), 'feat: x (#12)'],
      [sha(2), 'Revert "feat: x (#12)" (#15)'],
      [sha(3), 'Revert "Revert "feat: x (#12)" (#15)" (#16)'],
    ]);
    const commits = [
      mined(1, ['a.ts'], { message: 'feat: x (#12)' }),
      mined(2, ['a.ts'], { message: 'Revert "feat: x (#12)" (#15)' }),
      mined(3, ['a.ts'], {
        message: `Revert "Revert "feat: x (#12)" (#15)" (#16)\n\nThis reverts commit ${sha(2)}.`,
      }),
    ];
    const own = new Map([1, 2, 3].map((n) => [sha(n), sha(n)] as const));
    expect(revertLinks(commits, own, subjects).map((l) => [l.fixSha, l.inducingSha])).toEqual([
      [sha(2), sha(1)],
    ]);
  });

  it('links a fix to the PRs merged in the previous 14 days that last touched its files', () => {
    const commits = [
      mined(1, ['a.ts'], { message: 'feat: old (#1)', committedAt: T0 }),
      mined(2, ['a.ts', 'b.ts'], { message: 'feat: new (#2)', committedAt: T0 + 10 * DAY }),
      mined(3, ['c.ts'], { message: 'feat: other (#3)', committedAt: T0 + 11 * DAY }),
      mined(4, ['a.ts'], { message: 'no pr', committedAt: T0 + 12 * DAY }),
      mined(5, ['a.ts', 'c.ts'], { message: 'fix: broke', committedAt: T0 + 16 * DAY }),
    ];
    const fixes = new Map([[sha(5), classifyFix(commits[4]!.flags, [], new Map())!]]);
    expect(
      hotfixLinks(commits.map(linkCommit), fixes).map((l) => [
        l.inducingSha,
        l.files,
        l.confidence,
      ]),
    ).toEqual([
      [sha(2), ['a.ts'], 'low'],
      [sha(3), ['c.ts'], 'low'],
    ]);
  });

  it('attributes each file to the most recent PR only', () => {
    const commits = [
      mined(1, ['a.ts', 'b.ts'], { message: 'feat: one (#1)', committedAt: T0 }),
      mined(2, ['a.ts'], { message: 'feat: two (#2)', committedAt: T0 + DAY }),
      mined(3, ['a.ts', 'b.ts'], { message: 'fix: broke', committedAt: T0 + 2 * DAY }),
    ];
    const fixes = new Map([[sha(3), classifyFix(commits[2]!.flags, [], new Map())!]]);
    expect(
      hotfixLinks(commits.map(linkCommit), fixes).map((l) => [l.inducingSha, l.files]),
    ).toEqual([
      [sha(1), ['b.ts']],
      [sha(2), ['a.ts']],
    ]);
  });
});

describe('mainline owners', () => {
  it('assigns feature-branch commits to the merge that brought them in', () => {
    // m1 ← m2 (merge of f1 ← f2) ← m3
    const parents = new Map([
      ['m1', []],
      ['f1', ['m1']],
      ['f2', ['f1']],
      ['m2', ['m1', 'f2']],
      ['m3', ['m2']],
    ]);
    const owners = mainlineOwners(['m1', 'm2', 'm3'], parents);
    expect(Object.fromEntries(owners)).toEqual({
      m1: 'm1',
      f1: 'm2',
      f2: 'm2',
      m2: 'm2',
      m3: 'm3',
    });
  });
});

describe('SZZ', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1..2 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -3,2 +3 @@ function f() {',
    '-  return x;',
    '-  // old comment',
    '+  return y;',
    '@@ -10 +9,0 @@',
    '-',
    'diff --git a/new.ts b/new.ts',
    '--- /dev/null',
    '+++ b/new.ts',
    '@@ -0,0 +1 @@',
    '+x',
  ].join('\n');

  it('collects removed lines per parent-side file', () => {
    expect(Object.fromEntries(removedLines(diff))).toEqual({
      'src/a.ts': [
        { line: 3, text: '  return x;' },
        { line: 4, text: '  // old comment' },
        { line: 10, text: '' },
      ],
    });
  });

  it('reads quoted and space-containing paths as git prints them', () => {
    expect(unquoteGitPath('a/x y.ts\t')).toBe('a/x y.ts');
    expect(unquoteGitPath('"a/\\303\\251\\"q.ts"')).toBe('a/é"q.ts');
    expect(unquoteGitPath('"a/tab\\there\\\\x"')).toBe('a/tab\there\\x');
    const quoted = [
      'diff --git "a/\\303\\251.ts" "b/\\303\\251.ts"',
      '--- "a/\\303\\251.ts"',
      '+++ "b/\\303\\251.ts"',
      '@@ -2 +2 @@',
      '-old',
      '+new',
    ];
    expect(Object.fromEntries(removedLines(quoted.join('\n')))).toEqual({
      'é.ts': [{ line: 2, text: 'old' }],
    });
  });

  it('ignores blank, punctuation-only and comment-only lines per language', () => {
    expect(isIgnorableLine('a.ts', '  // c')).toBe(true);
    expect(isIgnorableLine('a.ts', ' * doc')).toBe(true);
    expect(isIgnorableLine('a.ts', '/* c */')).toBe(true);
    expect(isIgnorableLine('a.ts', '  });')).toBe(true);
    expect(isIgnorableLine('a.ts', '  #private = 1')).toBe(false);
    expect(isIgnorableLine('a.ts', 'x * y')).toBe(false);
    expect(isIgnorableLine('a.py', '# c')).toBe(true);
    expect(isIgnorableLine('run.sh', '#!/bin/sh')).toBe(false);
    expect(isIgnorableLine('README.md', '# Title')).toBe(false);
  });

  it('groups lines into blame ranges', () => {
    expect(blameRanges([7, 3, 4, 5, 9, 4])).toEqual([
      [3, 5],
      [7, 7],
      [9, 9],
    ]);
  });

  const porcelain = [
    `${sha(1)} 3 3 2`,
    'author A',
    'committer-time 100',
    'filename src/a.ts',
    '\treturn x;',
    `${sha(1)} 4 4`,
    '\tline',
    `${sha(2)} 1 10 1`,
    'committer-time 300',
    'boundary',
    'filename src/a.ts',
    '\t}',
  ].join('\n');

  it('parses porcelain blame including repeated headers and boundaries', () => {
    expect(parseBlamePorcelain(porcelain)).toEqual([
      { sha: sha(1), line: 3, committerTime: 100, boundary: false },
      { sha: sha(1), line: 4, committerTime: 100, boundary: false },
      { sha: sha(2), line: 10, committerTime: 300, boundary: true },
    ]);
  });

  it('keeps candidates older than the issue, maps them to mainline and drops the fix itself', () => {
    const blamed = new Map([
      [
        'src/a.ts',
        [
          { sha: sha(1), line: 3, committerTime: 100, boundary: false },
          { sha: sha(3), line: 4, committerTime: 500, boundary: false }, // after the issue was opened
          { sha: sha(4), line: 5, committerTime: 150, boundary: false },
          { sha: sha(2), line: 10, committerTime: 50, boundary: true },
          { sha: sha(9), line: 11, committerTime: 50, boundary: false }, // the fix's own merge
        ],
      ],
      ['src/b.ts', [{ sha: sha(1), line: 1, committerTime: 100, boundary: false }]],
    ]);
    const links = szzLinks({
      fixSha: sha(9),
      fixCommittedAt: 1_000,
      fix: {
        tier: 'linked_issue',
        confidence: 'high',
        issues: [7],
        issueCreatedAt: 400,
        labelKnownAt: 2_000,
      },
      blamed,
      owners: new Map([[sha(4), sha(1)]]),
    });
    expect(links).toEqual([
      {
        fixSha: sha(9),
        inducingSha: sha(1),
        method: 'szz',
        confidence: 'high',
        files: ['src/a.ts', 'src/b.ts'],
        knownAt: 2_000,
        issueNumbers: [7],
      },
    ]);
  });
});

describe('history view at a cutoff', () => {
  const commits = [
    mined(1, ['a.ts', 'b.ts']),
    mined(2, ['a.ts', 'b.ts']),
    mined(3, ['a.ts', 'b.ts']),
    mined(4, ['a.ts']),
    mined(5, ['b.ts']),
    mined(6, ['a.ts', 'c.ts']),
  ];
  const links: BugLink[] = [
    {
      fixSha: sha(4),
      inducingSha: sha(2),
      method: 'szz',
      confidence: 'high',
      files: ['a.ts'],
      knownAt: T0 + 4 * DAY,
      issueNumbers: [],
    },
    // Known only later (label applied after the cutoff).
    {
      fixSha: sha(5),
      inducingSha: sha(3),
      method: 'szz',
      confidence: 'high',
      files: ['b.ts'],
      knownAt: T0 + 9 * DAY,
      issueNumbers: [],
    },
  ];
  const asOf = { sha: sha(6), timestamp: T0 + 6 * DAY };

  it('reports pairs, missing partners, file bug rates and visible links only', () => {
    const view = historyView({ commits: commits.map(hc), links, asOf, changedFiles: ['a.ts'] });
    expect(view.commitCount).toBe(5);
    expect(view.links.map((l) => l.fixSha)).toEqual([sha(4)]);
    expect(view.missingPartners.map((m) => m.partner)).toEqual(['b.ts']);
    expect(view.files).toEqual([{ file: 'a.ts', commits: 4, bugInducing: 1, bugRate: 0.25 }]);
  });

  it('is unchanged by anything after the cutoff (property)', () => {
    const later = fc.array(
      fc.record({
        files: fc.subarray(['a.ts', 'b.ts', 'c.ts', 'd.ts'], { minLength: 1 }),
        fixOf: fc.integer({ min: 1, max: 5 }),
        knownDelay: fc.integer({ min: 0, max: 30 }),
      }),
      { maxLength: 8 },
    );
    const base = JSON.stringify(
      historyView({ commits: commits.map(hc), links, asOf, changedFiles: ['a.ts', 'b.ts'] }),
    );
    fc.assert(
      fc.property(later, (extra) => {
        const more = extra.map((e, i) => mined(7 + i, e.files));
        const moreLinks: BugLink[] = extra.map((e, i) => ({
          fixSha: sha(7 + i),
          inducingSha: sha(e.fixOf),
          method: 'szz',
          confidence: 'low',
          files: e.files,
          knownAt: T0 + (7 + i + e.knownDelay) * DAY,
          issueNumbers: [],
        }));
        const view = historyView({
          commits: [...commits, ...more].map(hc),
          links: [...links, ...moreLinks],
          asOf,
          changedFiles: ['a.ts', 'b.ts'],
        });
        expect(JSON.stringify(view)).toBe(base);
      }),
    );
  });
});

describe('audit', () => {
  const links: BugLink[] = Array.from({ length: 150 }, (_, i) => ({
    fixSha: sha(1000 + i),
    inducingSha: sha(i + 1),
    method: i % 10 === 0 ? 'revert' : 'szz',
    confidence: 'low',
    files: ['a.ts', 'b,c.ts'],
    knownAt: T0,
    issueNumbers: [i],
  }));

  it('samples deterministically, SZZ only by default', () => {
    const a = sampleLinks(links, 100);
    expect(a).toHaveLength(100);
    expect(a.every((l) => l.method === 'szz')).toBe(true);
    expect(sampleLinks([...links].reverse(), 100)).toEqual(a);
    expect(fnv1a('abc')).toBe(fnv1a('abc'));
    expect(fnv1a('abc')).not.toBe(fnv1a('abd'));
  });

  it('neutralises cells a spreadsheet would run as formulas', () => {
    expect(parseCsv(toCsv([['=HYPERLINK("x")', '+1', '-2', '@a', 'ok']]))[0]).toEqual([
      `'=HYPERLINK("x")`,
      "'+1",
      "'-2",
      "'@a",
      'ok',
    ]);
  });

  it('exports a sheet with URLs and scores it once labelled', () => {
    const csv = auditCsv(sampleLinks(links, 3), 'https://github.com/acme/x');
    const rows = parseCsv(csv);
    expect(rows[0]).toContain('label');
    expect(rows[1]![5]).toBe('a.ts b,c.ts');
    expect(rows[1]![7]).toMatch(/^https:\/\/github.com\/acme\/x\/commit\/[0-9a-f]{40}$/);
    expect(scoreAudit(csv)).toMatchObject({
      rows: 3,
      labelled: 0,
      agreement: null,
      status: 'pending_human_audit',
    });
    const labelled = toCsv([
      ['id', 'label'],
      ['1', 'yes'],
      ['2', 'Y'],
      ['3', 'no'],
      ['4', 'unsure'],
      ['5', ''],
    ]);
    expect(scoreAudit(labelled)).toMatchObject({
      labelled: 4,
      correct: 2,
      incorrect: 1,
      unsure: 1,
      agreement: 2 / 3,
      meetsTarget: false,
      status: 'partially_labelled',
    });
    expect(() => scoreAudit('id,x\n1,2\n')).toThrow(/label/);
  });

  it('parses quoted CSV with CRLF and escaped quotes', () => {
    expect(parseCsv('a,"b ""q"", c"\r\nd,e')).toEqual([
      ['a', 'b "q", c'],
      ['d', 'e'],
    ]);
  });
});
