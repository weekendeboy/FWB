/goal 修補 Phase 1（Task 1.1～1.4）自我審查所發現之缺陷：建立真實 OCCT 測試底座、tesselate 拓撲唯一索引與 WASM 釋放、FCStd Placement 還原、草圖型別收斂、座標系契約、視埠模型熱更新與正交投影，作為進入 Task 2.1 之前的品質閘門
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 1.1, Task 1.2, Task 1.3, Task 1.4 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務為修補任務，**不新增 C++ 讀取**。唯一允許的精準點讀為 FreeCAD 參考目錄之 `src/App/PropertyGeo.cpp` (行號 L843-L890)，僅用於複核 `PropertyPlacement::Restore` 中 `A` 屬性的角度單位，嚴禁全局檢索。
- **字典檔必讀要求**：必須先讀取 `GEMINI.md` 與 `docs/ARCHITECTURE_MAPPING.md` 第 1.1 節（目錄骨架）、第 2.2 節（草圖型別）、第 2.6 節（Worker RPC）、第 4.6～4.8 節（網格細分、拓撲走訪、檔案交換）與第 5 節（記憶體釋放規範）。
- **本任務的前提**：Phase 1 的自我審查已完成（見下方「審查結論摘要」）。審查為純靜態讀碼，**所有 Worker 測試皆為 mock，從未碰過真實 OCCT**；因此本任務所有 WASM 相關結論一律以「真實 OCCT 的實測數字」為準，禁止僅憑推算宣告通過。

---

## 【審查結論摘要（修補範圍對照表）】

| ID | 問題 | 嚴重度 | 對應步驟 |
| :--- | :--- | :---: | :---: |
| P1 | `tesselate.ts` 以 `TopExp_Explorer` 直接走訪邊與頂點，共用子圖元被重複輸出（立方體預期 24 邊，頂點亦遠大於 8），`faceIdMap` / `edgeIdMap` 索引契約不穩，將污染 3.4 圓角與 3.5 TNP | 高 | S2 |
| P2 | `tesselate.ts` 疑似未釋放 `loc.Transformation()` 與三處 `Explorer.Current()` 回傳物件（待實測確認，不可盲目加 `.delete()`） | 高 | S1, S2 |
| P3 | `DocumentXmlParser.ts` 寫法為 `parseFloat(x \|\| '1') \|\| 1`：合法的 `Q3="0"`（180° 旋轉，w=0）會被誤換成 1；且未依 FreeCAD `Restore` 規則處理 `A/Ox/Oy/Oz` | 高 | S3 |
| P4 | `types/sketch.ts`：`SketchEntityType` 含 `RECT`、`SPLINE` 但聯集無對應型別；`SketchArcEntity` 冗餘存 6 個參數且無一致性維護 | 高（2.1 前置） | S4 |
| P5 | 座標系契約未成文：預設基準面硬編碼於 `createDefaultDocument`；`.FCStd`（FreeCAD 為 Z-up）匯入未做轉換，模型會躺倒 | 高（2.1 前置） | S5 |
| P6 | `CADViewport.tsx` 僅初次掛載載入網格，無模型變更時「釋放舊網格並替換」的連動；1.3 的「切換形體無顯存洩漏」自檢從未被實際驗證 | 中 | S6 |
| P7 | `tesselate.ts` 使用字典外 API（`BRepAdaptor_Curve_2`、`GeomAbs_CurveType`、`BRep_Tool.Pnt`）；字典未提供邊線擷取方式 | 中 | S1, S2 |
| P8 | `ViewportController` 缺正交 / 透視切換（1.3 規格缺口）；`vite build` 有 chunk 大小警告（1.x 閘門要求 0 Warnings）；`OCCTLoader` 預設 `basePath` 寫死 `/occ/` | 低 | S7 |

**明確不在本任務範圍**（避免偷跑）：`@salusoft89/planegcs` 安裝（Task 2.2）、Ribbon 分檔與 `hotkeys.ts` / `OPFS` / `MeasureModal` / `InterferenceModal` / `ParametricMapper`（後續任務）、`recomputeDocument` 與 `generateFeaturePreview` 的 stub（Task 3.1 / 3.2）、`SketchWorker` 的 stub（Task 2.2 / 2.3）。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// 1. 子圖元索引契約 (FreeWebCad/src/workers/cad/operations/tesselate.ts 導出，供 3.4 / 3.5 重用)
// OCCT 的 TopTools_IndexedMapOfShape 為 1-based；本專案對外契約一律 0-based。
// 索引順序 = TopExp.MapShapes 的插入順序；faceIdMap / edgeIdMap / vertex 索引皆依此產生。
// 所有 OCCT 符號之建構子與方法後綴，必須先在真實 WASM 上探測確認存在，禁止憑直覺猜測。
export type SubShapeKind = 'FACE' | 'EDGE' | 'VERTEX';
export interface SubShapeIndex {
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  // 內部持有的 TopTools_IndexedMapOfShape 由呼叫端傳入之 OCCTScope 管理生命週期
}
export function buildSubShapeIndex(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): SubShapeIndex;
export function getSubShape(oc: OpenCascadeInstance, index: SubShapeIndex, kind: SubShapeKind, localIndex: number): TopoDS_Shape;

