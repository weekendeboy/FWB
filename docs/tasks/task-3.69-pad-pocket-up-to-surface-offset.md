# Task 3.69: 伸長填料 (`PAD`) 與伸長除料 (`POCKET`) 一步到位結束條件 — 「成形到一面 (`UP_TO_SURFACE`)」與「到曲面平移處 (`OFFSET_FROM_SURFACE`)」

**狀態**：已完成（通過全部測試與五項驗收閘門）
**依賴**：Task 3.68（硬體 GPU WebGL 與 TNP 曲線相容修復已全數通過）
**執行模型建議**：`Argon`（涉及 OCCT B-Rep 分割、曲面法向偏移 / 剛體平移、DAG 依賴拓撲重算與 SolidWorks 風格雙面板 UI 擴充）

---

## 一、目標與工程背景

目前 `PAD` 僅支援 `BLIND` / `MID_PLANE`，`POCKET` 僅支援 `BLIND` / `THROUGH_ALL` / `MID_PLANE`。若工程師想「長料或除料到某個曲面（或基準面）的等距／平移處」，必須手工串接 `SURFACE_OFFSET` → 不合併 `PAD` → `CUT_WITH_SURFACE` → `BOOLEAN`（如 `302-1` 側邊 `1.05mm` 凹雕）。

本任務將 SolidWorks 等級的單步結束條件直接內建至 `PAD` 與 `POCKET` 特徵核心與屬性面板：
1. **`UP_TO_SURFACE`（成形到一面 / 基準面 / 曲面）**：伸長／除料自動延伸至選取之實體面、自由曲面本體或基準面並精確貼合裁切。
2. **`OFFSET_FROM_SURFACE`（到離指定面指定的距離／曲面平移處）**：支援兩種工程平移語意一步到位：
   - **法向等距 (`NORMAL`)**（SolidWorks 預設 *Offset from Surface*）：沿目標面／曲面法向偏移指定距離 `offsetMm`（複用 `makeSurfaceOffset` 與單平面精準解析平移），支援勾選 `反轉偏移側 (reverseOffset)`。
   - **沿伸長方向平移 (`TRANSLATE`)**（SolidWorks *Translate surface* 語意）：對目標面／曲面沿當前伸長軸向剛體平移 `±offsetMm`（`BRepBuilderAPI_Transform_2`），零曲面自我相交風險，極適合自由曲面／放樣面的整面平移截止。
3. **同時支援雙方向 2 (`depth2`) 與拔模角 (`draftAngle`) 相容**：方向 1 使用曲面截止時，仍可正常套用拔模角與「合併結果 (`mergeSolids`)」；亦可搭配方向 2。

---

## 二、資料契約與模組修改範圍

### 1. 資料型別擴充 (`FreeWebCad/src/types/features.ts`)
新增共用型別並擴充 `PadFeature` 與 `PocketFeature`（100% 向後相容舊存檔，未填 `endCondition` 時依既有的 `isThroughAll` / `isSymmetric` 推斷）：

```ts
export type ExtrudeEndCondition =
  | 'BLIND'
  | 'MID_PLANE'
  | 'THROUGH_ALL'       // POCKET 專用
  | 'UP_TO_SURFACE'     // 成形到指定面 / 自由曲面 / 基準面
  | 'OFFSET_FROM_SURFACE'; // 到指定面 / 曲面之等距或平移處

export type SurfaceOffsetTerminationMode = 'NORMAL' | 'TRANSLATE';
```

於 `PadFeature` 與 `PocketFeature` 新增可選欄位：
- `endCondition?: ExtrudeEndCondition;`
- `targetSurfaceRef?: TopoSubShapeRef;`（選取 3D 實體表面或曲面特徵面時使用，納入 TNP 追蹤）
- `targetSurfaceFeatureId?: string;`（選取整張自由曲面本體 `SURFACE_*` 或基準面 `plane-front` / `plane-top` / `plane-right` / `DATUM_PLANE` ID 時使用）
- `surfaceOffset?: number;`（偏移 / 平移距離 mm，>= 0）
- `surfaceOffsetMode?: SurfaceOffsetTerminationMode;`（預設 `'NORMAL'`）
- `reverseSurfaceOffset?: boolean;`（反轉法向等距或平移方向）
- `autoExtendSurface?: boolean;`（預設 `true`，目標面較輪廓小時自動延伸以確保完整貫穿裁切）

### 2. 共用幾何運算抽離 (`FreeWebCad/src/workers/cad/operations/makePrism.ts` 與 `makeSurfaceOps.ts`)
實作統一輔助函式 `makePrismToSurface(...)`（同時服務 `dagFeatureExecutor.ts` 的 `PAD`/`POCKET` 與 `cad.worker.ts` 的即時預覽，零重複邏輯）：
1. **解析目標終止面**：
   - 若為 `targetSurfaceFeatureId`：先查 `shapeRegistry`（自由曲面本體），否則查 `evaluatedDatumPlanes` 建構足夠涵蓋草圖與目標實體的大包圍平面 (`buildPlaneEnvelopeFace`)。
   - 若為 `targetSurfaceRef`：優先以 `resolveSubShapeRef(oc, currentSolid, ref, scope)` 重定位（失敗時若 `ref.sourceFeatureId` 對應上游快取實體亦嘗試備援尋回，並回傳 `repairedFeature` 更新指紋）。
