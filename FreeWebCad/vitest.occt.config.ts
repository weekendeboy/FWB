import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

const envMaxWorkers = Number(process.env.FWC_OCCT_MAX_WORKERS);
const maxWorkers =
  Number.isInteger(envMaxWorkers) && envMaxWorkers >= 1
    ? Math.min(8, envMaxWorkers)
    : 2;

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['**/*.occt.test.ts'],
      testTimeout: 240000,
      hookTimeout: 120000,
      maxWorkers,
    },
  })
);
