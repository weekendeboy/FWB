import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['**/*.occt.stress.test.ts'],
      testTimeout: 600000,
      hookTimeout: 120000,
      maxWorkers: 2,
    },
  })
);
