import { expect, it } from 'vitest';

import { httpsUrl } from './url';

it('passes https URLs only', () => {
  expect(httpsUrl('https://github.com/o/r/pull/1')).toBe('https://github.com/o/r/pull/1');
  for (const url of [
    'http://github.com/o/r',
    'javascript:alert(1)',
    ' java\nscript:alert(1)',
    'data:text/html,x',
    '//github.com/o/r',
    '/o/r',
    'https://',
    '',
    null,
    undefined,
  ])
    expect(httpsUrl(url)).toBeUndefined();
});
