import { describe, expect, it } from 'vitest';

import {
  looksLikeJunit,
  normalizeReportPath,
  parseJunit,
  readXml,
  readZip,
  ZipError,
} from './index.js';
import { makeZip } from './testing.js';

const events = (xml: string) => {
  const out: string[] = [];
  readXml(xml, {
    open: (n, a) =>
      out.push(
        `<${n}${Object.entries(a)
          .map(([k, v]) => ` ${k}=${v}`)
          .join('')}>`,
      ),
    close: (n) => out.push(`</${n}>`),
  });
  return out;
};

describe('readXml', () => {
  it('reads elements and attributes, skipping text, comments, CDATA and instructions', () => {
    expect(
      events(
        `\uFEFF<?xml version="1.0"?><!-- c --><a x="1 &amp; 2 &#x41;&#66;" y='=>'>text<![CDATA[<b>]]><b/></a>`,
      ),
    ).toEqual(['<a x=1 & 2 AB y==>>', '<b>', '</b>', '</a>']);
  });

  it('rejects DOCTYPE, undefined entities and malformed documents', () => {
    const bad = [
      '<!DOCTYPE a [<!ENTITY e "x">]><a>&e;</a>',
      '<a x="&e;"/>',
      '<a x="&amp"/>',
      '<a><b></a></b>',
      '<a>',
      '<a/><b/>',
      'text',
      '<a x="1" x="2"/>',
      '<a x=1/>',
      '<a x="<"/>',
    ];
    for (const xml of bad) expect(() => events(xml), xml).toThrow();
  });
});

describe('parseJunit', () => {
  it('reads Vitest, Jest and pytest-style reports', () => {
    const vitest = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="3">
  <testsuite name="src/a.test.ts" tests="3" time="0.5">
    <testcase classname="src/a.test.ts" name="adds &gt; 1" time="0.0123"/>
    <testcase classname="src/a.test.ts" name="fails" time="0.2"><failure message="expected 1">AssertionError: secret src</failure></testcase>
    <testcase classname="src/a.test.ts" name="skips" time="0"><skipped/></testcase>
  </testsuite>
</testsuites>`;
    expect(parseJunit(vitest)).toEqual([
      {
        file: 'src/a.test.ts',
        suite: 'src/a.test.ts',
        name: 'adds > 1',
        status: 'passed',
        durationMs: 12,
      },
      {
        file: 'src/a.test.ts',
        suite: 'src/a.test.ts',
        name: 'fails',
        status: 'failed',
        durationMs: 200,
      },
      {
        file: 'src/a.test.ts',
        suite: 'src/a.test.ts',
        name: 'skips',
        status: 'skipped',
        durationMs: 0,
      },
    ]);
    const jest = `<testsuites name="jest tests"><testsuite name="Cart" file="/home/runner/work/shop/shop/src/cart.test.js">
      <testcase classname="Cart totals" name="Cart totals sums" time="1.5"/>
      <testcase classname="Cart totals" name="Cart totals errors" time="0.1"><error/></testcase>
    </testsuite></testsuites>`;
    expect(parseJunit(jest).map((c) => [c.file, c.suite, c.status, c.durationMs])).toEqual([
      ['src/cart.test.js', 'Cart', 'passed', 1500],
      ['src/cart.test.js', 'Cart', 'error', 100],
    ]);
    const pytest = `<testsuites><testsuite name="pytest">
      <testcase classname="tests.test_api" name="test_get" file="tests\\test_api.py" time="0.25"/>
      <testcase classname="tests.test_api" name="test_dotted_only" time="0.1"/>
    </testsuite></testsuites>`;
    expect(parseJunit(pytest).map((c) => c.file)).toEqual(['tests/test_api.py', null]);
  });

  it('keeps no failure text and bounds the number of cases', () => {
    const xml = `<testsuite name="s"><testcase name="t"><failure>leak</failure><system-out>leak</system-out></testcase></testsuite>`;
    expect(JSON.stringify(parseJunit(xml))).not.toContain('leak');
    const many = `<testsuite name="s">${'<testcase name="t"/>'.repeat(3)}</testsuite>`;
    expect(() => parseJunit(many, 2)).toThrow(/more than 2 test cases/);
    expect(() => parseJunit('<!DOCTYPE x><testsuite/>')).toThrow(/DOCTYPE/);
    expect(looksLikeJunit('<?xml version="1.0"?><testsuites>')).toBe(true);
    expect(looksLikeJunit('<coverage/>')).toBe(false);
  });

  it('normalises runner paths and refuses paths outside the repository', () => {
    expect(normalizeReportPath('/home/runner/work/app/app/src/x.test.ts')).toBe('src/x.test.ts');
    expect(normalizeReportPath('/__w/app/app/src/x.test.ts')).toBe('src/x.test.ts');
    expect(normalizeReportPath('D:\\a\\app\\app\\src\\x.test.ts')).toBe('src/x.test.ts');
    expect(normalizeReportPath('./src/x.test.ts')).toBe('src/x.test.ts');
    expect(normalizeReportPath('/opt/other/x.test.ts')).toBeNull();
    expect(normalizeReportPath('../x.test.ts')).toBeNull();
  });
});

describe('readZip', () => {
  const limits = { maxEntries: 10, maxTotalBytes: 1_000 };

  it('reads selected stored and deflated entries', () => {
    const zip = makeZip([
      { name: 'reports/a.xml', data: '<a/>' },
      { name: 'bin/app', data: 'binary' },
      { name: 'b.xml', data: '<b/>', store: true },
    ]);
    expect(
      readZip(zip, (n) => n.endsWith('.xml'), limits).map((e) => [e.name, e.data.toString()]),
    ).toEqual([
      ['reports/a.xml', '<a/>'],
      ['b.xml', '<b/>'],
    ]);
  });

  it('stops zip bombs and too many files, and rejects non-zips', () => {
    const bomb = makeZip([{ name: 'a.xml', data: Buffer.alloc(5_000) }]);
    expect(() => readZip(bomb, () => true, limits)).toThrow(ZipError);
    // A directory that lies about the size is still capped by inflation itself.
    const lying = Buffer.from(bomb);
    const cd = lying.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    lying.writeUInt32LE(10, cd + 24);
    try {
      readZip(lying, () => true, limits);
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ tooLarge: true });
    }
    const many = makeZip([
      { name: 'a.xml', data: 'x' },
      { name: 'b.xml', data: 'y' },
    ]);
    expect(() => readZip(many, () => true, { ...limits, maxEntries: 1 })).toThrow(/more than 1/);
    expect(() => readZip(Buffer.from('not a zip at all, really'), () => true, limits)).toThrow(
      /not a zip/,
    );
  });
});
