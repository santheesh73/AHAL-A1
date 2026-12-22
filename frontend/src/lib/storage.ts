/**
 * localStorage that never throws: storage can be unavailable (private mode, blocked cookies,
 * quota). Reads then return null and writes last for this tab only.
 */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Unavailable storage: the choice lasts for this tab only.
  }
}
