import { defineConfig, mergeConfig } from 'vitest/config';

import viteConfig from './vite.config';

export default defineConfig((configEnv) =>
  mergeConfig(viteConfig(configEnv), {
    define: { __AHAL_MOCKS__: 'true' },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      css: false,
      restoreMocks: true,
      env: { VITE_API_MODE: 'mock', VITE_API_BASE_URL: 'http://localhost:4000' },
    },
  }),
);
