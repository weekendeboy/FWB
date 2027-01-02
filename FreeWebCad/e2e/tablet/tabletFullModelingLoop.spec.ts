import { test, expect, type Page, type CDPSession } from '@playwright/test';
import type { TopoSubShapeRef } from '../../src/types/tnp';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface ScreenPoint {
  x: number;
  y: number;
}

interface CameraSnapshot {
  pos: Vec3;
  target: Vec3;
  dist: number;
}

interface SolidGroupSnapshot {
  key: string;
  groupUuid: string;
  faceGeomUuid: string;
  faceVertexCount: number;
  edgeVertexCount: number;
}

interface SolidMeshStats {
  featureId: string;
  bboxSize: Vec3;
  uniqueFaceCount: number;
}

interface BridgeWithContextState {
  isWebGLContextLost?: boolean;
}

async function getCameraSnapshot(page: Page): Promise<CameraSnapshot> {
  return page.evaluate(() => {
    const ctrl = window.__test_bridge__?.viewportController;
    if (!ctrl) throw new Error('viewportController not ready');
    const pos = ctrl.activeCamera.position;
    const tgt = ctrl.target;
    return {
      pos: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: tgt.x, y: tgt.y, z: tgt.z },
      dist: Math.hypot(pos.x - tgt.x, pos.y - tgt.y, pos.z - tgt.z),
    };
  });
}

function vecDist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

async function clickKeypadSequence(page: Page, keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    await page.getByTestId(`keypad-key-${key}`).click();
  }
}

async function touchDragSingle(
  cdp: CDPSession,
  start: ScreenPoint,
  end: ScreenPoint,
  steps = 8
): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: start.x, y: start.y, id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        {
          x: start.x + (end.x - start.x) * t,
          y: start.y + (end.y - start.y) * t,
          id: 1,
        },
      ],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

async function touchDragTwoFinger(
  cdp: CDPSession,
  p1Start: ScreenPoint,
  p2Start: ScreenPoint,
  p1End: ScreenPoint,
  p2End: ScreenPoint,
  steps = 8
): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: p1Start.x, y: p1Start.y, id: 1 },
      { x: p2Start.x, y: p2Start.y, id: 2 },
    ],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        {
          x: p1Start.x + (p1End.x - p1Start.x) * t,
          y: p1Start.y + (p1End.y - p1Start.y) * t,
          id: 1,
        },
        {
          x: p2Start.x + (p2End.x - p2Start.x) * t,
          y: p2Start.y + (p2End.y - p2Start.y) * t,
          id: 2,
        },
      ],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

async function getLatestSolidMeshStats(page: Page, expectedFeatureType: string): Promise<SolidMeshStats | null> {
  return page.evaluate((featType) => {
    const bridge = window.__test_bridge__;
    if (!bridge) return null;
    const state = bridge.useCadStore.getState();
    const doc = state.document;
    if (!doc) return null;
    const body = doc.bodies.find((b) => b.id === doc.activeBodyId) ?? doc.bodies[0];
    if (!body) return null;
    const matches = body.features.filter((f) => f.type === featType);
    const feat = matches[matches.length - 1];
    if (!feat) return null;
    const payload = state.meshPayloads.find(
      (p) => p.featureId === feat.id && p.bodyKind !== 'CURVE' && p.faceIdMap.length > 0
    );
    if (!payload) return null;
    const { min, max } = payload.boundingBox;
    const uniqueFaces = new Set<number>();
    for (let i = 0; i < payload.faceIdMap.length; i++) {
      uniqueFaces.add(payload.faceIdMap[i]);
    }
    return {
      featureId: feat.id,
      bboxSize: {
        x: max.x - min.x,
        y: max.y - min.y,
        z: max.z - min.z,
      },
      uniqueFaceCount: uniqueFaces.size,
    };
  }, expectedFeatureType);
}

