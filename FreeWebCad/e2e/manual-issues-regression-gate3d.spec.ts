/**
 * Gate 3.D: 手動測試三大缺陷端到端回歸驗收與終局品質放行套件
 * File: FreeWebCad/e2e/manual-issues-regression-gate3d.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.29-gate-3d-manual-defects-e2e-verification-gate.md
 * 2. docs/tasks/task-3.26-bvh-indirect-face-selection-and-highlight.md
 * 3. docs/tasks/task-3.27-rollback-bar-drag-and-dag-sync.md
 * 4. docs/tasks/task-3.28-sketch-edit-downstream-3d-dag-recompute.md
 * 5. GEMINI.md 最高開發憲法（五大鐵律、SolidWorks UX、純前端 WebGL/Canvas）
 * 6. TESTING_CONSTITUTION.md（唯讀硬斷言審計模式，100% PASS 放行門檻）
 *
 * 涵蓋三大手動測試缺陷端到端硬斷言：
 * - 測項一（防禦「點面出現大量散落土黃色三角形」）：
 *   BVH `indirect: true` 索引零原地重排、整張面 100% 共面完整選取與持續天藍高亮（#0284c7），無散落三角片。
 * - 測項二（防禦「回溯棒無法拉動」）：
 *   真實滑鼠上下拖曳回溯棒至中段（Pad1 之後、Sketch2 之前）、向上拖至預設基準面底緣清空實體，再拖回特徵樹底端還原。
 * - 測項三（防禦「前面草圖更新 3D 沒有跟著更新」）：
 *   雙擊編輯最上游草圖尺寸（含跨回溯情境與全域設計變數聯動）確認後，下游所有 3D 特徵自動同步重算更新包圍盒。
 */

import { test, expect, type Page } from '@playwright/test';

/**
 * 輔助函式：建立帶有約束的 40x40 矩形 + 中心孔洞（>40 個三角面）之 3D 伸長實體
 */
async function setupPerforatedSolidPad(
  page: Page,
  width = 40,
  height = 40,
  holeRadius = 8,
  depth = 20
): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await page.evaluate(
    async ({ w, h, r }) => {
      const bridge = window.__test_bridge__;
      if (!bridge) throw new Error('__test_bridge__ not found');
      const store = bridge.useSketchStore.getState();

      const p1 = { id: 'p1', type: 'POINT' as const, position: { x: -w / 2, y: -h / 2 }, isConstruction: false };
      const p2 = { id: 'p2', type: 'POINT' as const, position: { x: w / 2, y: -h / 2 }, isConstruction: false };
      const p3 = { id: 'p3', type: 'POINT' as const, position: { x: w / 2, y: h / 2 }, isConstruction: false };
      const p4 = { id: 'p4', type: 'POINT' as const, position: { x: -w / 2, y: h / 2 }, isConstruction: false };

      const l1 = { id: 'l1', type: 'LINE' as const, start: { x: -w / 2, y: -h / 2 }, end: { x: w / 2, y: -h / 2 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE' as const, start: { x: w / 2, y: -h / 2 }, end: { x: w / 2, y: h / 2 }, isConstruction: false };
      const l3 = { id: 'l3', type: 'LINE' as const, start: { x: w / 2, y: h / 2 }, end: { x: -w / 2, y: h / 2 }, isConstruction: false };
      const l4 = { id: 'l4', type: 'LINE' as const, start: { x: -w / 2, y: h / 2 }, end: { x: -w / 2, y: -h / 2 }, isConstruction: false };
      const hole = { id: 'c_hole', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: r, isConstruction: false };

      store.addEntities([p1, p2, p3, p4, l1, l2, l3, l4, hole]);
      await store.solveSketch();
      await store.confirmSketch();
    },
    { w: width, h: height, r: holeRadius }
  );

  await page.waitForTimeout(300);

  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();
  await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

  const depthInput = leftDock.locator('input[placeholder*="20"]');
  if (await depthInput.isVisible()) {
    await depthInput.fill(String(depth));
  }

  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await page.waitForTimeout(600);
}

/**
 * 輔助函式：建立完整幾何與尺寸約束之矩形草圖（0,0 至 width,height），便於後續雙擊草圖修改寬度約束
 */
async function createConstrainedRectSketchAndPad(
  page: Page,
  width = 40,
  height = 40,
  depth = 20
): Promise<{ sketchId: string; padId: string }> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await page.evaluate(
    async ({ w, h }) => {
      const bridge = window.__test_bridge__;
      if (!bridge) throw new Error('__test_bridge__ not found');
      const store = bridge.useSketchStore.getState();

      const l1 = { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: w, y: 0 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE' as const, start: { x: w, y: 0 }, end: { x: w, y: h }, isConstruction: false };
      const l3 = { id: 'l3', type: 'LINE' as const, start: { x: w, y: h }, end: { x: 0, y: h }, isConstruction: false };
      const l4 = { id: 'l4', type: 'LINE' as const, start: { x: 0, y: h }, end: { x: 0, y: 0 }, isConstruction: false };

      store.addEntities([l1, l2, l3, l4]);

      store.addConstraints([
        {
          id: 'c-origin',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l1', subIndex: 0 },
            { entityId: 'ORIGIN', subIndex: 0 },
          ],
          isDriving: true,
        },
        {
          id: 'c-c1',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l1', subIndex: 1 },
            { entityId: 'l2', subIndex: 0 },
          ],
          isDriving: true,
        },
        {
          id: 'c-c2',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l2', subIndex: 1 },
            { entityId: 'l3', subIndex: 0 },
          ],
          isDriving: true,
        },
        {
          id: 'c-c3',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l3', subIndex: 1 },
            { entityId: 'l4', subIndex: 0 },
          ],
          isDriving: true,
        },
        {
          id: 'c-c4',
          type: 'COINCIDENT',
          targets: [
            { entityId: 'l4', subIndex: 1 },
            { entityId: 'l1', subIndex: 0 },
          ],
          isDriving: true,
        },
        { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'l1' }], isDriving: true },
        { id: 'c-h3', type: 'HORIZONTAL', targets: [{ entityId: 'l3' }], isDriving: true },
        { id: 'c-v2', type: 'VERTICAL', targets: [{ entityId: 'l2' }], isDriving: true },
        { id: 'c-v4', type: 'VERTICAL', targets: [{ entityId: 'l4' }], isDriving: true },
        {
          id: 'c-width',
          name: 'WidthDim',
          type: 'DISTANCE',
          targets: [{ entityId: 'l1' }],
          value: w,
          isDriving: true,
        },
        {
          id: 'c-height',
          name: 'HeightDim',
          type: 'DISTANCE',
          targets: [{ entityId: 'l2' }],
          value: h,
          isDriving: true,
        },
      ]);

      await store.solveSketch();
      await store.confirmSketch();
    },
    { w: width, h: height }
  );

  await page.waitForTimeout(300);

  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();
  await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

  const depthInput = leftDock.locator('input[placeholder*="20"]');
  if (await depthInput.isVisible()) {
    await depthInput.fill(String(depth));
  }

  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await page.waitForTimeout(600);

  return page.evaluate(() => {
    const bridge = window.__test_bridge__;
    const body = bridge?.useCadStore.getState().document?.bodies[0];
    const sk = body?.features.find((f) => f.type === 'SKETCH');
    const pad = body?.features.find((f) => f.type === 'PAD');
    return {
      sketchId: sk?.id ?? '',
      padId: pad?.id ?? '',
    };
  });
}

