// The AHAL API base URL input: https only, except a localhost API (local runs and the e2e test).
export function apiBase(raw: string): string {
  const u = new URL(raw);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local))
    throw new Error('api-url must be https:// (http:// only for localhost)');
  return u.toString().replace(/\/$/, '');
}
