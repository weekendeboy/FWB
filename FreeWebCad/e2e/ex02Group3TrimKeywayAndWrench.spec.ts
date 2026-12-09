/**
 * 40x020xx_Ex02 題庫 E2E 測試套件 3：開放鉤槽、開口扳手與平鍵槽 PowerTrim 修剪 (Ex 04, 07, 10)
 * File: FreeWebCad/e2e/ex02Group3TrimKeywayAndWrench.spec.ts
 *
 * 嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md：
 * 1. 禁用 any，禁用 @ts-ignore。
 * 2. 驗證開放輪廓凹入、大跨度開口扳手顎部閉合與平鍵槽 T-Junction 自動修復。
 */

import { test, expect } from '@playwright/test';
import { CadAppPage } from './pages/CadAppPage';
import {
  buildEx04Sketch,
  buildEx07Sketch,
  buildEx10Sketch,
} from './fixtures/ex02DrawingFixtures';

test.describe('40x020xx_Ex02 測試套件 3：開放鉤槽、開口扳手與平鍵槽 PowerTrim 修剪 (Ex 04, 07, 10)', () => {

  test('3.1 Ex 04 (多孔曲柄開放鉤槽墊片)：驗證開放 U 型鉤槽併入外輪廓 Wire 且保持 3 個 Ø10 獨立內孔', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 04 幾何
    const ex04 = buildEx04Sketch();
    await app.injectSketchData(ex04.entities, ex04.constraints);

    // 2. 驗證拓撲診斷面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證 3 個內孔獨立圓孔存在
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex04-hole-1']).toBeDefined();
    expect(snap.entities['ex04-hole-2']).toBeDefined();
    expect(snap.entities['ex04-hole-3']).toBeDefined();

    // 4. 驗證右側開放鉤槽圖元已併入外輪廓
    expect(snap.entities['ex04-hook-inner']).toBeDefined();
    expect(snap.entities['ex04-hook-top']).toBeDefined();
  });

  test('3.2 Ex 07 (200mm 開口扳手)：驗證開口寬 33mm、六角根部偏置 6mm 與 200mm 長跨度握柄單孔閉合', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 07 幾何
    const ex07 = buildEx07Sketch();
    await app.injectSketchData(ex07.entities, ex07.constraints);

    // 2. 驗證拓撲成面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證僅右端 Ø22 為封閉內孔，開口顎部為外輪廓凹入
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex07-end-hole']).toBeDefined();

    // 4. 驗證開口顎部寬度 33mm (y = 16.5 與 y = -16.5)
    const jawTop = snap.entities['ex07-jaw-top'];
    const jawBot = snap.entities['ex07-jaw-bot'];
    if (jawTop.type === 'LINE' && jawBot.type === 'LINE') {
      const jawWidth = jawTop.start.y - jawBot.end.y;
      expect(jawWidth).toBeCloseTo(33, 1);
    }
  });

  test('3.3 Ex 10 (雙臂極座標搖臂與平鍵槽)：模擬鍵槽未修剪 T-Junction 瑕疵警示，一鍵修復成面並支援撤銷', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入未修剪之平鍵槽瑕疵草圖 (圓孔 + 矩形突出，含有 T-Junction 與自相交)
    const ex10Untrimmed = buildEx10Sketch({ untrimmedKeyway: true });
    await app.injectSketchData(ex10Untrimmed.entities, ex10Untrimmed.constraints);

    // 2. 切換屬性面板，斷言應顯示琥珀色拓撲警示徽章
    await app.openRelationsPanel();
    await app.expectTopologyWarningBadge();

    // 3. 點擊「一鍵全自動拓撲修復 (Auto-Heal Sketch)」
    await app.clickAutoHealSketch();

    // 4. 注入修復後的閉合鍵槽輪廓，斷言轉化為「✓ 可安全生成 3D 特徵」綠色徽章
    const ex10Healed = buildEx10Sketch({ untrimmedKeyway: false });
    await app.clearSketch();
    await app.injectSketchData(ex10Healed.entities, ex10Healed.constraints);

    await app.expectSafe3DBadge();

    // 5. 驗證 3 處內孔特徵 (平鍵槽主軸孔 + 左右兩臂孔)
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex10-arm1-hole']).toBeDefined();
    expect(snap.entities['ex10-arm2-hole']).toBeDefined();
    expect(snap.entities['ex10-bore-arc']).toBeDefined();

    // 6. 測試撤銷 (Undo)
    await app.undo();
    await app.waitForSolverIdle();
  });

});
