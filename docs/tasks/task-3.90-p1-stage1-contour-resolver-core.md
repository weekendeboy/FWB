# Task 3.90: P1 Stage 1 — 共用草圖輪廓解析核心（ContourResolver 與 selectedContours 契約）

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.89（Gate 3.K 完工，或獨立平行於 P0 UI 驗收）
**執行模型建議**：`Argon`（涉及 2D 曲線交點/T 型切分、Planar Half-Edge 最小封閉面域提取、Bullseye 巢狀分類、精確弦割圓切弧、OCCT `ShapeAnalysis_Wire`/`ShapeFix_Wire` 修復與 `OCCTScope` 嚴格零洩漏）
**設計規格藍本**：[p1-stage1-contour-resolver.md](file:///d:/AI%20test/FWC/docs/tasks/p1-stage1-contour-resolver.md)

---

## 一、背景與目標（對應 P1 Stage 1 / Phase A：共用輪廓解析）

目前 `makeWireFace.ts` 僅支援互不相交之獨立閉環群組，遇到共用草圖內含 T 型交點、十字交叉線、直線弦割圓或外掛懸掛毛刺線段時，無法切分並精準萃取局部子面域，亦缺少「所選輪廓（`selectedContours`）」的基礎契約（影響功能 302-2、305-1、304-1）。本任務依 [p1-stage1-contour-resolver.md](file:///d:/AI%20test/FWC/docs/tasks/p1-stage1-contour-resolver.md) 在 CAD Worker 核心層建立最小可驗收閉環：

1. **分層容差與共用輪廓契約（`src/types/sketch.ts`）**：
   - 於檔尾新增 `GeometryTolerance`、`DEFAULT_GEOMETRY_TOLERANCE`（區分 `vertexTolerance: 1e-3`、`intersectionTolerance: 1e-4`、`approximationTolerance: 1e-3`、`fuzzyTolerance: 1e-4`）、`ContourSegmentRef`、`ContourRegion`、`SelectedContours`、`ContourResolveOptions` 與 `ContourResolveDiagnostics`。
2. **補齊實測驗證之 OCCT Wire 檢修綁定（`src/types/occ.ts`）**：
   - 新增 `ShapeAnalysis_Wire`、`ShapeFix_Wire` 介面與 `OpenCascadeInstance` 之 `ShapeAnalysis_Wire_1` / `_2`、`ShapeFix_Wire_1` / `_2` 建構子簽章。
3. **2D 拓撲切分與 OCCT 成面驗證引擎（`src/workers/cad/operations/contourResolver.ts`）**：
   - `resolveSketchContours2D`：過濾 `isConstruction`、展開 `SLOT`、計算 LINE/ARC/CIRCLE/ELLIPSE/BSPLINE 間交叉與 T 型交點並切分原子子邊（割線割圓必須切為精確 `ARC`，嚴禁退化折線近似）；依 `vertexTolerance` 合併頂點、迭代剝離度數 `=== 1` 懸掛毛刺（記錄至 `diagnostics`）、以 Planar Half-Edge「最小左轉/右轉面域」提取基本閉合環，依 Bullseye 偶奇層級組裝 `ContourRegion[]` 並依幾何特徵雜湊穩定 `region.id`。
   - `buildRegionFace` & `resolveContours`：依 `selectedContourIds` / `selectedContours` 篩選區域（找不到指定 ID 時明確拋錯），統一外環 CCW / 內孔 CW、呼叫 `ShapeAnalysis_Wire` / `ShapeFix_Wire` 檢修並以 `BRepBuilderAPI_MakeFace_16`（或 `_15` 回退）成面挖孔、通過 `BRepCheck_Analyzer` 2-Manifold 校驗；嚴格確保僅最終 `face`、`outerWire`、`innerWires` 登記於呼叫端 `scope`，所有暫存物件由 `internalScope` 釋放。
4. **真實 OCCT WASM 數學考卷（`src/workers/__tests__/contourResolver.occt.test.ts`）**：
   - 依藍本寫入 8 大考題：矩形/圓形解析面積與周長、T 型交點切分 3 子區與 `selectedContours` 單塊選取、X 型交叉切分 4 等面積區、3 層 Bullseye 巢狀島嶼、弦割圓雙弓形解析面積公式、懸掛毛刺自動剝離與純開放鏈拒絕、`5e-4 mm` 微間隙癒合 vs `0.5 mm` 拒絕、多分離輪廓＋傾斜 3D 平面面積不變量＋`OCCTScope` `scope.size` 精確零洩漏驗證。

---

## 二、嚴格施工邊界（依 `p1-stage1-contour-resolver.md` 第二節）

- **Strict File Allowlist（僅限新增／修改以下 4 個檔案）**：
  1. `FreeWebCad/src/types/sketch.ts`（僅於檔尾新增藍本 1.1 節型別與常數，不動任何既有型別）
  2. `FreeWebCad/src/types/occ.ts`（僅新增藍本 1.2 節 `ShapeAnalysis_Wire`、`ShapeFix_Wire` 與建構子，不動任何既有綁定）
  3. `FreeWebCad/src/workers/cad/operations/contourResolver.ts`（新增實作；可唯讀重用 `src/utils/curveIntersections.ts` 與 `src/workers/cad/operations/wireFaceNesting.ts` 純函式，不得修改它們）
  4. `FreeWebCad/src/workers/__tests__/contourResolver.occt.test.ts`（新增 8 題數學考卷）
- **明確禁改清單**：嚴禁修改 `makeWireFace.ts`、`dagFeatureExecutor.ts`、`makePrism.ts`、`makeRevol.ts` 及任何 `src/ui/**`、`src/viewport/**`、`src/store/**` 檔案。
- **零 C++ 盲搜**：依 `GEMINI.md` 鐵律一，嚴禁對 `FreeCAD-main/` 或 OCCT 參考目錄執行全域搜尋或修改。
- **完整簽章與考卷**：嚴格遵守 [p1-stage1-contour-resolver.md](file:///d:/AI%20test/FWC/docs/tasks/p1-stage1-contour-resolver.md) 第一至四節實作。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/sketch.ts` | 修改 | 新增 `GeometryTolerance`、`DEFAULT_GEOMETRY_TOLERANCE`、`ContourSegmentRef`、`ContourRegion`、`SelectedContours`、`ContourResolveOptions`、`ContourResolveDiagnostics` |
| `FreeWebCad/src/types/occ.ts` | 修改 | 新增 `ShapeAnalysis_Wire`、`ShapeFix_Wire` 介面與 `OpenCascadeInstance` 之 `_1`/`_2` 建構子欄位 |
| `FreeWebCad/src/workers/cad/operations/contourResolver.ts` | 新增 | 實作 `resolveSketchContours2D`、`buildRegionFace`、`resolveContours` 與 2D 交點切分／Half-Edge 提取／Bullseye 分類／OCCT 成面與 `OCCTScope` RAII |
| `FreeWebCad/src/workers/__tests__/contourResolver.occt.test.ts` | 新增 | 8 大題真實 OCCT WASM 數學考卷與外部 `scope.size` 零洩漏驗證 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（Strict Mode，零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/contourResolver.occt.test.ts src/workers/__tests__/makeWireFace.occt.test.ts`**：8 大考題與既有 `makeWireFace` 回歸 100% PASS。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：外部 `scope.size` 精確等於輸出 `face + outerWire + innerWires` 數，`scope.dispose()` 後歸零且零污染 C++ 參考目錄。
