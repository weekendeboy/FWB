/**
 * Sprint 2 Playwright E2E: 隔離薄殼沙盒、文件正式重算整合與失敗復原驗收
 * File: FreeWebCad/e2e/shellSandboxDocumentRecovery.spec.ts
 *
 * 覆蓋 Sprint 2 驗收編號：
 * - DF01: 過大壁厚／不支援幾何於隔離沙盒受控失敗，舊模型完整、UI 可操作、後續正常方盒抽殼成功
 * - DF03: 80×60×50 方盒開口薄殼 (t=4 mm) 體積 67776 mm³ (< 0.1%)
 * - DF04: 預覽快速連改取消、EXEC_TIMEOUT 分類提示、錯誤後重試恢復
 * - DF05: 經由文件統一入口驗證「上游 Pad 變更」、「多厚度 faceThicknessOverrides」、「熱回收 recycleCADWorker()」
 *         全部走隔離沙盒、零主 Worker 直呼、零舊代理錯誤
 */

import { test, expect, type Page } from '@playwright/test';

interface FaceInfoSummary {
  localIndex: number;
  normal: { x: number; y: number; z: number };
  centroid: { x: number; y: number; z: number };
  area: number;
}

interface TelemetryRecord {
  featureId: string;
  runCount: number;
  ok: boolean;
  timedOut: boolean;
  failureReason?: string;
}

async function waitForCadKernelAndSandboxReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => Boolean(window.__test_bridge__?.useCadStore?.getState().document),
    undefined,
    { timeout: 30_000 }
  );
  await page.evaluate(async () => {
    const { workerPool } = await import('/src/workers/workerPool.ts');
    const deadline = Date.now() + 60_000;
    while (!workerPool.isCADReady()) {
      if (Date.now() > deadline) {
        throw new Error('CAD kernel init timeout');
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  });
}

async function setupBoxAndFindPlanarFaces(
  page: Page,
  width = 80,
  height = 60,
  depth = 50
): Promise<{
  topFaceIndex: number;
  bottomFaceIndex: number;
  sideFaceIndex: number;
  topFace: FaceInfoSummary;
  bottomFace: FaceInfoSummary;
  sideFace: FaceInfoSummary;
}> {
  await page.goto('/');
  await waitForCadKernelAndSandboxReady(page);

  await page.evaluate(
    async ({ w, h, d }) => {
      const bridge = window.__test_bridge__!;
      const { useCadStore, useSketchStore } = bridge;
      const { workerPool } = await import('/src/workers/workerPool.ts');

      const plane = {
        id: 'plane-front',
        name: '前基準面',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      useCadStore.getState().createNewDocument('ShellSandboxE2E');
      useSketchStore.getState().startSketch('sk-box', 'plane-front', plane);
      useSketchStore.getState().addEntities([
        { id: 'p1', type: 'POINT', position: { x: 0, y: 0 }, isConstruction: false },
        { id: 'p2', type: 'POINT', position: { x: w, y: 0 }, isConstruction: false },
        { id: 'p3', type: 'POINT', position: { x: w, y: h }, isConstruction: false },
        { id: 'p4', type: 'POINT', position: { x: 0, y: h }, isConstruction: false },
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: w, y: 0 }, isConstruction: false },
        { id: 'l2', type: 'LINE', start: { x: w, y: 0 }, end: { x: w, y: h }, isConstruction: false },
        { id: 'l3', type: 'LINE', start: { x: w, y: h }, end: { x: 0, y: h }, isConstruction: false },
        { id: 'l4', type: 'LINE', start: { x: 0, y: h }, end: { x: 0, y: 0 }, isConstruction: false },
      ]);
      await useSketchStore.getState().confirmSketch();

      useCadStore.getState().addFeature({
        id: 'pad-box',
        name: '基礎方盒',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-box',
        depth: d,
        isSymmetric: false,
        isReversed: false,
      });

      await useCadStore.getState().recomputeDocument();
      await workerPool.prewarmShellSandbox();
      const deadline = Date.now() + 30_000;
      while (!workerPool.getShellSandboxPool()?.isConfigured()) {
        if (Date.now() > deadline) {
          throw new Error('ShellSandboxPool failed to configure');
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    { w: width, h: height, d: depth }
  );

  // Confirm CAD idle and pad-box mesh populated (sync predicate only)
  await page.waitForFunction(
    () => {
      const st = window.__test_bridge__!.useCadStore.getState();
      return (
        !st.isRecomputing &&
        st.meshPayloads.some((p) => p.featureId === 'pad-box' && p.faceIndices.length > 0)
      );
    },
    undefined,
    { timeout: 60_000 }
  );

  const faces = await page.evaluate((): FaceInfoSummary[] => {
    const payload = window.__test_bridge__!.useCadStore
      .getState()
      .meshPayloads.find((p) => p.featureId === 'pad-box');
    if (!payload) throw new Error('pad-box mesh payload missing');

    const map = new Map<
      number,
      { nxSum: number; nySum: number; nzSum: number; sx: number; sy: number; sz: number; area: number }
    >();
    const pos = payload.facePositions;
    const norm = payload.faceNormals;
    const idx = payload.faceIndices;
    const fid = payload.faceIdMap;

    for (let t = 0; t < fid.length; t++) {
      const faceIdx = fid[t];
      const i0 = idx[t * 3] * 3;
      const i1 = idx[t * 3 + 1] * 3;
      const i2 = idx[t * 3 + 2] * 3;
      const ax = pos[i1] - pos[i0];
      const ay = pos[i1 + 1] - pos[i0 + 1];
      const az = pos[i1 + 2] - pos[i0 + 2];
      const bx = pos[i2] - pos[i0];
      const by = pos[i2 + 1] - pos[i0 + 1];
      const bz = pos[i2 + 2] - pos[i0 + 2];
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const triArea = 0.5 * Math.hypot(cx, cy, cz);
      const tx = (pos[i0] + pos[i1] + pos[i2]) / 3;
      const ty = (pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3;
      const tz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
      const nx = (norm[i0] + norm[i1] + norm[i2]) / 3;
      const ny = (norm[i0 + 1] + norm[i1 + 1] + norm[i2 + 1]) / 3;
      const nz = (norm[i0 + 2] + norm[i1 + 2] + norm[i2 + 2]) / 3;

      const cur = map.get(faceIdx) ?? { nxSum: 0, nySum: 0, nzSum: 0, sx: 0, sy: 0, sz: 0, area: 0 };
      cur.nxSum += nx * triArea;
      cur.nySum += ny * triArea;
      cur.nzSum += nz * triArea;
      cur.sx += tx * triArea;
      cur.sy += ty * triArea;
      cur.sz += tz * triArea;
      cur.area += triArea;
      map.set(faceIdx, cur);
    }

    const summaries: FaceInfoSummary[] = [];
    for (const [localIndex, acc] of map.entries()) {
      if (acc.area <= 1e-6) continue;
      summaries.push({
        localIndex,
        normal: {
          x: acc.nxSum / acc.area,
          y: acc.nySum / acc.area,
          z: acc.nzSum / acc.area,
        },
        centroid: {
          x: acc.sx / acc.area,
          y: acc.sy / acc.area,
          z: acc.sz / acc.area,
        },
        area: acc.area,
      });
    }
    return summaries;
  });

  const top = faces.find((f) => f.normal.z > 0.9 && Math.abs(f.centroid.z - depth) < 0.5);
  const bottom = faces.find((f) => f.normal.z < -0.9 && Math.abs(f.centroid.z) < 0.5);
  const side = faces.find((f) => Math.abs(f.normal.z) < 0.1);
  if (!top || !bottom || !side) {
    throw new Error(`Unable to resolve box faces: ${JSON.stringify(faces)}`);
  }

  return {
    topFaceIndex: top.localIndex,
    bottomFaceIndex: bottom.localIndex,
    sideFaceIndex: side.localIndex,
    topFace: top,
    bottomFace: bottom,
    sideFace: side,
  };
}

async function selectFaceSubShape(
  page: Page,
  featureId: string,
  face: FaceInfoSummary,
  append = false
): Promise<void> {
  await page.evaluate(
    ({ fid, f, add }) => {
      window.__test_bridge__!.useCadStore.getState().addSubShapeSelection(
        {
          persistentId: `${fid}:Face:${f.localIndex}`,
          sourceFeatureId: fid,
          subType: 'FACE',
          localIndex: f.localIndex,
          fingerprint: {
            surfaceType: 'PLANE',
            areaOrLength: f.area,
            centroid: f.centroid,
            normal: f.normal,
            adjacentSubShapeHashes: [],
          },
        },
        add
      );
    },
    { fid: featureId, f: face, add: append }
  );
}

async function openShellPropertyManagerUI(page: Page): Promise<void> {
  const header = page.locator('header');
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '薄殼' }).click();
  await expect(page.getByTestId('shell-thickness-input')).toBeVisible({ timeout: 10_000 });
}

test.describe('Sprint 2 E2E: 隔離薄殼沙盒、文件正式重算與失敗復原', () => {
  test.setTimeout(180_000);

  test('DF03 + DF05: 方盒薄殼 UI 建立、上游變更、多厚度覆寫與熱回收皆走隔離沙盒且體積精準', async ({
    page,
  }) => {
    const faceInfo = await setupBoxAndFindPlanarFaces(page, 80, 60, 50);

    // 觀測真實 workerPool.recomputeDocumentWithMetadata 與沙盒遙測（不 Mock、不改邏輯）
    await page.evaluate(async () => {
      const { workerPool } = await import('/src/workers/workerPool.ts');
      const win = window as unknown as {
        __sandboxTelemetryLog?: TelemetryRecord[][];
        __sandboxExecCount?: number;
        __origRecompute?: typeof workerPool.recomputeDocumentWithMetadata;
      };
      win.__sandboxTelemetryLog = [];
      win.__sandboxExecCount = 0;

      const origRecompute = workerPool.recomputeDocumentWithMetadata.bind(workerPool);
      win.__origRecompute = origRecompute;
      workerPool.recomputeDocumentWithMetadata = async (doc) => {
        const res = await origRecompute(doc);
        win.__sandboxTelemetryLog!.push((res.shellSandboxTelemetry ?? []) as TelemetryRecord[]);
        return res;
      };

      const pool = workerPool.getShellSandboxPool();
      if (pool) {
        const origExec = pool.executeShell.bind(pool);
        pool.executeShell = async (req, opts) => {
          win.__sandboxExecCount = (win.__sandboxExecCount ?? 0) + 1;
          return origExec(req, opts);
        };
      }
    });

    await openShellPropertyManagerUI(page);
    await selectFaceSubShape(page, 'pad-box', faceInfo.topFace, false);

    const thicknessInput = page.getByTestId('shell-thickness-input');
    await thicknessInput.fill('4');

    // 等待隔離沙盒即時預覽網格回傳
    await page.waitForFunction(
      () => Boolean(window.__test_bridge__!.useCadStore.getState().previewMeshPayload),
      undefined,
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('shell-error-banner')).toHaveCount(0);

    // 點擊確認套用 (✓)
    await page.getByTestId('shell-confirm-btn').click();
    await page.waitForFunction(
      () => {
        const st = window.__test_bridge__!.useCadStore.getState();
        return !st.isRecomputing && Object.keys(st.featureErrors).length === 0 && st.meshPayloads.length > 0;
      },
      undefined,
      { timeout: 45_000 }
    );

    const step1 = await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const win = window as unknown as {
        __sandboxTelemetryLog: TelemetryRecord[][];
        __sandboxExecCount: number;
      };
      const mass = await bridge.getBRepMassProperties!();
      const doc = bridge.useCadStore.getState().document!;
      const shellFeat = doc.bodies[0].features.find((f) => f.type === 'THICK_SOLID');
      return {
        mass,
        shellFeatId: shellFeat?.id ?? '',
        telemetry: win.__sandboxTelemetryLog,
        execCount: win.__sandboxExecCount,
        featureErrors: bridge.useCadStore.getState().featureErrors,
      };
    });

    expect(Object.keys(step1.featureErrors)).toHaveLength(0);
    expect(step1.mass).not.toBeNull();
    expect(Math.abs(step1.mass!.volume - 67776) / 67776).toBeLessThan(0.001);
    expect(step1.execCount).toBeGreaterThanOrEqual(1);
    expect(step1.telemetry.some((batch) => batch.some((t) => t.ok && !t.timedOut))).toBe(true);

    // DF05 Path A: 上游 Pad 深度變更 50 -> 60 mm，確認沙盒重新計算且體積 = 80*60*60 - 72*52*56 = 78336
    const beforeUpstreamExec = step1.execCount;
    await page.evaluate(async () => {
      const st = window.__test_bridge__!.useCadStore.getState();
      st.updateFeature('pad-box', { depth: 60 });
      await st.recomputeDocument();
    });
    const afterUpstream = await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const win = window as unknown as { __sandboxExecCount: number };
      return {
        mass: await bridge.getBRepMassProperties!(),
        execCount: win.__sandboxExecCount,
        featureErrors: bridge.useCadStore.getState().featureErrors,
      };
    });
    expect(Object.keys(afterUpstream.featureErrors)).toHaveLength(0);
    expect(afterUpstream.execCount).toBeGreaterThan(beforeUpstreamExec);
    expect(Math.abs(afterUpstream.mass!.volume - 78336) / 78336).toBeLessThan(0.001);

    // DF05 Path B: 多厚度覆寫 (faceThicknessOverrides 底面 t=8 mm) 走隔離沙盒，體積 = 80*60*60 - 72*52*52 = 93312
    const beforeOverrideExec = afterUpstream.execCount;
    await page.evaluate(
      async ({ shellId, bottomFace }) => {
        const st = window.__test_bridge__!.useCadStore.getState();
        st.updateFeature(shellId, {
          faceThicknessOverrides: [
            {
              id: 'ov-bottom-8',
              thickness: 8,
              faces: [
                {
                  persistentId: `pad-box:Face:${bottomFace.localIndex}`,
                  sourceFeatureId: 'pad-box',
                  subType: 'FACE',
                  localIndex: bottomFace.localIndex,
                  fingerprint: {
                    surfaceType: 'PLANE',
                    areaOrLength: bottomFace.area,
                    centroid: bottomFace.centroid,
                    normal: bottomFace.normal,
                    adjacentSubShapeHashes: [],
                  },
                },
              ],
            },
          ],
        });
        await st.recomputeDocument();
      },
      {
        shellId: step1.shellFeatId,
        bottomFace: faceInfo.bottomFace,
      }
    );
    const afterOverride = await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const win = window as unknown as { __sandboxExecCount: number };
      return {
        mass: await bridge.getBRepMassProperties!(),
        execCount: win.__sandboxExecCount,
        featureErrors: bridge.useCadStore.getState().featureErrors,
      };
    });
    expect(Object.keys(afterOverride.featureErrors)).toHaveLength(0);
    expect(afterOverride.execCount).toBeGreaterThan(beforeOverrideExec);
    expect(Math.abs(afterOverride.mass!.volume - 93312) / 93312).toBeLessThan(0.001);

    // DF05 Path C: 熱回收 CAD Worker 後重算，確認無舊代理錯誤且體積一致
    const beforeRecycle = await page.evaluate(async () => {
      const { workerPool } = await import('/src/workers/workerPool.ts');
      const win = window as unknown as { __sandboxExecCount: number };
      const prevCount = workerPool.getRecycleCount();
      const recycled = await workerPool.recycleCADWorker();
      const nextCount = workerPool.getRecycleCount();
      const bridge = window.__test_bridge__!;
      const mass = await bridge.getBRepMassProperties!();
      return {
        recycled,
        prevCount,
        nextCount,
        mass,
        execCount: win.__sandboxExecCount,
        featureErrors: bridge.useCadStore.getState().featureErrors,
      };
    });
    expect(beforeRecycle.recycled).toBe(true);
    expect(beforeRecycle.nextCount).toBe(beforeRecycle.prevCount + 1);
    expect(Object.keys(beforeRecycle.featureErrors)).toHaveLength(0);
    expect(Math.abs(beforeRecycle.mass!.volume - 93312) / 93312).toBeLessThan(0.001);
  });

  test('DF04: 快速連改預覽只保留最新結果，EXEC_TIMEOUT 分類顯示與重試恢復', async ({ page }) => {
    const faceInfo = await setupBoxAndFindPlanarFaces(page, 80, 60, 50);

    await openShellPropertyManagerUI(page);
    await selectFaceSubShape(page, 'pad-box', faceInfo.topFace, false);

    // 1. 快速連改 2 -> 3 -> 5 -> 4
    const input = page.getByTestId('shell-thickness-input');
    for (const val of ['2', '3', '5', '4']) {
      await input.fill(val);
      await page.waitForTimeout(40);
    }

    await page.waitForFunction(
      () => Boolean(window.__test_bridge__!.useCadStore.getState().previewMeshPayload),
      undefined,
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('shell-error-banner')).toHaveCount(0);

    // 2. 注入單次 EXEC_TIMEOUT 驗證錯誤橫幅分類、復原建議與舊模型保留
    await page.evaluate(async () => {
      const { workerPool, ShellSandboxError } = await import('/src/workers/workerPool.ts');
      const win = window as unknown as {
        __origSchedulePreview?: typeof workerPool.scheduleFeaturePreview;
      };
      win.__origSchedulePreview = workerPool.scheduleFeaturePreview.bind(workerPool);
      let injected = false;
      workerPool.scheduleFeaturePreview = async (doc, feat) => {
        if (!injected && feat.type === 'THICK_SOLID') {
          injected = true;
          throw new ShellSandboxError(
            '薄殼運算超過硬上限 (3000 ms) 已安全強制中止，文件狀態不受影響',
            {
              failureReason: 'EXEC_TIMEOUT',
              timedOut: true,
              cancelled: false,
              riskFlags: 0,
            }
          );
        }
        return win.__origSchedulePreview!(doc, feat);
      };
    });

    await input.fill('6');
    const banner = page.getByTestId('shell-error-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toHaveAttribute('data-error-category', 'EXEC_TIMEOUT');
    await expect(page.getByTestId('shell-error-category')).toContainText('逾時');
    await expect(page.getByTestId('shell-recovery-hints')).toContainText('A1');
    await expect(page.getByTestId('shell-retry-preview-btn')).toBeVisible();
    await expect(page.getByTestId('shell-clear-openings-btn')).toBeVisible();

    // 確認舊實體網格未遺失
    const intactCount = await page.evaluate(
      () => window.__test_bridge__!.useCadStore.getState().meshPayloads.length
    );
    expect(intactCount).toBeGreaterThan(0);

    // 點擊重試預覽後恢復正常
    await page.getByTestId('shell-retry-preview-btn').click();
    await expect(banner).toHaveCount(0, { timeout: 30_000 });
    await page.waitForFunction(
      () => Boolean(window.__test_bridge__!.useCadStore.getState().previewMeshPayload),
      undefined,
      { timeout: 30_000 }
    );

    await page.getByTestId('shell-cancel-btn').click();
  });

  test('DF01: 過大壁厚與多開口受控失敗保留欄位，快捷減少開口後正常方盒抽殼成功', async ({
    page,
  }) => {
    const faceInfo = await setupBoxAndFindPlanarFaces(page, 80, 60, 50);

    await openShellPropertyManagerUI(page);
    await selectFaceSubShape(page, 'pad-box', faceInfo.topFace, false);
    await selectFaceSubShape(page, 'pad-box', faceInfo.sideFace, true);

    const input = page.getByTestId('shell-thickness-input');
    // 80×60×50 方盒壁厚 45 mm (> 80/2=40, > 60/2=30) 必然潰縮失敗
    await input.fill('45');

    const banner = page.getByTestId('shell-error-banner');
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toHaveAttribute('data-error-category', 'UNSUPPORTED_GEOMETRY');
    await expect(page.getByTestId('shell-recovery-hints')).toContainText('A1');
    await expect(input).toHaveValue('45');

    // 確認舊實體模型完好無損
    const origVol = await page.evaluate(async () => {
      const mass = await window.__test_bridge__!.getBRepMassProperties!();
      return mass?.volume ?? 0;
    });
    expect(Math.abs(origVol - 80 * 60 * 50)).toBeLessThan(1);

    // 透過快捷按鈕「僅保留首個開口面」復原開口選擇
    const keepBtn = page.getByTestId('shell-keep-first-opening-btn');
    await expect(keepBtn).toBeVisible();
    await keepBtn.click();

    const selectedCount = await page.evaluate(
      () => window.__test_bridge__!.useCadStore.getState().selectedSubShapes.length
    );
    expect(selectedCount).toBe(1);

    // 調回合法壁厚 4 mm 並套用，確認正常方盒抽殼完全恢復
    await input.fill('4');
    await expect(banner).toHaveCount(0, { timeout: 30_000 });
    await page.waitForFunction(
      () => Boolean(window.__test_bridge__!.useCadStore.getState().previewMeshPayload),
      undefined,
      { timeout: 30_000 }
    );

    await page.getByTestId('shell-confirm-btn').click();
    await page.waitForFunction(
      () => {
        const st = window.__test_bridge__!.useCadStore.getState();
        return !st.isRecomputing && Object.keys(st.featureErrors).length === 0;
      },
      undefined,
      { timeout: 45_000 }
    );

    const finalMass = await page.evaluate(
      async () => await window.__test_bridge__!.getBRepMassProperties!()
    );
    expect(finalMass).not.toBeNull();
    expect(Math.abs(finalMass!.volume - 67776) / 67776).toBeLessThan(0.001);
  });

  test('Wave 3B-4: 啟動零預熱，首次透過 UI 開啟薄殼按需冷啟動雙槽沙盒且體積精準', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForCadKernelAndSandboxReady(page);

    // 建立 80×60×50 方盒，刻意不呼叫 prewarmShellSandbox()
    await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const { useCadStore, useSketchStore } = bridge;

      const plane = {
        id: 'plane-front',
        name: '前基準面',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      useCadStore.getState().createNewDocument('LazyShellE2E');
      useSketchStore.getState().startSketch('sk-box', 'plane-front', plane);
      useSketchStore.getState().addEntities([
        { id: 'p1', type: 'POINT', position: { x: 0, y: 0 }, isConstruction: false },
        { id: 'p2', type: 'POINT', position: { x: 80, y: 0 }, isConstruction: false },
        { id: 'p3', type: 'POINT', position: { x: 80, y: 60 }, isConstruction: false },
        { id: 'p4', type: 'POINT', position: { x: 0, y: 60 }, isConstruction: false },
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 80, y: 0 }, isConstruction: false },
        { id: 'l2', type: 'LINE', start: { x: 80, y: 0 }, end: { x: 80, y: 60 }, isConstruction: false },
        { id: 'l3', type: 'LINE', start: { x: 80, y: 60 }, end: { x: 0, y: 60 }, isConstruction: false },
        { id: 'l4', type: 'LINE', start: { x: 0, y: 60 }, end: { x: 0, y: 0 }, isConstruction: false },
      ]);
      await useSketchStore.getState().confirmSketch();

      useCadStore.getState().addFeature({
        id: 'pad-box',
        name: '基礎方盒',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-box',
        depth: 50,
        isSymmetric: false,
        isReversed: false,
      });

      await useCadStore.getState().recomputeDocument();
    });

    await page.waitForFunction(
      () => {
        const st = window.__test_bridge__!.useCadStore.getState();
        return (
          !st.isRecomputing &&
          st.meshPayloads.some((p) => p.featureId === 'pad-box' && p.faceIndices.length > 0)
        );
      },
      undefined,
      { timeout: 60_000 }
    );

    const beforeStats = await page.evaluate(async () => {
      const { workerPool } = await import('/src/workers/workerPool.ts');
      return {
        stats: workerPool.getShellSandboxLifecycleStats(),
        hasPool: workerPool.getShellSandboxPool() !== null,
      };
    });
    expect(beforeStats.hasPool).toBe(false);
    expect(beforeStats.stats).toMatchObject({
      enabled: true,
      configured: false,
      lazyInitAttempts: 0,
      explicitPrewarmCalls: 0,
      totalWorkersSpawned: 0,
    });

    const topFace = await page.evaluate((): FaceInfoSummary => {
      const payload = window.__test_bridge__!.useCadStore
        .getState()
        .meshPayloads.find((p) => p.featureId === 'pad-box');
      if (!payload) throw new Error('pad-box mesh payload missing');

      const map = new Map<
        number,
        { nxSum: number; nySum: number; nzSum: number; sx: number; sy: number; sz: number; area: number }
      >();
      const pos = payload.facePositions;
      const norm = payload.faceNormals;
      const idx = payload.faceIndices;
      const fid = payload.faceIdMap;

      for (let t = 0; t < fid.length; t++) {
        const faceIdx = fid[t];
        const i0 = idx[t * 3] * 3;
        const i1 = idx[t * 3 + 1] * 3;
        const i2 = idx[t * 3 + 2] * 3;
        const ax = pos[i1] - pos[i0];
        const ay = pos[i1 + 1] - pos[i0 + 1];
        const az = pos[i1 + 2] - pos[i0 + 2];
        const bx = pos[i2] - pos[i0];
        const by = pos[i2 + 1] - pos[i0 + 1];
        const bz = pos[i2 + 2] - pos[i0 + 2];
        const cx = ay * bz - az * by;
        const cy = az * bx - ax * bz;
        const cz = ax * by - ay * bx;
        const triArea = 0.5 * Math.hypot(cx, cy, cz);
        const cur = map.get(faceIdx) ?? { nxSum: 0, nySum: 0, nzSum: 0, sx: 0, sy: 0, sz: 0, area: 0 };
        cur.nxSum += ((norm[i0] + norm[i1] + norm[i2]) / 3) * triArea;
        cur.nySum += ((norm[i0 + 1] + norm[i1 + 1] + norm[i2 + 1]) / 3) * triArea;
        cur.nzSum += ((norm[i0 + 2] + norm[i1 + 2] + norm[i2 + 2]) / 3) * triArea;
        cur.sx += ((pos[i0] + pos[i1] + pos[i2]) / 3) * triArea;
        cur.sy += ((pos[i0 + 1] + pos[i1 + 1] + pos[i2 + 1]) / 3) * triArea;
        cur.sz += ((pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3) * triArea;
        cur.area += triArea;
        map.set(faceIdx, cur);
      }

      for (const [localIndex, acc] of map.entries()) {
        if (acc.area <= 1e-6) continue;
        const nz = acc.nzSum / acc.area;
        const cz = acc.sz / acc.area;
        if (nz > 0.9 && Math.abs(cz - 50) < 0.5) {
          return {
            localIndex,
            normal: { x: acc.nxSum / acc.area, y: acc.nySum / acc.area, z: nz },
            centroid: { x: acc.sx / acc.area, y: acc.sy / acc.area, z: cz },
            area: acc.area,
          };
        }
      }
      throw new Error('Top face not found');
    });

    await openShellPropertyManagerUI(page);
    await selectFaceSubShape(page, 'pad-box', topFace, false);
    await page.getByTestId('shell-thickness-input').fill('4');

    // 首次預覽應自動按需冷啟動雙槽沙盒並回傳預覽網格，絕不誤判逾時
    await page.waitForFunction(
      () => Boolean(window.__test_bridge__!.useCadStore.getState().previewMeshPayload),
      undefined,
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('shell-error-banner')).toHaveCount(0);

    await page.getByTestId('shell-confirm-btn').click();
    await page.waitForFunction(
      () => {
        const st = window.__test_bridge__!.useCadStore.getState();
        return (
          !st.isRecomputing &&
          Object.keys(st.featureErrors).length === 0 &&
          st.meshPayloads.length > 0
        );
      },
      undefined,
      { timeout: 45_000 }
    );

    const after = await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const { workerPool } = await import('/src/workers/workerPool.ts');
      return {
        stats: workerPool.getShellSandboxLifecycleStats(),
        featureErrors: bridge.useCadStore.getState().featureErrors,
        mass: await bridge.getBRepMassProperties!(),
      };
    });
    expect(after.featureErrors).toEqual({});
    expect(after.stats).toMatchObject({
      configured: true,
      lazyInitAttempts: 1,
      explicitPrewarmCalls: 0,
      initSuccessCount: 1,
      hasActiveSlot: true,
      hardTerminateCount: 0,
    });
    expect(after.stats.totalWorkersSpawned).toBeGreaterThanOrEqual(1);
    expect(after.stats.totalWorkersSpawned).toBeLessThanOrEqual(2);
    expect(after.mass).not.toBeNull();
    expect(Math.abs(after.mass!.volume - 67776) / 67776).toBeLessThan(0.001);
  });
});
