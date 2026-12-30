import { test, expect } from '@playwright/test';

interface ManifestJson {
  display: string;
  start_url: string;
  scope: string;
  icons: Array<{ src: string; sizes: string; type: string }>;
}

test.describe('Tablet Phase 4: PWA metadata, no Service Worker & WebGL Context recovery', () => {
  test('exposes safe-area PWA meta tags, valid manifest/icons, and zero Service Workers', async ({
    page,
    request,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');

    const viewportContent = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewportContent).toContain('viewport-fit=cover');

    const appleCapable = await page
      .locator('meta[name="apple-mobile-web-app-capable"]')
      .getAttribute('content');
    expect(appleCapable).toBe('yes');

    const statusBarStyle = await page
      .locator('meta[name="apple-mobile-web-app-status-bar-style"]')
      .getAttribute('content');
    expect(statusBarStyle).toBe('black');
    expect(statusBarStyle).not.toBe('black-translucent');

    const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(manifestHref).toBeTruthy();

    const manifestUrl = new URL(manifestHref!, page.url()).toString();
    const manifestResp = await request.get(manifestUrl);
    expect(manifestResp.status()).toBe(200);

    const manifest = (await manifestResp.json()) as ManifestJson;
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

    for (const icon of manifest.icons) {
      const iconUrl = new URL(icon.src, manifestUrl).toString();
      const iconResp = await request.get(iconUrl);
      expect(iconResp.status(), `icon ${icon.src} should return HTTP 200`).toBe(200);
    }

    const swCount = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return 0;
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.length;
    });
    expect(swCount).toBe(0);
    expect(pageErrors).toHaveLength(0);
  });

  test('recovers cleanly from webglcontextlost and webglcontextrestored without pageerror', async ({
    page,
  }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.goto('/');

    // 等待 Three.js 場景與測試橋樑就緒
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), null, {
      timeout: 15000,
    });

    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();

    const lostResult = await page.evaluate(() => {
      const target = document.querySelector('canvas');
      if (!target) {
        return { found: false, defaultPrevented: false, bridgeLost: undefined };
      }
      const ev = new Event('webglcontextlost', { cancelable: true });
      target.dispatchEvent(ev);
      const bridge = window.__test_bridge__ as { isWebGLContextLost?: boolean } | undefined;
      return {
        found: true,
        defaultPrevented: ev.defaultPrevented,
        bridgeLost: bridge?.isWebGLContextLost,
      };
    });

    expect(lostResult.found).toBe(true);
    expect(lostResult.defaultPrevented).toBe(true);
    expect(lostResult.bridgeLost).toBe(true);

    const overlay = page.getByTestId('webgl-context-lost-overlay');
    await expect(overlay).toBeVisible({ timeout: 5000 });

    await page.evaluate(() => {
      const target = document.querySelector('canvas');
      target?.dispatchEvent(new Event('webglcontextrestored'));
    });

    await expect(overlay).toBeHidden({ timeout: 5000 });

    const bridgeLostAfterRestore = await page.evaluate(() => {
      const bridge = window.__test_bridge__ as { isWebGLContextLost?: boolean } | undefined;
      return bridge?.isWebGLContextLost;
    });
    expect(bridgeLostAfterRestore).toBe(false);
    expect(pageErrors).toHaveLength(0);
  });
});
