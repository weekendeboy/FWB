/**
 * Phase 3 Audit Spec 3: 旋轉填料 Revolve Boss、旋轉切除 Groove、建構線軸自動辨識與防呆
 * File: FreeWebCad/e2e/phase3-audit-3-revolve-groove.spec.ts
 *
 * 遵循 TESTING_CONSTITUTION.md 鐵律一 (Hardening & Gate Mode)：
 * 驗證 Revolve Boss 與 Groove Cut 全數綠燈放行。
 */

import { test, expect, type Page } from '@playwright/test';

async function setupRevolveSketch(page: Page): Promise<void> {
  await page.goto('/');
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await page.evaluate(async () => {
    const bridge = (window as any).__test_bridge__;
    const store = bridge ? bridge.useSketchStore.getState() : (await import('/src/store/useSketchStore.ts')).useSketchStore.getState();

    // 1. 一條 Y 軸建構中心線 (x=0, y=-50 到 x=0, y=50)
    const cl = {
      id: 'centerline-1',
      type: 'LINE',
      start: { x: 0, y: -50 },
      end: { x: 0, y: 50 },
      isConstruction: true,
    };

    // 2. 偏離中心線之矩形輪廓 (x: 10~20, y: 0~15)
    const p1 = { id: 'p1', type: 'POINT', position: { x: 10, y: 0 }, isConstruction: false };
    const p2 = { id: 'p2', type: 'POINT', position: { x: 20, y: 0 }, isConstruction: false };
    const p3 = { id: 'p3', type: 'POINT', position: { x: 20, y: 15 }, isConstruction: false };
    const p4 = { id: 'p4', type: 'POINT', position: { x: 10, y: 15 }, isConstruction: false };

    const l1 = { id: 'l1', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
    const l2 = { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 15 }, isConstruction: false };
    const l3 = { id: 'l3', type: 'LINE', start: { x: 20, y: 15 }, end: { x: 10, y: 15 }, isConstruction: false };
    const l4 = { id: 'l4', type: 'LINE', start: { x: 10, y: 15 }, end: { x: 10, y: 0 }, isConstruction: false };

    store.addEntities([cl, p1, p2, p3, p4, l1, l2, l3, l4] as any);
    await store.solveSketch();
    await store.confirmSketch();
  });
  await page.waitForTimeout(300);
}

test.describe('Phase 3 Audit 3: 旋轉填料與切除 (Revolve & Groove)', () => {

  test('T3.3-A RevolvePropertyManager 建構中心線自動推薦與 360° 旋轉填料', async ({ page }) => {
    await setupRevolveSketch(page);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /旋轉填料/ }).click();

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText('旋轉填料 (Revolve Boss)');

    // 驗證自動推薦草圖建構中心線為旋轉軸
    const axisSelect = leftDock.locator('select').nth(1);
    await expect(axisSelect).toBeVisible();
    const selectedAxisVal = await axisSelect.inputValue();
    expect(selectedAxisVal).toBe('centerline-1');

    // 檢查預覽狀態
    await page.waitForTimeout(500);
    const previewCheck = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const payload = useCadStore.getState().previewMeshPayload;
      return {
        hasPayload: payload !== null,
        vertexCount: payload?.facePositions ? payload.facePositions.length / 3 : 0,
      };
    });

    expect(previewCheck.hasPayload).toBe(true);
    expect(previewCheck.vertexCount).toBeGreaterThan(0);

    // 確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await page.waitForTimeout(600);

    const store = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const body = useCadStore.getState().document?.bodies[0];
      const rev = body?.features.find((f: any) => f.type === 'REVOLVE') as any;
      return {
        found: rev !== undefined,
        angle: rev?.angle,
        axisRef: rev?.axisRef,
      };
    });

    expect(store.found).toBe(true);
    expect(store.angle).toBe(360);
    expect(store.axisRef).toBe('centerline-1');
  });

  test('T3.3-B 旋轉角度快速按鈕 (180° / 90°) 與反向切換取證', async ({ page }) => {
    await setupRevolveSketch(page);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /旋轉填料/ }).click();

    const leftDock = page.locator('aside').first();

    // 點擊 180° 快速按鈕
    await leftDock.getByRole('button', { name: '180°' }).click();
    await expect(leftDock).toContainText('有效角度: 180.00°');

    // 點擊反轉按鈕
    const reverseBtn = leftDock.locator('button[title="反轉旋轉方向"]');
    await reverseBtn.click();
    await expect(leftDock).toContainText('方向: 反向');

    // 點擊 90°
    await leftDock.getByRole('button', { name: '90°' }).click();
    await expect(leftDock).toContainText('有效角度: 90.00°');

    // 放棄取消
    await leftDock.getByRole('button', { name: /放棄取消/ }).click();
  });

  test('T3.3-C GroovePropertyManager 旋轉切除面板與參數取證', async ({ page }) => {
    await setupRevolveSketch(page);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /旋轉切除/ }).click();

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText(/旋轉切除.*Groove|旋轉切除 \(Groove \/ Cut\)/);

    // 驗證旋轉切除面板控制項齊全
    await expect(leftDock.getByText('選取切槽草圖 (Cut Profile)')).toBeVisible();
    await expect(leftDock.getByText('旋轉軸心 (Axis of Revolution)')).toBeVisible();
    await expect(leftDock.getByText('切除角度 (Cut Angle)')).toBeVisible();

    await leftDock.getByRole('button', { name: /放棄取消/ }).click();
  });
});
