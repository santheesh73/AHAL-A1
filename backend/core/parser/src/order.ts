/** Locale-independent ordering by UTF-16 code units (never `localeCompare`: its result depends on ICU/locale). */
export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
