import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ANALYTICS } from './analytics';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe('data-analytics names (spec §16)', () => {
  const code = sources(join(__dirname, '..'))
    .filter((p) => !p.endsWith('analytics.ts'))
    .map((p) => readFileSync(p, 'utf8'))
    .join('\n');

  it('every name is used on a screen', () => {
    for (const key of Object.keys(ANALYTICS)) expect(code, key).toContain(`ANALYTICS.${key}`);
  });

  it('names are unique kebab-case and never written as raw strings in screens', () => {
    const names = Object.values(ANALYTICS);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) {
      expect(n).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(code).not.toContain(`data-analytics="${n}"`);
    }
  });
});
