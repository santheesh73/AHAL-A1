// Test-file rule shared by graph node classification and the spike metrics: `*.test.*`, `*.spec.*` or a
// `__tests__/` folder. Pure string matching.
export const isTestPath = (path: string): boolean =>
  /(^|\/)__tests__\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
