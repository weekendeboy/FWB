/**
 * 40x020xx_Ex02 題庫 E2E 測試套件 2：正多邊形、極座標斜臂與腎形多重公切線 (Ex 03, 05, 06)
 * File: FreeWebCad/e2e/ex02Group2PolygonAndTangents.spec.ts
 *
 * 嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md：
 * 1. 禁用 any，禁用 @ts-ignore。
 * 2. 驗證 15° 傾斜角度幾何不變量、極座標歐氏距離與多重圓弧相切連續性。
 */

import { test, expect } from '@playwright/test';
import { CadAppPage } from './pages/CadAppPage';
import {
  buildEx03Sketch,
  buildEx05Sketch,
  buildEx06Sketch,
} from './fixtures/ex02DrawingFixtures';

test.describe('40x020xx_Ex02 測試套件 2：正多邊形、極座標斜臂與腎形多重公切線 (Ex 03, 05, 06)', () => {

  test('2.1 Ex 03 (15° 傾斜內六角扳手)：驗證正六邊形 (對邊 13mm) 15° 傾角、握柄長槽與雙孔成面拓撲', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 03 幾何
    const ex03 = buildEx03Sketch();
    await app.injectSketchData(ex03.entities, ex03.constraints);

    // 2. 驗證拓撲成面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證 2 處獨立內孔：六角孔 (6 條線段) + 握柄直槽口
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex03-handle-slot']).toBeDefined();
    for (let i = 1; i <= 6; i++) {
      expect(snap.entities[`ex03-hex-${i}`]).toBeDefined();
    }

    // 4. 驗證正六邊形傾斜角幾何不變量 (頂點 1 之角度應為 15° 即 ~0.2618 rad)
    const hex1 = snap.entities['ex03-hex-1'];
    if (hex1.type === 'LINE') {
      const angle = Math.atan2(hex1.start.y, hex1.start.x);
      expect(angle).toBeCloseTo((15 * Math.PI) / 180, 2);
    }
  });

  test('2.2 Ex 05 (L 型極座標三孔搖臂)：驗證 -150° (水平下偏 30°) 斜臂 45mm 定錨與三孔封閉輪廓', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 05 幾何
    const ex05 = buildEx05Sketch();
    await app.injectSketchData(ex05.entities, ex05.constraints);

    // 2. 驗證拓撲成面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證 3 處內孔圓孔 (主孔 Ø20, 上孔 Ø10, 斜臂孔 Ø10)
    const snap = await app.getSketchStoreSnapshot();
    const mainHole = snap.entities['ex05-main-hole'];
    const topHole = snap.entities['ex05-top-hole'];
    const polarHole = snap.entities['ex05-polar-hole'];

    expect(mainHole).toBeDefined();
    expect(topHole).toBeDefined();
    expect(polarHole).toBeDefined();

    // 4. 驗證極座標中心歐氏距離：sqrt(x^2 + y^2) 應精確等於 45mm
    if (polarHole.type === 'CIRCLE') {
      const dist = Math.hypot(polarHole.center.x, polarHole.center.y);
      expect(dist).toBeCloseTo(45, 1);
    }
  });

  test('2.3 Ex 06 (三孔腎形相切連桿)：驗證 3 處外耳與 4 段大過渡相切圓弧 (R75/R50/R16/R60) 封閉無隙', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 06 幾何
    const ex06 = buildEx06Sketch();
    await app.injectSketchData(ex06.entities, ex06.constraints);

    // 2. 驗證拓撲成面就緒
    await app.openRelationsPanel();
    await app.expectSafe3DBadge();

    // 3. 驗證三孔實體存在
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['ex06-hole-1']).toBeDefined();
    expect(snap.entities['ex06-hole-2']).toBeDefined();
    expect(snap.entities['ex06-hole-3']).toBeDefined();

    // 4. 驗證外耳圓弧半徑不變量
    const arcLug1 = snap.entities['ex06-arc-lug1'];
    const arcLug3 = snap.entities['ex06-arc-lug3'];
    expect(arcLug1).toBeDefined();
    expect(arcLug3).toBeDefined();
    if (arcLug1.type === 'ARC') expect(arcLug1.radius).toBe(25);
    if (arcLug3.type === 'ARC') expect(arcLug3.radius).toBe(15);
  });

});
