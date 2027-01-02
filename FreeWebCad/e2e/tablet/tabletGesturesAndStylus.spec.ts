import { test, expect, type Page, type CDPSession } from '@playwright/test';

const PAD_BOX_COMMAND = {
  schemaVersion: '1.0',
  commandId: 'tablet-e2e-pad-box',
  baseRevision: 'rev-0',
  mode: 'COMMIT',
  operation: {
    type: 'PAD',
    featureId: 'pad-tablet-box',
    plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
    profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 40 },
    depth: 40,
  },
};

interface ScreenPoint {
  x: number;
  y: number;
}

async function getCameraSnapshot(page: Page) {
  return page.evaluate(() => {
    const ctrl = window.__test_bridge__?.viewportController;
    if (!ctrl) throw new Error('viewportController not ready');
    const pos = ctrl.activeCamera.position;
    const tgt = ctrl.target;
    const dx = pos.x - tgt.x;
    const dy = pos.y - tgt.y;
    const dz = pos.z - tgt.z;
    return {
      pos: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: tgt.x, y: tgt.y, z: tgt.z },
      dist: Math.hypot(dx, dy, dz),
    };
  });
}

async function projectWorldToScreen(page: Page, wx: number, wy: number, wz: number): Promise<ScreenPoint> {
  return page.evaluate(
    ({ x, y, z }) => {
      const bridge = window.__test_bridge__;
      const ctrl = bridge?.viewportController;
      if (!ctrl) throw new Error('viewportController not ready');
      const cam = ctrl.activeCamera;
      cam.updateMatrixWorld();

      const e = cam.matrixWorldInverse.elements;
      const vx = e[0] * x + e[4] * y + e[8] * z + e[12];
      const vy = e[1] * x + e[5] * y + e[9] * z + e[13];
      const vz = e[2] * x + e[6] * y + e[10] * z + e[14];
      const vw = e[3] * x + e[7] * y + e[11] * z + e[15];

      const p = cam.projectionMatrix.elements;
      const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw;
      const cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw;
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;

      const ndcX = cx / cw;
      const ndcY = cy / cw;

      const canvas = document.querySelector('main canvas') as HTMLCanvasElement | null;
      if (!canvas) throw new Error('main canvas not found');
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + ((ndcX + 1) / 2) * rect.width,
        y: rect.top + ((-ndcY + 1) / 2) * rect.height,
      };
    },
    { x: wx, y: wy, z: wz }
  );
}

async function getBoxFacePoints(page: Page): Promise<{
  topCenter: ScreenPoint;
  frontCenter: ScreenPoint;
  rightCenter: ScreenPoint;
  bboxCenter: { x: number; y: number; z: number };
}> {
  const bbox = await page.evaluate(() => {
    const payloads = window.__test_bridge__?.useCadStore.getState().meshPayloads ?? [];
    const target = payloads.find((p) => p.featureId === 'pad-tablet-box') ?? payloads[0];
    if (!target) throw new Error('No meshPayloads available');
    return target.boundingBox;
  });

  const cx = (bbox.min.x + bbox.max.x) / 2;
  const cy = (bbox.min.y + bbox.max.y) / 2;
  const cz = (bbox.min.z + bbox.max.z) / 2;

  const topCenter = await projectWorldToScreen(page, cx, bbox.max.y, cz);
  const frontCenter = await projectWorldToScreen(page, cx, cy, bbox.max.z);
  const rightCenter = await projectWorldToScreen(page, bbox.max.x, cy, cz);

  return { topCenter, frontCenter, rightCenter, bboxCenter: { x: cx, y: cy, z: cz } };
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

async function touchTap(cdp: CDPSession, pt: ScreenPoint): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: pt.x, y: pt.y, id: 1 }],
  });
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