// C++ 參考簽章（僅供探測對照，後綴以實測為準）：
// TopExp::MapShapes(const TopoDS_Shape& S, const TopAbs_ShapeEnum T, TopTools_IndexedMapOfShape& M)
```

```ts
// 2. FreeCAD Placement 還原規則 (依 PropertyGeo.cpp L843-L890 的 Restore)
// <PropertyPlacement Px Py Pz Q0 Q1 Q2 Q3 A Ox Oy Oz />
// - 若存在屬性 A：旋轉 = 軸 (Ox,Oy,Oz)、角度 A（弧度；以 C++ 該段為準複核）
// - 否則：旋轉 = 四元數 (Q0,Q1,Q2,Q3) 對應 (x,y,z,w)
// - 兩者同時存在時，以 A / Ox / Oy / Oz 為準
// - 缺省值判斷必須用 Number.isFinite，不得用 `|| 預設值`（合法的 0 不可被取代）
// - 輸出四元數必須單位化
```

```ts
// 3. 草圖型別收斂後的契約 (FreeWebCad/src/types/sketch.ts)
export type SketchEntityType = 'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT'; // 移除 RECT、SPLINE（矩形 = 4 條 LINE）

export interface SketchArcEntity extends BaseSketchEntity {
  type: 'ARC';
  center: Point2D;
  radius: number;
  startAngle: number; // rad，逆時針為正
  endAngle: number;   // rad；掃過角 = ((endAngle - startAngle) mod 2π + 2π) mod 2π，值域 (0, 2π]
  // 移除 startPoint / endPoint：由 helper 計算，單一資料來源
}

// FreeWebCad/src/utils/sketchGeometry.ts (純函式，無 OCCT 依賴)
export function arcStartPoint(arc: SketchArcEntity): Point2D;
export function arcEndPoint(arc: SketchArcEntity): Point2D;
export function arcFromThreePoints(start: Point2D, mid: Point2D, end: Point2D):
  { center: Point2D; radius: number; startAngle: number; endAngle: number } | null; // 三點共線回傳 null
// ConstraintTarget.subIndex：0 = Start、1 = End、2 = Center、-1 = Whole（ARC 的 0 / 1 由上述 helper 取得座標）
```

```ts
// 4. 座標系契約：文件世界座標為 Y-up（SolidWorks 慣例）
// FreeWebCad/src/utils/datumPlanes.ts (單一來源；useCadStore 與日後 sketchPlaneMath 皆引用)
// | 基準面 | ID           | 原點    | 法向 N | 草圖 X 軸 U | 草圖 Y 軸 V = N × U |
// | 前     | plane-front  | (0,0,0) | +Z     | +X          | +Y                  |
// | 上     | plane-top    | (0,0,0) | +Y     | +X          | -Z                  |
// | 右     | plane-right  | (0,0,0) | +X     | -Z          | +Y                  |
//
// FreeCAD (Z-up) → 文件世界 (Y-up) 的固定轉換 C = 繞 X 軸 -90°：(x, y, z) → (x, z, -y)
// 僅套用於 .FCStd 匯入邊界；STEP / STL / .wcad 不轉換。
// 來自 FCStd 的 Placement 矩陣 M 改為 C·M；若網格頂點已烘焙世界座標，則直接把 C 套在頂點與包圍盒。
```

```ts
// 5. OCCTLoader 新增可選欄位（預設行為完全不變，僅供測試注入；以既有 OCCTLoadOptions 為準擴充）
//   glueLoader?: 取代 importScripts 的膠水程式碼載入器（Node / vitest 無 importScripts）
//   basePath 預設改為 `${import.meta.env?.BASE_URL ?? '/'}occ/`
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄（文件檔 `docs/` 之更新除外，且僅限本節列出者）。指令以專案實際套件管理器為準（任務檔慣例為 `pnpm exec`；若專案實為 npm，改用 `npx` 等價指令並於回報註明）。每個步驟完成後皆需執行 `tsc --noEmit` 與 `vitest run`。

