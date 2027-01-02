/**
 * FreeWebCAD 100% 全 UI 操作模擬 E2E 共用輔助器
 * File: FreeWebCad/e2e/helpers/fullUiCadHelper.ts
 *
 * 嚴格遵守最高原則：
 * 1. 所有建模操作（切換 Ribbon、選擇基準面/3D 面、進入草圖、Canvas 滑鼠點擊繪圖、
 *    智慧型尺寸標註與 DimensionInputPopover 輸入、開啟 PropertyManager 填寫參數、
 *    按確認角落、匯出 STEP、開新檔與匯入 STEP）100% 透過真實 Playwright UI 事件完成。
 * 2. 嚴禁呼叫 window.__test_bridge__ 或 Zustand Store 直接注入草圖圖元、約束或 3D 特徵。
 * 3. window.__test_bridge__ 僅限唯讀用途：2D/3D 座標轉螢幕像素、讀取 DOF、featureErrors、
 *    網格頂點數、BoundingBox 與體積。
 */

import { type Page, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface ScreenClientPoint {
  clientX: number;
  clientY: number;
  canvasRelX: number;
  canvasRelY: number;
}

export interface CadErrorMonitor {
  pageErrors: string[];
  consoleErrors: string[];
  getFeatureErrors: () => Promise<Record<string, string>>;
  clearLogs: () => void;
  assertClean: () => Promise<void>;
}

export interface SolidHealthSnapshot {
  featureErrors: Record<string, string>;
  tipFeatureId: string | null;
  payloadCount: number;
  vertexCount: number;
  triangleCount: number;
  boundingBox: {
    min: Point3D;
    max: Point3D;
    spanX: number;
    spanY: number;
    spanZ: number;
  } | null;
  volume: number;
  /** 由 Worker OCCT BRepGProp 解析積分計算之精確 B-Rep 體積（與 headless measureSolidMetrics 同口徑；無實體時為 null） */
  brepVolume: number | null;
  /** 由 Worker OCCT BRepGProp 解析積分計算之精確 B-Rep 表面積（無實體時為 null） */
  brepSurfaceArea: number | null;
}

/**
 * 掛載錯誤監聽器（自動攔截 pageerror、Console error 與 featureErrors）
 */
export function attachCadErrorMonitor(page: Page): CadErrorMonitor {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  const getFeatureErrors = async () => {
    return page.evaluate(() => {
      const bridge = window.__test_bridge__;
      if (!bridge) return {};
      return { ...(bridge.useCadStore.getState().featureErrors ?? {}) };
    });
  };

  return {
    pageErrors,
    consoleErrors,
    getFeatureErrors,
    clearLogs: () => {
      pageErrors.length = 0;
      consoleErrors.length = 0;
    },
    assertClean: async () => {
      expect(pageErrors, '不應出現未捕獲的 pageerror').toEqual([]);
      expect(consoleErrors, '不應出現瀏覽器 console.error').toEqual([]);
      const fErrors = await getFeatureErrors();
      expect(fErrors, '不應出現任何 3D 特徵失敗 featureErrors').toEqual({});
      if (process.env.FWC_E2E_PERF_TELEMETRY === '1') {
        const stats = await page.evaluate(
          () => window.__test_bridge__?.getRecomputeDispatchStats?.() ?? null
        );
        if (stats) {
          console.log('[E2E Recompute Telemetry]', JSON.stringify(stats));
        }
        const previewStats = await page.evaluate(
          () => window.__test_bridge__?.getPreviewDispatchStats?.() ?? null
        );
        if (previewStats) {
          console.log('[E2E Preview Telemetry]', JSON.stringify(previewStats));
        }
        const meshSyncStats = await page.evaluate(
          () => window.__test_bridge__?.getMeshSyncStats?.() ?? null
        );
        if (meshSyncStats) {
          console.log('[E2E MeshSync Telemetry]', JSON.stringify(meshSyncStats));
        }
        const shellStats = await page.evaluate(
          () => window.__test_bridge__?.getShellSandboxLifecycleStats?.() ?? null
        );
        if (shellStats) {
          console.log('[E2E ShellSandbox Telemetry]', JSON.stringify(shellStats));
        }
      }
    },
  };
}

/**
 * 等待 WASM 核心初始化、PlaneGCS 求解器與 CAD Worker 重算完成
 */
export async function waitForCadAndSolverIdle(page: Page, timeoutMs = 20000): Promise<void> {
  await page.waitForFunction(
    () => {
      const bridge = window.__test_bridge__;
      if (!bridge) return false;
      const cadState = bridge.useCadStore.getState();
      const sketchState = bridge.useSketchStore.getState();
      return !cadState.isRecomputing && !sketchState.isSolving;
    },
    undefined,
    { timeout: timeoutMs }
  );
}

/**
 * 等待指定數量的動畫幀，確保 React 事件處理與 Three.js 渲染已提交
 */
async function waitForAnimationFrames(page: Page, frames = 1): Promise<void> {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        let remaining = Math.max(1, count);
        const step = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    frames
  );
}

