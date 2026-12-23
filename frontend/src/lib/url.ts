/**
 * The URL if it is `https:`, else undefined. URLs from the API are shown as links only through this:
 * a `javascript:` or `http:` URL stays plain text.
 */
export function httpsUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined; // not an absolute URL
  }
}