2. **建構偏移 / 平移後之終止曲面 (`terminatingSurface`)**：
   - `UP_TO_SURFACE` 或 `Math.abs(surfaceOffset) <= 1e-6`：直接複製使用目標面。
   - `OFFSET_FROM_SURFACE` + `'NORMAL'`：
     - 若為單一平面 (`GeomAbs_Plane`)：沿面法向（計入 `TopAbs_REVERSED` 與 `reverseSurfaceOffset`）直接剛體平移，避免 `MakeOffsetShape` 開銷。
     - 若為彎曲自由曲面／圓柱／B-Spline：複用 `makeSurfaceOffset` (`BRepOffsetAPI_MakeOffsetShape_1`) 偏移指定距離。
   - `OFFSET_FROM_SURFACE` + `'TRANSLATE'`：沿 `(isReversed ? -1 : 1) * plane.normal` 搭配 `reverseSurfaceOffset` 透過 `gp_Trsf` 剛體平移整張目標面/曲面。
3. **過量伸長＋B-Rep 精確分割與保留側判定（含極端 Edge Case A / B 防護）**：
   - **Edge Case B（`draftAngle > 0` 向外拔模擴張包圍盒聯動延伸）**：依 `profileShape`、`currentSolid` 與 `terminatingSurface` 聯合 `Bnd_Box` 計算過量深度 `overshootDepth = Math.max(diagSpan * 2.5 + 100, 500)`，先行呼叫既有 `makePrism`（保留 `draftAngle` 支援）長出 `rawPrism`。接著以 **已完成拔模擴張後之 `rawPrism` 實際包圍盒 (`getShapeBoundingBox(oc, rawPrism, scope)`)** 與 `terminatingSurface` 包圍盒比對計算 `autoExtendSurface` 延伸距並額外保留安全餘量（Margin），確保向外拔模截面抵達目標面時寬度仍完全包覆於延伸後刀具曲面內。
   - **Edge Case A（草圖與目標面局部貼合／部分穿過之多候選消歧）**：以 `BRepAlgoAPI_Splitter_1` 將 `rawPrism` 分割為 `solids` 後：
     1. 濾除退化／微碎片（`Volume < 1e-6`）；
     2. 優先篩選「距離草圖起點截面 `profileShape` 貼合（`BRepExtrema_DistShapeShape < 1e-3`）」且沿伸長正向（`(centroid - profileCentroid) · extrudeDir > 0`）之子實體；
     3. 若因草圖繪於曲面上或目標面局部切過輪廓而同時存在多個 `< 1e-3` 正向子體，依 **次要權重排序**：優先選取 **草圖輪廓質心沿 `extrudeDir` 投影最近／涵蓋質心點最近** 者，並輔以有效體積與主延伸向量對齊度選取主段，避免誤留局部微小碎片。
     4. 完成後以 `orientAllSolids` + `unifySameDomain` 淨化拓撲，所有暫存實例（含 `BRepExtrema_DistShapeShape`、`GProp_GProps_1`、`Bnd_Box`）全數納入 `OCCTScope`。
   - 若出現曲面與伸長方向完全平行或未相交導致無法分割時，明確拋出可讀錯誤訊息（含具體特徵與建議「請檢查伸長方向（反轉方向）或目標曲面是否覆蓋草圖輪廓」）。

### 3. DAG 快取、TNP 自動修復與預覽防阻塞 (`FreeWebCad/src/workers/cad/dagFingerprint.ts`、`dagFeatureExecutor.ts`、`cad.worker.ts`)
- **`dagFingerprint.ts`（Edge Case C：TNP 穩健引用）**：
  - 依賴圖建立階段為 `PAD` / `POCKET` 增加對 `targetSurfaceFeatureId`（含 `SURFACE_*` / `DATUM_PLANE`）、`targetSurfaceRef.sourceFeatureId` 的依賴邊，確保修改上游曲面或基準面後自動觸發下游重算。
  - 將 `endCondition`、`targetSurfaceRef`（穩定幾何拓撲指紋而非裸索引）、`targetSurfaceFeatureId`、`surfaceOffset`、`surfaceOffsetMode`、`reverseSurfaceOffset`、`autoExtendSurface` 全數寫入 feature hash。
