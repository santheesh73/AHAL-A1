/** False in live builds, which contain no mock code (vite.config.ts). Guard every `@/mocks` import with it. */
declare const __AHAL_MOCKS__: boolean;
