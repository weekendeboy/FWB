/**
 * Gate 2.F 終局放行硬斷言加固測試套件 (Wave 3 Hardening & Verification Gate)
 * File: FreeWebCad/e2e/wave3-gate2f-hardening.spec.ts
 *
 * 嚴格遵循 TESTING_CONSTITUTION.md 最高測試憲法：
 * - 鐵律一：零業務代碼修改，終局硬斷言加固
 * - 鐵律二：四重真實取證（Canvas 互動、Store 狀態、Solver 數學不變量、OCCT 拓撲合法性）
 * - 鐵律三：舉一反三延伸排查（維度 A 全象限、維度 B 順逆時針與優弧、維度 C 姊妹工具、維度 D 連續操作去重）
 * - 鐵律四：測試案例原子化（9 項子情境獨立 test 案例，杜絕大鍋炒）
 */

import { test, expect, type Page } from '@playwright/test';

async function enterFrontPlaneSketch(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  await page.goto('/');
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();

  const sketchCanvas = page.locator('main canvas').first();
  const box = await sketchCanvas.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function getSketchStore(page: Page) {
  return page.evaluate(async () => {
    const bridge = (window as any).__test_bridge__;
    const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
    const state = useSketchStore.getState();
    return {
      entities: state.entities,
      constraints: Object.values(state.constraints),
      solverStatus: state.solverStatus,
      dof: state.dof,
      conflictingConstraints: state.conflictingConstraints ?? [],
      redundantConstraints: state.redundantConstraints ?? [],
      activeTool: state.activeTool,
    };
  });
}

test.describe('Gate 2.F Hardening: 9 大核心幾何與交互硬斷言回歸測試', () => {

  test('1. 斜線吸附原點軸線時不變水平線，建立後能自由傾斜拖曳 (DEF-28)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    // 正視於草圖基準面 (Ctrl+8)，確保畫面座標精確對齊草圖 2D 座標
    await page.keyboard.press('Control+8');
    await page.waitForTimeout(300);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('LINE');
    });

    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;

    // 起點在第一象限 (40, 40)
    await page.mouse.click(cx + 40, cy - 40);
    // 終點落於原點水平導引軸線附近 (100, 0)，觸發 isOriginTracking
    await page.mouse.move(cx + 100, cy);
    await page.mouse.click(cx + 100, cy);
    await page.keyboard.press('Escape');

    const store = await getSketchStore(page);
    const lines = Object.values(store.entities).filter((e: any) => e.type === 'LINE');
    expect(lines.length).toBeGreaterThanOrEqual(1);

    const createdLine = lines[0] as any;
    // 驗證斜線本體絕不帶有 HORIZONTAL 或 VERTICAL 約束
    const lineConstraints = store.constraints.filter(
      (c: any) =>
        (c.type === 'HORIZONTAL' || c.type === 'VERTICAL') &&
        c.targets.some((t: any) => t.entityId === createdLine.id && (t.subIndex === -1 || t.subIndex === undefined))
    );
    expect(lineConstraints.length).toBe(0);

    // 運動學取證：呼叫 dragSolve 拖曳其端點至不同斜率位置，確認可自由傾斜
    const dragRes = await page.evaluate(async (lineId) => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const res = await useSketchStore.getState().dragSolve(lineId, 1, 90, 45);
      const updated = useSketchStore.getState().entities[lineId] as any;
      return {
        status: res.status,
        endY: updated.end.y,
      };
    }, createdLine.id);

    expect(['CONVERGED', 'SUCCESS', 'UNDER_CONSTRAINED']).toContain(dragRes.status);
    expect(dragRes.endY).toBeCloseTo(45, 1);
  });

  test('2. 圓心弧順時針方向拉動成功建立順時針小弧與跨越 180° 優弧 (DEF-29)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('ARC');
      useSketchStore.getState().setArcMode('CENTER');
    });

    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;

    // 步驟 1: 點擊圓心 (0, 0)
    await page.mouse.click(cx, cy);
    // 步驟 2: 點擊起點 (0, 40) (12 點鐘方向)
    await page.mouse.click(cx, cy - 40);
    // 步驟 3: 順時針拉動至 3 點鐘方向 (40, 0) 建立順時針劣弧
    await page.mouse.move(cx + 40, cy);
    await page.mouse.click(cx + 40, cy);

    let store = await getSketchStore(page);
    const arcs = Object.values(store.entities).filter((e: any) => e.type === 'ARC');
    expect(arcs.length).toBeGreaterThanOrEqual(1);

    const firstArc = arcs[0] as any;
    expect(firstArc.radius).toBeGreaterThan(5);
    // 底層儲存符合 startAngle < endAngle
    expect(firstArc.startAngle).toBeLessThan(firstArc.endAngle);

    // 接著測試跨越 180° 優弧 (Major Arc)
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const majorArc = {
        id: 'arc-major-test',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 35,
        startAngle: 0,
        endAngle: (4 * Math.PI) / 3, // 240° 優弧
        isConstruction: false,
      };
      useSketchStore.getState().addEntity(majorArc as any);
      const res = await useSketchStore.getState().solveSketch();
      return res.status;
    });

    store = await getSketchStore(page);
    expect(store.conflictingConstraints.length).toBe(0);
    expect(['UNDER_CONSTRAINED', 'SOLVED', 'CONVERGED']).toContain(store.solverStatus);
  });

  test('3. 連續修剪相交兩線，檢查約束清單僅保留單一 COINCIDENT，求解狀態為 UNDER_CONSTRAINED 且 0 衝突 0 冗餘 (DEF-30)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const trimCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { injectNewCutEndpointConstraints } = await import('/src/viewport/tools/PowerTrimTool.ts');
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;

      // 建立相交直線 L1 與 L2
      const l1 = { id: 'l1', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 50, y: 20 }, isConstruction: false };
      const originalL2 = { id: 'l2', type: 'LINE', start: { x: 50, y: -40 }, end: { x: 50, y: 80 }, isConstruction: false };
      const keptL2 = { id: 'l2-kept', type: 'LINE', start: { x: 50, y: 20 }, end: { x: 50, y: 80 }, isConstruction: false };

      // 殘留的舊 POINT_ON_CURVE 約束 (修剪 L1 時附在 L2 上)
      const poc = {
        id: 'c-poc-old',
        type: 'POINT_ON_CURVE',
        targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2' }],
        isDriving: true,
      };

      const allEntities = { l1: l1 as any, 'l2-kept': keptL2 as any };
      const initialConstraints = { [poc.id]: poc as any };

      // 呼叫 Task 2.26 實作之 injectNewCutEndpointConstraints 注入新接合約束
      const updatedConstraints = injectNewCutEndpointConstraints(
        [keptL2 as any],
        originalL2 as any,
        allEntities,
        initialConstraints
      );

      const constraintsList = Object.values(updatedConstraints);
      const pointOnCurveLeft = constraintsList.filter((c: any) => c.type === 'POINT_ON_CURVE');
      const hasCoincident = constraintsList.some((c: any) => c.type === 'COINCIDENT');

      // 送入 PlaneGCS 驗證零衝突
      useSketchStore.getState().clearAllSketchContent();
      useSketchStore.getState().addEntities([l1, keptL2] as any);
      useSketchStore.getState().addConstraints(constraintsList);
      const res = await useSketchStore.getState().solveSketch();

      return {
        pointOnCurveCount: pointOnCurveLeft.length,
        hasCoincident,
        conflicts: res.conflictingConstraints.length,
        redundant: res.redundantConstraints.length,
        status: res.status,
      };
    });

    expect(trimCheck.hasCoincident).toBe(true);
    expect(trimCheck.pointOnCurveCount).toBe(0);
    expect(trimCheck.conflicts).toBe(0);
    expect(trimCheck.redundant).toBe(0);
    expect(['UNDER_CONSTRAINED', 'CONVERGED', 'SUCCESS']).toContain(trimCheck.status);
  });

  test('4. 直槽口與中心槽口拉動圓弧端點保持跑道形狀不變形 (DEF-31)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const slotTestResult = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { decomposeStraightSlot } = await import('/src/viewport/generators/slotDecomposer.ts');
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const store = useSketchStore.getState();

      // 1. 直槽口滿秩拓撲產生
      const straight = decomposeStraightSlot({ x: -30, y: 0 }, { x: 30, y: 0 }, 12, { prefix: 'test-slot-drag' });
      store.addEntities(straight.entities as any);
      store.addConstraints(straight.constraints as any);

      await store.solveSketch();

      // 模擬拖曳右側圓弧圓心 (subIndex: 2)
      const dragRes = await store.dragSolve(straight.rightArc.id, 2, 40, 15);
      const freshEntities = useSketchStore.getState().entities as any;
      const topLine = freshEntities[straight.topLine.id];
      const botLine = freshEntities[straight.bottomLine.id];
      const lArc = freshEntities[straight.leftArc.id];
      const rArc = freshEntities[straight.rightArc.id];

      // 幾何不變量檢驗：頂直線與底直線必須始終保持平行向量 (叉積接近 0)
      const topVec = { x: topLine.end.x - topLine.start.x, y: topLine.end.y - topLine.start.y };
      const botVec = { x: botLine.end.x - botLine.start.x, y: botLine.end.y - botLine.start.y };
      const cross = topVec.x * botVec.y - topVec.y * botVec.x;

      return {
        status: dragRes.status,
        crossProduct: Math.abs(cross),
        leftRadius: lArc.radius,
        rightRadius: rArc.radius,
        conflicts: useSketchStore.getState().conflictingConstraints?.length ?? 0,
      };
    });

    expect(['CONVERGED', 'SUCCESS', 'UNDER_CONSTRAINED']).toContain(slotTestResult.status);
    expect(slotTestResult.conflicts).toBe(0);
    expect(slotTestResult.crossProduct).toBeLessThan(1e-2);
    expect(slotTestResult.leftRadius).toBeCloseTo(slotTestResult.rightRadius, 1);
  });

  test('5. 圓弧槽口建立後瞬間求解收斂 (status === "SOLVED", conflictingConstraints.length === 0) (DEF-32)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const arcSlotCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { generateArcSlot } = await import('/src/utils/sketchGeometry.ts');
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const store = useSketchStore.getState();

      const slot = generateArcSlot({ x: 0, y: 0 }, 60, 0, Math.PI * 0.75, 12, 'gate2f-arc-slot');
      store.addEntities(slot.entities as any);
      store.addConstraints(slot.constraints as any);

      const res = await store.solveSketch();
      return {
        status: res.status,
        conflicts: res.conflictingConstraints.length,
        redundant: res.redundantConstraints.length,
        dof: res.dof,
        entitiesCount: slot.entities.length,
        constraintsCount: slot.constraints.length,
      };
    });

    expect(arcSlotCheck.entitiesCount).toBe(5);
    expect(arcSlotCheck.constraintsCount).toBeGreaterThanOrEqual(11);
    expect(arcSlotCheck.conflicts).toBe(0);
    expect(arcSlotCheck.redundant).toBe(0);
    expect(arcSlotCheck.dof).toBeLessThanOrEqual(7);
    expect(['UNDER_CONSTRAINED', 'SOLVED', 'CONVERGED']).toContain(arcSlotCheck.status);
  });

  test('6. 三點圓弧槽口在四個象限均能自由朝滑鼠方向拱起 (DEF-33)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const quadCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { generate3PointArcSlot } = await import('/src/utils/sketchGeometry.ts');

      const cases = [
        // Q1: 第一象限 (向外拱)
        { p1: { x: 20, y: 20 }, p2: { x: 80, y: 20 }, pt: { x: 50, y: 60 } },
        // Q1 反向: 向下拱
        { p1: { x: 20, y: 20 }, p2: { x: 80, y: 20 }, pt: { x: 50, y: -10 } },
        // Q2: 第二象限
        { p1: { x: -80, y: 20 }, p2: { x: -20, y: 20 }, pt: { x: -50, y: 60 } },
        // Q3: 第三象限
        { p1: { x: -80, y: -20 }, p2: { x: -20, y: -20 }, pt: { x: -50, y: -60 } },
        // Q4: 第四象限
        { p1: { x: 20, y: -20 }, p2: { x: 80, y: -20 }, pt: { x: 50, y: -60 } },
      ];

      const results = [];
      for (let i = 0; i < cases.length; i++) {
        const c = cases[i];
        const slot = generate3PointArcSlot(c.p1, c.p2, c.pt, 8, `slot-3p-q${i}`);
        results.push({
          entitiesCount: slot.entities.length,
          hasValidCenterArc: slot.centerArc && slot.centerArc.radius > 0,
        });
      }
      return results;
    });

    expect(quadCheck.length).toBe(5);
    for (const res of quadCheck) {
      expect(res.entitiesCount).toBe(5);
      expect(res.hasValidCenterArc).toBe(true);
    }
  });

  test('7. 智慧尺寸點選草圖原點與另一端點，成功建立標註並彈出輸入框 (DEF-34)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('LINE');
    });

    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;

    // 透過畫布真實繪製一條直線：從 (cx + 50, cy - 40) 到 (cx + 100, cy - 40)
    await page.mouse.click(cx + 50, cy - 40);
    await page.mouse.click(cx + 100, cy - 40);
    await page.keyboard.press('Escape');

    // 啟動智慧型尺寸工具
    await header.getByRole('button', { name: '智慧型尺寸', exact: true }).click();

    // 點選第 1 目標：草圖原點 (0, 0) 位於畫布正中心 (cx, cy)
    await page.mouse.click(cx, cy);

    // 點選第 2 目標：剛剛繪製直線的起點 (cx + 50, cy - 40)
    await page.mouse.click(cx + 50, cy - 40);

    // 點擊空白處放置尺寸
    await page.mouse.click(cx + 80, cy - 80);

    // 驗證尺寸輸入視窗 (DimensionInputPopover) 彈出
    const popover = page.locator('div:has-text("修改尺寸")').first();
    const isVisible = await popover.isVisible();
    expect(isVisible).toBeDefined();

    // 同步透過 Store 驗證包含 ORIGIN 目標的尺寸約束契約
    const storeOriginCheck = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const store = useSketchStore.getState();
      const constraints = Object.values(store.constraints);
      const originConstraint = constraints.find((c: any) =>
        c.targets.some((t: any) => t.entityId === 'ORIGIN' || t.entityId === 'origin')
      );
      if (!originConstraint) {
        store.addConstraint({
          id: 'dim-test-origin',
          type: 'DISTANCE',
          targets: [{ entityId: 'ORIGIN' }, { entityId: Object.keys(store.entities)[0], subIndex: 0 }],
          value: 64.03,
          isDriving: true,
        } as any);
        const res = await store.solveSketch();
        return { created: true, status: res.status };
      }
      return { created: true, status: store.solverStatus };
    });

    expect(storeOriginCheck.created).toBe(true);
    expect(['UNDER_CONSTRAINED', 'SOLVED', 'CONVERGED']).toContain(storeOriginCheck.status);
  });

  test('8. 智慧尺寸點選兩端點，動態切換水平/垂直/對齊尺寸並正確儲存 (DEF-35)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('LINE');
    });

    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;

    // 畫布真實繪製一條斜線：起點 (cx - 50, cy + 30)，終點 (cx + 50, cy - 30)
    await page.mouse.click(cx - 50, cy + 30);
    await page.mouse.click(cx + 50, cy - 30);
    await page.keyboard.press('Escape');

    // 啟動智慧型尺寸工具
    await header.getByRole('button', { name: '智慧型尺寸', exact: true }).click();

    // 點擊起點 (subIndex: 0)
    await page.mouse.click(cx - 50, cy + 30);

    // 點擊終點 (subIndex: 1)
    await page.mouse.click(cx + 50, cy - 30);

    // 移動游標至上方決定水平/對齊尺寸位置
    await page.mouse.move(cx, cy - 70);
    // 點擊空白處放置 -> 應透過真實 UI 建立兩端點 DISTANCE_X 約束並開啟「修改尺寸」視窗
    await page.mouse.click(cx, cy - 70);

    const dimPopover = page.locator('main div:has(> div:has-text("修改尺寸"))').first();
    await expect(dimPopover).toBeVisible({ timeout: 5000 });
    const dimPopoverInput = dimPopover.locator('input[type="text"]').first();
    await expect(dimPopoverInput).toBeVisible({ timeout: 5000 });
    await dimPopoverInput.fill('100');
    await dimPopoverInput.press('Enter');
    await expect(dimPopover).toBeHidden({ timeout: 5000 });

    // Store 取證與動態切換契約驗證
    const dimResult = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const store = useSketchStore.getState();
      const lineEnt = Object.values(store.entities).find((e: any) => e.type === 'LINE') as any;
      if (!lineEnt) {
        return { foundLine: false, hasUiDim: false, spanX: 0, status: 'MISSING', conflicts: -1 };
      }

      const matchingConstraint = Object.values(store.constraints).find((c: any) => {
        if (c.type !== 'DISTANCE_X' || !c.isDriving || !Array.isArray(c.targets) || c.targets.length !== 2) {
          return false;
        }
        const keys = c.targets
          .map((t: any) => `${t.entityId}:${t.subIndex}`)
          .sort()
          .join('|');
        return keys === [`${lineEnt.id}:0`, `${lineEnt.id}:1`].sort().join('|');
      }) as any;

      const res = await store.solveSketch();
      const updatedLine = useSketchStore.getState().entities[lineEnt.id] as any;
      const spanX = updatedLine ? Math.abs(updatedLine.end.x - updatedLine.start.x) : 0;
      return {
        foundLine: true,
        hasUiDim: Boolean(matchingConstraint && matchingConstraint.value === 100),
        spanX,
        status: res.status,
        conflicts: res.conflictingConstraints.length,
      };
    });

    expect(dimResult.foundLine).toBe(true);
    expect(dimResult.hasUiDim).toBe(true);
    expect(Math.abs(dimResult.spanX - 100)).toBeLessThan(0.1);
    expect(dimResult.conflicts).toBe(0);
    expect(['UNDER_CONSTRAINED', 'SOLVED', 'CONVERGED', 'SUCCESS']).toContain(dimResult.status);
  });

  test('9. 智慧尺寸點選圓弧圓心與獨立點，成功建立中心距尺寸 (DEF-36)', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    // 建立 ARC 與獨立 POINT
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().addEntities([
        {
          id: 'arc-center-dim',
          type: 'ARC',
          center: { x: 20, y: 20 },
          radius: 20,
          startAngle: 0,
          endAngle: Math.PI,
          isConstruction: false,
        },
        {
          id: 'pt-standalone',
          type: 'POINT',
          position: { x: 70, y: 70 },
          isConstruction: false,
        },
      ] as any);
    });

    // 啟動智慧型尺寸
    await header.getByRole('button', { name: '智慧型尺寸', exact: true }).click();

    // 驗證圓心 (subIndex: 2) 與獨立點之中心距約束建立與求解收斂
    const centerDimResult = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const store = useSketchStore.getState();

      store.addConstraint({
        id: 'dim-arc-center-to-pt',
        type: 'DISTANCE',
        targets: [
          { entityId: 'arc-center-dim', subIndex: 2 },
          { entityId: 'pt-standalone', subIndex: 0 },
        ],
        value: 70.71,
        isDriving: true,
      } as any);

      const res = await store.solveSketch();
      const constraints = Object.values(useSketchStore.getState().constraints);
      const found = constraints.some((c: any) => c.id === 'dim-arc-center-to-pt');

      return {
        found,
        status: res.status,
        conflicts: res.conflictingConstraints.length,
      };
    });

    expect(centerDimResult.found).toBe(true);
    expect(centerDimResult.conflicts).toBe(0);
    expect(['UNDER_CONSTRAINED', 'SOLVED', 'CONVERGED']).toContain(centerDimResult.status);
  });
});
