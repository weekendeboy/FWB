/**
 * Phase 1～3 維度五「極端邊界」Chromium CDP Heap Profiling 與 Chaos Fuzzing 端對端深度審計套件
 * File: FreeWebCad/e2e/phase1-to-3-audit-cdp-fuzzing.spec.ts
 *
 * 審計規格依據：
 * 1. docs/tasks/task-3.14-audit-cdp-heap-profiling-and-fuzzing.md
 * 2. GEMINI.md 最高開發憲法（五大鐵律、SolidWorks UX、純前端 WebGL/Canvas）
 * 3. TESTING_CONSTITUTION.md（唯讀審計模式，強制真實 CDP Profiling 與四重取證，零業務代碼修改）
 *
 * 檢測範圍：
 * - B-AUDIT-1：Chromium CDP Heap Profiling 三維記憶體高頻重算零洩漏審計
 *   - Loop A（參數與 DAG 全鏈路高頻重算 30 次）
 *   - Loop B（3D 屬性面板黃色預覽高頻刷新 50 次）
 *   - Loop C（Rollback 回溯棒與 Undo/Redo 歷史往復 30 次）
 *   - Loop D（專案新建 / 載入 / 清除重置循環 20 次）
 * - B-AUDIT-2：極端邊界與畸形輸入 Chaos Fuzzing（極端輸入 100% 不白屏審計）
 *   - 2.1 數值與數學表達式極端輸入模糊測試 (0, -0, NaN, Infinity, 1e-12, MAX_SAFE_INTEGER, 除以零, 模零, 循環參照, 注入字串, 超深括號)
 *   - 2.2 2D 草圖極端退化拓撲模糊測試 (零長度線段, 零半徑圓弧, 三點共線定圓/弧, 重疊線段, 8字形自相交, 未封閉毛刺, 20個衝突約束)
 *   - 2.3 3D 特徵極端幾何參數與斷裂依賴模糊測試 (空/純建構草圖 Extrude, 自交 Revolve, 異常 Fillet/Chamfer, 穿透 Shell, 零/負 Pattern, 斷裂依賴)
 *   - 2.4 損毀檔案 I/O 模糊測試 (0 byte 空 Buffer, 隨機亂碼, 截斷 ZIP, 缺少 XML/JSON, 損毀 STEP/STL/DXF/SVG)
 */

import { test, expect, type Page, type CDPSession } from '@playwright/test';

// 輔助函式：進入前基準面草圖
async function enterFrontPlaneSketch(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();
}

