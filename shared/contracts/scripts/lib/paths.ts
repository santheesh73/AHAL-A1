import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Root of the @ahal/contracts package. */
export const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MOCKS_DIR = join(PKG_ROOT, 'mocks');
export const CONTRACT_MD = join(PKG_ROOT, 'Contract.md');

/** Generated, committed outputs (relative to PKG_ROOT). */
export const OUTPUT_FILES = [
  'openapi.yaml',
  'generated/openapi.d.ts',
  'generated/endpoints.json',
] as const;
export type OutputFile = (typeof OUTPUT_FILES)[number];
