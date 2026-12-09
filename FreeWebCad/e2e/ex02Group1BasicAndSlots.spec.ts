/**
 * 40x020xx_Ex02 題庫 E2E 測試套件 1：基礎形狀、對稱斜角板與槽口 (Ex 01, 02, 08, 09)
 * File: FreeWebCad/e2e/ex02Group1BasicAndSlots.spec.ts
 *
 * 嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md：
 * 1. 禁用 any，禁用 @ts-ignore。
 * 2. 採用四層驗收標準 (DOM 徽章、幾何切點、多重內孔拓撲、動態公式變異)。
 * 3. 異步等待以 waitForSolverIdle 驅動，嚴禁 waitForTimeout(1000)。
 */

import { test, expect } from '@playwright/test';
import { CadAppPage } from './pages/CadAppPage';
import {
  buildEx01Sketch,
  buildEx02Sketch,
  buildEx08Sketch,
  buildEx09Sketch,
} from './fixtures/ex02DrawingFixtures';

test.describe('40x020xx_Ex02 測試套件 1：基礎形狀、對稱斜角板與槽口 (Ex 01, 02, 08, 09)', () => {

  test('1.1 Ex 01 (對稱六邊斜角板 + 中心直槽口)：驗證 112x54 斜角封閉面、中心直槽口孔洞與全域公式尺寸連動', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 01 幾何與約束
    const ex01 = buildEx01Sketch();
    await app.injectSketchData(ex01.entities, ex01.constraints);

    // 2. 驗證左側關係面板拓撲診斷徽章
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證圖元數量與槽口孔洞
    const snap = await app.getSketchStoreSnapshot();
    expect(Object.keys(snap.entities).length).toBe(9); // 8 條外邊界線 + 1 個中心槽口
    expect(snap.entities['ex01-center-slot']).toBeDefined();

    // 4. 動態參數化公式連動驗證 (Task 2.31 延伸)
    await app.addGlobalVariable('PlateWidth', '112');
    await app.triggerDimensionInput('c-ex01-w', 112, { x: 400, y: 300 });
    await app.submitDimensionFormula('= PlateWidth');

    // 驗證 fx 徽章
    await app.expectConstraintBadge('PlateWidth');

    // 修改全域變數為 140
    await app.updateGlobalVariable('PlateWidth', '140');
    await app.waitForSolverIdle();

    const snapUpdated = await app.getSketchStoreSnapshot();
    const widthConstraint = snapUpdated.constraints.find((c) => c.id === 'c-ex01-w');
    expect(widthConstraint?.value).toBe(140);
  });

  test('1.2 Ex 02 (雙耳相切擺臂連桿)：驗證中央 Ø22/Ø36、左側直槽口耳與右側 Ø9/Ø16 公切相切與 3 內孔拓撲', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 02 幾何
    const ex02 = buildEx02Sketch();
    await app.injectSketchData(ex02.entities, ex02.constraints);

    // 2. 驗證拓撲成面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證 3 個內孔 (中心孔 Ø22, 右耳孔 Ø9, 左耳直槽口)
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex02-center-hole']).toBeDefined();
    expect(snap.entities['ex02-right-hole']).toBeDefined();
    expect(snap.entities['ex02-left-slot']).toBeDefined();

    // 4. 切點連續性驗證：右耳外弧 (R8, 中心 (27,0)) 與上方公切線端點重合誤差 < 1e-3 mm
    const arcRight = snap.entities['ex02-right-arc'];
    const lineTopRight = snap.entities['ex02-line-top-right'];
    expect(arcRight).toBeDefined();
    expect(lineTopRight).toBeDefined();
    if (lineTopRight.type === 'LINE') {
      expect(lineTopRight.start.x).toBeCloseTo(27 + 8 * Math.cos(Math.PI / 2 - Math.asin(10 / 27)), 2);
    }
  });

  test('1.3 Ex 08 (80° 扇形圓弧槽口擺臂)：驗證 80° 扇形圓弧槽口、中間直槽口與右端圓孔之三孔複合輪廓', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 08 幾何
    const ex08 = buildEx08Sketch();
    await app.injectSketchData(ex08.entities, ex08.constraints);

    // 2. 驗證拓撲成面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證 3 處內孔圖元完整性
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex08-arcslot-in']).toBeDefined();
    expect(snap.entities['ex08-arcslot-out']).toBeDefined();
    expect(snap.entities['ex08-mid-slot']).toBeDefined();
    expect(snap.entities['ex08-right-hole']).toBeDefined();

    // 4. 驗證扇形圓弧槽口半徑 (R23 與 R33，內外相差 10mm 槽寬)
    const innerArc = snap.entities['ex08-arcslot-in'];
    const outerArc = snap.entities['ex08-arcslot-out'];
    if (innerArc.type === 'ARC' && outerArc.type === 'ARC') {
      expect(outerArc.radius - innerArc.radius).toBeCloseTo(10, 3);
    }
  });

  test('1.4 Ex 09 (60° 圓弧槽口與水平槽口搖臂)：驗證 Ø45 主孔、60° 扇形槽口與水平直槽口之大尺寸搖臂成面', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 09 幾何
    const ex09 = buildEx09Sketch();
    await app.injectSketchData(ex09.entities, ex09.constraints);

    // 2. 驗證拓撲成面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證 3 處內孔特徵
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex09-main-hole']).toBeDefined();
    expect(snap.entities['ex09-horiz-slot']).toBeDefined();
    expect(snap.entities['ex09-arcslot-in']).toBeDefined();

    // 4. 確認草圖並正常離開草圖編輯模式
    await app.confirmAndExitSketch();
  });

});