/**
 * 動態偵測 Three.js 相機動畫穩定（reduced-motion 下零延遲瞬移後確認單幀未動畫；一般模式連續兩幀姿態不變）
 */
export async function waitForCameraStable(page: Page, initialDelayMs = 45): Promise<void> {
  const isReducedMotion = await page.evaluate(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  if (isReducedMotion) {
    try {
      await waitForAnimationFrames(page, 1);
      await page.waitForFunction(
        () => {
          const controller = window.__test_bridge__?.viewportController;
          return !controller || !controller.isAnimating;
        },
        undefined,
        { timeout: 650, polling: 'raf' }
      );
    } catch {
      // 若視埠剛卸載，容錯放行
    }
    return;
  }

  if (initialDelayMs > 0) {
    await page.waitForTimeout(initialDelayMs);
  }
  try {
    await page.waitForFunction(
      () => {
        const cam = window.__test_bridge__?.viewportController?.activeCamera;
        if (!cam) return true;
        cam.updateMatrixWorld();
        const sig = [
          cam.position.x,
          cam.position.y,
          cam.position.z,
          cam.quaternion.x,
          cam.quaternion.y,
          cam.quaternion.z,
          cam.quaternion.w,
        ]
          .map((n) => n.toFixed(4))
          .join(',');
        const w = window as unknown as { __camPrevSig?: string; __camStableCount?: number };
        if (w.__camPrevSig === sig) {
          w.__camStableCount = (w.__camStableCount ?? 0) + 1;
        } else {
          w.__camPrevSig = sig;
          w.__camStableCount = 0;
        }
        return (w.__camStableCount ?? 0) >= 2;
      },
      undefined,
      { timeout: 650, polling: 'raf' }
    );
  } catch {
    // 若視埠剛卸載或相機仍在微小浮動，容錯放行
  }
}

/**
 * [唯讀] 將 3D 世界座標 (mm) 投影為目前草圖平面的局部 2D 座標 (u, v)
 */
export async function world3DToSketch2D(
  page: Page,
  x: number,
  y: number,
  z: number
): Promise<Point2D> {
  return page.evaluate(
    ({ wx, wy, wz }) => {
      const plane = window.__test_bridge__?.useSketchStore.getState().plane;
      if (!plane) {
        return { x: wx, y: wy };
      }
      const dx = wx - plane.origin.x;
      const dy = wy - plane.origin.y;
      const dz = wz - plane.origin.z;
      return {
        x: dx * plane.xDir.x + dy * plane.xDir.y + dz * plane.xDir.z,
        y: dx * plane.yDir.x + dy * plane.yDir.y + dz * plane.yDir.z,
      };
    },
    { wx: x, wy: y, wz: z }
  );
}

/**
 * [唯讀] 將草圖平面 2D 座標 (mm) 轉換為瀏覽器視窗 Client 像素座標
 */
export async function sketch2DToCanvasScreen(
  page: Page,
  x: number,
  y: number
): Promise<ScreenClientPoint> {
  const pt = await page.evaluate(
    ({ sx2d, sy2d }) => {
      const bridge = window.__test_bridge__;
      if (!bridge || !bridge.viewportController) {
        throw new Error('window.__test_bridge__.viewportController 未就緒');
      }
      const sketchState = bridge.useSketchStore.getState();
      const plane = sketchState.plane ?? {
        id: 'plane-front',
        name: '前基準面 (Front)',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      const p3d = {
        x: plane.origin.x + sx2d * plane.xDir.x + sy2d * plane.yDir.x,
        y: plane.origin.y + sx2d * plane.xDir.y + sy2d * plane.yDir.y,
        z: plane.origin.z + sx2d * plane.xDir.z + sy2d * plane.yDir.z,
      };

      const cam = bridge.viewportController.activeCamera;
      cam.updateMatrixWorld();

      // 利用相機 matrixWorldInverse 與 projectionMatrix 計算 NDC
      const e = cam.matrixWorldInverse.elements;
      const vx = e[0] * p3d.x + e[4] * p3d.y + e[8] * p3d.z + e[12];
      const vy = e[1] * p3d.x + e[5] * p3d.y + e[9] * p3d.z + e[13];
      const vz = e[2] * p3d.x + e[6] * p3d.y + e[10] * p3d.z + e[14];
      const vw = e[3] * p3d.x + e[7] * p3d.y + e[11] * p3d.z + e[15];

      const p = cam.projectionMatrix.elements;
      const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw;
      const cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw;
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;

      const ndcX = cx / cw;
      const ndcY = cy / cw;

      const canvases = document.querySelectorAll('main canvas');
      const targetCanvas = (canvases[canvases.length - 1] ?? canvases[0]) as HTMLCanvasElement | undefined;
      if (!targetCanvas) {
        throw new Error('找不到視埠 Canvas 元素');
      }
      const rect = targetCanvas.getBoundingClientRect();
      const canvasRelX = ((ndcX + 1) / 2) * rect.width;
      const canvasRelY = ((-ndcY + 1) / 2) * rect.height;

      return {
        clientX: rect.left + canvasRelX,
        clientY: rect.top + canvasRelY,
        canvasRelX,
        canvasRelY,
      };
    },
    { sx2d: x, sy2d: y }
  );
  return pt;
}

/**
 * [唯讀] 將 3D 世界座標 (mm) 轉換為瀏覽器視窗 Client 像素座標
 */
export async function world3DToCanvasScreen(
  page: Page,
  x: number,
  y: number,
  z: number
): Promise<ScreenClientPoint> {
  return page.evaluate(
    ({ wx, wy, wz }) => {
      const bridge = window.__test_bridge__;
      if (!bridge || !bridge.viewportController) {
        throw new Error('window.__test_bridge__.viewportController 未就緒');
      }
      const cam = bridge.viewportController.activeCamera;
      cam.updateMatrixWorld();

      const e = cam.matrixWorldInverse.elements;
      const vx = e[0] * wx + e[4] * wy + e[8] * wz + e[12];
      const vy = e[1] * wx + e[5] * wy + e[9] * wz + e[13];
      const vz = e[2] * wx + e[6] * wy + e[10] * wz + e[14];
      const vw = e[3] * wx + e[7] * wy + e[11] * wz + e[15];

      const p = cam.projectionMatrix.elements;
      const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw;
      const cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw;
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;

      const ndcX = cx / cw;
      const ndcY = cy / cw;

      const targetCanvas = document.querySelector('main canvas') as HTMLCanvasElement | null;
      if (!targetCanvas) {
        throw new Error('找不到 3D 視埠 Canvas 元素');
      }
      const rect = targetCanvas.getBoundingClientRect();
      const canvasRelX = ((ndcX + 1) / 2) * rect.width;
      const canvasRelY = ((-ndcY + 1) / 2) * rect.height;

      return {
        clientX: rect.left + canvasRelX,
        clientY: rect.top + canvasRelY,
        canvasRelX,
        canvasRelY,
      };
    },
    { wx: x, wy: y, wz: z }
  );
}

/**
 * 在草圖畫布上移動滑鼠並真實單擊指定 2D 草圖座標 (mm)
 */
export async function clickSketch2D(
  page: Page,
  x: number,
  y: number,
  options?: { shift?: boolean; ctrl?: boolean; settleMs?: number }
): Promise<ScreenClientPoint> {
  const scr = await sketch2DToCanvasScreen(page, x, y);
  // 先移動滑鼠觸發 pointermove，讓 React 更新 currentCursor 與 activeSnapState
  await page.mouse.move(scr.clientX, scr.clientY, { steps: 1 });
  if (options?.settleMs !== undefined) {
    await page.waitForTimeout(options.settleMs);
  } else {
    await waitForAnimationFrames(page, 1);
  }

  if (options?.shift) {
    await page.keyboard.down('Shift');
  }
  if (options?.ctrl) {
    await page.keyboard.down('Control');
  }

  await page.mouse.click(scr.clientX, scr.clientY);

  if (options?.ctrl) {
    await page.keyboard.up('Control');
  }
  if (options?.shift) {
    await page.keyboard.up('Shift');
  }

  await waitForAnimationFrames(page, 1);
  await waitForCadAndSolverIdle(page);
  return scr;
}

/**
 * 在草圖畫布上移動滑鼠但不點擊（用於圓心起訖弧掃掠方向導引或懸停預覽）
 */
export async function moveSketch2D(
  page: Page,
  x: number,
  y: number,
  steps = 8
): Promise<ScreenClientPoint> {
  const scr = await sketch2DToCanvasScreen(page, x, y);
  await page.mouse.move(scr.clientX, scr.clientY, { steps: Math.min(steps, 4) });
  await waitForAnimationFrames(page, 1);
  return scr;
}

/**
 * 在草圖畫布上按住滑鼠左鍵從 2D 點 A 劃過至 2D 點 B（供 PowerTrim 軌跡修剪或拖曳圖元使用）
 */
export async function dragSketch2D(
  page: Page,
  from: Point2D,
  to: Point2D,
  steps = 12
): Promise<void> {
  const sFrom = await sketch2DToCanvasScreen(page, from.x, from.y);
  const sTo = await sketch2DToCanvasScreen(page, to.x, to.y);

  await page.mouse.move(sFrom.clientX, sFrom.clientY, { steps: 1 });
  await waitForAnimationFrames(page, 1);
  await page.mouse.down();
  await page.mouse.move(sTo.clientX, sTo.clientY, { steps: Math.min(steps, 6) });
  await waitForAnimationFrames(page, 1);
  await page.mouse.up();
  await waitForAnimationFrames(page, 1);
  await waitForCadAndSolverIdle(page);
}

/**
 * 在 3D 視埠上真實點擊指定 3D 世界座標位置（用於拾取 3D 表面或 3D 邊線）
 */
export async function clickWorld3D(
  page: Page,
  x: number,
  y: number,
  z: number,
  options?: { shift?: boolean; ctrl?: boolean }
): Promise<ScreenClientPoint> {
  const scr = await world3DToCanvasScreen(page, x, y, z);
  await page.mouse.move(scr.clientX, scr.clientY, { steps: 1 });
  await waitForAnimationFrames(page, 1);

  if (options?.shift) await page.keyboard.down('Shift');
  if (options?.ctrl) await page.keyboard.down('Control');

  await page.mouse.click(scr.clientX, scr.clientY);

  if (options?.ctrl) await page.keyboard.up('Control');
  if (options?.shift) await page.keyboard.up('Shift');

  await waitForAnimationFrames(page, 1);
  return scr;
}

/**
 * 透過滑鼠中鍵拖曳旋轉 3D 視角 (標準 SolidWorks 軌道旋轉互動)
 */
export async function orbitViewportUI(
  page: Page,
  deltaX: number,
  deltaY: number,
  steps = 6
): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('無法取得視埠 Canvas BoundingBox');

  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx + deltaX, cy + deltaY, { steps: Math.min(steps, 6) });
  await page.mouse.up({ button: 'middle' });
  await waitForAnimationFrames(page, 1);
}

