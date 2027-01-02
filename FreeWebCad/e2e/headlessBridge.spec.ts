import { test, expect, type Page } from '@playwright/test';

async function gotoAndWaitForHeadless(page: Page, url = '/'): Promise<void> {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.fwcHeadless), { timeout: 60_000 });
}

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

    await gotoAndWaitForHeadless(page, '/');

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
        const reportAfterBatch = api.lastReport() as { finalRevision?: string; ok?: boolean } | null;
        const snap = await api.snapshot({ scope: 'part' });
        const reportAfterSnap = api.lastReport() as { scope?: string; part?: { faceCount?: number } } | null;
        const syncRes = await api.syncToViewport({ timeoutMs: 30_000, autoFit: true });
        await api.setCameraView('iso');
        await api.setCameraView('front');
        const reportAfterSyncAndCam = api.lastReport() as { scope?: string; part?: { faceCount?: number } } | null;
        return {
          ready,
          manifestVersion: manifest.manifestVersion,
          manifestHasLastReportDoc: Boolean(manifest.windowApi.part.lastReport),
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
          reportAfterBatchOk: reportAfterBatch?.ok,
          reportAfterBatchFinalRev: reportAfterBatch?.finalRevision,
          reportAfterSnapScope: reportAfterSnap?.scope,
          reportAfterSyncAndCamScope: reportAfterSyncAndCam?.scope,
          reportAfterSyncAndCamFaceCount: reportAfterSyncAndCam?.part?.faceCount,
          syncRes,
        };
      },
      { padCmd: PAD_BOX_COMMAND, filletCmd: FILLET_TOP_RIGHT_COMMAND }
    );

    expect(result.ready).toBe(true);
    expect(result.manifestVersion).toBe('1.0');
    expect(result.manifestHasLastReportDoc).toBe(true);
    expect(result.manifestPartCount).toBeGreaterThanOrEqual(25);
    expect(result.manifestAsmCount).toBeGreaterThanOrEqual(9);
    expect(result.manifestBytes).toBeLessThan(48_000);
    expect(result.previewMode).toBe('PREVIEW');
    expect(result.previewRevision).toBe('rev-0');
    expect(result.snapOk).toBe(true);
    expect(result.snapFaceCount).toBeGreaterThan(0);
    expect(result.hasPadSchema).toBe(true);
    expect(result.hasFilletSchema).toBe(true);
    expect(result.initRevision).toBe('rev-0');
    expect(result.batchOk, result.batchError).toBe(true);
    expect(result.finalRevision).toBe('rev-2');
    expect(result.reportAfterBatchOk).toBe(true);
    expect(result.reportAfterBatchFinalRev).toBe('rev-2');
    expect(result.reportAfterSnapScope).toBe('part');
    expect(result.reportAfterSyncAndCamScope).toBe('part');
    expect(result.reportAfterSyncAndCamFaceCount).toBe(result.snapFaceCount);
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
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await gotoAndWaitForHeadless(page, '/?headless=1');

    const drawer = page.getByTestId('headless-debug-drawer');
    const output = page.getByTestId('headless-json-output');
    const input = page.getByTestId('headless-json-input');
    await expect(drawer).toBeVisible();

    const readJsonOutput = async (): Promise<Record<string, unknown>> => {
      const text = await output.textContent();
      return JSON.parse(text ?? '{}') as Record<string, unknown>;
    };

    // 0. Manifest summary visible + output copy initially disabled + manifest copy outputs compact manifest
    await expect(page.getByTestId('headless-btn-copy-output')).toBeDisabled();
    await expect(page.getByTestId('headless-manifest-summary')).toContainText('bottom-center (0,0,0)');
    await page.getByTestId('headless-btn-copy-manifest').click();
    await expect(output).toContainText('"manifestVersion": "1.0"');
    await expect(page.getByTestId('headless-btn-copy-output')).toBeEnabled();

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

    // 4. Inspect (6 faces) + one-click copy full report JSON to clipboard
    await page.getByTestId('headless-btn-inspect').click();
    await expect(output).toContainText('"truncatedFaces": false', { timeout: 30_000 });
    await expect(output).toContainText('"faceCount": 6');
    const fullInspectText = (await output.textContent()) ?? '';
    await page.getByTestId('headless-btn-copy-output').click();
    await expect(page.getByTestId('headless-btn-copy-output')).toContainText('已複製');
    await expect(page.getByTestId('headless-output-copy-status')).toContainText('Copied JSON');
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText.replace(/\r\n/g, '\n')).toBe(fullInspectText.replace(/\r\n/g, '\n'));
    const copiedInspectJson = JSON.parse(clipboardText) as { part?: { faceCount?: number }; faceCount?: number };
    expect(copiedInspectJson.part?.faceCount ?? copiedInspectJson.faceCount).toBe(6);
    const apiInspectReport = await page.evaluate(() => window.fwcHeadless?.lastReport() ?? null);
    expect(apiInspectReport).toEqual(copiedInspectJson);
    await expect(output).toHaveText(fullInspectText);

    // 5. Sync to 3D viewport (also verifies stale copy status clears on new output & lastReport stays Inspect)
    await page.getByTestId('headless-btn-sync').click();
    await expect(output).toContainText('"synced": true', { timeout: 30_000 });
    await expect(page.getByTestId('headless-output-copy-status')).toHaveCount(0);
    const apiReportAfterSync = await page.evaluate(() => window.fwcHeadless?.lastReport() ?? null);
    expect(apiReportAfterSync).toEqual(copiedInspectJson);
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

  test('Test 3: all manifest examples pass Preview in real browser (incl. position-only initialTransform)', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await gotoAndWaitForHeadless(page, '/');

    const results = await page.evaluate(async () => {
      const api = window.fwcHeadless;
      if (!api) {
        throw new Error('window.fwcHeadless is not mounted');
      }
      await api.whenReady(60_000);
      const manifest = api.manifest();

      // Part examples: preview Batch 1 reference geometry on rev-0, preview PAD on rev-0, commit PAD to rev-1, preview FILLET/SPLIT/MIRROR on rev-1
      await api.init();
      const b1Previews = [] as Array<{ key: string; ok: boolean; mode: string; rev: string; error?: string }>;
      for (const key of [
        'partDatumPlane',
        'partDatumLine',
        'partDatumPoint',
        'partHelix',
        'partMeasure',
        'partGlobalVariable',
      ] as const) {
        const res = await api.preview(manifest.examples[key]);
        b1Previews.push({
          key,
          ok: res.ok,
          mode: res.mode,
          rev: res.newRevision,
          ...(res.error ? { error: `${res.error.code}: ${res.error.message}` } : {}),
        });
      }
      const padPreview = await api.preview(manifest.examples.partPad);
      const padCommit = await api.commit(manifest.examples.partPad);
      const filletPreview = await api.preview(manifest.examples.partFillet);
      const splitPreview = await api.preview({ ...manifest.examples.partSplit, baseRevision: 'rev-1' });
      const mirrorPreview = await api.preview({ ...manifest.examples.partMirror, baseRevision: 'rev-1' });
      const draftAnalysisPreview = await api.preview({
        ...manifest.examples.partDraftAnalysis,
        baseRevision: 'rev-1',
      });

      // Part pattern batch example: all-PREVIEW on rev-0 (no side-effect), then COMMIT
      await api.init();
      const patternBatchPreview = await api.executeBatch(
        manifest.examples.partPatternBatch.commands.map((cmd: Record<string, unknown>) => ({
          ...cmd,
          mode: 'PREVIEW',
        })),
        { atomic: true, autoChainRevision: true }
      );
      const patternBatchCommit = await api.executeBatch(manifest.examples.partPatternBatch.commands, {
        atomic: true,
        autoChainRevision: true,
      });

      // Assembly examples: preview standalone commands (incl. position-only initialTransform)
      api.asm.resetRevision();
      const asmCmds = manifest.examples.assemblyBatch.commands as Array<Record<string, unknown>>;
      const asmPreviews: Array<{ commandId: string; ok: boolean; mode: string; error?: string }> = [];

      for (const cmd of asmCmds) {
        const op = cmd.operation as Record<string, unknown>;
        if (JSON.stringify(op).includes('"$ref"')) continue;
        const res = await api.preview({ ...cmd, baseRevision: api.asm.getRevision() });
        asmPreviews.push({
          commandId: String(cmd.commandId),
          ok: res.ok,
          mode: res.mode,
          ...(res.error ? { error: `${res.error.code}: ${res.error.message}` } : {}),
        });
      }

      // Position-only initialTransform (omitted rotation) must default to identity and pass Preview
      const padExample = asmCmds.find((c) => c.commandId === 'step2_pad');
      const padOp = padExample?.operation as Record<string, unknown>;
      const padTransform = padOp.initialTransform as { position: { x: number; y: number; z: number } };
      const posOnlyPreview = await api.preview({
        ...padExample,
        commandId: 'e2e_pos_only_preview',
        baseRevision: api.asm.getRevision(),
        operation: {
          ...padOp,
          initialTransform: { position: padTransform.position },
        },
      });

      const asmClearancePreview = await api.preview({
        ...manifest.examples.asmCheckClearance,
        baseRevision: api.asm.getRevision(),
      });
      const asmExplodePreview = await api.preview({
        ...manifest.examples.asmExplode,
        baseRevision: api.asm.getRevision(),
      });

      return {
        b1Previews,
        padPreview: { ok: padPreview.ok, mode: padPreview.mode, rev: padPreview.newRevision, error: padPreview.error },
        padCommit: { ok: padCommit.ok, rev: padCommit.newRevision, error: padCommit.error },
        filletPreview: { ok: filletPreview.ok, mode: filletPreview.mode, rev: filletPreview.newRevision, error: filletPreview.error },
        splitPreview: { ok: splitPreview.ok, mode: splitPreview.mode, rev: splitPreview.newRevision, error: splitPreview.error },
        mirrorPreview: { ok: mirrorPreview.ok, mode: mirrorPreview.mode, rev: mirrorPreview.newRevision, error: mirrorPreview.error },
        draftAnalysisPreview: {
          ok: draftAnalysisPreview.ok,
          mode: draftAnalysisPreview.mode,
          rev: draftAnalysisPreview.newRevision,
          error: draftAnalysisPreview.error,
        },
        patternBatchPreview: {
          ok: patternBatchPreview.ok,
          finalRevision: patternBatchPreview.finalRevision,
          lastMode: patternBatchPreview.results[patternBatchPreview.results.length - 1]?.mode,
          error: patternBatchPreview.error,
        },
        patternBatchCommit: {
          ok: patternBatchCommit.ok,
          finalRevision: patternBatchCommit.finalRevision,
          solidCount: patternBatchCommit.results[patternBatchCommit.results.length - 1]?.evidence?.solidCount,
          error: patternBatchCommit.error,
        },
        asmPreviews,
        asmClearancePreview: {
          ok: asmClearancePreview.ok,
          mode: asmClearancePreview.mode,
          rev: asmClearancePreview.newRevision,
          error: asmClearancePreview.error,
        },
        asmExplodePreview: {
          ok: asmExplodePreview.ok,
          mode: asmExplodePreview.mode,
          rev: asmExplodePreview.newRevision,
          error: asmExplodePreview.error,
        },
        posOnlyPreview: {
          ok: posOnlyPreview.ok,
          mode: posOnlyPreview.mode,
          rev: posOnlyPreview.newRevision,
          error: posOnlyPreview.error,
        },
      };
    });

    for (const item of results.b1Previews) {
      expect(item.ok, `${item.key}: ${item.error ?? ''}`).toBe(true);
      expect(item.mode).toBe('PREVIEW');
      expect(item.rev).toBe('rev-0');
    }
    expect(results.padPreview.ok, JSON.stringify(results.padPreview.error)).toBe(true);
    expect(results.padPreview.mode).toBe('PREVIEW');
    expect(results.padPreview.rev).toBe('rev-0');
    expect(results.padCommit.ok, JSON.stringify(results.padCommit.error)).toBe(true);
    expect(results.padCommit.rev).toBe('rev-1');
    expect(results.filletPreview.ok, JSON.stringify(results.filletPreview.error)).toBe(true);
    expect(results.filletPreview.mode).toBe('PREVIEW');
    expect(results.filletPreview.rev).toBe('rev-1');
    expect(results.splitPreview.ok, JSON.stringify(results.splitPreview.error)).toBe(true);
    expect(results.splitPreview.mode).toBe('PREVIEW');
    expect(results.splitPreview.rev).toBe('rev-1');
    expect(results.mirrorPreview.ok, JSON.stringify(results.mirrorPreview.error)).toBe(true);
    expect(results.mirrorPreview.mode).toBe('PREVIEW');
    expect(results.mirrorPreview.rev).toBe('rev-1');
    expect(results.draftAnalysisPreview.ok, JSON.stringify(results.draftAnalysisPreview.error)).toBe(true);
    expect(results.draftAnalysisPreview.mode).toBe('PREVIEW');
    expect(results.draftAnalysisPreview.rev).toBe('rev-1');
    expect(results.patternBatchPreview.ok, JSON.stringify(results.patternBatchPreview.error)).toBe(true);
    expect(results.patternBatchPreview.finalRevision).toBe('rev-0');
    expect(results.patternBatchPreview.lastMode).toBe('PREVIEW');
    expect(results.patternBatchCommit.ok, JSON.stringify(results.patternBatchCommit.error)).toBe(true);
    expect(results.patternBatchCommit.finalRevision).toBe('rev-3');
    expect(results.patternBatchCommit.solidCount).toBe(1);

    expect(results.asmPreviews.length).toBeGreaterThanOrEqual(4);
    for (const item of results.asmPreviews) {
      expect(item.ok, `${item.commandId}: ${item.error ?? ''}`).toBe(true);
      expect(item.mode).toBe('PREVIEW');
    }
    expect(results.asmClearancePreview.ok, JSON.stringify(results.asmClearancePreview.error)).toBe(true);
    expect(results.asmClearancePreview.mode).toBe('PREVIEW');
    expect(results.asmExplodePreview.ok, JSON.stringify(results.asmExplodePreview.error)).toBe(true);
    expect(results.asmExplodePreview.mode).toBe('PREVIEW');

    expect(results.posOnlyPreview.ok, JSON.stringify(results.posOnlyPreview.error)).toBe(true);
    expect(results.posOnlyPreview.mode).toBe('PREVIEW');
    expect(pageErrors).toEqual([]);
  });

  test('Test 4: EXPORT (STL/OBJ/GLB/STEP with blobUrl) + EDIT_FEATURE/SUPPRESS/UNSUPPRESS/DELETE_FEATURE + ASM_EXPORT', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await gotoAndWaitForHeadless(page, '/');

    const summary = await page.evaluate(
      async ({ padCmd, filletCmd }) => {
        const api = window.fwcHeadless;
        if (!api) {
          throw new Error('window.fwcHeadless is not mounted');
        }
        await api.whenReady(60_000);
        await api.init();

        const batch = await api.executeBatch([padCmd, filletCmd], {
          atomic: true,
          autoChainRevision: true,
        });
        if (!batch.ok) {
          throw new Error(`Setup failed: ${batch.error?.message}`);
        }

        // 1. Part EXPORT across all 4 formats + fetch blobUrl
        const exports: Record<
          string,
          { ok: boolean; rev: string; byteLength: number; blobSize: number; hasBlobUrl: boolean }
        > = {};
        for (const format of ['STL', 'OBJ', 'GLB', 'STEP'] as const) {
          const res = await api.execute({
            schemaVersion: '1.0',
            commandId: `e2e-exp-${format}`,
            baseRevision: 'rev-2',
            mode: 'COMMIT',
            operation: { type: 'EXPORT', format, delivery: 'BOTH' },
          });
          const blobUrl = res.data?.blobUrl as string | undefined;
          let blobSize = 0;
          if (blobUrl) {
            const fetched = await fetch(blobUrl);
            blobSize = (await fetched.arrayBuffer()).byteLength;
          }
          exports[format] = {
            ok: res.ok,
            rev: res.newRevision,
            byteLength: (res.data?.byteLength as number) ?? 0,
            blobSize,
            hasBlobUrl: typeof blobUrl === 'string' && blobUrl.startsWith('blob:'),
          };
        }

        // 2. EDIT_FEATURE PAD depth 20 -> 30
        const editRes = await api.commit({
          schemaVersion: '1.0',
          commandId: 'e2e-edit-pad',
          baseRevision: 'rev-2',
          operation: {
            type: 'EDIT_FEATURE',
            featureId: 'pad-e2e-box',
            params: { depth: 30 },
          },
        });

        // 3. SUPPRESS + UNSUPPRESS fillet
        const supRes = await api.commit({
          schemaVersion: '1.0',
          commandId: 'e2e-suppress-fillet',
          baseRevision: editRes.newRevision,
          operation: { type: 'SUPPRESS', featureId: 'fillet-e2e-r2' },
        });
        const unsupRes = await api.commit({
          schemaVersion: '1.0',
          commandId: 'e2e-unsuppress-fillet',
          baseRevision: supRes.newRevision,
          operation: { type: 'UNSUPPRESS', featureId: 'fillet-e2e-r2' },
        });

        // 4. DELETE_FEATURE leaf fillet
        const delRes = await api.commit({
          schemaVersion: '1.0',
          commandId: 'e2e-delete-fillet',
          baseRevision: unsupRes.newRevision,
          operation: { type: 'DELETE_FEATURE', featureId: 'fillet-e2e-r2' },
        });

        // 5. Assembly create + 2 boxes + ASM_EXPORT GLB & STL
        api.asm.resetRevision();
        const asmBatch = await api.executeBatch(
          [
            {
              schemaVersion: '1.0',
              commandId: 'a0',
              baseRevision: 'rev-0',
              mode: 'COMMIT',
              operation: { type: 'ASM_CREATE', name: 'E2EExportAsm' },
            },
            {
              schemaVersion: '1.0',
              commandId: 'a1',
              baseRevision: 'rev-1',
              mode: 'COMMIT',
              operation: {
                type: 'ASM_INSERT',
                name: 'Box1',
                fixed: true,
                source: {
                  kind: 'PRIMITIVE',
                  spec: { kind: 'box', width: 20, height: 10, depth: 20 },
                },
              },
            },
            {
              schemaVersion: '1.0',
              commandId: 'a2',
              baseRevision: 'rev-2',
              mode: 'COMMIT',
              operation: {
                type: 'ASM_INSERT',
                name: 'Box2',
                initialTransform: {
                  position: { x: 25, y: 0, z: 0 },
                  rotation: { x: 0, y: 0, z: 0, w: 1 },
                },
                source: {
                  kind: 'PRIMITIVE',
                  spec: { kind: 'box', width: 10, height: 10, depth: 10 },
                },
              },
            },
            {
              schemaVersion: '1.0',
              commandId: 'a3',
              baseRevision: 'rev-3',
              mode: 'COMMIT',
              operation: { type: 'ASM_EXPORT', format: 'GLB', delivery: 'BOTH' },
            },
          ],
          { atomic: true, autoChainRevision: true }
        );

        const asmExpStep = asmBatch.results[3];
        return {
          exports,
          editOk: editRes.ok,
          editVol: editRes.evidence?.volume,
          supVol: supRes.evidence?.volume,
          unsupVol: unsupRes.evidence?.volume,
          delOk: delRes.ok,
          delVol: delRes.evidence?.volume,
          asmOk: asmBatch.ok,
          asmFinalRev: asmBatch.finalRevision,
          asmExpOk: asmExpStep?.ok,
          asmExpByteLength: asmExpStep?.data?.byteLength,
          asmExpHasBlob: typeof asmExpStep?.data?.blobUrl === 'string',
        };
      },
      { padCmd: PAD_BOX_COMMAND, filletCmd: FILLET_TOP_RIGHT_COMMAND }
    );

    for (const fmt of ['STL', 'OBJ', 'GLB', 'STEP']) {
      const entry = summary.exports[fmt];
      expect(entry.ok, fmt).toBe(true);
      expect(entry.rev, fmt).toBe('rev-2');
      expect(entry.byteLength, fmt).toBeGreaterThan(20);
      expect(entry.hasBlobUrl, fmt).toBe(true);
      expect(entry.blobSize, fmt).toBe(entry.byteLength);
    }

    expect(summary.editOk).toBe(true);
    expect(summary.editVol).toBeGreaterThan(11_800);
    expect(summary.editVol).toBeLessThan(12_000);
    expect(summary.supVol).toBeCloseTo(12_000, 0);
    expect(summary.unsupVol).toBeCloseTo(summary.editVol!, 1);
    expect(summary.delOk).toBe(true);
    expect(summary.delVol).toBeCloseTo(12_000, 0);
    expect(summary.asmOk).toBe(true);
    expect(summary.asmFinalRev).toBe('rev-3'); // ASM_EXPORT is read-only
    expect(summary.asmExpOk).toBe(true);
    expect(summary.asmExpByteLength).toBeGreaterThan(50);
    expect(summary.asmExpHasBlob).toBe(true);
    expect(pageErrors).toEqual([]);
  });
});