function vecDist(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

test.describe('Tablet Adaptive UI - Phase 2 (Multi-touch, Stylus, Palm Rejection & Long-Press)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');

    // 建立真實 3D 實體方塊 (40x40x40) 並同步視埠最適大小
    await page.evaluate(async (padCmd) => {
      const api = window.fwcHeadless;
      if (!api) throw new Error('window.fwcHeadless is not mounted');
      await api.whenReady(60_000);
      await api.init();
      const res = await api.executeBatch([padCmd], {
        atomic: true,
        autoChainRevision: true,
      });
      if (!res.ok) {
        throw new Error(`Failed to create solid box: ${res.error?.message ?? 'unknown'}`);
      }
      await api.syncToViewport({ timeoutMs: 30_000, autoFit: true });
      await api.setCameraView('iso');
    }, PAD_BOX_COMMAND);

    // 確保 3D modelGroups 渲染完成且為穩定等角視角
    await expect
      .poll(async () =>
        page.evaluate(() => (window.__test_bridge__?.useCadStore.getState().meshPayloads.length ?? 0))
      )
      .toBeGreaterThan(0);
    await page.waitForTimeout(300);
  });

  test('1. Single-finger drag orbits camera while target remains stable', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const canvas = page.locator('main canvas').first();
    const box = (await canvas.boundingBox())!;
    const start = { x: box.x + box.width * 0.68, y: box.y + box.height * 0.48 };
    const end = { x: start.x + 110, y: start.y - 60 };

    const before = await getCameraSnapshot(page);
    await touchDragSingle(cdp, start, end, 10);
    const after = await getCameraSnapshot(page);

    expect(vecDist(before.pos, after.pos)).toBeGreaterThan(5);
    expect(vecDist(before.target, after.target)).toBeLessThan(0.5);
  });

  test('2. Two-finger pinch zooms distance and two-finger drag pans target', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const canvas = page.locator('main canvas').first();
    const box = (await canvas.boundingBox())!;
    const cx = box.x + box.width * 0.52;
    const cy = box.y + box.height * 0.52;

    // 2a. Pinch spread (zoom in -> distance shrinks)
    const beforeSpread = await getCameraSnapshot(page);
    await touchDragTwoFinger(
      cdp,
      { x: cx - 50, y: cy },
      { x: cx + 50, y: cy },
      { x: cx - 140, y: cy },
      { x: cx + 140, y: cy },
      8
    );
    const afterSpread = await getCameraSnapshot(page);
    expect(afterSpread.dist).toBeLessThan(beforeSpread.dist * 0.85);

    // 2b. Pinch close (zoom out -> distance grows)
    await touchDragTwoFinger(
      cdp,
      { x: cx - 140, y: cy },
      { x: cx + 140, y: cy },
      { x: cx - 50, y: cy },
      { x: cx + 50, y: cy },
      8
    );
    const afterClose = await getCameraSnapshot(page);
    expect(afterClose.dist).toBeGreaterThan(afterSpread.dist * 1.15);

    // 2c. Two-finger parallel drag (pan -> target moves)
    const beforePan = await getCameraSnapshot(page);
    await touchDragTwoFinger(
      cdp,
      { x: cx - 60, y: cy },
      { x: cx + 60, y: cy },
      { x: cx + 20, y: cy + 70 },
      { x: cx + 140, y: cy + 70 },
      8
    );
    const afterPan = await getCameraSnapshot(page);
    expect(vecDist(beforePan.target, afterPan.target)).toBeGreaterThan(2);
  });

  test('3. Stylus pen triggers box select without orbiting, palm touch is rejected within 450ms, and box-select toggle switches single touch to box select', async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    const canvas = page.locator('main canvas').first();
    const box = (await canvas.boundingBox())!;
    const faces = await getBoxFacePoints(page);

    // 3a. Pen drag triggers box selection overlay and does NOT orbit camera
    const beforePen = await getCameraSnapshot(page);
    const penStart = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.35 };
    const penEnd = { x: penStart.x + 120, y: penStart.y + 80 };

    const overlayVisibleDuringPen = await page.evaluate(
      ({ start, end }) => {
        const container = document.querySelector('main canvas')?.parentElement;
        if (!container) return false;
        container.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 901,
            pointerType: 'pen',
            button: 0,
            buttons: 1,
            clientX: start.x,
            clientY: start.y,
            bubbles: true,
            cancelable: true,
          })
        );
        container.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 901,
            pointerType: 'pen',
            button: 0,
            buttons: 1,
            clientX: end.x,
            clientY: end.y,
            bubbles: true,
            cancelable: true,
          })
        );
        const hasOverlay = Boolean(
          document.querySelector('[aria-label="完全包含框選"], [aria-label="接觸即選框選"]')
        );
        return hasOverlay;
      },
      { start: penStart, end: penEnd }
    );
    // Allow React state flush check via locator if sync check ran before render
    if (!overlayVisibleDuringPen) {
      await expect(page.getByLabel('完全包含框選')).toBeVisible();
    }
    const afterPenCam = await getCameraSnapshot(page);
    expect(vecDist(beforePen.pos, afterPenCam.pos)).toBeLessThan(0.1);

    // Finish pen stroke (this also keeps lastPenActiveAtRef fresh!)
    await page.evaluate((end) => {
      const container = document.querySelector('main canvas')?.parentElement;
      container?.dispatchEvent(
        new PointerEvent('pointerup', {
          pointerId: 901,
          pointerType: 'pen',
          button: 0,
          buttons: 0,
          clientX: end.x,
          clientY: end.y,
          bubbles: true,
          cancelable: true,
        })
      );
    }, penEnd);

    // 3b. Immediately dispatch single-finger touch on planar face -> palm rejection suppresses selection
    await page.evaluate(() => {
      window.__test_bridge__?.useCadStore.getState().clearSelection();
      window.__test_bridge__?.useCadStore.getState().setSelectedSubShapes([]);
    });
    await touchTap(cdp, faces.topCenter);
    const rejectedCount = await page.evaluate(
      () => window.__test_bridge__?.useCadStore.getState().selectedSubShapes.length ?? 0
    );
    expect(rejectedCount).toBe(0);

    // 3c. Wait past palm rejection window (450ms), enable box-select mode, and drag with single touch
    await page.waitForTimeout(550);
    const boxBtn = page.getByTestId('tablet-btn-boxselect');
    await boxBtn.click();
    await expect(boxBtn).toHaveAttribute('aria-pressed', 'true');

    const beforeTouchBox = await getCameraSnapshot(page);
    const tStart = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.38 };
    const tEnd = { x: tStart.x + 130, y: tStart.y + 90 };
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: tStart.x, y: tStart.y, id: 5 }],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: tStart.x + 60, y: tStart.y + 45, id: 5 }],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: tEnd.x, y: tEnd.y, id: 5 }],
    });
    await expect(page.getByLabel('完全包含框選')).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    const afterTouchBox = await getCameraSnapshot(page);
    expect(vecDist(beforeTouchBox.pos, afterTouchBox.pos)).toBeLessThan(0.1);
    await boxBtn.click();
  });

  test('4. Tablet floating controls have >=44x44px hit targets, cycle inputPreference, and multi-select locks consecutive face picks', async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    const controls = page.getByTestId('tablet-viewport-controls');
    await expect(controls).toBeVisible();

    const buttonTestIds = [
      'tablet-btn-multiselect',
      'tablet-btn-boxselect',
      'tablet-btn-input-pref',
      'tablet-btn-undo',
      'tablet-btn-redo',
      'tablet-btn-fit',
    ];
    for (const id of buttonTestIds) {
      const btn = page.getByTestId(id);
      await expect(btn).toBeVisible();
      const box = (await btn.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }

    // Cycle inputPreference AUTO -> PEN_FIRST -> TOUCH_MODELING -> AUTO
    const prefBtn = page.getByTestId('tablet-btn-input-pref');
    await expect(prefBtn).toHaveAttribute('data-input-pref', 'AUTO');
    await prefBtn.click();
    await expect(prefBtn).toHaveAttribute('data-input-pref', 'PEN_FIRST');
    await prefBtn.click();
    await expect(prefBtn).toHaveAttribute('data-input-pref', 'TOUCH_MODELING');
    await prefBtn.click();
    await expect(prefBtn).toHaveAttribute('data-input-pref', 'AUTO');

    // Enable multi-select lock and tap two distinct visible faces without Ctrl
    await page.evaluate(() => {
      window.__test_bridge__?.useCadStore.getState().clearSelection();
      window.__test_bridge__?.useCadStore.getState().setSelectedSubShapes([]);
    });

    const multiBtn = page.getByTestId('tablet-btn-multiselect');
    await multiBtn.click();
    await expect(multiBtn).toHaveAttribute('aria-pressed', 'true');

    const faces = await getBoxFacePoints(page);
    await touchTap(cdp, faces.topCenter);
    await page.waitForTimeout(100);
    await touchTap(cdp, faces.frontCenter);
    await page.waitForTimeout(100);

    const selectedSubCount = await page.evaluate(
      () => window.__test_bridge__?.useCadStore.getState().selectedSubShapes.length ?? 0
    );
    expect(selectedSubCount).toBeGreaterThanOrEqual(2);
    await multiBtn.click();
  });

  test('5. Long-pressing a 3D planar face (>=450ms) opens FaceContextToolbar within viewport bounds with >=44px buttons', async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    const canvas = page.locator('main canvas').first();
    const canvasBox = (await canvas.boundingBox())!;
    const faces = await getBoxFacePoints(page);

    // Ensure toolbar starts closed
    await expect(page.getByTestId('face-context-toolbar')).toBeHidden();

    // Long-press top planar face for 550ms
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: faces.topCenter.x, y: faces.topCenter.y, id: 7 }],
    });
    await page.waitForTimeout(550);

    const toolbar = page.getByTestId('face-context-toolbar');
    await expect(toolbar).toBeVisible();

    const tbBox = (await toolbar.boundingBox())!;
    expect(tbBox.x).toBeGreaterThanOrEqual(canvasBox.x);
    expect(tbBox.y).toBeGreaterThanOrEqual(canvasBox.y);
    expect(tbBox.x + tbBox.width).toBeLessThanOrEqual(canvasBox.x + canvasBox.width);
    expect(tbBox.y + tbBox.height).toBeLessThanOrEqual(canvasBox.y + canvasBox.height);

    // Verify all FaceContextToolbar buttons are >= 44px tall on tablet
    const buttons = toolbar.locator('button');
    const count = await buttons.count();
    expect(count).toBe(3);
    for (let i = 0; i < count; i++) {
      const btnBox = (await buttons.nth(i).boundingBox())!;
      expect(btnBox.height).toBeGreaterThanOrEqual(44);
    }

    // Releasing the finger must keep the context toolbar open
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await page.waitForTimeout(100);
    await expect(toolbar).toBeVisible();

    // Switching to Evaluate -> Measure must immediately hide FaceContextToolbar
    const header = page.locator('header');
    await header.getByRole('button', { name: '評估', exact: true }).click();
    await header.getByRole('button', { name: '測量', exact: true }).click();
    await expect(page.getByTestId('status-bar-message')).toContainText('測量工具已啟動');
    await expect(toolbar).toBeHidden();

    // Closing Measure must not resurrect the stale FaceContextToolbar
    await header.getByRole('button', { name: '測量', exact: true }).click();
    await expect(toolbar).toBeHidden();
  });
});