/**
 * 透過滚輪在視埠中心縮放，使較大尺寸的草圖完整落入 Canvas 可視範圍內
 */
export async function zoomViewportByWheel(page: Page, deltaY: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('無法取得視埠 Canvas BoundingBox');

  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, deltaY);
  await waitForAnimationFrames(page, 1);
}

/**
 * 全 UI 操作：從左側設計樹點選基準面並點擊「草圖 (Sketch)」->「草圖繪製」進入草圖
 */
export async function enterSketchOnDatumPlaneUI(
  page: Page,
  planeName: '前基準面' | '上基準面' | '右基準面' = '前基準面'
): Promise<void> {
  const leftDock = page.locator('aside').first();
  const treeTab = leftDock.getByRole('button', { name: '特徵樹', exact: true });
  if (await treeTab.isVisible()) {
    await treeTab.click();
  }

  await leftDock.getByText(planeName, { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
  // 等待自動觸發的 Ctrl+8 正視於動畫 (50ms 延遲 + 250ms 動畫) 完成
  await waitForCameraStable(page, 70);
}

/**
 * 全 UI 操作：點擊「新建 (btn-new-document)」，若跳出防誤觸確認視窗 (ConfirmActionModal) 則點擊「確定新建」
 */
export async function createNewDocumentUI(page: Page): Promise<void> {
  const newDocBtn = page.locator('header').getByTestId('btn-new-document');
  await newDocBtn.scrollIntoViewIfNeeded();
  await newDocBtn.click();

  const confirmModal = page.getByTestId('confirm-action-modal');
  const confirmOkBtn = page.getByTestId('confirm-modal-ok');
  const appeared = await confirmOkBtn
    .waitFor({ state: 'visible', timeout: 1500 })
    .then(() => true)
    .catch(() => false);
  if (appeared) {
    await confirmOkBtn.click();
    await expect(confirmModal).toBeHidden({ timeout: 5000 });
  }
}

/**
 * 全 UI 操作：在草圖工具列切換工具（支援展開下拉選單選擇子工具）
 */
export async function selectSketchRibbonToolUI(
  page: Page,
  buttonName: string,
  dropdownTriggerTitle?: string
): Promise<void> {
  const header = page.locator('header');
  const sketchTab = header.getByRole('button', { name: '草圖 (Sketch)' });
  const tabClass = (await sketchTab.getAttribute('class')) ?? '';
  if (!tabClass.includes('border-blue-500')) {
    await sketchTab.click();
  }

  if (dropdownTriggerTitle) {
    const triggerBtn = header.locator(`button[title="${dropdownTriggerTitle}"]`).first();
    await triggerBtn.click();
    const menuItem = page.locator('button').filter({ hasText: buttonName }).first();
    await menuItem.click();
  } else {
    const btn = header.getByRole('button', { name: buttonName, exact: true }).first();
    const classes = (await btn.getAttribute('class')) ?? '';
    if (!classes.includes('bg-blue-600')) {
      await btn.click();
    }
  }
  await waitForAnimationFrames(page, 1);
}

/**
 * 全 UI 操作：使用智慧型尺寸 (Smart Dimension) 點選目標、放置標註並於 DimensionInputPopover 輸入數值確認
 */
export async function placeSmartDimensionUI(
  page: Page,
  targetPoints2D: Point2D[],
  placePoint2D: Point2D,
  dimensionValue: string
): Promise<void> {
  const header = page.locator('header');
  const smartDimBtn = header.getByRole('button', { name: '智慧型尺寸', exact: true });
  const classes = (await smartDimBtn.getAttribute('class')) ?? '';
  if (!classes.includes('bg-blue-600')) {
    await smartDimBtn.click();
    await waitForAnimationFrames(page, 1);
  }

  for (const pt of targetPoints2D) {
    await clickSketch2D(page, pt.x, pt.y);
  }

  // 移動至放置點以觸發水平/垂直/對齊或半徑/直徑預覽，再點擊放置
  await moveSketch2D(page, placePoint2D.x, placePoint2D.y, 6);
  await clickSketch2D(page, placePoint2D.x, placePoint2D.y);

  const popover = page.locator('div.fixed.z-50:has-text("修改尺寸")').first();
  await expect(popover).toBeVisible({ timeout: 4000 });

  const input = popover.locator('input[type="text"]');
  await input.click();
  await input.fill(dimensionValue);
  await input.press('Enter');

  await expect(popover).toBeHidden({ timeout: 4000 });
  await waitForCadAndSolverIdle(page);
}

/**
 * 全 UI 操作：在 SELECT 模式下點選多個 2D 圖元並在左側「草圖幾何關係 (Relations)」面板套用約束
 */
export async function addSketchRelationViaUI(
  page: Page,
  clickTargets2D: Point2D[],
  relationLabel: '水平' | '垂直' | '重合' | '平行' | '共線' | '正交' | '相切' | '同心' | '等長' | '等半徑' | '點在曲線上' | '中點' | '對稱' | '固定'
): Promise<void> {
  // 確保退回 SELECT 模式
  const activeTool = await page.evaluate(() => {
    return window.__test_bridge__?.useSketchStore.getState().activeTool ?? 'SELECT';
  });
  if (activeTool !== 'SELECT' && activeTool !== null) {
    await page.keyboard.press('Escape');
    await waitForAnimationFrames(page, 1);
  }

  // 先點擊空白處清空選取，或依序以 Shift 點擊多目標
  for (let i = 0; i < clickTargets2D.length; i++) {
    const pt = clickTargets2D[i];
    await clickSketch2D(page, pt.x, pt.y, { shift: i > 0 });
  }

  const leftDock = page.locator('aside').first();
  const propTab = leftDock.getByRole('button', { name: '屬性' });
  if (await propTab.isVisible()) {
    await propTab.click();
  }

  const relBtn = leftDock.getByRole('button', { name: relationLabel, exact: true }).first();
  await expect(relBtn).toBeEnabled({ timeout: 3000 });
  await relBtn.click();
  await waitForCadAndSolverIdle(page);
}

/**
 * 全 UI 操作：點擊視埠右上角 ConfirmationCorner 綠勾確認並離開草圖
 */
export async function confirmSketchViaUI(page: Page): Promise<void> {
  // 為防止剛開啟草圖 400ms 防手震或處於次級工具，先回 SELECT
  const hasSecondary = await page.evaluate(() => {
    return Boolean(window.__test_bridge__?.useUIStore.getState().hasSecondaryToolCallbacks);
  });
  if (hasSecondary) {
    await page.keyboard.press('Escape');
    await waitForAnimationFrames(page, 1);
  }

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();
  const checkBtn = confirmCorner.locator('button[title*="確認套用"]').first();
  await checkBtn.click();
  await expect(confirmCorner).toBeHidden({ timeout: 8000 });
  await waitForCadAndSolverIdle(page);
}

/**
 * [唯讀] 讀取當前 3D 實體之健檢快照（featureErrors、包圍盒、網格頂點/三角面數、封閉體積）
 */
export async function getSolidHealthSnapshot(page: Page): Promise<SolidHealthSnapshot> {
  return page.evaluate(async () => {
    const bridge = window.__test_bridge__;
    if (!bridge) {
      throw new Error('window.__test_bridge__ 未初始化');
    }
    const cadState = bridge.useCadStore.getState();
    const doc = cadState.document;
    const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
    const tipFeatureId = body?.tipFeatureId ?? null;
    const payloads = cadState.meshPayloads;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let totalVertices = 0;
    let totalTriangles = 0;
    let totalVolume = 0;

    // 只統計實體網格 (若有 tipFeatureId 優先取 tip，否則統計所有非空 facePositions 之 payload)
    const targetPayloads =
      tipFeatureId && payloads.some((p) => p.featureId === tipFeatureId && p.facePositions.length > 0)
        ? payloads.filter((p) => p.featureId === tipFeatureId)
        : payloads.filter((p) => p.facePositions && p.facePositions.length > 0);

    for (const p of targetPayloads) {
      const pos = p.facePositions;
      const idx = p.faceIndices;
      totalVertices += pos.length / 3;
      totalTriangles += idx.length / 3;

      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }

      for (let i = 0; i < idx.length; i += 3) {
        const i0 = idx[i] * 3;
        const i1 = idx[i + 1] * 3;
        const i2 = idx[i + 2] * 3;
        const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
        const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
        const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];
        totalVolume +=
          (x0 * (y1 * z2 - y2 * z1) -
            y0 * (x1 * z2 - x2 * z1) +
            z0 * (x1 * y2 - x2 * y1)) /
          6.0;
      }
    }

    const hasBBox = Number.isFinite(minX) && Number.isFinite(maxX);
    let brepVolume: number | null = null;
    let brepSurfaceArea: number | null = null;
    const massFeatureId =
      tipFeatureId ?? (targetPayloads.length === 1 ? targetPayloads[0].featureId : null);
    if (
      targetPayloads.length > 0 &&
      massFeatureId &&
      typeof bridge.getBRepMassProperties === 'function'
    ) {
      try {
        const mass = await bridge.getBRepMassProperties(massFeatureId);
        if (mass) {
          brepVolume = mass.volume;
          brepSurfaceArea = mass.surfaceArea;
        }
      } catch {
        // 保持相容：若 Worker 尚未就緒或特徵無有效實體，退回 null
      }
    }

    return {
      featureErrors: { ...(cadState.featureErrors ?? {}) },
      tipFeatureId,
      payloadCount: targetPayloads.length,
      vertexCount: totalVertices,
      triangleCount: totalTriangles,
      boundingBox: hasBBox
        ? {
            min: { x: minX, y: minY, z: minZ },
            max: { x: maxX, y: maxY, z: maxZ },
            spanX: maxX - minX,
            spanY: maxY - minY,
            spanZ: maxZ - minZ,
          }
        : null,
      volume: Math.abs(totalVolume),
      brepVolume,
      brepSurfaceArea,
    };
  });
}

