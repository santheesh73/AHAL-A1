import { describe, expect, it } from 'vitest';

import { predictionSearch, prsSearch, reposSearch } from './-search';

describe.each([
  ['repos', reposSearch],
  ['pull requests', prsSearch],
  ['graph', predictionSearch],
])('?q= of %s', (_name, schema) => {
  const q = (value: unknown) => schema.parse({ q: value }).q;

  it('is cut to 200 characters, not dropped', () => {
    expect(q('a'.repeat(200))).toBe('a'.repeat(200));
    expect(q('a'.repeat(201))).toBe('a'.repeat(200));
  });

  it('is not cut in the middle of an emoji, which could not be sent', () => {
    const cut = q(`${'a'.repeat(199)}😀`);
    expect(cut).toBe('a'.repeat(199));
  });

  it('empty, missing and non-text values mean no search', () => {
    for (const value of ['', undefined, 5, {}]) expect(q(value)).toBeUndefined();
  });
});
