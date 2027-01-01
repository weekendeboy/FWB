import { test, expect } from '@playwright/test';

const PAD_BOX_COMMAND = {
  schemaVersion: '1.0',
  commandId: 'e2e-pad-box',
  baseRevision: 'rev-0',
  mode: 'COMMIT',
  operation: {
    type: 'PAD',
    featureId: 'pad-e2e-box',
    plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
    profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 20 },
    depth: 20,
  },
};

const FILLET_TOP_RIGHT_COMMAND = {
  schemaVersion: '1.0',
  commandId: 'e2e-fillet-r2',
  baseRevision: 'rev-1',
  mode: 'COMMIT',
  operation: {
    type: 'FILLET',
    featureId: 'fillet-e2e-r2',
    mode: 'CONSTANT',
    radius: 2,
    targets: [
      {
        kind: 'GEOMETRY_QUERY',
        subType: 'EDGE',
        cardinality: 'SINGLE',
        query: {
          curveType: 'LINE',
          adjacentFaceNormals: [
            { x: 0, y: 1, z: 0 },
            { x: 1, y: 0, z: 0 },
          ],
        },
      },
    ],
  },
};

test.describe('Phase 5 Headless Browser AI Bridge (window.fwcHeadless & DOM Drawer)', () => {
  test('Test 1: window.fwcHeadless full loop (init -> batch PAD+FILLET -> syncToViewport -> setCameraView)', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    const result = await page.evaluate(
      async ({ padCmd, filletCmd }) => {
        const api = window.fwcHeadless;
        if (!api) {
          throw new Error('window.fwcHeadless is not mounted');
        }
        const ready = await api.whenReady(60_000);
        const manifest = api.manifest();
        const schemaJson = JSON.stringify(api.getSchema());
        const initRes = await api.init();
        const previewRes = await api.preview(padCmd);
        const batchRes = await api.executeBatch([padCmd, filletCmd], {
          atomic: true,
          autoChainRevision: true,
        });
        const snap = await api.snapshot({ scope: 'part' });
        const syncRes = await api.syncToViewport({ timeoutMs: 30_000, autoFit: true });
        await api.setCameraView('iso');
        await api.setCameraView('front');
        return {
          ready,
          manifestVersion: manifest.manifestVersion,
          manifestPartCount: manifest.operations.part.length,
          manifestAsmCount: manifest.operations.assembly.length,
          manifestBytes: JSON.stringify(manifest).length,
          previewMode: previewRes.mode,
          previewRevision: previewRes.newRevision,
          snapOk: snap.ok,
          snapFaceCount: snap.part?.faceCount ?? 0,
          hasPadSchema: schemaJson.includes('PAD'),
          hasFilletSchema: schemaJson.includes('FILLET'),
          initRevision: initRes.revision,
          batchOk: batchRes.ok,
          finalRevision: batchRes.finalRevision,
          lastEvidenceValid: batchRes.results[batchRes.results.length - 1]?.evidence?.valid,
          lastVolume: batchRes.results[batchRes.results.length - 1]?.evidence?.volume,
          batchError: batchRes.error?.message,
          syncRes,
        };
      },
      { padCmd: PAD_BOX_COMMAND, filletCmd: FILLET_TOP_RIGHT_COMMAND }
    );

    expect(result.ready).toBe(true);
    expect(result.manifestVersion).toBe('1.0');
    expect(result.manifestPartCount).toBeGreaterThanOrEqual(9);
    expect(result.manifestAsmCount).toBeGreaterThanOrEqual(8);
    expect(result.manifestBytes).toBeLessThan(25_000);
    expect(result.previewMode).toBe('PREVIEW');
    expect(result.previewRevision).toBe('rev-0');
    expect(result.snapOk).toBe(true);
    expect(result.snapFaceCount).toBeGreaterThan(0);
    expect(result.hasPadSchema).toBe(true);
    expect(result.hasFilletSchema).toBe(true);
    expect(result.initRevision).toBe('rev-0');
    expect(result.batchOk, result.batchError).toBe(true);
    expect(result.finalRevision).toBe('rev-2');
    expect(result.lastEvidenceValid).toBe(true);
    expect(result.lastVolume).toBeGreaterThan(7900);
    expect(result.lastVolume).toBeLessThan(8000);
    expect(result.syncRes.ok).toBe(true);
    expect(result.syncRes.synced).toBe(true);
    expect(result.syncRes.featureCount).toBeGreaterThanOrEqual(3);

    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(100);
    expect(box!.height).toBeGreaterThan(100);
    expect(pageErrors).toEqual([]);
  });

  test('Test 2: DOM-only Agent full loop via ?headless=1 drawer (no window.fwcHeadless calls)', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/?headless=1');

    const drawer = page.getByTestId('headless-debug-drawer');
    const output = page.getByTestId('headless-json-output');
    const input = page.getByTestId('headless-json-input');
    await expect(drawer).toBeVisible();

    const readJsonOutput = async (): Promise<Record<string, unknown>> => {
      const text = await output.textContent();
      return JSON.parse(text ?? '{}') as Record<string, unknown>;
    };

    // 0. Manifest summary visible + copy button outputs compact manifest
    await expect(page.getByTestId('headless-manifest-summary')).toContainText('bottom-center (0,0,0)');
    await page.getByTestId('headless-btn-copy-manifest').click();
    await expect(output).toContainText('"manifestVersion": "1.0"');

    // 1. Schema button displays compact manifest
    await page.getByTestId('headless-btn-schema').click();
    await expect(output).toContainText('"schemaVersion"');

    // 2. Init (first WASM load may take several seconds)
    await page.getByTestId('headless-btn-init').click();
    await expect(output).toContainText('"revision": "rev-0"', { timeout: 60_000 });

    // 3. Commit PAD 20x20x20
    await input.fill(JSON.stringify(PAD_BOX_COMMAND, null, 2));
    await page.getByTestId('headless-btn-commit').click();
    await expect(output).toContainText('"newRevision": "rev-1"', { timeout: 30_000 });
    const commitJson = await readJsonOutput();
    expect(commitJson.ok).toBe(true);
    expect(commitJson.newRevision).toBe('rev-1');

    // 4. Inspect (6 faces)
    await page.getByTestId('headless-btn-inspect').click();
    await expect(output).toContainText('"faceCount": 6', { timeout: 30_000 });

    // 5. Sync to 3D viewport
    await page.getByTestId('headless-btn-sync').click();
    await expect(output).toContainText('"synced": true', { timeout: 30_000 });
    const syncJson = await readJsonOutput();
    expect(syncJson.ok).toBe(true);
    expect(syncJson.synced).toBe(true);

    // 6. Camera view ISO
    await page.getByTestId('headless-view-iso').click();
    await expect(output).toContainText('"cameraView": "iso"', { timeout: 15_000 });

    // 7. Rollback to rev-0
    await input.fill('rev-0');
    await page.getByTestId('headless-btn-rollback').click();
    await expect(output).toContainText('"revision": "rev-0"', { timeout: 30_000 });
    const rbJson = await readJsonOutput();
    expect(rbJson.ok).toBe(true);
    expect(rbJson.revision).toBe('rev-0');

    expect(pageErrors).toEqual([]);
  });
});