/**
 * 全 UI 操作：透過 Heads-Up 工具列「視角方位 (Space)」選單切換標準視角
 */
export type StandardViewName =
  | '前視圖'
  | '後視圖'
  | '左視圖'
  | '右視圖'
  | '上視圖'
  | '下視圖'
  | '等角視圖';

export async function setStandardViewUI(
  page: Page,
  viewName: StandardViewName
): Promise<void> {
  const orientationBtn = page.getByRole('button', { name: '視角方位', exact: true });
  await orientationBtn.click();
  const menuBtn = page.locator(`button:has-text("${viewName}")`).first();
  await expect(menuBtn).toBeVisible({ timeout: 3000 });
  await menuBtn.click();
  await waitForCameraStable(page, 40);
}

/**
 * 儲存測試截圖至 test-results/308/ 目錄
 */
export async function saveStepScreenshot(
  page: Page,
  fileName: string,
  subDir = 'test-results/308'
): Promise<string> {
  const absDir = path.resolve(process.cwd(), subDir);
  if (!fs.existsSync(absDir)) {
    fs.mkdirSync(absDir, { recursive: true });
  }
  const fullPath = path.join(absDir, fileName.endsWith('.png') ? fileName : `${fileName}.png`);
  await page.screenshot({ path: fullPath, animations: 'disabled', timeout: 20000 });
  return fullPath;
}

