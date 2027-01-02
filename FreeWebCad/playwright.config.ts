import { defineConfig, devices } from '@playwright/test';

/**
 * FreeWebCad Playwright 端對端測試配置
 * 
 * 考量 Three.js 3D Viewport 與 OpenCASCADE / PlaneGCS WASM 幾何核心特性：
 * 1. webServer timeout 設定為 120 秒 (120000ms)，確保 Vite 編譯與重型依賴加載不逾時。
 * 2. 預設 headless: true，完全在背景執行，不干擾使用者滑鼠鍵盤操作。
 * 3. 注入 Chromium WebGL 啟動參數以支援 3D 渲染測試。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60 * 1000,
  expect: {
    timeout: 10 * 1000,
  },
  fullyParallel: false, // 雖已啟用實體 GPU (D3D11) 渲染，雙工 WASM 幾何運算與相機動態仍受單機 CPU 競爭影響（實測 302-1 雙工 6.5m 慢於單工 4.4m 且易使相機邊界超時），維持 workers: 1 最快最穩
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:3000',
    headless: true, // 背景無頭模式，不干擾實體滑鼠與鍵盤
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 800 },
    screenshot: 'only-on-failure',
    video:
      process.env.PW_VIDEO === 'on'
        ? { mode: 'on', size: { width: 1280, height: 800 } }
        : 'retain-on-failure',
    trace: 'retain-on-failure',
    launchOptions: {
      args: [
        '--use-gl=angle',
        ...(process.env.CI && process.platform === 'linux'
          ? ['--use-angle=swiftshader']
          : ['--use-angle=d3d11', '--enable-gpu']),
        '--enable-webgl',
        '--ignore-gpu-blocklist',
      ],
    },
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: ['**/tablet/**'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'tablet-landscape',
      testMatch: /tablet\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1194, height: 834 },
        hasTouch: true,
        isMobile: false,
      },
    },
    {
      name: 'tablet-portrait',
      testMatch: /tablet\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 834, height: 1194 },
        hasTouch: true,
        isMobile: false,
      },
    },
  ],
  webServer: {
    command:
      process.env.PW_USE_PREVIEW === '1'
        ? `"${process.execPath}" ./node_modules/vite/bin/vite.js preview --port 3000 --host 127.0.0.1 --strictPort`
        : `"${process.execPath}" ./node_modules/vite/bin/vite.js --port 3000 --host 127.0.0.1`,
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000, // 至少 2 分鐘 (120000ms)
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