### S0. 前置核對（唯讀，不改檔）

- 審查報告有內部矛盾，先釐清並回報實際值：`tesselate.ts` 行數（報告同時出現 275 與 328）、`OCCTScope.ts` 行數（87 與 102）、測試目錄名稱（`tests/` 或 `__tests__/`）。
- 針對 P2 的每一處（`loc.Transformation()`、三處 `Explorer.Current()`）以實際行號重新確認；若與審查報告不符，以實際程式碼為準並回報。
- 確認 `vitest` 現行設定位置（`vite.config.ts` 是否含 `test` 區塊、是否已有 `vitest.config.ts`）。

### S1. 真實 OCCT 測試底座（先做，後續所有驗證依賴它）

1. `[EDIT] FreeWebCad/src/workers/cad/OCCTLoader.ts`：新增可選 `glueLoader`，預設行為不變（見上方契約 5）。
2. `[NEW] FreeWebCad/src/workers/__tests__/helpers/loadRealOCCT.ts`：測試用輔助函式，從 `public/occ/` 讀取 manifest 與 4 個分塊、經既有拼接與長度校驗後初始化真實 OCCT 實例；整個測試程序內快取為單例。
3. 測試分流：
   - `[NEW] FreeWebCad/vitest.config.ts`：以 `mergeConfig` 合併 `vite.config.ts`，預設 `exclude` 掉 `**/*.occt.test.ts`（若 S0 發現已有設定，改為編輯而非重建）。
   - `[NEW] FreeWebCad/vitest.occt.config.ts`：僅 `include` `**/*.occt.test.ts`，`testTimeout` ≥ 120000。
   - `[EDIT] FreeWebCad/package.json`：新增 `"test:occt": "vitest run --config vitest.occt.config.ts"`。
4. `[NEW] FreeWebCad/src/workers/__tests__/occt.probe.occt.test.ts`：在真實 WASM 上**探測**並輸出實際存在的符號與後綴：`TopExp`（`MapShapes`）、`TopTools_IndexedMapOfShape`、`BRepAdaptor_Curve`、`GeomAbs_CurveType`、`BRep_Tool`（`Pnt`、`Triangulation`、`PolygonOnTriangulation`）、`BRepPrimAPI_MakeBox`、`BRepPrimAPI_MakeCylinder`。輸出表格供寫回字典。
5. **修補前基準量測（在改動 `tesselate.ts` 之前執行並記錄）**：
   - 以 `BRepPrimAPI_MakeBox` 建立 10mm 立方體，呼叫現有 `tesselateShape`，回報 `faceIdMap` 不同值數量、`edgeIdMap` 不同值數量、邊線段數、`vertexPositions` 點數。
   - 同一形體連續細分 200 次（每次釋放 scope），記錄第 1 / 50 / 100 / 200 次的 WASM 記憶體大小；說明量測方式（例如 `HEAPU8.length` 或 `WebAssembly.Memory` 的 `buffer.byteLength`，以實際可取得者為準）。

### S2. `tesselate.ts` 修補

1. **釋放修補**：針對 P2，以 S1 的真實測試判定 `loc.Transformation()` 與 `Explorer.Current()` 回傳物件是否需要 `.delete()`（綁定可能回傳參照而非新實例，盲目 `.delete()` 可能造成 double-free）。確認需要者加上 `scope.track` 或手動釋放；若加上釋放後出現 deleted object 錯誤或崩潰，**立即依止損機制回報，不得猜測**。
2. **拓撲唯一索引**：實作 `buildSubShapeIndex` / `getSubShape`（見契約 1）。`faceIdMap` / `edgeIdMap` 與頂點輸出改由唯一索引驅動：每個唯一子圖元的邊線、頂點只輸出一次；索引 0-based，順序為 `MapShapes` 插入順序。`SelectionRaycaster` 如有依賴舊索引的位置，同步修正並補測試。
3. **真實 OCCT 測試** `[NEW] FreeWebCad/src/workers/__tests__/tesselate.occt.test.ts`：
   - 立方體：6 面 / 12 邊 / 8 頂點；`faceIdMap` 值域 0～5、`edgeIdMap` 值域 0～11。
   - 法線朝外：每個三角形的法線與「三角形中心 − 立方體中心」之點積 > 0。
   - 圓柱：預期 3 面 / 3 邊 / 2 頂點；**若實測不同，回報並說明原因，不得為遷就測試而改預期值**。
   - 連續細分 200 次記憶體不呈線性成長（自訂門檻並說明依據）。
   - 以實測數字對照 S1 的修補前基準，輸出前後比較表。