/**
 * 全 UI 操作：開啟 ExportDialog 匯出 STEP 檔案並存至 test-results/308/<partName>.step
 */
export async function exportStepViaUI(
  page: Page,
  partName: string,
  subDir = 'test-results/308'
): Promise<{ filePath: string; content: string; byteLength: number }> {
  const header = page.locator('header');
  await header.getByRole('button', { name: '匯出' }).click();

  const exportDialog = page.locator('div:has-text("匯出模型 (Export CAD Model)")').first();
  await expect(exportDialog).toBeVisible();

  const fileNameInput = exportDialog.locator('input[placeholder*="輸入檔案名稱"]');
  await fileNameInput.fill(partName);

  const stepFormatBtn = exportDialog.locator('button:has-text("STEP AP214 (.step)")');
  await stepFormatBtn.click();

  const downloadPromise = page.waitForEvent('download', { timeout: 20000 });
  const confirmExportBtn = exportDialog.locator('button:has-text("確認匯出 (Export)")');
  await confirmExportBtn.click();

  const download = await downloadPromise;
  const absDir = path.resolve(process.cwd(), subDir);
  if (!fs.existsSync(absDir)) {
    fs.mkdirSync(absDir, { recursive: true });
  }
  const filePath = path.join(absDir, `${partName}.step`);
  await download.saveAs(filePath);

  const content = fs.readFileSync(filePath, 'utf-8');
  const byteLength = Buffer.byteLength(content, 'utf-8');

  await expect(exportDialog).toBeHidden();
  return { filePath, content, byteLength };
}

