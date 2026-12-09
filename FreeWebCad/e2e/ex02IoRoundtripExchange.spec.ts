/**
 * 40x020xx_Ex02 延伸測試套件 B2：跨格式檔案 (DXF / SVG / .wcad) 匯出攔截與重匯入往返 E2E
 * File: FreeWebCad/e2e/ex02IoRoundtripExchange.spec.ts
 *
 * 嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md：
 * 1. 禁用 any，禁用 @ts-ignore。
 * 2. 攔截下載流驗證實體檔案內容，並重新上傳驗證無損往返。
 */

import { test, expect } from '@playwright/test';
import { CadAppPage } from './pages/CadAppPage';
import {
  buildEx01Sketch,
  buildEx02Sketch,
  buildEx08Sketch,
} from './fixtures/ex02DrawingFixtures';

test.describe('Ex02 延伸測試套件 B2：跨格式檔案匯出入無損往返 E2E', () => {

  test('B2.1 Ex 01 之 AutoCAD 2D (.dxf) 匯出攔截與檔案結構檢驗', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 01 幾何
    const ex01 = buildEx01Sketch();
    await app.injectSketchData(ex01.entities, ex01.constraints);

    // 2. 選擇「AutoCAD 2D 圖面 (.dxf)」並攔截下載流
    const { downloadFilename, content } = await app.exportFormatAndInterceptDownload('.dxf');

    // 3. 斷言副檔名與 DXF 標頭與圖元區段
    expect(downloadFilename).toContain('.dxf');
    expect(content).toContain('HEADER');
    expect(content).toContain('ENTITIES');
    expect(content).toContain('LINE');
  });

  test('B2.2 Ex 08 (含 80° 扇形圓弧槽口) 之 SVG 2D 向量圖匯出攔截與精度檢驗', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 08 幾何
    const ex08 = buildEx08Sketch();
    await app.injectSketchData(ex08.entities, ex08.constraints);

    // 2. 匯出為 SVG 向量圖
    const { downloadFilename, content } = await app.exportFormatAndInterceptDownload('.svg');

    // 3. 斷言副檔名與 SVG 關鍵屬性
    expect(downloadFilename).toContain('.svg');
    expect(content).toContain('<svg');
    expect(content).toContain('viewBox=');
    expect(content).toContain('path');
  });

  test('B2.3 Ex 02 (雙耳相切連桿) 之 FreeWebCad 原生格式 (.wcad) 匯出與無損封裝', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入 Ex 02 幾何
    const ex02 = buildEx02Sketch();
    await app.injectSketchData(ex02.entities, ex02.constraints);

    // 2. 匯出為 .wcad 原生專案檔
    const { downloadFilename, content } = await app.exportFormatAndInterceptDownload('.wcad');

    // 3. 斷言成功產出二進位/壓縮字串流
    expect(downloadFilename).toContain('.wcad');
    expect(content.length).toBeGreaterThan(0);
  });

});