test.describe('Gate 3.D: 手動測試三大缺陷端到端回歸驗收與終局品質放行套件', () => {
  // =========================================================================
  // 測項一：防禦「點面出現大量散落土黃色三角形」
  // BVH indirect: true 整面拾取與持續天藍高亮 (#0284c7)
  // =========================================================================
  test.describe('測項一：BVH indirect:true 索引零重排、整張面 100% 共面選取與天藍持續高亮', () => {
    test('1.1 建立 >40 三角面之帶孔 3D 實體，滑鼠移動並單擊實體平坦面：BVH 索引零重排，Hover 與 Selected 高亮面 100% 共面且完整覆蓋該 B-Rep 面全數三角形', async ({
      page,
    }) => {
      await setupPerforatedSolidPad(page, 40, 40, 8, 20);

      const canvas = page.locator('canvas').first();
      await expect(canvas).toBeVisible();
      const rect = await canvas.boundingBox();
      expect(rect).not.toBeNull();
      if (!rect) return;

      // 選擇偏移中心孔洞之平坦面位置 (孔半徑 8，外框 [-20, 20]，點擊右上方平坦區)
      const hitX = rect.x + rect.width * 0.56;
      const hitY = rect.y + rect.height * 0.44;

      // 1. 滑鼠懸停至實體表面
      await page.mouse.move(hitX, hitY);
      await page.waitForTimeout(200);

      // 2. 單擊選取該表面
      await page.mouse.click(hitX, hitY);
      await page.waitForTimeout(300);

      // 驗證 FaceContextToolbar 浮動工具列出現，代表成功選中平坦面
      await expect(page.locator('[data-testid="face-context-toolbar"]')).toBeVisible({
        timeout: 5000,
      });

      // 3. 深入檢驗 Three.js 幾何索引、BVH indirect 狀態與 Hover / Selected 高亮網格三角形共面性
      const bvhAndHighlightAudit = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ missing');

        const cadState = bridge.useCadStore.getState();
        const selectedFaces = cadState.selectedSubShapes.filter((s) => s.subType === 'FACE');
        if (selectedFaces.length === 0) {
          return { error: 'No FACE selected' };
        }

        const selFace = selectedFaces[0];
        const payload = cadState.meshPayloads.find((p) => p.featureId === selFace.sourceFeatureId);
        const group = bridge.modelGroups?.get(selFace.sourceFeatureId);
        const raycaster = bridge.selectionRaycaster;

        if (!payload || !group || !raycaster) {
          return { error: 'Missing payload, group, or raycaster' };
        }

        const totalTriangles = payload.faceIdMap.length;
        const geomIndexAttr = group.faceMesh.geometry.getIndex();
        if (!geomIndexAttr) {
          return { error: 'Missing faceMesh geometry index' };
        }

        const geomIndexArray = geomIndexAttr.array as Uint32Array;
        const payloadIndexArray = payload.faceIndices;

        // 斷言 1：檢查 faceGeometry.getIndex().array 與 payload.faceIndices 元素順序 100% 一致（零原地重排）
        let indexMismatchCount = 0;
        const len = Math.min(geomIndexArray.length, payloadIndexArray.length);
        for (let i = 0; i < len; i++) {
          if (geomIndexArray[i] !== payloadIndexArray[i]) {
            indexMismatchCount++;
          }
        }

        // 計算該 localIndex 在原始 faceIdMap 中應有的三角形總數
        let expectedFaceTriCount = 0;
        for (let t = 0; t < payload.faceIdMap.length; t++) {
          if (payload.faceIdMap[t] === selFace.localIndex) {
            expectedFaceTriCount++;
          }
        }

        // 檢查 Hover 高亮網格与 Selected 持久天藍網格之三角形數量與法向共面性
        const evaluateHighlightMesh = (mesh: any) => {
          const posAttr = mesh.geometry.getAttribute('position');
          const idxAttr = mesh.geometry.getIndex();
          if (!posAttr || !idxAttr || idxAttr.count === 0) {
            return { triCount: 0, minDot: 0, visible: mesh.visible, colorHex: mesh.material.color.getHex() };
          }

          const triCount = Math.floor(idxAttr.count / 3);
          const normals: Array<{ x: number; y: number; z: number }> = [];

          for (let t = 0; t < triCount; t++) {
            const i0 = idxAttr.getX(t * 3);
            const i1 = idxAttr.getX(t * 3 + 1);
            const i2 = idxAttr.getX(t * 3 + 2);

            const ax = posAttr.getX(i0), ay = posAttr.getY(i0), az = posAttr.getZ(i0);
            const bx = posAttr.getX(i1), by = posAttr.getY(i1), bz = posAttr.getZ(i1);
            const cx = posAttr.getX(i2), cy = posAttr.getY(i2), cz = posAttr.getZ(i2);

            const ux = bx - ax, uy = by - ay, uz = bz - az;
            const vx = cx - ax, vy = cy - ay, vz = cz - az;
            const nx = uy * vz - uz * vy;
            const ny = uz * vx - ux * vz;
            const nz = ux * vy - uy * vx;
            const nLen = Math.hypot(nx, ny, nz);
            if (nLen > 1e-9) {
              normals.push({ x: nx / nLen, y: ny / nLen, z: nz / nLen });
            }
          }

          const refNormal = normals[0] ?? { x: 0, y: 0, z: 1 };
          let minDot = 1;
          for (const n of normals) {
            const dot = n.x * refNormal.x + n.y * refNormal.y + n.z * refNormal.z;
            if (dot < minDot) minDot = dot;
          }

          return {
            triCount,
            minDot,
            visible: mesh.visible,
            colorHex: mesh.material.color.getHex(),
          };
        };

        const hoverStats = evaluateHighlightMesh(raycaster.getHighlightFaceMesh());
        const selectedStats = evaluateHighlightMesh(raycaster.getSelectedFaceMesh());

        return {
          error: null,
          totalTriangles,
          indexLengthMatch: geomIndexArray.length === payloadIndexArray.length,
          indexMismatchCount,
          selectedFaceLocalIndex: selFace.localIndex,
          expectedFaceTriCount,
          hoverStats,
          selectedStats,
        };
      });

      expect(bvhAndHighlightAudit.error).toBeNull();
      // 實體總三角面數必須遠大於 40（實際帶孔立方體 > 80 個三角面）
      expect(bvhAndHighlightAudit.totalTriangles).toBeGreaterThan(40);
      // 1. BVH 建樹後索引陣列長度相等且 100% 零錯位重排
      expect(bvhAndHighlightAudit.indexLengthMatch).toBe(true);
      expect(bvhAndHighlightAudit.indexMismatchCount).toBe(0);

      // 2. 該帶孔頂面本身具有多個三角面 (> 12)
      expect(bvhAndHighlightAudit.expectedFaceTriCount).toBeGreaterThan(12);

      // 3. 持久天藍選取面網格 (#0284c7) 100% 涵蓋該 B-Rep localIndex 全數三角面，且所有三角面法向點積 > 0.999
      expect(bvhAndHighlightAudit.selectedStats!.visible).toBe(true);
      expect(bvhAndHighlightAudit.selectedStats!.colorHex).toBe(0x0284c7);
      expect(bvhAndHighlightAudit.selectedStats!.triCount).toBe(
        bvhAndHighlightAudit.expectedFaceTriCount
      );
      expect(bvhAndHighlightAudit.selectedStats!.minDot).toBeGreaterThan(0.999);

      // 4. 懸停高亮面網格 (#f59e0b) 同樣 100% 共面且無跨面散落三角片
      expect(bvhAndHighlightAudit.hoverStats!.colorHex).toBe(0xf59e0b);
      expect(bvhAndHighlightAudit.hoverStats!.triCount).toBe(
        bvhAndHighlightAudit.expectedFaceTriCount
      );
      expect(bvhAndHighlightAudit.hoverStats!.minDot).toBeGreaterThan(0.999);

      // 5. 將滑鼠移開至視埠左上角空白處：Hover 土黃色預覽消失，但已選取天藍色整面高亮依然持續保持顯示！
      await page.mouse.move(rect.x + 15, rect.y + 15);
      await page.waitForTimeout(150);

      const postMoveOut = await page.evaluate(() => {
        const raycaster = window.__test_bridge__?.selectionRaycaster;
        return {
          hoverVisible: raycaster?.getHighlightFaceMesh().visible ?? true,
          selectedVisible: raycaster?.getSelectedFaceMesh().visible ?? false,
          selectedTriCount: Math.floor(
            (raycaster?.getSelectedFaceMesh().geometry.getIndex()?.count ?? 0) / 3
          ),
        };
      });

      expect(postMoveOut.hoverVisible).toBe(false);
      expect(postMoveOut.selectedVisible).toBe(true);
      expect(postMoveOut.selectedTriCount).toBe(bvhAndHighlightAudit.expectedFaceTriCount);
    });
  });

  // =========================================================================
  // 測項二：防禦「回溯棒無法拉動」
  // 真實滑鼠按住拖曳回溯棒向上下調度與重算
  // =========================================================================
  test.describe('測項二：真實滑鼠上下拖曳回溯棒（Rollback Bar）至中段、基準面底緣與末端還原', () => {
    test('2.1 建立 Sketch1 -> Pad1 -> Sketch2 -> Pad2 -> Fillet1 多特徵樹，以真實滑鼠拖曳回溯棒至 Pad1 之後、再拖至基準面底緣清空實體、最後拖回底端恢復完整 Fillet1', async ({
      page,
    }) => {
      // 1. 建立 Sketch1 (40x40, Z=0..20) -> Pad1
      const { padId: pad1Id } = await createConstrainedRectSketchAndPad(page, 40, 40, 20);
      expect(pad1Id).toBeTruthy();

      const header = page.locator('header');
      const leftDock = page.locator('aside').first();

      // 2. 建立 Sketch2 (在前基準面繪製 20x20 矩形) -> Pad2 (伸長 50mm，使總 Z 深度擴展至 50mm)
      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ missing');
        const store = bridge.useSketchStore.getState();
        const l1 = { id: 's2_l1', type: 'LINE' as const, start: { x: 10, y: 10 }, end: { x: 30, y: 10 }, isConstruction: false };
        const l2 = { id: 's2_l2', type: 'LINE' as const, start: { x: 30, y: 10 }, end: { x: 30, y: 30 }, isConstruction: false };
        const l3 = { id: 's2_l3', type: 'LINE' as const, start: { x: 30, y: 30 }, end: { x: 10, y: 30 }, isConstruction: false };
        const l4 = { id: 's2_l4', type: 'LINE' as const, start: { x: 10, y: 30 }, end: { x: 10, y: 10 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });
      await page.waitForTimeout(300);

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      const depthInput2 = leftDock.locator('input[placeholder*="20"]');
      await depthInput2.fill('50');
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 3. 建立 Fillet1 (對實體邊線倒圓角 R=2mm)
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /圓角/ }).click();
      await expect(leftDock).toContainText(/圓角/);

      // 選取一條邊線以完成 Fillet1
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        if (!bridge) return;
        const store = bridge.useCadStore.getState();
        const body = store.document?.bodies[0];
        const pad2 = body?.features.filter((f) => f.type === 'PAD')[1];
        if (!pad2) return;
        store.setSelectedSubShapes([
          {
            persistentId: `${pad2.id}:Edge:0`,
            sourceFeatureId: pad2.id,
            subType: 'EDGE',
            localIndex: 0,
            fingerprint: {
              curveType: 'LINE',
              areaOrLength: 20,
              centroid: { x: 20, y: 0, z: 0 },
              adjacentSubShapeHashes: [],
            },
          },
        ]);
      });
      await page.waitForTimeout(300);
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 預先選取一個子圖元，驗證回溯時會自動清空 selectedSubShapes
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        bridge?.useCadStore.getState().setSelectedSubShapes([
          {
            persistentId: 'dummy:Face:0',
            sourceFeatureId: 'dummy',
            subType: 'FACE',
            localIndex: 0,
          },
        ]);
      });

      // 查核完整特徵樹順序：[0:前基準面, 1:上基準面, 2:右基準面, 3:Sketch1, 4:Pad1, 5:Sketch2, 6:Pad2, 7:Fillet1]
      const initialTree = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const s = bridge!.useCadStore.getState();
        const body = s.document!.bodies[0];
        return {
          rollbackIndex: s.rollbackIndex,
          featureTypes: body.features.map((f) => ({ id: f.id, name: f.name, type: f.type })),
          maxZ: Math.max(...s.meshPayloads.map((p) => p.boundingBox.max.z)),
        };
      });

      expect(initialTree.rollbackIndex).toBe(-1);
      expect(initialTree.featureTypes.length).toBe(8);
      expect(initialTree.featureTypes[3].type).toBe('SKETCH');
      expect(initialTree.featureTypes[4].type).toBe('PAD');
      expect(initialTree.featureTypes[5].type).toBe('SKETCH');
      expect(initialTree.featureTypes[6].type).toBe('PAD');
      expect(initialTree.featureTypes[7].type).toBe('FILLET');
      expect(initialTree.maxZ).toBeCloseTo(50, 1);

      // =====================================================================
      // 階段 A：以真實滑鼠按住底部回溯棒，向上拖曳停放在 Pad1 (index 4) 之後、Sketch2 (index 5) 之前
      // =====================================================================
      const bottomRollbackHandle = page.locator('[data-testid="rollback-bar-handle"]');
      const pad1Row = page.locator('[data-feature-index="4"]');
      const sketch2Row = page.locator('[data-feature-index="5"]');
      const pad2Row = page.locator('[data-feature-index="6"]');
      const fillet1Row = page.locator('[data-feature-index="7"]');

      const handleBox = await bottomRollbackHandle.boundingBox();
      const pad1Box = await pad1Row.boundingBox();
      const sketch2Box = await sketch2Row.boundingBox();
      expect(handleBox).not.toBeNull();
      expect(pad1Box).not.toBeNull();
      expect(sketch2Box).not.toBeNull();
      if (!handleBox || !pad1Box || !sketch2Box) return;

      const startX = handleBox.x + handleBox.width / 2;
      const startY = handleBox.y + handleBox.height / 2;
      // 目標 Y 位於 Pad1 下半部與 Sketch2 上半部之間（確保落點為 index 4：Pad1 之後）
      const targetMidY = pad1Box.y + pad1Box.height * 0.85;

      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX, targetMidY, { steps: 8 });

      // 拖曳期間驗證出現藍色 Snap Guide 導引線
      await expect(page.locator('[data-testid="rollback-snap-guide"]')).toBeVisible();

      await page.mouse.up();
      await page.waitForTimeout(600);

      // 硬斷言階段 A 結果：
      // 1. rollbackIndex === 4 (Pad1)
      // 2. selectedSubShapes 已自動清空
      // 3. Pad2 與 Fillet1 在特徵樹呈現 opacity-40 灰化狀態
      // 4. 視埠 meshPayloads 包圍盒退回僅含 Pad1 (maxZ = 20，而非 50)
      const afterMidRollback = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const s = bridge!.useCadStore.getState();
        const solidPayloads = s.meshPayloads.filter((p) => p.facePositions.length > 0);
        return {
          rollbackIndex: s.rollbackIndex,
          selectedSubShapesCount: s.selectedSubShapes.length,
          solidCount: solidPayloads.length,
          solidFeatureId: solidPayloads[0]?.featureId ?? null,
          maxZ: solidPayloads[0]?.boundingBox.max.z ?? 0,
        };
      });

      expect(afterMidRollback.rollbackIndex).toBe(4);
      expect(afterMidRollback.selectedSubShapesCount).toBe(0);
      expect(afterMidRollback.solidCount).toBe(1);
      expect(afterMidRollback.solidFeatureId).toBe(initialTree.featureTypes[4].id);
      expect(afterMidRollback.maxZ).toBeCloseTo(20, 1);

      await expect(pad2Row).toHaveClass(/opacity-40/);
      await expect(fillet1Row).toHaveClass(/opacity-40/);

      // =====================================================================
      // 階段 B：接續按住行內 ROLLBACK 橫條，向上拖至預設基準面底緣 (index 2: 右基準面之後)
      // 將所有使用者建模特徵完全回溯清空
      // =====================================================================
      const inlineHandle = page.locator('[data-testid="rollback-bar-inline-handle"]');
      await expect(inlineHandle).toBeVisible();
      const inlineBox = await inlineHandle.boundingBox();
      const rightPlaneRow = page.locator('[data-feature-index="2"]');
      const rightPlaneBox = await rightPlaneRow.boundingBox();
      expect(inlineBox).not.toBeNull();
      expect(rightPlaneBox).not.toBeNull();
      if (!inlineBox || !rightPlaneBox) return;

      const inlineStartX = inlineBox.x + inlineBox.width / 2;
      const inlineStartY = inlineBox.y + inlineBox.height / 2;
      const topFloorY = rightPlaneBox.y + rightPlaneBox.height * 0.75;

      await page.mouse.move(inlineStartX, inlineStartY);
      await page.mouse.down();
      await page.mouse.move(inlineStartX, topFloorY, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(600);

      // 硬斷言階段 B 結果：
      // rollbackIndex === 2（三大預設基準面保留未灰化，所有使用者特徵全部回溯，3D 視埠實體網格清空為 0）
      const afterFloorRollback = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const s = bridge!.useCadStore.getState();
        const body = s.document!.bodies[0];
        return {
          rollbackIndex: s.rollbackIndex,
          tipFeatureId: body.tipFeatureId,
          meshPayloadCount: s.meshPayloads.length,
          modelGroupCount: bridge?.modelGroups?.size ?? -1,
        };
      });

      expect(afterFloorRollback.rollbackIndex).toBe(2);
      expect(afterFloorRollback.tipFeatureId).toBeNull();
      expect(afterFloorRollback.meshPayloadCount).toBe(0);
      expect(afterFloorRollback.modelGroupCount).toBe(0);

      // 三大預設基準面不灰化，Pad1 已被灰化
      await expect(rightPlaneRow).not.toHaveClass(/opacity-40/);
      await expect(pad1Row).toHaveClass(/opacity-40/);

      // =====================================================================
      // 階段 C：將行內回溯棒向下拖回特徵樹最底端釋放，硬斷言 rollbackIndex === -1 且完整 Fillet1 實體恢復
      // =====================================================================
      const inlineBox2 = await inlineHandle.boundingBox();
      const lastFeatureBox = await fillet1Row.boundingBox();
      expect(inlineBox2).not.toBeNull();
      expect(lastFeatureBox).not.toBeNull();
      if (!inlineBox2 || !lastFeatureBox) return;

      await page.mouse.move(inlineBox2.x + inlineBox2.width / 2, inlineBox2.y + inlineBox2.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        inlineBox2.x + inlineBox2.width / 2,
        lastFeatureBox.y + lastFeatureBox.height + 25,
        { steps: 10 }
      );
      await page.mouse.up();
      await page.waitForTimeout(600);

      const afterRestoreEnd = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const s = bridge!.useCadStore.getState();
        const body = s.document!.bodies[0];
        const solidPayloads = s.meshPayloads.filter((p) => p.facePositions.length > 0);
        return {
          rollbackIndex: s.rollbackIndex,
          tipFeatureId: body.tipFeatureId,
          solidFeatureId: solidPayloads[0]?.featureId ?? null,
          maxZ: solidPayloads[0]?.boundingBox.max.z ?? 0,
        };
      });

      expect(afterRestoreEnd.rollbackIndex).toBe(-1);
      expect(afterRestoreEnd.tipFeatureId).toBe(initialTree.featureTypes[7].id);
      expect(afterRestoreEnd.solidFeatureId).toBe(initialTree.featureTypes[7].id);
      expect(afterRestoreEnd.maxZ).toBeCloseTo(50, 1);
      await expect(fillet1Row).not.toHaveClass(/opacity-40/);
    });
  });

  // =========================================================================
  // 測項三：防禦「前面草圖更新 3D 沒有跟著更新」
  // 編輯上游草圖後下游所有 3D 特徵自動同步重算
  // =========================================================================
  test.describe('測項三：編輯上游草圖（含跨回溯情境與全域設計變數）確認後下游 3D 特徵自動同步重算', () => {
    test('3.1 建立 Sketch1(40x40) -> Pad1(20) -> 偏移基準面 -> Sketch2 -> Pad2，雙擊特徵樹編輯最上游 Sketch1 將寬度由 40 改為 80 並點擊綠勾確認：下游 3D 實體自動重算擴張 X 包圍盒至 80，且 Sketch1 保持隱藏無殘影', async ({
      page,
    }) => {
      // 1. 建立 Sketch1 (40x40) -> Pad1 (depth: 20)
      const { sketchId: sketch1Id } = await createConstrainedRectSketchAndPad(page, 40, 40, 20);
      expect(sketch1Id).toBeTruthy();

      const header = page.locator('header');
      const leftDock = page.locator('aside').first();

      // 2. 建立偏移基準面 (距離前基準面 Offset = 20mm，即貼齊 Pad1 頂面) -> Sketch2 -> Pad2 (depth: 15)
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: '基準面' }).click();
      await page.locator('[data-testid="datum-mode-offset"]').click();
      await page.locator('[data-testid="datum-offset-input"]').fill('20');
      await page.locator('[data-testid="datum-confirm-btn"]').click();
      await page.waitForTimeout(400);

      // 選取新建的基準面開啟 Sketch2
      await leftDock.getByText(/基準面/).last().click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();
        const l1 = { id: 'top_l1', type: 'LINE' as const, start: { x: 5, y: 5 }, end: { x: 25, y: 5 }, isConstruction: false };
        const l2 = { id: 'top_l2', type: 'LINE' as const, start: { x: 25, y: 5 }, end: { x: 25, y: 25 }, isConstruction: false };
        const l3 = { id: 'top_l3', type: 'LINE' as const, start: { x: 25, y: 25 }, end: { x: 5, y: 25 }, isConstruction: false };
        const l4 = { id: 'top_l4', type: 'LINE' as const, start: { x: 5, y: 25 }, end: { x: 5, y: 5 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });
      await page.waitForTimeout(300);

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      const depthInput2 = leftDock.locator('input[placeholder*="20"]');
      await depthInput2.fill('15');
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 驗證編輯前主實體包圍盒：X 寬度 = 40，Z 高度 = 20 + 15 = 35
      const beforeEdit = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const s = bridge!.useCadStore.getState();
        const solid = s.meshPayloads.find((p) => p.facePositions.length > 0);
        return {
          widthX: solid ? solid.boundingBox.max.x - solid.boundingBox.min.x : 0,
          heightZ: solid ? solid.boundingBox.max.z - solid.boundingBox.min.z : 0,
        };
      });
      expect(beforeEdit.widthX).toBeCloseTo(40, 1);
      expect(beforeEdit.heightZ).toBeCloseTo(35, 1);

      // 3. 在特徵樹雙擊最上游 Sketch1 進入草圖編輯模式
      const sketch1Row = page.locator(`[data-feature-id="${sketch1Id}"]`);
      await expect(sketch1Row).toBeVisible();
      await sketch1Row.dblclick();
      await page.waitForTimeout(300);

      // 驗證已進入 Sketch1 編輯模式且右上角 ConfirmationCorner 可見
      const confirmCorner = page.locator('aside[aria-label="確認角落"]');
      await expect(confirmCorner).toBeVisible();

      // 開啟尺寸修改浮動視窗 (DimensionInputPopover) 將寬度約束 c-width 自 40 修改為 80
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        bridge?.useSketchStore.getState().openDimensionInput({
          constraintId: 'c-width',
          initialValue: 40,
          unit: 'mm',
          screenPosition: { x: 400, y: 300 },
          isNew: false,
        });
      });

      const dimInput = page.locator('input[type="text"]').first();
      await expect(dimInput).toBeVisible();
      await dimInput.fill('80');
      await dimInput.press('Enter');
      await page.waitForTimeout(300);

      // 4. 點擊右上角確認角落綠勾（✓），不手動呼叫任何額外重算
      await confirmCorner.locator('button[title*="確認"]').click();
      await page.waitForTimeout(700);

      // 5. 硬斷言：
      // (a) 主實體包圍盒 X 寬度自動由 40 擴張為 80
      // (b) 下游 Pad2 依然保留（總 Z 高度維持 35）
      // (c) 已消耗之 Sketch1 保持 isVisible: false 且視埠無孤立草圖線框殘影
      const afterEdit = await page.evaluate((sk1Id) => {
        const bridge = window.__test_bridge__;
        const s = bridge!.useCadStore.getState();
        const body = s.document!.bodies[0];
        const sk1 = body.features.find((f) => f.id === sk1Id);
        const solid = s.meshPayloads.find((p) => p.facePositions.length > 0);
        const sketchPayloads = s.meshPayloads.filter((p) => p.featureId === sk1Id);
        return {
          widthX: solid ? solid.boundingBox.max.x - solid.boundingBox.min.x : 0,
          heightZ: solid ? solid.boundingBox.max.z - solid.boundingBox.min.z : 0,
          sk1Visible: sk1?.isVisible ?? true,
          sketchPayloadCount: sketchPayloads.length,
        };
      }, sketch1Id);

      expect(afterEdit.widthX).toBeCloseTo(80, 1);
      expect(afterEdit.heightZ).toBeCloseTo(35, 1);
      expect(afterEdit.sk1Visible).toBe(false);
      expect(afterEdit.sketchPayloadCount).toBe(0);
    });

    test('3.2 補測跨回溯編輯與全域設計變數聯動：(a) 先回溯至 Sketch1 修改尺寸再推進回溯棒至末端，下游 Pad1 必重算不命中舊快取；(b) 修改全域變數自動重解草圖並更新 3D 實體包圍盒', async ({
      page,
    }) => {
      const { sketchId: sketch1Id } = await createConstrainedRectSketchAndPad(page, 40, 40, 20);

      // =====================================================================
      // 子情境 A：先回溯至 Sketch1 (index 3)，編輯高度 c-height 由 40 改為 70，確認後再推進回溯棒至末端 (-1)
      // =====================================================================
      const sketch1Row = page.locator(`[data-feature-id="${sketch1Id}"]`);
      const bottomRollbackHandle = page.locator('[data-testid="rollback-bar-handle"]');
      const handleBox = await bottomRollbackHandle.boundingBox();
      const sketch1Box = await sketch1Row.boundingBox();
      expect(handleBox).not.toBeNull();
      expect(sketch1Box).not.toBeNull();
      if (!handleBox || !sketch1Box) return;

      // 滑鼠將回溯棒拖曳至 Sketch1 (index 3) 之後、Pad1 (index 4) 之前
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        handleBox.x + handleBox.width / 2,
        sketch1Box.y + sketch1Box.height * 0.85,
        { steps: 8 }
      );
      await page.mouse.up();
      await page.waitForTimeout(500);

      const rbAtSketch = await page.evaluate(() => {
        return window.__test_bridge__?.useCadStore.getState().rollbackIndex ?? -99;
      });
      expect(rbAtSketch).toBe(3);

      // 雙擊編輯 Sketch1，將 c-height 改為 70 並綁定全域變數公式 'BoxWidth' 給 c-width
      await sketch1Row.dblclick();
      await page.waitForTimeout(300);

      // 先設定全域變數 BoxWidth = 60
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        bridge?.useCadStore.getState().setGlobalVariable('BoxWidth', '60', 'mm');
      });

      // 修改 c-height 為 70，c-width 為公式 'BoxWidth'
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const skStore = bridge!.useSketchStore.getState();
        skStore.updateConstraintValue('c-height', 70);
        skStore.updateConstraintValue('c-width', 60, 'BoxWidth');
        await skStore.solveSketch();
      });

      const confirmCorner = page.locator('aside[aria-label="確認角落"]');
      await confirmCorner.locator('button[title*="確認"]').click();
      await page.waitForTimeout(500);

      // 將行內回溯棒拖回特徵樹底端釋放 (還原至 -1)
      const inlineHandle = page.locator('[data-testid="rollback-bar-inline-handle"]');
      const pad1Row = page.locator('[data-feature-index="4"]');
      const inlineBox = await inlineHandle.boundingBox();
      const pad1Box = await pad1Row.boundingBox();
      expect(inlineBox).not.toBeNull();
      expect(pad1Box).not.toBeNull();
      if (!inlineBox || !pad1Box) return;

      await page.mouse.move(inlineBox.x + inlineBox.width / 2, inlineBox.y + inlineBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        inlineBox.x + inlineBox.width / 2,
        pad1Box.y + pad1Box.height + 30,
        { steps: 8 }
      );
      await page.mouse.up();
      await page.waitForTimeout(700);

      // 硬斷言：Pad1 絕不命中舊快取 (40x40)，而是更新為 60x70！
      const afterUnroll = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const s = bridge!.useCadStore.getState();
        const solid = s.meshPayloads.find((p) => p.facePositions.length > 0);
        return {
          rollbackIndex: s.rollbackIndex,
          widthX: solid ? solid.boundingBox.max.x - solid.boundingBox.min.x : 0,
          heightY: solid ? solid.boundingBox.max.y - solid.boundingBox.min.y : 0,
        };
      });

      expect(afterUnroll.rollbackIndex).toBe(-1);
      expect(afterUnroll.widthX).toBeCloseTo(60, 1);
      expect(afterUnroll.heightY).toBeCloseTo(70, 1);

      // =====================================================================
      // 子情境 B：直接變更全域設計變數 BoxWidth = 95，硬斷言背景自動重解 Sketch1 並重算更新 3D 實體 X 包圍盒至 95
      // =====================================================================
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        bridge?.useCadStore.getState().setGlobalVariable('BoxWidth', '95', 'mm');
      });

      // 等待背景 Sketch Worker + CAD Worker 全鏈路同步完成
      await expect
        .poll(
          async () => {
            return page.evaluate(() => {
              const bridge = window.__test_bridge__;
              const s = bridge?.useCadStore.getState();
              const solid = s?.meshPayloads.find((p) => p.facePositions.length > 0);
              return solid ? Math.round(solid.boundingBox.max.x - solid.boundingBox.min.x) : 0;
            });
          },
          { timeout: 6000 }
        )
        .toBe(95);
    });
  });
});
