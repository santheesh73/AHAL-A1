import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, loadEnv } from 'vite';

// `@ahal/source` resolves workspace packages (here @ahal/contracts) to their TypeScript sources, so the
// dashboard never needs a prior contracts build (same condition the backend tooling uses).
export default defineConfig(({ command, mode }) => {
  // Builds default to the live API (src/lib/env.ts). The dev server stays on MSW mocks unless
  // VITE_API_MODE is set (shell or .env), e.g. `VITE_API_MODE=live pnpm dev` against scripts/live-stack.sh.
  if (
    command === 'serve' &&
    !process.env.VITE_API_MODE &&
    !loadEnv(mode, process.cwd(), 'VITE_').VITE_API_MODE
  ) {
    process.env.VITE_API_MODE = 'mock';
  }
  return {
    plugins: [
      tanstackRouter({
        target: 'react',
        autoCodeSplitting: true,
        routesDirectory: './src/routes',
        generatedRouteTree: './src/routeTree.gen.ts',
        // Route-level tests live next to the routes; they are not routes.
        routeFileIgnorePattern: '\\.test\\.tsx?$',
      }),
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
      conditions: ['@ahal/source', ...defaultClientConditions],
    },
    server: {
      port: 5173,
      strictPort: true,
      fs: { allow: ['.', '../shared/contracts'] },
    },
    preview: { port: 4173, strictPort: true },
    build: {
      target: 'es2022',
      sourcemap: true,
    },
  };
});
