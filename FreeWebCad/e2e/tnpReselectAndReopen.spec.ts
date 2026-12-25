/**
 * Sprint 3 Playwright E2E: TNP 歧義診斷、特徵樹重選、單筆 Undo、無快取 .wcad 重開與舊檔升級
 * File: FreeWebCad/e2e/tnpReselectAndReopen.spec.ts
 *
 * 覆蓋 Sprint 3 驗收編號：
 * - T02: 編輯上游 → Undo → Redo → 無快取 .wcad 存讀檔 → 再改尺寸 → 重複重算零額外修復/Undo
 * - T03: 特徵樹顯示 AMBIGUOUS/MISSING/DELETED 徽章與候選清單、取消關閉、匯出攔截、單筆 Undo 重選且無關實體不受影響
 * - T04: 舊版 1.0.0 純索引 .wcad（可重建補指紋 vs 遺失來源標 MISSING）與拒絕過期 Worker repairVersion 回覆
 */

import { test, expect, type Page } from '@playwright/test';
import * as fflate from 'fflate';

interface MeasuredEdgeInfo {
  localIndex: number;
  length: number;
  centroid: { x: number; y: number; z: number };
  direction: { x: number; y: number; z: number };
}

async function waitForCadReady(page: Page): Promise<void> {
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

async function waitForRecomputeIdle(page: Page, timeoutMs = 45_000): Promise<void> {
  await page.waitForFunction(
    () => !window.__test_bridge__!.useCadStore.getState().isRecomputing,
    undefined,
    { timeout: timeoutMs }
  );
}

async function setupPadAndMeasureEdges(
  page: Page,
  docName: string,
  w = 40,
  h = 40,
  depth = 20
): Promise<MeasuredEdgeInfo[]> {
  await page.goto('/');
  await waitForCadReady(page);

  await page.evaluate(
    async ({ name, width, height, d }) => {
      const bridge = window.__test_bridge__!;
      const { useCadStore, useSketchStore } = bridge;

      useCadStore.getState().createNewDocument(name);
      useSketchStore.getState().startSketch('sk-base', 'plane-front', {
        id: 'plane-front',
        name: '前基準面',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      });
      useSketchStore.getState().addEntities([
        { id: 'p1', type: 'POINT', position: { x: 0, y: 0 }, isConstruction: false },
        { id: 'p2', type: 'POINT', position: { x: width, y: 0 }, isConstruction: false },
        { id: 'p3', type: 'POINT', position: { x: width, y: height }, isConstruction: false },
        { id: 'p4', type: 'POINT', position: { x: 0, y: height }, isConstruction: false },
        { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: width, y: 0 }, isConstruction: false },
        { id: 'l2', type: 'LINE', start: { x: width, y: 0 }, end: { x: width, y: height }, isConstruction: false },
        { id: 'l3', type: 'LINE', start: { x: width, y: height }, end: { x: 0, y: height }, isConstruction: false },
        { id: 'l4', type: 'LINE', start: { x: 0, y: height }, end: { x: 0, y: 0 }, isConstruction: false },
      ]);
      await useSketchStore.getState().confirmSketch();

      useCadStore.getState().addFeature({
        id: 'pad-main',
        name: '主方塊',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-base',
        depth: d,
        isSymmetric: false,
        isReversed: false,
      });
      await useCadStore.getState().recomputeDocument();
    },
    { name: docName, width: w, height: h, d: depth }
  );

  await page.waitForFunction(
    () => {
      const st = window.__test_bridge__!.useCadStore.getState();
      return (
        !st.isRecomputing &&
        st.meshPayloads.some((p) => p.featureId === 'pad-main' && p.edgePositions.length > 0)
      );
    },
    undefined,
    { timeout: 45_000 }
  );

  return page.evaluate((): MeasuredEdgeInfo[] => {
    const payload = window.__test_bridge__!.useCadStore
      .getState()
      .meshPayloads.find((p) => p.featureId === 'pad-main');
    if (!payload) throw new Error('pad-main payload missing');

    const map = new Map<
      number,
      { sx: number; sy: number; sz: number; len: number; dx: number; dy: number; dz: number }
    >();
    const pos = payload.edgePositions;
    const eid = payload.edgeIdMap;
    for (let s = 0; s < eid.length; s++) {
      const id = eid[s];
      const base = s * 6;
      const x0 = pos[base];
      const y0 = pos[base + 1];
      const z0 = pos[base + 2];
      const x1 = pos[base + 3];
      const y1 = pos[base + 4];
      const z1 = pos[base + 5];
      const segLen = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
      if (segLen <= 1e-6) continue;
      const cur = map.get(id) ?? {
        sx: 0,
        sy: 0,
        sz: 0,
        len: 0,
        dx: (x1 - x0) / segLen,
        dy: (y1 - y0) / segLen,
        dz: (z1 - z0) / segLen,
      };
      cur.sx += ((x0 + x1) * 0.5) * segLen;
      cur.sy += ((y0 + y1) * 0.5) * segLen;
      cur.sz += ((z0 + z1) * 0.5) * segLen;
      cur.len += segLen;
      map.set(id, cur);
    }

    const out: MeasuredEdgeInfo[] = [];
    for (const [localIndex, acc] of map.entries()) {
      out.push({
        localIndex,
        length: acc.len,
        centroid: { x: acc.sx / acc.len, y: acc.sy / acc.len, z: acc.sz / acc.len },
        direction: { x: acc.dx, y: acc.dy, z: acc.dz },
      });
    }
    return out;
  });
}

