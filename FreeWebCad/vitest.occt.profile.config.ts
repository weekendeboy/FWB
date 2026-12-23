import { defineConfig, mergeConfig } from 'vitest/config';
import occtConfig from './vitest.occt.config';

export default mergeConfig(
  occtConfig,
  defineConfig({
    test: {
      setupFiles: ['src/workers/__tests__/helpers/profilerVitestSetup.ts'],
      maxWorkers: 1,
    },
  })
);