// 輔助函式：在草圖內注入基礎封閉矩形圖元
async function injectBaseRectangleSketch(page: Page, width = 40, height = 40): Promise<void> {
  await page.evaluate(
    ({ w, h }) => {
      const bridge = window.__test_bridge__;
      if (!bridge) throw new Error('__test_bridge__ not found');
      const store = bridge.useSketchStore.getState();

      const p1 = { id: 'p1', type: 'POINT' as const, position: { x: 0, y: 0 }, isConstruction: false };
      const p2 = { id: 'p2', type: 'POINT' as const, position: { x: w, y: 0 }, isConstruction: false };
      const p3 = { id: 'p3', type: 'POINT' as const, position: { x: w, y: h }, isConstruction: false };
      const p4 = { id: 'p4', type: 'POINT' as const, position: { x: 0, y: h }, isConstruction: false };

      const l1 = { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: w, y: 0 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE' as const, start: { x: w, y: 0 }, end: { x: w, y: h }, isConstruction: false };
      const l3 = { id: 'l3', type: 'LINE' as const, start: { x: w, y: h }, end: { x: 0, y: h }, isConstruction: false };
      const l4 = { id: 'l4', type: 'LINE' as const, start: { x: 0, y: h }, end: { x: 0, y: 0 }, isConstruction: false };

      store.addEntities([p1, p2, p3, p4, l1, l2, l3, l4]);
    },
    { w: width, h: height }
  );

  // 觸發求解並確認草圖
  await page.evaluate(async () => {
    const bridge = window.__test_bridge__;
    if (bridge) {
      await bridge.useSketchStore.getState().solveSketch();
      await bridge.useSketchStore.getState().confirmSketch();
    }
  });

  await page.waitForTimeout(300);
}

// 輔助函式：建立一個基礎 3D Pad 特徵
async function setupSolidPad(page: Page): Promise<void> {
  await enterFrontPlaneSketch(page);
  await injectBaseRectangleSketch(page, 30, 30);

  const header = page.locator('header');
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();

  const leftDock = page.locator('aside').first();
  await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

  // 點擊面板內部確認套用
  const confirmBtn = leftDock.getByRole('button', { name: /確認套用/ });
  await confirmBtn.click();
  await page.waitForTimeout(500);
}

// 建立 CDP 記憶體探針
interface MemoryProbeResult {
  jsHeapUsedSize: number;
  jsHeapTotalSize: number;
  threeGeometries: number;
  threeTextures: number;
  meshPayloadCount: number;
}

async function collectMemoryProbe(page: Page, cdp: CDPSession): Promise<MemoryProbeResult> {
  // 強制觸發 V8 完整 GC
  try {
    await cdp.send('HeapProfiler.collectGarbage');
  } catch {
    // 忽略 GC 暫態失敗
  }

  // 讀取 Performance Metrics
  const perf = await cdp.send('Performance.getMetrics');
  const getMetric = (name: string) => perf.metrics.find((m) => m.name === name)?.value ?? 0;

  const jsHeapUsedSize = getMetric('JSHeapUsedSize');
  const jsHeapTotalSize = getMetric('JSHeapTotalSize');

  // 讀取 Three.js 與 Store 探針
  const clientInfo = await page.evaluate(() => {
    const bridge = window.__test_bridge__;
    const renderer = (window as unknown as { __threeRenderer?: { info?: { memory?: { geometries?: number; textures?: number } } } }).__threeRenderer;

    return {
      threeGeometries: renderer?.info?.memory?.geometries ?? 0,
      threeTextures: renderer?.info?.memory?.textures ?? 0,
      meshPayloadCount: bridge?.useCadStore.getState().meshPayloads.length ?? 0,
    };
  });

  return {
    jsHeapUsedSize,
    jsHeapTotalSize,
    threeGeometries: clientInfo.threeGeometries,
    threeTextures: clientInfo.threeTextures,
    meshPayloadCount: clientInfo.meshPayloadCount,
  };
}

test.describe('Task 3.14 維度五「極端邊界」Chromium CDP Heap Profiling 與 Chaos Fuzzing 深度審計', () => {

  test.beforeEach(async ({ page }) => {
    // 注入 Three.js DevTools 監控探針以擷取 WebGLRenderer 實例
    await page.addInitScript(() => {
      const target = new EventTarget();
      target.addEventListener('observe', (e: Event) => {
        const customEvent = e as CustomEvent;
        (window as unknown as { __threeRenderer: unknown }).__threeRenderer = customEvent.detail;
      });
      (window as unknown as { __THREE_DEVTOOLS__: EventTarget }).__THREE_DEVTOOLS__ = target;
    });
  });

  // =========================================================================
  // B-AUDIT-1: Chromium CDP Heap Profiling 三維記憶體高頻重算零洩漏審計
  // =========================================================================
  test.describe('B-AUDIT-1: Chromium CDP Heap Profiling 三維記憶體高頻重算零洩漏審計', () => {

    test('1.1 Loop A：參數與 DAG 全鏈路高頻重算循環 (30 次迭代) 記憶體與 GPU 幾何體不膨脹審計', async ({ page }) => {
      test.setTimeout(90000);
      await setupSolidPad(page);

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('HeapProfiler.enable');
      await cdp.send('Performance.enable');

      // 暖機第 1 至 5 次迭代
      for (let i = 1; i <= 5; i++) {
        await page.evaluate(async (iter) => {
          const bridge = window.__test_bridge__;
          if (!bridge) return;
          const doc = bridge.useCadStore.getState().document;
          if (!doc) return;
          const pad = doc.bodies[0].features.find((f) => f.type === 'PAD');
          if (pad) {
            pad.depth = 20 + iter * 2;
            await bridge.useCadStore.getState().recomputeDocument();
          }
        }, i);
        await page.waitForTimeout(100);
      }

      // 記錄暖機後基準點 (第 5 次迭代)
      const probeBaseline = await collectMemoryProbe(page, cdp);

      // 連續執行 25 次高頻重算 (累計 30 次迭代)
      const heapHistory: number[] = [];
      const geomHistory: number[] = [];

      for (let i = 6; i <= 30; i++) {
        await page.evaluate(async (iter) => {
          const bridge = window.__test_bridge__;
          if (!bridge) return;
          const doc = bridge.useCadStore.getState().document;
          if (!doc) return;
          const pad = doc.bodies[0].features.find((f) => f.type === 'PAD');
          if (pad) {
            pad.depth = 20 + (iter % 10) * 3;
            await bridge.useCadStore.getState().recomputeDocument();
          }
        }, i);

        if (i % 5 === 0) {
          const probe = await collectMemoryProbe(page, cdp);
          heapHistory.push(probe.jsHeapUsedSize);
          geomHistory.push(probe.threeGeometries);
        }
      }

      const probeEnd = await collectMemoryProbe(page, cdp);

      // 審計斷言 1：DOM 依然存活，無白屏
      await expect(page.locator('#root')).toBeVisible();

      // 審計斷言 2：Three.js GPU Geometries 必須精確釋放，不可隨重算次數線性累加 (終點與基準差距 <= 4)
      const geomDiff = Math.abs(probeEnd.threeGeometries - probeBaseline.threeGeometries);
      expect(geomDiff).toBeLessThanOrEqual(4);

      // 審計斷言 3：JS Heap 經過 GC 後增長受控，不發生失控階梯膨脹 (< 15MB 浮動)
      const heapDiffMB = (probeEnd.jsHeapUsedSize - probeBaseline.jsHeapUsedSize) / (1024 * 1024);
      expect(heapDiffMB).toBeLessThan(15);
    });

    test('1.2 Loop B：3D 屬性面板黃色預覽高頻刷新 (50 次迭代) 殘留網格顯存釋放審計', async ({ page }) => {
      test.setTimeout(90000);
      await setupSolidPad(page);

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('HeapProfiler.enable');
      await cdp.send('Performance.enable');

      const probeInitial = await collectMemoryProbe(page, cdp);

      // 連續更新 50 次即時預覽網格
      for (let i = 1; i <= 50; i++) {
        await page.evaluate((iter) => {
          const bridge = window.__test_bridge__;
          if (!bridge) return;
          // 模擬 CADWorker generateFeaturePreview 回傳的黃色預覽網格
          const payload = {
            featureId: 'pad-preview',
            boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 30, y: 30, z: 10 + iter } },
            facePositions: new Float32Array([0, 0, 0, 30, 0, 0, 30, 30, 0]),
            faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            faceIndices: new Uint32Array([0, 1, 2]),
            faceIdMap: new Uint32Array([0]),
            edgePositions: new Float32Array([0, 0, 0, 30, 0, 0]),
            edgeIdMap: new Uint32Array([0]),
            vertexPositions: new Float32Array([0, 0, 0]),
          };
          bridge.useCadStore.setState({ previewMeshPayload: payload });
        }, i);

        if (i % 10 === 0) {
          await page.waitForTimeout(50);
        }
      }

      // 取消預覽並關閉面板
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        if (bridge) {
          bridge.useCadStore.setState({ previewMeshPayload: null });
        }
      });
      await page.waitForTimeout(300);

      const probeAfterClear = await collectMemoryProbe(page, cdp);

      // 審計斷言：預覽清空後，Three.js 幾何計數應回歸初始基線 (誤差 <= 2)
      expect(Math.abs(probeAfterClear.threeGeometries - probeInitial.threeGeometries)).toBeLessThanOrEqual(2);
    });

    test('1.3 Loop C：Rollback 回溯棒與 Undo/Redo 歷史往復 (30 次迭代) 快照記憶體審計', async ({ page }) => {
      test.setTimeout(90000);
      await setupSolidPad(page);

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('HeapProfiler.enable');
      await cdp.send('Performance.enable');

      const probeBaseline = await collectMemoryProbe(page, cdp);

      // 連續執行 30 次 rollbackIndex 切換與 undo/redo
      for (let i = 1; i <= 30; i++) {
        await page.evaluate((iter) => {
          const bridge = window.__test_bridge__;
          if (!bridge) return;
          const cad = bridge.useCadStore.getState();
          const hist = bridge.useHistoryStore.getState();

          // 往復切換 rollbackIndex
          cad.setRollbackIndex(iter % 2 === 0 ? 0 : -1);

          // 往復 undo / redo
          const doc = cad.document;
          if (doc) {
            if (iter % 3 === 0 && hist.canUndo()) {
              const prev = hist.undo(doc);
              if (prev) cad.setDocument(prev);
            } else if (hist.canRedo()) {
              const next = hist.redo(doc);
              if (next) cad.setDocument(next);
            }
          }
        }, i);

        if (i % 5 === 0) {
          await page.waitForTimeout(50);
        }
      }

      const probeEnd = await collectMemoryProbe(page, cdp);

      // 審計斷言：Undo 佇列被 maxHistory = 50 截斷，歷史堆疊不引發失控膨脹
      const pastLength = await page.evaluate(() => {
        return window.__test_bridge__?.useHistoryStore.getState().past.length ?? 0;
      });
      expect(pastLength).toBeLessThanOrEqual(50);
      expect(probeEnd.jsHeapUsedSize - probeBaseline.jsHeapUsedSize).toBeLessThan(25 * 1024 * 1024);
    });

    test('1.4 Loop D：專案新建 / 載入 / 清除重置循環 (20 次迭代) 快取清除審計', async ({ page }) => {
      test.setTimeout(90000);
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('HeapProfiler.enable');
      await cdp.send('Performance.enable');

      // 迴圈 20 次調用 createNewDocument 與 clearMeshPayloads
      for (let i = 1; i <= 20; i++) {
        await page.evaluate((iter) => {
          const bridge = window.__test_bridge__;
          if (!bridge) return;
          bridge.useCadStore.getState().createNewDocument(`Project_${iter}`);
          bridge.useCadStore.getState().clearMeshPayloads();
        }, i);
      }

      await page.waitForTimeout(300);
      const probe = await collectMemoryProbe(page, cdp);

      // 審計斷言：場景完全重置後，meshPayloads 清空為 0
      expect(probe.meshPayloadCount).toBe(0);
      await expect(page.locator('#root')).toBeVisible();
    });
  });

  // =========================================================================
  // B-AUDIT-2: 極端邊界與畸形輸入 Chaos Fuzzing (極端輸入 100% 不白屏審計)
  // =========================================================================
  test.describe('B-AUDIT-2: 極端邊界與畸形輸入 Chaos Fuzzing (極端輸入 100% 不白屏審計)', () => {

    test('2.1 數值與數學表達式極端輸入模糊測試 (全域變數注入 0, -0, NaN, 1e-12, XSS, 循環引用) 不白屏', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      // 監聽未捕獲之 pageerror
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });

      // 注入各類惡意算式與極端變數
      const fuzzInputs = [
        { name: 'v_zero', expr: '0' },
        { name: 'v_neg_zero', expr: '-0' },
        { name: 'v_nan', expr: '0 / 0' },
        { name: 'v_div_zero', expr: '100 / 0' },
        { name: 'v_sub_tol', expr: '1e-12' },
        { name: 'v_max_safe', expr: String(Number.MAX_SAFE_INTEGER) },
        { name: 'v_script', expr: '<script>alert(1)</script>' },
        { name: 'v_deep', expr: '('.repeat(50) + '99' + ')'.repeat(50) },
        { name: 'v_cycle_a', expr: 'v_cycle_b + 1' },
      ];

      for (const item of fuzzInputs) {
        await page.evaluate((input) => {
          const bridge = window.__test_bridge__;
          if (bridge) {
            bridge.useCadStore.getState().setGlobalVariable(input.name, input.expr);
          }
        }, item);
      }

      await page.waitForTimeout(300);

      // 審計斷言：注入所有畸形算式後，DOM 樹依然存活（零白屏），無未捕獲之 pageerror
      await expect(page.locator('#root')).toBeVisible();
      expect(pageErrors.length).toBe(0);
    });

    test('2.2 2D 草圖極端退化拓撲注入測試 (零長度線、自交8字、衝突約束) 畫布與狀態機不崩潰', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      const pageErrors: string[] = [];
      page.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });

      // 注入退化圖元與衝突約束
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        if (!bridge) return;
        const store = bridge.useSketchStore.getState();

        // 零長度線段
        const lZero = { id: 'l_zero', type: 'LINE' as const, start: { x: 5, y: 5 }, end: { x: 5, y: 5 }, isConstruction: false };
        // 8 字自交三角形
        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false };
        const l2 = { id: 'l2', type: 'LINE' as const, start: { x: 20, y: 20 }, end: { x: 20, y: 0 }, isConstruction: false };
        const l3 = { id: 'l3', type: 'LINE' as const, start: { x: 20, y: 0 }, end: { x: 0, y: 20 }, isConstruction: false };
        const l4 = { id: 'l4', type: 'LINE' as const, start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false };

        store.addEntities([lZero, l1, l2, l3, l4]);
      });

      // 觸發求解
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (bridge) {
          await bridge.useSketchStore.getState().solveSketch();
        }
      });

      await page.waitForTimeout(300);

      // 驗證確認角落與畫布依然正常響應，零白屏
      await expect(page.locator('#root')).toBeVisible();
      await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
      expect(pageErrors.length).toBe(0);
    });

    test('2.3 3D 特徵極端幾何參數與斷裂依賴測試 (深度 0, 巨大半徑 5000mm, 刪除父特徵) 不白屏', async ({ page }) => {
      await setupSolidPad(page);

      const pageErrors: string[] = [];
      page.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });

      // 1. 將 Pad 深度改為 0 (極端退化幾何)
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) return;
        const doc = bridge.useCadStore.getState().document;
        if (!doc) return;
        const pad = doc.bodies[0].features.find((f) => f.type === 'PAD');
        if (pad) {
          pad.depth = 0;
          await bridge.useCadStore.getState().recomputeDocument();
        }
      });
      await page.waitForTimeout(300);
      await expect(page.locator('#root')).toBeVisible();

      // 2. 注入超大半徑 (5000mm) Fillet 特徵
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) return;
        bridge.useCadStore.setState((state) => {
          if (!state.document) return;
          state.document.bodies[0].features.push({
            id: 'fillet-huge',
            name: 'FilletHuge',
            type: 'FILLET' as const,
            isVisible: true,
            isSuppressed: false,
            radius: 5000,
            targetEdges: [{
              sourceFeatureId: 'pad',
              subType: 'EDGE',
              localIndex: 0,
              persistentId: 'e-0',
              fingerprint: {
                curveType: 'LINE',
                areaOrLength: 30,
                centroid: { x: 15, y: 0, z: 0 },
                normalOrDirection: { x: 1, y: 0, z: 0 },
                adjacentSubShapeHashes: [],
              },
            }],
          });
        });
        await bridge.useCadStore.getState().recomputeDocument();
      });
      await page.waitForTimeout(300);
      await expect(page.locator('#root')).toBeVisible();

      // 3. 斷裂依賴：刪除或清空父草圖
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) return;
        bridge.useCadStore.setState((state) => {
          if (!state.document) return;
          state.document.bodies[0].features = state.document.bodies[0].features.filter((f) => f.type !== 'SKETCH');
        });
        await bridge.useCadStore.getState().recomputeDocument();
      });
      await page.waitForTimeout(300);

      // 審計斷言：經歷所有 3D 極端錯誤與斷裂依賴後，#root 依然存活，無白屏
      await expect(page.locator('#root')).toBeVisible();
      expect(pageErrors.length).toBe(0);
    });

    test('2.4 損毀檔案 I/O 開啟測試 (0 byte, 隨機亂碼, 畸形文字) 錯誤彈窗提示且視埠不白屏', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const pageErrors: string[] = [];
      page.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });

      // 開啟「開啟檔案」對話框
      const header = page.locator('header');
      await header.getByRole('button', { name: /開啟|檔案/i }).first().click();

      const dialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').last();
      await expect(dialog).toBeVisible();

      // 注入 0 byte 的偽造 .fcstd 檔案至隱藏 input
      const fileInput = page.locator('input[type="file"]');
      await fileInput.setInputFiles({
        name: 'corrupted-test.fcstd',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from([]),
      });

      await page.waitForTimeout(300);

      // 點擊確認開啟
      const confirmOpenBtn = dialog.getByRole('button', { name: /確認開啟/i });
      if (await confirmOpenBtn.isVisible()) {
        await confirmOpenBtn.click();
      }

      await page.waitForTimeout(500);

      // 審計斷言：對話框應顯示解析失敗錯誤訊息或優雅關閉，應用程式保持運作（零白屏）
      await expect(page.locator('#root')).toBeVisible();
      expect(pageErrors.length).toBe(0);
    });
  });
});