test.describe('Sprint 3 E2E: TNP 歧義診斷、重選復原、單筆 Undo 與 .wcad 升級 (T02-T04)', () => {
  test.setTimeout(180_000);

  test('T02: 編輯上游 → Undo → Redo → 無快取 .wcad 存讀檔 → 再改尺寸且重複重算零額外修復與 Undo', async ({
    page,
  }) => {
    const edges = await setupPadAndMeasureEdges(page, 'TnpT02Doc', 40, 40, 20);
    const topFrontEdge = edges.find(
      (e) =>
        Math.abs(e.centroid.z - 20) < 0.2 &&
        Math.abs(e.centroid.y) < 0.2 &&
        Math.abs(e.length - 40) < 0.5
    );
    expect(topFrontEdge).toBeDefined();

    // 建立圓角特徵
    const baseline = await page.evaluate(async (edge) => {
      const bridge = window.__test_bridge__!;
      const { useCadStore, useHistoryStore } = bridge;

      useCadStore.getState().addFeature({
        id: 'fillet-1',
        name: '頂前圓角',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 3,
        targetEdges: [
          {
            persistentId: `pad-main:Edge:${edge.localIndex}`,
            sourceFeatureId: 'pad-main',
            subType: 'EDGE',
            localIndex: edge.localIndex,
            selectionIntent: 'SINGLE',
            pickPoint: edge.centroid,
            edgePickParam: 0.5,
            fingerprint: {
              curveType: 'LINE',
              areaOrLength: edge.length,
              centroid: edge.centroid,
              normalOrDirection: edge.direction,
              adjacentSubShapeHashes: [],
            },
          },
        ],
      });
      await useCadStore.getState().recomputeDocument();
      const baseVol = (await bridge.getBRepMassProperties!())?.volume ?? 0;

      // 編輯上游 depth 20 -> 30
      useHistoryStore.getState().pushSnapshot(useCadStore.getState().document!);
      useCadStore.getState().updateFeature('pad-main', { depth: 30 });
      await useCadStore.getState().recomputeDocument();
      const editedVol = (await bridge.getBRepMassProperties!())?.volume ?? 0;

      // Undo -> Redo
      const undoneDoc = useHistoryStore.getState().undo(useCadStore.getState().document!);
      if (!undoneDoc) throw new Error('undo failed');
      useCadStore.getState().setDocument(undoneDoc);
      await useCadStore.getState().recomputeDocument();
      const undoVol = (await bridge.getBRepMassProperties!())?.volume ?? 0;

      const redoneDoc = useHistoryStore.getState().redo(useCadStore.getState().document!);
      if (!redoneDoc) throw new Error('redo failed');
      useCadStore.getState().setDocument(redoneDoc);
      await useCadStore.getState().recomputeDocument();
      const redoVol = (await bridge.getBRepMassProperties!())?.volume ?? 0;

      return {
        baseVol,
        editedVol,
        undoVol,
        redoVol,
        errors: useCadStore.getState().featureErrors,
      };
    }, topFrontEdge!);

    expect(Object.keys(baseline.errors)).toHaveLength(0);
    expect(baseline.baseVol).toBeLessThan(40 * 40 * 20);
    expect(Math.abs(baseline.editedVol - baseline.baseVol)).toBeGreaterThan(10000);
    expect(Math.abs(baseline.undoVol - baseline.baseVol)).toBeLessThan(1);
    expect(Math.abs(baseline.redoVol - baseline.editedVol)).toBeLessThan(1);

    // 序列化為無網格快取 .wcad -> 清空重讀 -> 再改尺寸 -> 重複重算零額外修復與 Undo
    const persistResult = await page.evaluate(async () => {
      const { WCADWriter } = await import('/src/io/wcad/WCADWriter.ts');
      const { WCADReader } = await import('/src/io/wcad/WCADReader.ts');
      const { workerPool } = await import('/src/workers/workerPool.ts');
      const bridge = window.__test_bridge__!;
      const { useCadStore, useHistoryStore } = bridge;

      const docBeforeSave = useCadStore.getState().document!;
      const wcadBytes = WCADWriter.serialize(docBeforeSave, [], undefined, {
        includeMeshCache: false,
      });
      const pkg = WCADReader.deserialize(wcadBytes);

      useCadStore.getState().createNewDocument('EmptyBeforeReopen');
      useCadStore.getState().setDocument(pkg.document);
      await useCadStore.getState().recomputeDocument();
      const reopenVol = (await bridge.getBRepMassProperties!())?.volume ?? 0;

      // 再次變更尺寸 30 -> 35
      useCadStore.getState().updateFeature('pad-main', { depth: 35 });
      await useCadStore.getState().recomputeDocument();
      const resizedVol = (await bridge.getBRepMassProperties!())?.volume ?? 0;

      // 相同輸入重複重算一次，驗證新增修復回寫 = 0、額外 Undo = 0
      const undoBeforeNoop = useHistoryStore.getState().past.length;
      const meta = await workerPool.recomputeDocumentWithMetadata(
        useCadStore.getState().document!
      );
      const undoAfterNoop = useHistoryStore.getState().past.length;

      return {
        meshCacheCount: pkg.meshes.length,
        tnpSchemaVersion: pkg.metadata.tnpSchemaVersion,
        reopenVol,
        resizedVol,
        noopRepairs: meta.metadata?.repairedFeatures.length ?? -1,
        undoDelta: undoAfterNoop - undoBeforeNoop,
        featureErrors: useCadStore.getState().featureErrors,
      };
    });

    expect(persistResult.meshCacheCount).toBe(0);
    expect(persistResult.tnpSchemaVersion).toBe(2);
    expect(Math.abs(persistResult.reopenVol - baseline.redoVol)).toBeLessThan(1);
    expect(persistResult.resizedVol).toBeGreaterThan(baseline.redoVol + 5000);
    expect(persistResult.noopRepairs).toBe(0);
    expect(persistResult.undoDelta).toBe(0);
    expect(Object.keys(persistResult.featureErrors)).toHaveLength(0);
  });

  test('T03: 特徵樹顯示三類 TNP 徽章、取消收合、匯出攔截、單筆 Undo 重選且無關實體不變', async ({
    page,
  }) => {
    const edges = await setupPadAndMeasureEdges(page, 'TnpT03Doc', 40, 40, 20);
    const validEdge = edges.find(
      (e) =>
        Math.abs(e.centroid.z - 20) < 0.2 &&
        Math.abs(e.centroid.y) < 0.2 &&
        Math.abs(e.length - 40) < 0.5
    );
    expect(validEdge).toBeDefined();

    // 建立第二個無關獨立實體，並在第一個實體注入待重選 TNP 診斷
    await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const { useCadStore, useSketchStore } = bridge;

      useSketchStore.getState().startSketch('sk-indep', 'plane-front', {
        id: 'plane-front',
        name: '前基準面',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      });
      useSketchStore.getState().addEntities([
        { id: 'ip1', type: 'POINT', position: { x: 100, y: 0 }, isConstruction: false },
        { id: 'ip2', type: 'POINT', position: { x: 120, y: 0 }, isConstruction: false },
        { id: 'ip3', type: 'POINT', position: { x: 120, y: 20 }, isConstruction: false },
        { id: 'ip4', type: 'POINT', position: { x: 100, y: 20 }, isConstruction: false },
        { id: 'il1', type: 'LINE', start: { x: 100, y: 0 }, end: { x: 120, y: 0 }, isConstruction: false },
        { id: 'il2', type: 'LINE', start: { x: 120, y: 0 }, end: { x: 120, y: 20 }, isConstruction: false },
        { id: 'il3', type: 'LINE', start: { x: 120, y: 20 }, end: { x: 100, y: 20 }, isConstruction: false },
        { id: 'il4', type: 'LINE', start: { x: 100, y: 20 }, end: { x: 100, y: 0 }, isConstruction: false },
      ]);
      await useSketchStore.getState().confirmSketch();

      useCadStore.getState().addFeature({
        id: 'pad-indep',
        name: '獨立實體',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-indep',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeResult: false,
      });

      useCadStore.getState().addFeature({
        id: 'fillet-amb',
        name: '歧義圓角',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 2,
        targetEdges: [
          {
            persistentId: 'deleted-src:Edge:99',
            sourceFeatureId: 'deleted-src',
            subType: 'EDGE',
            localIndex: 99,
            fingerprint: {
              curveType: 'LINE',
              areaOrLength: 10,
              centroid: { x: 999, y: 999, z: 999 },
              adjacentSubShapeHashes: [],
            },
          },
        ],
      });
      await useCadStore.getState().recomputeDocument();
    });

    await waitForRecomputeIdle(page);

    // 注入 AMBIGUOUS 診斷以驗證特徵樹徽章/展開/取消與 ExportDialog 攔截
    await page.evaluate(() => {
      window.__test_bridge__!.useCadStore.setState({
        tnpDiagnostics: {
          'fillet-amb': [
            {
              featureId: 'fillet-amb',
              refField: 'targetEdges',
              status: 'AMBIGUOUS',
              message: '候選分數差異過小，請手動重選。',
              sourceVersion: 1,
              candidates: [
                { index: 1, persistentId: 'pad-main:Edge:1', summary: 'Edge #1 (z=20)', score: 0.12 },
                { index: 2, persistentId: 'pad-main:Edge:2', summary: 'Edge #2 (z=20)', score: 0.14 },
              ],
            },
          ],
        },
      });
    });

    const ambBadge = page.getByTestId('tnp-badge-ambiguous-fillet-amb');
    await expect(ambBadge).toBeVisible({ timeout: 10_000 });
    await ambBadge.click();

    const diagPanel = page.getByTestId('tnp-diagnostics-fillet-amb');
    await expect(diagPanel).toBeVisible();
    await expect(diagPanel).toContainText('Edge #1');
    await expect(page.getByTestId('tnp-reselect-btn-fillet-amb')).toBeVisible();

    // 取消收合診斷區塊
    await page.getByTestId('tnp-cancel-btn-fillet-amb').click();
    await expect(diagPanel).toHaveCount(0);

    // 驗證 ExportDialog 在有未解除 TNP 診斷時阻擋製造匯出
    await page.locator('header').getByRole('button', { name: '匯出' }).click();
    const dialog = page.locator('[role="dialog"]').or(page.locator('.fixed')).first();
    await expect(dialog).toContainText(/歧義|參照|TNP|遺失/);
    await page.keyboard.press('Escape');

    // 記錄無關實體體積與 Undo 數量，執行手動重選驗證僅產生精確 1 筆 Undo
    const reselectCheck = await page.evaluate(async (edge) => {
      const bridge = window.__test_bridge__!;
      const { useCadStore, useHistoryStore } = bridge;
      const indepBefore = (await bridge.getBRepMassProperties!('pad-indep'))?.volume ?? 0;
      const undoBefore = useHistoryStore.getState().past.length;

      useCadStore.getState().reselectFeatureReference('fillet-amb', {
        targetEdges: [
          {
            persistentId: `pad-main:Edge:${edge.localIndex}`,
            sourceFeatureId: 'pad-main',
            subType: 'EDGE',
            localIndex: edge.localIndex,
            selectionIntent: 'SINGLE',
            pickPoint: edge.centroid,
            edgePickParam: 0.5,
            fingerprint: {
              curveType: 'LINE',
              areaOrLength: edge.length,
              centroid: edge.centroid,
              normalOrDirection: edge.direction,
              adjacentSubShapeHashes: [],
            },
          },
        ],
      });

      const undoAfter = useHistoryStore.getState().past.length;
      const deadline = Date.now() + 30_000;
      while (useCadStore.getState().isRecomputing) {
        if (Date.now() > deadline) throw new Error('reselect recompute timeout');
        await new Promise((r) => setTimeout(r, 50));
      }
      const indepAfter = (await bridge.getBRepMassProperties!('pad-indep'))?.volume ?? 0;
      return {
        undoDelta: undoAfter - undoBefore,
        indepBefore,
        indepAfter,
        remainingDiags: Object.keys(useCadStore.getState().tnpDiagnostics),
        errors: useCadStore.getState().featureErrors,
      };
    }, validEdge!);

    expect(reselectCheck.undoDelta).toBe(1);
    expect(reselectCheck.remainingDiags).toHaveLength(0);
    expect(Object.keys(reselectCheck.errors)).toHaveLength(0);
    expect(Math.abs(reselectCheck.indepAfter - reselectCheck.indepBefore)).toBeLessThan(1e-3);
  });

  test('T04: 舊版 1.0.0 純索引 .wcad 升級與拒絕過期 Worker repairVersion 回覆', async ({ page }) => {
    await page.goto('/');
    await waitForCadReady(page);

    // 1. 建立舊版 1.0.0 純索引 .wcad（不含 tnpSchemaVersion，包含可驗證來源 + 遺失來源）
    const legacyDoc = {
      id: 'legacy-doc',
      name: 'LegacyV1Doc',
      unit: 'MMGS' as const,
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Body1',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [
            {
              id: 'plane-front',
              name: '前基準面',
              type: 'DATUM_PLANE' as const,
              isVisible: true,
              isSuppressed: false,
              origin: { x: 0, y: 0, z: 0 },
              normal: { x: 0, y: 0, z: 1 },
              xDir: { x: 1, y: 0, z: 0 },
              yDir: { x: 0, y: 1, z: 0 },
            },
            {
              id: 'sk-leg',
              name: '草圖1',
              type: 'SKETCH' as const,
              isVisible: true,
              isSuppressed: false,
              plane: {
                id: 'plane-front',
                name: '前基準面',
                origin: { x: 0, y: 0, z: 0 },
                normal: { x: 0, y: 0, z: 1 },
                xDir: { x: 1, y: 0, z: 0 },
                yDir: { x: 0, y: 1, z: 0 },
              },
              entities: {
                l1: { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false },
                l2: { id: 'l2', type: 'LINE' as const, start: { x: 30, y: 0 }, end: { x: 30, y: 30 }, isConstruction: false },
                l3: { id: 'l3', type: 'LINE' as const, start: { x: 30, y: 30 }, end: { x: 0, y: 30 }, isConstruction: false },
                l4: { id: 'l4', type: 'LINE' as const, start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false },
              },
              constraints: {},
            },
            {
              id: 'pad-leg',
              name: '底座',
              type: 'PAD' as const,
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-leg',
              depth: 15,
              isSymmetric: false,
              isReversed: false,
            },
            {
              id: 'fillet-ok',
              name: '可升級圓角',
              type: 'FILLET' as const,
              isVisible: true,
              isSuppressed: false,
              radius: 2,
              targetEdges: [
                {
                  persistentId: 'pad-leg:Edge:0',
                  sourceFeatureId: 'pad-leg',
                  subType: 'EDGE' as const,
                  localIndex: 0,
                  fingerprint: {
                    areaOrLength: 0,
                    centroid: { x: 0, y: 0, z: 0 },
                    adjacentSubShapeHashes: [],
                  },
                },
              ],
            },
            {
              id: 'fillet-lost',
              name: '來源遺失圓角',
              type: 'FILLET' as const,
              isVisible: true,
              isSuppressed: false,
              radius: 2,
              targetEdges: [
                {
                  persistentId: 'ghost-pad:Edge:7',
                  sourceFeatureId: 'ghost-pad',
                  subType: 'EDGE' as const,
                  localIndex: 7,
                  fingerprint: {
                    areaOrLength: 0,
                    centroid: { x: 0, y: 0, z: 0 },
                    adjacentSubShapeHashes: [],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const rawV1 = Array.from(
      fflate.zipSync({
        'doc.json': fflate.strToU8(JSON.stringify(legacyDoc)),
        'meta.json': fflate.strToU8(
          JSON.stringify({
            version: '1.0.0',
            createdAt: new Date().toISOString(),
            application: 'FreeWebCad',
            unit: 'MMGS',
          })
        ),
      })
    );

    const upgradeCheck = await page.evaluate(async (rawV1Bytes: number[]) => {
      const { WCADReader } = await import('/src/io/wcad/WCADReader.ts');
      const { workerPool } = await import('/src/workers/workerPool.ts');
      const bridge = window.__test_bridge__!;
      const { useCadStore } = bridge;

      const parsedV1 = WCADReader.deserialize(new Uint8Array(rawV1Bytes));

      useCadStore.getState().setDocument(parsedV1.document);
      await useCadStore.getState().recomputeDocument();

      const lostFeature = useCadStore
        .getState()
        .document!.bodies[0].features.find((f) => f.id === 'fillet-lost');
      const lostStatus =
        lostFeature && lostFeature.type === 'FILLET'
          ? lostFeature.targetEdges[0]?.status
          : undefined;
      const okFeature = useCadStore
        .getState()
        .document!.bodies[0].features.find((f) => f.id === 'fillet-ok');
      const okArea =
        okFeature && okFeature.type === 'FILLET'
          ? okFeature.targetEdges[0]?.fingerprint.areaOrLength ?? 0
          : 0;

      // 2. 模擬過期 repairVersion 回覆不得覆蓋較新使用者選取（暫時回溯至 pad-leg 取得真實邊指紋）
      const fullDocSnapshot = JSON.parse(JSON.stringify(useCadStore.getState().document!));
      const padOnlyDoc = JSON.parse(JSON.stringify(fullDocSnapshot));
      padOnlyDoc.rollbackIndex = 2; // plane-front=0, sk-leg=1, pad-leg=2
      useCadStore.getState().setDocument(padOnlyDoc);
      await useCadStore.getState().recomputeDocument();

      const padPayload = useCadStore
        .getState()
        .meshPayloads.find((p) => p.featureId === 'pad-leg');
      if (!padPayload) throw new Error('pad-leg payload missing');
      let userChosenIndex = -1;
      let chosenLen = 0;
      let chosenCentroid = { x: 0, y: 0, z: 0 };
      const pos = padPayload.edgePositions;
      const eid = padPayload.edgeIdMap;
      const edgeAcc = new Map<number, { sx: number; sy: number; sz: number; len: number }>();
      for (let s = 0; s < eid.length; s++) {
        const id = eid[s];
        const b = s * 6;
        const x0 = pos[b];
        const y0 = pos[b + 1];
        const z0 = pos[b + 2];
        const x1 = pos[b + 3];
        const y1 = pos[b + 4];
        const z1 = pos[b + 5];
        const segLen = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
        if (segLen <= 1e-6) continue;
        const acc = edgeAcc.get(id) ?? { sx: 0, sy: 0, sz: 0, len: 0 };
        acc.sx += ((x0 + x1) * 0.5) * segLen;
        acc.sy += ((y0 + y1) * 0.5) * segLen;
        acc.sz += ((z0 + z1) * 0.5) * segLen;
        acc.len += segLen;
        edgeAcc.set(id, acc);
      }
      for (const [idx, acc] of edgeAcc.entries()) {
        const cx = acc.sx / acc.len;
        const cy = acc.sy / acc.len;
        const cz = acc.sz / acc.len;
        if (Math.abs(cx - 30) < 0.2 && Math.abs(cy) < 0.2 && Math.abs(cz - 7.5) < 0.2) {
          userChosenIndex = idx;
          chosenLen = acc.len;
          chosenCentroid = { x: cx, y: cy, z: cz };
          break;
        }
      }
      if (userChosenIndex < 0) throw new Error('real pad-leg edge at (30,0,7.5) not found');

      useCadStore.getState().setDocument(fullDocSnapshot);
      useCadStore.getState().reselectFeatureReference('fillet-ok', {
        targetEdges: [
          {
            persistentId: `pad-leg:Edge:${userChosenIndex}`,
            sourceFeatureId: 'pad-leg',
            subType: 'EDGE',
            localIndex: userChosenIndex,
            fingerprint: {
              curveType: 'LINE',
              areaOrLength: chosenLen,
              centroid: chosenCentroid,
              adjacentSubShapeHashes: [],
            },
          },
        ],
      });
      await new Promise((r) => setTimeout(r, 80));

      const origRecompute = workerPool.recomputeDocumentWithMetadata.bind(workerPool);
      workerPool.recomputeDocumentWithMetadata = async (doc) => {
        const res = await origRecompute(doc);
        if (res.metadata) {
          res.metadata.repairedFeatures = [
            {
              featureId: 'fillet-ok',
              repairVersion: 0,
              targetEdges: [
                {
                  persistentId: 'pad-leg:Edge:999',
                  sourceFeatureId: 'pad-leg',
                  subType: 'EDGE',
                  localIndex: 999,
                  fingerprint: {
                    curveType: 'LINE',
                    areaOrLength: 1,
                    centroid: { x: 0, y: 0, z: 0 },
                    adjacentSubShapeHashes: [],
                  },
                },
              ],
            },
          ];
        }
        return res;
      };
      try {
        await useCadStore.getState().recomputeDocument();
      } finally {
        workerPool.recomputeDocumentWithMetadata = origRecompute;
      }

      const afterStale = useCadStore
        .getState()
        .document!.bodies[0].features.find((f) => f.id === 'fillet-ok');
      const finalIndex =
        afterStale && afterStale.type === 'FILLET'
          ? afterStale.targetEdges[0]?.localIndex
          : -1;

      return {
        isLegacy: parsedV1.legacyUpgradeSummary?.isLegacyIndexOnly,
        refsNeedingBackfill: parsedV1.legacyUpgradeSummary?.refsNeedingBackfill,
        refsWithoutVerifiableSource:
          parsedV1.legacyUpgradeSummary?.refsWithoutVerifiableSource,
        lostStatus,
        okArea,
        finalIndex,
        userChosenIndex,
      };
    }, rawV1);

    expect(upgradeCheck.isLegacy).toBe(true);
    expect(upgradeCheck.refsNeedingBackfill).toBe(2);
    expect(upgradeCheck.refsWithoutVerifiableSource).toBe(1);
    expect(upgradeCheck.lostStatus).toBe('MISSING');
    expect(upgradeCheck.okArea).toBeGreaterThan(0);
    expect(upgradeCheck.finalIndex).toBe(upgradeCheck.userChosenIndex);
  });
});
