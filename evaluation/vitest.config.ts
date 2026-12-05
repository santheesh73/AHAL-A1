import { unitConfig } from '@ahal/vitest-config';

export default unitConfig({
  coverage: true,
  coverageInclude: ['harness/**/*.ts', 'baselines/**/*.ts', 'mutation/**/*.ts'],
});