export interface StepInspectionReport {
  solids: number;
  faces: number;
  planes: number;
  cylindricalSurfaces: number;
  conicalSurfaces: number;
  toroidalSurfaces: number;
  sphericalSurfaces: number;
  surfaceOfRevolution: number;
  bsplineSurfaces: number;
  vertexCount: number;
  bbox: {
    min: [number, number, number];
    max: [number, number, number];
    spans: [number, number, number];
    sortedSpans: [number, number, number];
  };
  cartesian3dSpans: [number, number, number];
}

function dot3(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(
  a: [number, number, number],
  b: [number, number, number]
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * 解析匯出的 STEP AP214 檔案：統計 B-Rep 實體/面數/曲面類型，並結合 VERTEX_POINT 與圓弧 EDGE_CURVE 採樣計算精確幾何包圍盒
 */
export function inspectStepFileContent(content: string): StepInspectionReport {
  const count = (re: RegExp): number => (content.match(re) || []).length;

  const cart3d = new Map<string, [number, number, number]>();
  for (const m of content.matchAll(
    /#(\d+)\s*=\s*CARTESIAN_POINT\s*\(\s*'[^']*'\s*,\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)\s*\)\s*\)/g
  )) {
    const x = Number(m[2]);
    const y = Number(m[3]);
    const z = Number(m[4]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      cart3d.set(m[1], [x, y, z]);
    }
  }

  const dirs = new Map<string, [number, number, number]>();
  for (const m of content.matchAll(
    /#(\d+)\s*=\s*DIRECTION\s*\(\s*'[^']*'\s*,\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)\s*\)\s*\)/g
  )) {
    dirs.set(m[1], norm3([Number(m[2]), Number(m[3]), Number(m[4])]));
  }

  const axis2 = new Map<
    string,
    {
      origin: [number, number, number];
      xAxis: [number, number, number];
      yAxis: [number, number, number];
    }
  >();
  for (const m of content.matchAll(
    /#(\d+)\s*=\s*AXIS2_PLACEMENT_3D\s*\(\s*'[^']*'\s*,\s*#(\d+)\s*,\s*#(\d+)\s*,\s*#(\d+)\s*\)/g
  )) {
    const origin = cart3d.get(m[2]);
    const zAxis = dirs.get(m[3]);
    const xRef = dirs.get(m[4]);
    if (origin && zAxis && xRef) {
      const yAxis = norm3(cross3(zAxis, xRef));
      const xAxis = norm3(cross3(yAxis, zAxis));
      axis2.set(m[1], { origin, xAxis, yAxis });
    }
  }

  const vertices = new Map<string, [number, number, number]>();
  for (const m of content.matchAll(/#(\d+)\s*=\s*VERTEX_POINT\s*\(\s*'[^']*'\s*,\s*#(\d+)\s*\)/g)) {
    const pt = cart3d.get(m[2]);
    if (pt) vertices.set(m[1], pt);
  }

  const circles = new Map<string, { axis2Id: string; radius: number }>();
  for (const m of content.matchAll(
    /#(\d+)\s*=\s*CIRCLE\s*\(\s*'[^']*'\s*,\s*#(\d+)\s*,\s*([^)]+)\s*\)/g
  )) {
    circles.set(m[1], { axis2Id: m[2], radius: Number(m[3]) });
  }

  const surfaceCurve3d = new Map<string, string>();
  for (const m of content.matchAll(
    /#(\d+)\s*=\s*(?:SURFACE_CURVE|SEAM_CURVE)\s*\(\s*'[^']*'\s*,\s*#(\d+)/g
  )) {
    surfaceCurve3d.set(m[1], m[2]);
  }

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const expand = (pt: [number, number, number]) => {
    for (let i = 0; i < 3; i++) {
      if (pt[i] < min[i]) min[i] = pt[i];
      if (pt[i] > max[i]) max[i] = pt[i];
    }
  };

  for (const vPt of vertices.values()) {
    expand(vPt);
  }

  // 對所有圓/圓弧 EDGE_CURVE (含 SURFACE_CURVE / SEAM_CURVE 包裝) 進行幾何採樣，以精確量測曲面圓弧極點
  for (const m of content.matchAll(
    /#\d+\s*=\s*EDGE_CURVE\s*\(\s*'[^']*'\s*,\s*#(\d+)\s*,\s*#(\d+)\s*,\s*#(\d+)\s*,\s*\.(T|F)\.\s*\)/g
  )) {
    const v1 = vertices.get(m[1]);
    const v2 = vertices.get(m[2]);
    const geomId = surfaceCurve3d.get(m[3]) ?? m[3];
    const circ = circles.get(geomId);
    const sameSense = m[4] === 'T';
    if (!v1 || !v2 || !circ) continue;
    const ax = axis2.get(circ.axis2Id);
    if (!ax) continue;

    if (m[1] === m[2]) {
      for (let i = 0; i < 72; i++) {
        const ang = (i * 2 * Math.PI) / 72;
        const c = Math.cos(ang) * circ.radius;
        const s = Math.sin(ang) * circ.radius;
        expand([
          ax.origin[0] + c * ax.xAxis[0] + s * ax.yAxis[0],
          ax.origin[1] + c * ax.xAxis[1] + s * ax.yAxis[1],
          ax.origin[2] + c * ax.xAxis[2] + s * ax.yAxis[2],
        ]);
      }
      continue;
    }

    const d1: [number, number, number] = [
      v1[0] - ax.origin[0],
      v1[1] - ax.origin[1],
      v1[2] - ax.origin[2],
    ];
    const d2: [number, number, number] = [
      v2[0] - ax.origin[0],
      v2[1] - ax.origin[1],
      v2[2] - ax.origin[2],
    ];
    const a1 = Math.atan2(dot3(d1, ax.yAxis), dot3(d1, ax.xAxis));
    const a2 = Math.atan2(dot3(d2, ax.yAxis), dot3(d2, ax.xAxis));
    const TWO_PI = Math.PI * 2;
    let sweep = sameSense
      ? (((a2 - a1) % TWO_PI) + TWO_PI) % TWO_PI
      : -((((a1 - a2) % TWO_PI) + TWO_PI) % TWO_PI);
    if (Math.abs(sweep) < 1e-6) sweep = sameSense ? TWO_PI : -TWO_PI;
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const ang = a1 + (sweep * i) / steps;
      const c = Math.cos(ang) * circ.radius;
      const s = Math.sin(ang) * circ.radius;
      expand([
        ax.origin[0] + c * ax.xAxis[0] + s * ax.yAxis[0],
        ax.origin[1] + c * ax.xAxis[1] + s * ax.yAxis[1],
        ax.origin[2] + c * ax.xAxis[2] + s * ax.yAxis[2],
      ]);
    }
  }

  const cMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const cMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const pt of cart3d.values()) {
    for (let i = 0; i < 3; i++) {
      if (pt[i] < cMin[i]) cMin[i] = pt[i];
      if (pt[i] > cMax[i]) cMax[i] = pt[i];
    }
  }

  const spans: [number, number, number] = [
    Number.isFinite(min[0]) ? max[0] - min[0] : 0,
    Number.isFinite(min[1]) ? max[1] - min[1] : 0,
    Number.isFinite(min[2]) ? max[2] - min[2] : 0,
  ];
  const sortedSpans = [...spans].sort((a, b) => b - a) as [number, number, number];
  const cartesian3dSpans: [number, number, number] = [
    Number.isFinite(cMin[0]) ? cMax[0] - cMin[0] : 0,
    Number.isFinite(cMin[1]) ? cMax[1] - cMin[1] : 0,
    Number.isFinite(cMin[2]) ? cMax[2] - cMin[2] : 0,
  ];

  return {
    solids: count(/MANIFOLD_SOLID_BREP/g),
    faces: count(/ADVANCED_FACE/g),
    planes: count(/PLANE\s*\(/g),
    cylindricalSurfaces: count(/CYLINDRICAL_SURFACE\s*\(/g),
    conicalSurfaces: count(/CONICAL_SURFACE\s*\(/g),
    toroidalSurfaces: count(/TOROIDAL_SURFACE\s*\(/g),
    sphericalSurfaces: count(/SPHERICAL_SURFACE\s*\(/g),
    surfaceOfRevolution: count(/SURFACE_OF_REVOLUTION\s*\(/g),
    bsplineSurfaces: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
    vertexCount: vertices.size,
    bbox: {
      min,
      max,
      spans,
      sortedSpans,
    },
    cartesian3dSpans,
  };
}
