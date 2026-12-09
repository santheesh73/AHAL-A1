// JUnit XML → test case records (B8, ADR 0018). Reads Jest (jest-junit), Vitest and pytest-style reports: one record
// per <testcase> with its file (when the report names one), suite, name, status and duration. Failure messages,
// stack traces and system-out are never read into the result: they can quote source.
import { readXml, XmlError } from './xml.js';

export type JunitStatus = 'passed' | 'failed' | 'error' | 'skipped';

export interface JunitCase {
  /** Repo-relative path of the test file, or null when the report does not name one (nothing is guessed). */
  file: string | null;
  suite: string;
  name: string;
  status: JunitStatus;
  durationMs: number;
}

/** Identifier lengths kept (names longer than this are cut). */
const MAX_NAME = 500;

/** File extensions of test files a suite or class name may literally be (Vitest uses the file path as both). */
const TEST_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|java|kt|cs|php|rs|swift)$/;

/**
 * Makes a report path repo-relative: strips the GitHub-hosted runner's checkout prefix (`/home/runner/work/<r>/<r>/`,
 * `/__w/<r>/<r>/` in containers, `D:\a\<r>\<r>\` on Windows) and `./`. Other absolute paths are unknown (null).
 */
export function normalizeReportPath(raw: string): string | null {
  let p = raw.trim().replace(/\\/g, '/');
  if (!p) return null;
  p = p.replace(/^(?:\/home\/runner\/work|\/__w|[A-Za-z]:\/a)\/([^/]+)\/\1\//, '');
  p = p.replace(/^(?:\.\/)+/, '');
  if (p.startsWith('/') || /^[A-Za-z]:\//.test(p) || p.split('/').includes('..')) return null;
  return p || null;
}

const cut = (s: string) => (s.length > MAX_NAME ? s.slice(0, MAX_NAME) : s);

function fileOf(...candidates: (string | undefined)[]): string | null {
  for (const c of candidates) {
    if (c === undefined) continue;
    const p = normalizeReportPath(c);
    if (p && TEST_FILE.test(p) && !/\s/.test(p)) return p;
  }
  return null;
}

/** Whether the text looks like a JUnit report (cheap check before parsing). */
export const looksLikeJunit = (xml: string): boolean =>
  /<testsuites?[\s>]/.test(xml.slice(0, 4_096));

export class JunitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JunitError';
  }
}

/**
 * Parses one JUnit XML document. `maxCases` bounds the result (a larger report throws JunitError). Throws JunitError
 * on malformed XML or a DOCTYPE.
 */
export function parseJunit(xml: string, maxCases = 100_000): JunitCase[] {
  const out: JunitCase[] = [];
  const suites: Record<string, string>[] = [];
  let current: { attrs: Record<string, string>; status: JunitStatus } | null = null;
  const statusOf: Record<string, JunitStatus> = {
    failure: 'failed',
    error: 'error',
    skipped: 'skipped',
  };
  try {
    readXml(xml, {
      open(name, attrs) {
        if (name === 'testsuite') suites.push({ ...attrs });
        else if (name === 'testcase') current = { attrs: { ...attrs }, status: 'passed' };
        else if (current && name in statusOf) {
          const s = statusOf[name]!;
          // error > failed > skipped when a case has several.
          const rank = { passed: 0, skipped: 1, failed: 2, error: 3 };
          if (rank[s] > rank[current.status]) current.status = s;
        }
      },
      close(name) {
        if (name === 'testsuite') suites.pop();
        else if (name === 'testcase' && current) {
          const suite = suites[suites.length - 1] ?? {};
          const a = current.attrs;
          const secs = Number(a.time ?? '0');
          out.push({
            file: fileOf(a.file, suite.file, suite.filepath, a.classname, suite.name),
            suite: cut(suite.name ?? a.classname ?? ''),
            name: cut(a.name ?? ''),
            status: current.status,
            durationMs: Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : 0,
          });
          current = null;
          if (out.length > maxCases) throw new JunitError(`more than ${maxCases} test cases`);
        }
      },
    });
  } catch (e) {
    if (e instanceof XmlError) throw new JunitError(e.message);
    throw e;
  }
  return out;
}