- **`dagFeatureExecutor.ts`（Edge Case C：TNP 寫回修復）**：`case 'PAD'` 與 `case 'POCKET'` 遇曲面結束條件時呼叫 `makePrismToSurface`，分別寫入 `FUSE` / `CUT` 工具體並執行 `fuseShapes` / `cutShapes`；若 `resolveSubShapeRef` 重定位了 `targetSurfaceRef`，同步透過 `repairedFeature` 回寫最新指紋與索引，防止上游拓撲微調時下游亮紅燈斷鏈。
- **`cad.worker.ts`（Edge Case D：Latest-wins 預覽保護）**：`generateFeaturePreview` 中 `PAD` 與 `POCKET` 同步呼叫 `makePrismToSurface`；於 UI 端既有的 `150ms` Debounce（`previewTokenRef`）基礎上，再於 `cad.worker.ts` 實作預覽序號「最新請求覆蓋（Latest-wins）」機制，收到較新請求序號時立即略過過時的 `makeSurfaceOffset` 計算，避免拖拉滑桿阻塞 Worker。

### 4. UI 屬性面板擴充 (`PadPropertyManager.tsx` 與 `PocketPropertyManager.tsx`)
遵循 SolidWorks 左側 PropertyManager 一致規範（可共抽小型曲面終止選擇子元件 `ExtrudeSurfaceTerminationSection.tsx` 避免兩個面板程式碼重複）：
- **`PadPropertyManager.tsx`** 結束條件下拉新增：`成形到一面 (Up to Surface)`、`到曲面平移處 (Offset from Surface)`。
- **`PocketPropertyManager.tsx`** 結束條件下拉新增：`成形到一面 (Up to Surface)`、`到曲面平移處 (Offset from Surface)`。
- 當選中上述兩者之一時顯示：
  1. **目標曲面 / 面選取槽**：
     - 支援直接在 3D 視埠點選任意實體 FACE 或自由曲面（自動切換 `setSelectionMode('FACE')` 並即時顯示「已選幾何面 / 曲面名稱」，提供清除鈕）；
     - 亦提供下拉選單直接選取既有的自由曲面特徵 (`SURFACE_*`) 或基準面（前/上/右及自訂 `DATUM_PLANE`）。
  2. 當為 `OFFSET_FROM_SURFACE` 時額外顯示：
     - **距離 (`mm`)**：支援算式與全域設計變數（`parseMathExpression`）。
     - **平移方式**：`法向等距 (Normal)` ⇄ `沿伸長方向平移 (Translate)`。
     - **反轉偏移方向 (`Reverse Offset`)** 切換鈕與 **自動延伸曲面** 勾選框。
  3. 編輯既有 `PAD`/`POCKET` 特徵時完整回填上述全部欄位與選取狀態。

---

## 三、測試與驗收計畫

1. **OCCT WASM 核心單元與極端邊界測試**（新增 `FreeWebCad/src/workers/__tests__/extrudeUpToSurfaceOffset.occt.test.ts`）：
   - Case 1：`PAD` (`UP_TO_SURFACE`) 長料至傾斜 `DATUM_PLANE` 與圓柱面，驗證結果頂面貼合斜率／曲率且水密單一實體。
   - Case 2：`PAD` (`OFFSET_FROM_SURFACE`, `NORMAL` & `TRANSLATE`) 長料至自由 `BSPLINE` 曲面偏移 `±2.5 mm` 處（含拔模角 `5°` 與 `mergeSolids: false`），驗證體積與基準差值精確誤差 `< 0.1%`。
   - Case 3：`POCKET` (`OFFSET_FROM_SURFACE`, `NORMAL`, `1.05 mm`) 單一步驟重現類 `302-1` 曲面等距凹雕，驗證單特徵切出完全等厚偏移底面且與四步繞行管線體積誤差 `< 0.05%`。
   - Case 4：TNP 上游修改連動（Edge Case C：修改上游曲面偏移距離、曲面形狀與上游特徵拓撲索引變動後重算 DAG，驗證 `repairedFeature` 穩定追蹤）+ 錯誤邊界（目標曲面與草圖不相交時清楚拋錯）+ 500 次循環 `OCCTScope` WASM Heap 零洩漏壓測。
   - Case 5（Edge Case A / B）：草圖畫於曲面上或目標面局部切過輪廓時驗證過濾微碎片 (`Volume >= 1e-6`) 與質心投影主段選擇；遠距目標面搭配正拔模角 (`draftAngle = 12°`) 驗證以擴張後 `rawPrism` 包圍盒延伸終止面並完整截斷無失敗。
2. **UI 測試**（Vitest RTL）：
   - 驗證 `PadPropertyManager` 與 `PocketPropertyManager` 切換 `UP_TO_SURFACE` / `OFFSET_FROM_SURFACE` 時之 `selectionMode` 切換、3D 面選取同步、算式/變數距離解析、編輯回填與確認送出之 Feature 資料契約。
3. **Playwright E2E 全 UI 測試**：
   - 新增或擴充 E2E 案例（全 UI 建立草圖 + 自由曲線 / 斜基準面 + `PAD` / `POCKET` `到曲面平移處` 確認與預覽），確認零 `console.error` / `featureErrors` 並通過 STEP 匯出重讀閉環。
4. **自我檢查閘門（五項全過）**：
   - `npx tsc --noEmit` 0 錯誤
   - `npm run test` 全過
   - `npm run test:occt` 全過
   - Playwright E2E 相關套件 + `308-1/2/3` & `302-1` 全過
   - `npm run build` 0 錯誤
