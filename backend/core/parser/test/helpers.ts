import { inject } from 'vitest';

import { createParser, extractSites, type FileSites, type TsParser } from '../src/index.js';

declare module 'vitest' {
  export interface ProvidedContext {
    runtimeWasm: string;
    typescriptWasm: string;
    tsxWasm: string;
  }
}

const bytes = (key: 'runtimeWasm' | 'typescriptWasm' | 'tsxWasm') =>
  new Uint8Array(Buffer.from(inject(key), 'base64'));

let parser: Promise<TsParser> | undefined;

export const getParser = (): Promise<TsParser> =>
  (parser ??= createParser({
    runtime: bytes('runtimeWasm'),
    typescript: bytes('typescriptWasm'),
    tsx: bytes('tsxWasm'),
  }));

export async function sitesOf(path: string, text: string): Promise<FileSites> {
  const tree = (await getParser()).parse(path, text);
  if (!tree) throw new Error('parse returned null');
  return extractSites(path, tree);
}
