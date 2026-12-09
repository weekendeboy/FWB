import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ['**/*.occt.test.ts'],
      testTimeout: 240000,
      hookTimeout: 120000,
      maxWorkers: 2,
    },
  })
);