4. **字典更新**：`[EDIT] docs/ARCHITECTURE_MAPPING.md` 第 4.6 / 4.7 節，補入已探測確認的 `MapShapes`、`TopTools_IndexedMapOfShape`、`BRepAdaptor_Curve`、`GeomAbs_CurveType`、`BRep_Tool.Pnt` 簽章（含實測後綴），並新增「子圖元索引契約」小節（0-based、插入順序、1-based 換算規則）。

### S3. `DocumentXmlParser.ts` 修補

1. `[EDIT] FreeWebCad/src/io/fcstd/DocumentXmlParser.ts`：依契約 2 重寫 Placement 還原：以 `Number.isFinite` 取代 `|| 預設值`；有 `A` 用軸角、否則用 `Q0~Q3`；單位化四元數；`Matrix4x4` 維持 Column-Major、先旋轉後平移。
2. `[EDIT] FreeWebCad/src/io/tests/fcstd.test.ts`（或同目錄新增測試檔）：不需 OCCT 的單元測試：恆等、繞 Z 90°、繞 X 180°（`Q3="0"`，驗證不被取代為 1）、僅有 `A` 的舊式、`Q` 與 `A` 同時存在（以 `A` 為準）；並以矩陣套用於 `(1,0,0)` 等點驗證結果。
3. 於回報中說明你複核 `PropertyGeo.cpp` L843-L890 後確認的 `A` 單位（弧度或角度）。

### S4. `types/sketch.ts` 收斂（Task 2.1 前置）

1. `[EDIT] FreeWebCad/src/types/sketch.ts`：依契約 3 修改。
2. `[NEW] FreeWebCad/src/utils/sketchGeometry.ts` 與對應單元測試：`arcStartPoint`、`arcEndPoint`、`arcFromThreePoints`（含三點共線回傳 `null`、跨 0 弧度與掃過 > π 的弧、逆時針方向的測試案例）。
3. 修正所有使用 `startPoint` / `endPoint` / `RECT` / `SPLINE` 之處（以 `FreeWebCad/src` 範圍內 grep 找出），包含 `DxfReader.ts`、`DxfWriter.ts`、`useSketchStore.ts` 與既有測試。
4. `[EDIT] docs/ARCHITECTURE_MAPPING.md`：第 2.2 節同步更新；第 2.6 節範例中 `worker-rpc.ts` 自我匯入 `TransferableMeshPayload` 的那一行移除；第 1.1 節目錄骨架登記新增檔案（`sketchGeometry.ts`、`datumPlanes.ts`）。

### S5. 座標系契約

1. `[EDIT] docs/ARCHITECTURE_MAPPING.md`：新增第 1.4 節「座標系契約」，內容為契約 4（Y-up、三個預設基準面表、FCStd 轉換）。
2. `[NEW] FreeWebCad/src/utils/datumPlanes.ts`：把 `createDefaultDocument` 內硬編碼的基準面抽出為單一來源（資料須與現行 `useCadStore` 一致：前 +Z、上 +Y、右 +X；並提供對應的 `Placement`）。`[EDIT] useCadStore.ts` 改為引用。
3. `.FCStd` 匯入邊界套用固定轉換 C（見契約 4）。**先回報你套用在哪個檔案、哪個位置、以及頂點是否已烘焙世界座標**，再依此決定套用於 Placement 矩陣或頂點。
4. 單元測試：模擬沿 FreeCAD +Z 高 30 的包圍盒，轉換後高度出現在 Y 軸且為 30；STEP / STL / `.wcad` 路徑確認不受影響。

### S6. 視埠模型熱更新與釋放

1. 先回報：開檔後 payload 經由哪個 store、哪個函式到達 `CADViewport`。
2. `[EDIT] FreeWebCad/src/viewport/CADViewport.tsx`（必要時搭配 `RenderPipeline.ts`）：payload 集合變更時，先對舊群組呼叫 `disposeModelGroup`（`boundsTree`、`geometry`、`material`），再建立新群組並加入場景；元件卸載時維持現有清理。
3. 測試（可使用 spy）：連續切換 50 次，群組建立次數與 `disposeBoundsTree` / `geometry.dispose` / `material.dispose` 呼叫次數相符；場景中同時存在的模型群組數恆為 1。

### S7. 小項修補