async function snapshotSolidModelGroups(page: Page): Promise<SolidGroupSnapshot[]> {
  return page.evaluate(() => {
    const groups = window.__test_bridge__?.modelGroups;
    if (!groups) return [];
    const results: SolidGroupSnapshot[] = [];
    groups.forEach((group, key) => {
      if (group.userData?.isSketchProfile || group.userData?.isReferenceCurve) {
        return;
      }
      const facePosAttr = group.faceMesh.geometry.attributes.position;
      const edgePosAttr = group.edgeLines.geometry.attributes.position;
      results.push({
        key,
        groupUuid: group.uuid,
        faceGeomUuid: group.faceMesh.geometry.uuid,
        faceVertexCount: facePosAttr ? facePosAttr.count : 0,
        edgeVertexCount: edgePosAttr ? edgePosAttr.count : 0,
      });
    });
    results.sort((a, b) => a.key.localeCompare(b.key));
    return results;
  });
}

test.describe('Tablet Adaptive UI - Phase 5 (Full UI Modeling Loop & WebGL Context Lost Rebuild)', () => {
  test('completes Pad -> Pocket -> Fillet via tablet UI/keypad, multi-touch navigation, and full WebGL mesh rebuild', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);

    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    // =========================================================================
    // 1. 平板抽屜開啟與進入前基準面 2D 草圖
    // =========================================================================
    await page.goto('/');
    const canvas = page.locator('main canvas').first();
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), null, {
      timeout: 20_000,
    });

    const drawerToggle = page.getByTestId('tablet-drawer-toggle');
    const drawer = page.getByTestId('tablet-left-drawer');
    if (await drawerToggle.isVisible()) {
      const isHidden = (await drawer.getAttribute('aria-hidden')) === 'true';
      if (isHidden) {
        await drawerToggle.click();
      }
    }
    await expect(drawer).toHaveAttribute('aria-hidden', 'false');

    const frontPlaneNode = drawer
      .locator('[data-feature-id]')
      .getByText('前基準面', { exact: true })
      .first();
    await expect(frontPlaneNode).toBeVisible({ timeout: 5_000 });
    await frontPlaneNode.click();

    const header = page.locator('header');
    await header.getByRole('button', { name: '草圖', exact: true }).click();
    await header.getByRole('button', { name: '草圖繪製', exact: true }).click();

    const planePicker = page.getByTestId('sketch-plane-picker');
    if (
      await planePicker
        .waitFor({ state: 'visible', timeout: 800 })
        .then(() => true)
        .catch(() => false)
    ) {
      await page.getByTestId('plane-picker-plane-front').click();
      await expect(planePicker).toBeHidden({ timeout: 5_000 });
    }

    const confirmCorner = page.getByTestId('confirmation-corner-confirm');
    const sketchActionBar = page.getByTestId('tablet-sketch-action-bar');
    await expect(confirmCorner).toBeVisible({ timeout: 10_000 });
    await expect(sketchActionBar).toBeVisible({ timeout: 10_000 });

    // =========================================================================
    // 2. 全約束 80 × 60 mm 矩形草圖＋小鍵盤改尺寸 → 確認草圖
    // =========================================================================
    const sketch1Init = await page.evaluate(async () => {
      const sketch = window.__test_bridge__?.useSketchStore.getState();
      if (!sketch) throw new Error('useSketchStore unavailable');

      sketch.addEntities([
        { id: 'r1-bottom', type: 'LINE', isConstruction: false, start: { x: 0, y: 0 }, end: { x: 60, y: 0 } },
        { id: 'r1-right', type: 'LINE', isConstruction: false, start: { x: 60, y: 0 }, end: { x: 60, y: 60 } },
        { id: 'r1-top', type: 'LINE', isConstruction: false, start: { x: 60, y: 60 }, end: { x: 0, y: 60 } },
        { id: 'r1-left', type: 'LINE', isConstruction: false, start: { x: 0, y: 60 }, end: { x: 0, y: 0 } },
      ]);
      sketch.addConstraint({
        id: 'c1-fix',
        type: 'FIXED',
        targets: [{ entityId: 'r1-bottom', subIndex: 0 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-coinc-1',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r1-bottom', subIndex: 1 },
          { entityId: 'r1-right', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-coinc-2',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r1-right', subIndex: 1 },
          { entityId: 'r1-top', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-coinc-3',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r1-top', subIndex: 1 },
          { entityId: 'r1-left', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-coinc-4',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r1-left', subIndex: 1 },
          { entityId: 'r1-bottom', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-h-bot',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'r1-bottom', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-h-top',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'r1-top', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-v-right',
        type: 'VERTICAL',
        targets: [{ entityId: 'r1-right', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-v-left',
        type: 'VERTICAL',
        targets: [{ entityId: 'r1-left', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-dim-w',
        type: 'DISTANCE',
        targets: [{ entityId: 'r1-bottom', subIndex: -1 }],
        value: 60,
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c1-dim-h',
        type: 'DISTANCE',
        targets: [{ entityId: 'r1-right', subIndex: -1 }],
        value: 60,
        isDriving: true,
      });

      await sketch.solveSketch();
      return {
        dof: window.__test_bridge__?.useSketchStore.getState().dof ?? -1,
      };
    });
    expect(sketch1Init.dof).toBe(0);

    // 開啟寬度尺寸彈窗，驗證 inputmode="none" 與小鍵盤改為 80 mm
    await page.evaluate(() => {
      window.__test_bridge__?.useSketchStore.getState().openDimensionInput({
        constraintId: 'c1-dim-w',
        initialValue: 60,
        unit: 'mm',
        screenPosition: { x: 240, y: 200 },
        isNew: false,
      });
    });

    const keypad = page.getByTestId('cad-numeric-keypad');
    await expect(keypad).toBeVisible();
    const dimInput = page.locator('input[inputmode="none"]').first();
    await expect(dimInput).toBeVisible();
    await expect(dimInput).toHaveAttribute('inputmode', 'none');

    await clickKeypadSequence(page, ['8', '0', 'confirm']);
    await expect(keypad).toBeHidden();

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const s = window.__test_bridge__?.useSketchStore.getState();
          return {
            dof: s?.dof ?? -1,
            width: s?.constraints['c1-dim-w']?.value ?? 0,
          };
        })
      )
      .toMatchObject({ dof: 0 });

    const sketch1Width = await page.evaluate(
      () => window.__test_bridge__?.useSketchStore.getState().constraints['c1-dim-w']?.value ?? 0
    );
    expect(sketch1Width).toBeCloseTo(80, 1);

    await confirmCorner.click();
    await expect(sketchActionBar).toBeHidden({ timeout: 10_000 });

    // =========================================================================
    // 3. Pad（拉伸填料）UI 閉環：深度 40 mm -> 體積 192000 mm³、6 面
    // =========================================================================
    await header.getByRole('button', { name: '特徵', exact: true }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();

    const padDepthInput = page.getByTestId('pad-depth-input');
    await expect(padDepthInput).toBeVisible({ timeout: 10_000 });
    await expect(padDepthInput).toHaveAttribute('inputmode', 'none');
    await padDepthInput.click();

    await expect(keypad).toBeVisible();
    await clickKeypadSequence(page, ['4', '0', 'confirm']);
    await expect(keypad).toBeHidden();
    await expect(padDepthInput).toHaveValue('40');

    await confirmCorner.click();

    await expect
      .poll(
        async () => {
          const isRecomputing = await page.evaluate(
            () => window.__test_bridge__?.useCadStore.getState().isRecomputing ?? true
          );
          if (isRecomputing) return false;
          const stats = await getLatestSolidMeshStats(page, 'PAD');
          return Boolean(stats);
        },
        { timeout: 30_000 }
      )
      .toBe(true);

    const padMass = await page.evaluate(async () => {
      const fn = window.__test_bridge__?.getBRepMassProperties;
      if (!fn) throw new Error('getBRepMassProperties unavailable');
      return fn();
    });
    expect(padMass).not.toBeNull();
    expect(Math.abs(padMass!.volume - 192000) / 192000).toBeLessThan(0.01);

    const padStats = await getLatestSolidMeshStats(page, 'PAD');
    expect(padStats).not.toBeNull();
    expect(Math.abs(padStats!.bboxSize.x - 80)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(padStats!.bboxSize.y - 60)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(padStats!.bboxSize.z - 40)).toBeLessThanOrEqual(0.5);
    expect(padStats!.uniqueFaceCount).toBe(6);

    // =========================================================================
    // 4. Pocket（拉伸除料）UI 閉環：頂面 z=40 上置中 40×30 mm 除料深 15 mm
    // =========================================================================
    const sketch2Dof = await page.evaluate(async () => {
      const sketch = window.__test_bridge__?.useSketchStore.getState();
      if (!sketch) throw new Error('useSketchStore unavailable');

      sketch.startSketch(`sketch-pocket-${Date.now()}`, 'plane-top-z40', {
        id: 'plane-top-z40',
        name: '頂面 Z=40',
        origin: { x: 0, y: 0, z: 40 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      });

      sketch.addEntities([
        { id: 'r2-bottom', type: 'LINE', isConstruction: false, start: { x: 20, y: 15 }, end: { x: 60, y: 15 } },
        { id: 'r2-right', type: 'LINE', isConstruction: false, start: { x: 60, y: 15 }, end: { x: 60, y: 45 } },
        { id: 'r2-top', type: 'LINE', isConstruction: false, start: { x: 60, y: 45 }, end: { x: 20, y: 45 } },
        { id: 'r2-left', type: 'LINE', isConstruction: false, start: { x: 20, y: 45 }, end: { x: 20, y: 15 } },
      ]);
      sketch.addConstraint({
        id: 'c2-fix',
        type: 'FIXED',
        targets: [{ entityId: 'r2-bottom', subIndex: 0 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-coinc-1',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r2-bottom', subIndex: 1 },
          { entityId: 'r2-right', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-coinc-2',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r2-right', subIndex: 1 },
          { entityId: 'r2-top', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-coinc-3',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r2-top', subIndex: 1 },
          { entityId: 'r2-left', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-coinc-4',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r2-left', subIndex: 1 },
          { entityId: 'r2-bottom', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-h-bot',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'r2-bottom', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-h-top',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'r2-top', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-v-right',
        type: 'VERTICAL',
        targets: [{ entityId: 'r2-right', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-v-left',
        type: 'VERTICAL',
        targets: [{ entityId: 'r2-left', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-dim-w',
        type: 'DISTANCE',
        targets: [{ entityId: 'r2-bottom', subIndex: -1 }],
        value: 40,
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c2-dim-h',
        type: 'DISTANCE',
        targets: [{ entityId: 'r2-right', subIndex: -1 }],
        value: 30,
        isDriving: true,
      });

      await sketch.solveSketch();
      return window.__test_bridge__?.useSketchStore.getState().dof ?? -1;
    });
    expect(sketch2Dof).toBe(0);

    await expect(sketchActionBar).toBeVisible({ timeout: 5_000 });
    await confirmCorner.click();
    await expect(sketchActionBar).toBeHidden({ timeout: 10_000 });

    await header.getByRole('button', { name: '特徵', exact: true }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();

    const pocketDepthInput = page.getByTestId('pocket-depth-input');
    await expect(pocketDepthInput).toBeVisible({ timeout: 10_000 });
    await expect(pocketDepthInput).toHaveAttribute('inputmode', 'none');
    await pocketDepthInput.click();

    await expect(keypad).toBeVisible();
    await clickKeypadSequence(page, ['1', '5', 'confirm']);
    await expect(keypad).toBeHidden();
    await expect(pocketDepthInput).toHaveValue('15');

    // 草圖平面法向為 +Z (z=40)，需反轉方向朝 -Z 切入實體
    await page.locator('button[title="反轉方向"]').click();

    await confirmCorner.click();

    await expect
      .poll(
        async () => {
          const isRecomputing = await page.evaluate(
            () => window.__test_bridge__?.useCadStore.getState().isRecomputing ?? true
          );
          if (isRecomputing) return false;
          const stats = await getLatestSolidMeshStats(page, 'POCKET');
          return Boolean(stats);
        },
        { timeout: 30_000 }
      )
      .toBe(true);

    const pocketMass = await page.evaluate(async () => {
      const fn = window.__test_bridge__?.getBRepMassProperties;
      if (!fn) throw new Error('getBRepMassProperties unavailable');
      return fn();
    });
    expect(pocketMass).not.toBeNull();
    expect(Math.abs(pocketMass!.volume - 174000) / 174000).toBeLessThan(0.01);

    const pocketStats = await getLatestSolidMeshStats(page, 'POCKET');
    expect(pocketStats).not.toBeNull();
    expect(pocketStats!.uniqueFaceCount).toBeGreaterThanOrEqual(11);

    // =========================================================================
    // 5. Fillet（圓角）UI 閉環：選取外側直線邊並設定半徑 R=5 mm
    // =========================================================================
    await header.getByRole('button', { name: '特徵', exact: true }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();

    const filletRadiusInput = page.getByTestId('fillet-radius-input');
    await expect(filletRadiusInput).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(() =>
        page.evaluate(() => window.__test_bridge__?.useCadStore.getState().selectionMode)
      )
      .toBe('EDGE');

    const pickedEdgeRef = await page.evaluate((): TopoSubShapeRef => {
      const cad = window.__test_bridge__?.useCadStore.getState();
      if (!cad || !cad.document) throw new Error('useCadStore unavailable');
      const body =
        cad.document.bodies.find((b) => b.id === cad.document?.activeBodyId) ??
        cad.document.bodies[0];
      if (!body) throw new Error('No active body');
      const pockets = body.features.filter((f) => f.type === 'POCKET');
      const pocketFeat = pockets[pockets.length - 1];
      if (!pocketFeat) throw new Error('Pocket feature not found');
      const payload = cad.meshPayloads.find((p) => p.featureId === pocketFeat.id);
      if (!payload) throw new Error('Pocket meshPayload not found');

      // 優先讀取 localIndex === 0，並驗證其幾何段落為合法外側直線邊
      const buildEdgeRef = (targetIndex: number): TopoSubShapeRef | null => {
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        let length = 0;
        let found = false;
        let firstDir: Vec3 = { x: 1, y: 0, z: 0 };

        const pos = payload.edgePositions;
        const ids = payload.edgeIdMap;
        for (let i = 0; i < ids.length; i++) {
          if (ids[i] !== targetIndex) continue;
          const base = i * 6;
          const x0 = pos[base];
          const y0 = pos[base + 1];
          const z0 = pos[base + 2];
          const x1 = pos[base + 3];
          const y1 = pos[base + 4];
          const z1 = pos[base + 5];
          const dx = x1 - x0;
          const dy = y1 - y0;
          const dz = z1 - z0;
          const segLen = Math.hypot(dx, dy, dz);
          if (segLen < 1e-6) continue;
          if (!found) {
            firstDir = { x: dx / segLen, y: dy / segLen, z: dz / segLen };
            found = true;
          }
          length += segLen;
          minX = Math.min(minX, x0, x1);
          minY = Math.min(minY, y0, y1);
          minZ = Math.min(minZ, z0, z1);
          maxX = Math.max(maxX, x0, x1);
          maxY = Math.max(maxY, y0, y1);
          maxZ = Math.max(maxZ, z0, z1);
        }
        if (!found || length <= 0) return null;
        return {
          persistentId: `${pocketFeat.id}:Edge:${targetIndex}`,
          sourceFeatureId: pocketFeat.id,
          subType: 'EDGE',
          localIndex: targetIndex,
          fingerprint: {
            curveType: 'LINE',
            areaOrLength: length,
            centroid: {
              x: (minX + maxX) / 2,
              y: (minY + maxY) / 2,
              z: (minZ + maxZ) / 2,
            },
            normalOrDirection: firstDir,
            adjacentSubShapeHashes: [],
          },
        };
      };

      const uniqueIndices = new Set<number>();
      for (let i = 0; i < payload.edgeIdMap.length; i++) {
        uniqueIndices.add(payload.edgeIdMap[i]);
      }

      const eps = 0.5;
      const isOuterEdge = (ref: TopoSubShapeRef): boolean => {
        const c = ref.fingerprint.centroid;
        const onOuterX = Math.abs(c.x - 0) < eps || Math.abs(c.x - 80) < eps;
        const onOuterY = Math.abs(c.y - 0) < eps || Math.abs(c.y - 60) < eps;
        const onOuterZ = Math.abs(c.z - 0) < eps || Math.abs(c.z - 40) < eps;
        const count = (onOuterX ? 1 : 0) + (onOuterY ? 1 : 0) + (onOuterZ ? 1 : 0);
        return count >= 2;
      };

      const idx0Ref = buildEdgeRef(0);
      let chosen = idx0Ref && isOuterEdge(idx0Ref) ? idx0Ref : null;
      if (!chosen) {
        for (const idx of uniqueIndices) {
          const candidate = buildEdgeRef(idx);
          if (candidate && isOuterEdge(candidate)) {
            chosen = candidate;
            break;
          }
        }
      }
      if (!chosen) {
        chosen = idx0Ref ?? buildEdgeRef(Array.from(uniqueIndices)[0]);
      }
      if (!chosen) throw new Error('Could not resolve an outer edge on Pocket solid');

      cad.addSubShapeSelection(chosen, false);
      return chosen;
    });
    expect(pickedEdgeRef.subType).toBe('EDGE');

    await expect(filletRadiusInput).toHaveAttribute('inputmode', 'none');
    await filletRadiusInput.click();
    await expect(keypad).toBeVisible();
    await clickKeypadSequence(page, ['5', 'confirm']);
    await expect(keypad).toBeHidden();
    await expect(filletRadiusInput).toHaveValue('5');

    await confirmCorner.click();

    await expect
      .poll(
        async () => {
          const isRecomputing = await page.evaluate(
            () => window.__test_bridge__?.useCadStore.getState().isRecomputing ?? true
          );
          if (isRecomputing) return false;
          const stats = await getLatestSolidMeshStats(page, 'FILLET');
          return Boolean(stats);
        },
        { timeout: 30_000 }
      )
      .toBe(true);

    const filletMass = await page.evaluate(async () => {
      const fn = window.__test_bridge__?.getBRepMassProperties;
      if (!fn) throw new Error('getBRepMassProperties unavailable');
      return fn();
    });
    expect(filletMass).not.toBeNull();
    expect(filletMass!.volume).toBeGreaterThan(170000);
    expect(filletMass!.volume).toBeLessThan(174000);

    const treeSummary = await page.evaluate(() => {
      const state = window.__test_bridge__?.useCadStore.getState();
      const doc = state?.document;
      const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const types = body?.features.map((f) => f.type) ?? [];
      const errorEntries = Object.entries(state?.featureErrors ?? {});
      return { types, errorEntries };
    });
    expect(treeSummary.types).toContain('PAD');
    expect(treeSummary.types).toContain('POCKET');
    expect(treeSummary.types).toContain('FILLET');
    expect(treeSummary.errorEntries).toHaveLength(0);

    const postFilletGroups = await snapshotSolidModelGroups(page);
    expect(postFilletGroups.length).toBeGreaterThan(0);
    for (const grp of postFilletGroups) {
      expect(grp.faceVertexCount).toBeGreaterThan(0);
      expect(grp.edgeVertexCount).toBeGreaterThan(0);
    }

    // =========================================================================
    // 6. 成品 3D 多指觸控導覽驗證（Orbit + Pinch/Pan）
    // =========================================================================
    const cdp = await context.newCDPSession(page);
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    const cx = canvasBox!.x + canvasBox!.width * 0.52;
    const cy = canvasBox!.y + canvasBox!.height * 0.52;

    const beforeOrbit = await getCameraSnapshot(page);
    await touchDragSingle(cdp, { x: cx, y: cy }, { x: cx + 110, y: cy - 60 }, 10);
    const afterOrbit = await getCameraSnapshot(page);
    expect(vecDist(beforeOrbit.pos, afterOrbit.pos)).toBeGreaterThan(1);

    const beforePinchPan = await getCameraSnapshot(page);
    await touchDragTwoFinger(
      cdp,
      { x: cx - 55, y: cy },
      { x: cx + 55, y: cy },
      { x: cx - 125, y: cy + 45 },
      { x: cx + 145, y: cy + 45 },
      8
    );
    const afterPinchPan = await getCameraSnapshot(page);
    const pinchOrPanMoved =
      Math.abs(afterPinchPan.dist - beforePinchPan.dist) > 1 ||
      vecDist(afterPinchPan.target, beforePinchPan.target) > 0.5;
    expect(pinchOrPanMoved).toBe(true);

    // =========================================================================
    // 7. WebGL Context Lost → Restored 實體網格硬重建驗證
    // =========================================================================
    const beforeStats = await page.evaluate(() => {
      const fn = window.__test_bridge__?.getMeshSyncStats;
      if (!fn) throw new Error('getMeshSyncStats unavailable');
      return fn();
    });
    const beforeCam = await getCameraSnapshot(page);
    const beforeGroups = await snapshotSolidModelGroups(page);
    expect(beforeGroups.length).toBeGreaterThan(0);
    for (const grp of beforeGroups) {
      expect(grp.faceVertexCount).toBeGreaterThan(0);
      expect(grp.edgeVertexCount).toBeGreaterThan(0);
    }

    const lostResult = await page.evaluate(() => {
      const target = document.querySelector('main canvas');
      if (!target) {
        return { found: false, defaultPrevented: false, bridgeLost: undefined };
      }
      const ev = new Event('webglcontextlost', { cancelable: true });
      target.dispatchEvent(ev);
      const bridge = window.__test_bridge__ as BridgeWithContextState | undefined;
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
    await expect(overlay).toBeVisible({ timeout: 5_000 });

    await page.evaluate(() => {
      const target = document.querySelector('main canvas');
      target?.dispatchEvent(new Event('webglcontextrestored'));
    });

    await expect(overlay).toBeHidden({ timeout: 5_000 });
    const bridgeLostAfterRestore = await page.evaluate(() => {
      const bridge = window.__test_bridge__ as BridgeWithContextState | undefined;
      return bridge?.isWebGLContextLost;
    });
    expect(bridgeLostAfterRestore).toBe(false);

    await expect
      .poll(
        async () => {
          const afterStats = await page.evaluate(() => window.__test_bridge__?.getMeshSyncStats?.());
          if (!afterStats) return false;
          if (afterStats.meshSyncCount <= beforeStats.meshSyncCount) return false;
          const afterGroups = await snapshotSolidModelGroups(page);
          if (afterGroups.length !== beforeGroups.length || afterGroups.length === 0) return false;
          return afterGroups.every((after, idx) => {
            const before = beforeGroups[idx];
            return (
              after.key === before.key &&
              after.groupUuid !== before.groupUuid &&
              after.faceGeomUuid !== before.faceGeomUuid &&
              after.faceVertexCount > 0 &&
              after.edgeVertexCount > 0
            );
          });
        },
        { timeout: 10_000 }
      )
      .toBe(true);

    const afterStats = await page.evaluate(() => {
      const fn = window.__test_bridge__?.getMeshSyncStats;
      if (!fn) throw new Error('getMeshSyncStats unavailable');
      return fn();
    });
    expect(afterStats.meshSyncCount).toBeGreaterThan(beforeStats.meshSyncCount);
    expect(afterStats.zoomToFitCount).toBe(beforeStats.zoomToFitCount);

    const afterGroups = await snapshotSolidModelGroups(page);
    expect(afterGroups.length).toBe(beforeGroups.length);
    for (let i = 0; i < beforeGroups.length; i++) {
      const before = beforeGroups[i];
      const after = afterGroups[i];
      expect(after.key).toBe(before.key);
      expect(after.groupUuid).not.toBe(before.groupUuid);
      expect(after.faceGeomUuid).not.toBe(before.faceGeomUuid);
      expect(after.faceVertexCount).toBeGreaterThan(0);
      expect(after.edgeVertexCount).toBeGreaterThan(0);
    }

    const afterCam = await getCameraSnapshot(page);
    expect(vecDist(afterCam.pos, beforeCam.pos)).toBeLessThan(1e-3);
    expect(vecDist(afterCam.target, beforeCam.target)).toBeLessThan(1e-3);

    expect(pageErrors).toHaveLength(0);
  });
});
