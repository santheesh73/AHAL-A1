import { unitConfig } from '@ahal/vitest-config';

// The pure mining modules carry the same ≥ 90% line gate as backend/core.
export default unitConfig({ coverage: true, coverageInclude: ['src/pure/**/*.ts'] });