1. `[EDIT] FreeWebCad/vite.config.ts`：以 `manualChunks` 拆出 `three`、`react` vendor chunk，使 `vite build` 為 0 Errors、0 Warnings。若 `three` 單獨 chunk 仍超過 500 kB 而觸發警告，將 `build.chunkSizeWarningLimit` 設為 1000，並於回報說明依據（three 本身體積）。
2. `[EDIT] FreeWebCad/src/workers/cad/OCCTLoader.ts`：`basePath` 預設改為 `${import.meta.env?.BASE_URL ?? '/'}occ/`（子路徑部署相容），並補測試（預設值、明確傳入 `basePath` 兩種情況）。
3. 確認程式碼未使用 `SharedArrayBuffer`（在 `FreeWebCad/src` 範圍內 grep），於回報註明結果。
4. **正交 / 透視切換**：`[EDIT] ViewportController.ts` 支援 `PerspectiveCamera` ⇄ `OrthographicCamera`，切換時保留 target 與視覺大小；`[EDIT] HeadsUpViewToolbar.tsx` 新增切換按鈕；`SelectionRaycaster` 使用當前活動相機。**若連續 2 次無法修好，保留透視模式並回報，不得影響 S1～S6 的成果。**

### S8. 文件更新（全部驗證通過之後才執行）

- `[EDIT] docs/MASTER_PLAN.md`：在任務總表 Task 1.4 與 Task 2.1 之間新增 Task 1.5 一列（`[x]`，指定模型 `3.8 High`，前置依賴 Task 1.1～1.4，提示詞檔 `docs/tasks/task-1.5-phase1-remediation.md`）；依賴圖加入 `T14 --> T15 --> T21`；Task 2.1 前置依賴補上 Task 1.5。
- `[EDIT] docs/tasks/task-2.1-sketch-plane-entities.md`：標頭「前置依賴任務」補上 Task 1.5。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. **真實 OCCT 驗證**：`pnpm run test:occt` 全數通過，且回報「修補前 / 修補後」實測數字對照表（立方體面 / 邊 / 頂點數與邊線段數、200 次細分記憶體在第 1 / 50 / 100 / 200 次的數值）。
2. **零洩漏檢查**：所有 `new oc.*()` 與工廠方法回傳之 C++ 實例，皆經由 `OCCTScope` 登記、手動釋放或移交 `ShapeRegistry`；`Explorer.Current()` 等「是否需要釋放」的判定須附實測依據，不可憑推測。
3. **資料契約檢查**：`faceIdMap` / `edgeIdMap` 與 `getSubShape` 往返一致（以局部索引取回的子圖元，其拓撲類型與預期相符）；Placement 還原測試涵蓋 `Q3="0"` 與僅有 `A` 的案例。
4. 進入前端工程目錄執行編譯與測試驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vitest run
   pnpm run test:occt
   pnpm exec vite build
   ```
5. 確認 0 Errors、0 Warnings，且 `FreeWebCad/src` 內 `any` 為 0（`as unknown as` 新增處需逐一說明理由）。
6. 驗證通過後，執行 S8 文件更新。
7. **止損機制**：同一個 WASM 綁定錯誤、OCCT 例外（含 double-free / deleted object）、矩陣或相機問題，**連續 2 次修復未解，立即停手**，保留乾淨可檢視的狀態並回報：（1）錯誤訊息與觸發位置、（2）已排除的 2 個假設、（3）建議點讀的標頭檔或建議切換之模型。若單次對話額度不足，允許拆為 S0～S3 與 S4～S8 兩輪執行，但僅在兩輪全部完成後才標記 `[x] Task 1.5`。

---

## 【回報格式】

1. 每個步驟（S0～S8）標記 PASS / FAIL。
2. 修補前 / 修補後實測數字對照表。
3. 新增 / 修改檔案清單。
4. 字典（`ARCHITECTURE_MAPPING.md`）修改摘要。
5. 無法完成或仍有疑慮的項目。

---

## 【人工驗收清單（由人類在瀏覽器執行，不屬 AI 閘門）】

1. `pnpm dev` 啟動後，WASM 分塊能載入並顯示進度，Worker 無報錯。
2. 開啟一個帶旋轉的 `.FCStd`，模型方向正確（站直）、位置正確。
3. 開啟一個 STEP 檔，模型正確顯示。
4. 中鍵旋轉、Ctrl+中鍵平移、滾輪縮放順暢，`F` 鍵能聚焦；正交 / 透視切換後視覺大小合理。
5. 點選面 / 邊顯示橘色高亮；左至右藍色實線框、右至左綠色虛線框的選取行為正確。
