import { unitConfig } from '@ahal/vitest-config';

export default unitConfig({
  coverage: true,
  provideFiles: {
    runtimeWasm: 'node_modules/web-tree-sitter/web-tree-sitter.wasm',
    typescriptWasm: 'node_modules/tree-sitter-typescript/tree-sitter-typescript.wasm',
    tsxWasm: 'node_modules/tree-sitter-typescript/tree-sitter-tsx.wasm',
  },
  provideTrees: { fixtures: '../fixtures' },
});
