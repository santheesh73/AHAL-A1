import { describe, expect, it } from 'vitest';

import { parseEnv } from './env';

describe('parseEnv', () => {
  it('applies defaults and splits VITE_LIVE_ENDPOINTS', () => {
    const result = parseEnv({ VITE_LIVE_ENDPOINTS: 'E04, E05,,E06' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.env.VITE_API_MODE).toBe('live');
    expect(result.env.VITE_API_BASE_URL).toBe('http://localhost:4000');
    expect(result.env.VITE_LIVE_ENDPOINTS).toEqual(['E04', 'E05', 'E06']);
    expect(result.env.VITE_SENTRY_DSN).toBeUndefined();
  });

  it('treats an empty VITE_API_MODE as unset', () => {
    const result = parseEnv({ VITE_API_MODE: '' });
    expect(result.ok && result.env.VITE_API_MODE).toBe('live');
  });

  it('reports every invalid variable', () => {
    const result = parseEnv({
      VITE_API_MODE: 'staging',
      VITE_API_BASE_URL: 'not a url',
      VITE_LIVE_ENDPOINTS: 'repos',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.join('\n')).toMatch(/VITE_API_MODE/);
    expect(result.issues.join('\n')).toMatch(/VITE_API_BASE_URL/);
    expect(result.issues.join('\n')).toMatch(/VITE_LIVE_ENDPOINTS/);
  });
});
