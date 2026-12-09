# Task 3.50：Gate 3.G 終局品質驗收閘門 — 實測缺陷修復與進階 PartDesign 全量自動測試套件

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.43 ～ Task 3.49 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.50：Gate 3.G 終局品質驗收閘門 — 實測缺陷修復與進階 PartDesign 全量自動測試套件

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：對 `Task 3.43 ～ Task 3.49` 所交付的兩大實測問題修復、舉一反三全庫加固、參考基準幾何 (`DatumLine`/`DatumPoint`/`CoordinateSystem`)、五大進階實體特徵 (`Hole`/`Sweep`/`Loft`/`Draft`/`Rib`/`Boolean`) 與 3D 互動操控手柄 (`TransformDraggerGizmo`) 執行終局整合驗收、建立 Playwright E2E 硬斷言防線，並簽核更新 `docs/MASTER_PLAN.md` 與 `docs/ARCHITECTURE_MAPPING.md`。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與自我檢查閘門）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律與硬斷言規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `docs/tasks/task-3.43` ～ `task-3.49` 規格檔
   - `FreeWebCad/e2e/conics-bspline-gate3f.spec.ts`

---

#### 【核心驗收範圍與硬斷言要求】

1. **新建 Gate 3.G 端到端 Playwright E2E 驗收套件（`FreeWebCad/e2e/advanced-partdesign-gate3g.spec.ts`）**：
   所有測試必須透過真實瀏覽器 DOM 操作與 Canvas/Store/網格包圍盒幾何硬斷言進行驗證（嚴禁僅測按鈕存在或放寬容差）：
   - **測項 1（實測問題 1 回歸：線性陣列、環狀陣列、鏡射「合併結果」與基準面精準度）**：
     - 建立 $10\times 10\times 10$ 方塊（單邊緊貼 `X=0` 右基準面），啟動 `MIRRORED` 勾選「合併結果 (`mergeSolids: true`)」分別測試對 `plane-right`、`plane-front` 與實體側面鏡射：
       - 硬斷言預覽與確認後包圍盒正確倍增延伸（而非誤跳成 `plane-right`）。
       - 硬斷言經 `SimplifyResult` / `ShapeUpgrade_UnifySameDomain_2` 合併後，產生的 `faceIdMap` 獨立表面數為 $6$（無中間分割半面）、邊線數量不含內部接縫邊，單擊側面即可整面天藍高亮選取。
     - 驗證 `LINEAR_PATTERN` 勾選合併結果對相鄰方塊與 `Pad2` 凸台特徵陣列後無多餘內部接縫；取消勾選合併結果時切換為獨立多本體 Compound。
   - **測項 2（實測問題 2 與舉一反三回歸：B-Spline、橢圓、拋物線點選與完整 2D 編輯）**：
     - 在前基準面草圖依序繪製 `ELLIPSE`、`ARC_OF_PARABOLA`（拋物線）與 4 控制點 `BSPLINE`（以雙擊或 `Enter` 結束）。
     - 切回 `SELECT` 模式後，模擬真實滑鼠移動至三條曲線上並單擊：硬斷言 `useSketchStore.selectedEntityIds` 成功選中對應 ID 且無漏選。
     - 點擊拖曳 `BSPLINE` 第 2 控制點握把與 `ELLIPSE` 長軸頂點，硬斷言曲線座標即時更新。
     - 執行右至左綠框 Crossing 框選與左至右藍框 Window 框選：硬斷言可精準選中圓錐曲線與 B-Spline。
     - 選中 `ARC_OF_PARABOLA` 驗證左側 `EllipsePropertyPanel` 輸入框未反灰且可修改焦距；執行 `SPLIT`、`OFFSET` 與 `SMART_DIMENSION`（對兩端點與焦點標註尺寸），確認全部通過且不拋錯。
   - **測項 3（參考基準幾何：`DatumLine` / `DatumPoint` / `CoordinateSystem`）**：
     - 建立偏移基準面，由兩面交線建立 `DATUM_LINE`，並於圓柱表面提取中心軸與於邊線 `t = 0.5` 建立 `DATUM_POINT`。
     - 硬斷言 3D 視埠場景中渲染對應基準軸線段與十字基準點，且可供 `REVOLVE` / `CIRCULAR_PATTERN` 選作旋轉軸心。
   - **測項 4（工程標準螺紋孔精靈 `Hole`）**：
     - 在 $60\times 60\times 20$ 方塊頂面定位兩點，建立 ISO `M6` 沉頭孔（Counterbore）與另一處 `M8` $90^\circ$ 皿頭孔（Countersink）搭配 $118^\circ$ 鑽孔尖角：
       - 硬斷言視埠網格內新增圓錐底面與階梯孔側面，模型體積與包圍盒符合幾何扣除。
   - **測項 5（路徑掃掠 `Sweep` & 多截面放樣 `Loft`）**：
     - 建立圓形截面草圖與正交平面上之「直線 + 圓弧」L 型路徑草圖，執行 `SWEEP`（增料管路），硬斷言產出連續彎管實體且 `BoundingBox` 覆蓋兩翼方向。
     - 建立兩個不同平面截面（下正方形、上圓形）執行 `LOFT`，硬斷言產出平滑方變圓過渡單體實心柱。
   - **測項 6（獨立拔模 `Draft`、加強肋 `Rib`、多實體 `Boolean` 與 3D `TransformDraggerGizmo`）**：
     - 對立方體兩個對向側面施加 `5°` 獨立 `DRAFT`；對 L 型槽底座繪製單一條開放直線草圖施加 `6mm` `RIB`；對兩個重疊未合併實體執行 `BOOLEAN (FUSE / COMMON)`；啟動 `MOVE_BODY` 並拖曳視埠 3D Triad X 軸箭頭移動 `20mm`。
     - 硬斷言所有步驟完成後模型包圍盒、體積與狀態樹無 `featureErrors`。

2. **全量五大品質驗證閘門執行**：
   - `npx tsc --noEmit`（零型別錯誤，嚴禁 `any`）
   - `npx vitest run`（100% 通過）
   - `npm run test:occt`（100% 通過，包含所有 `OCCTScope` 迴圈零洩漏驗證）
   - `npm run test:e2e`（包含 `advanced-partdesign-gate3g.spec.ts` 在內全數通過——注意若受沙盒環境限制須於真實本機/解鎖環境下執行瀏覽器 E2E）
   - `npm run build`（Vite 正式生產打包零錯誤）

3. **簽核與文件同步**：
   - 更新 `docs/MASTER_PLAN.md` 勾選 `Task 3.43 ～ Task 3.50` 並記錄 Gate 3.G 驗收結果。
   - 更新 `docs/freecad_vs_freewebcad_module_comparison_catalog.md` 各模組實際行號 (LOC) 與完成狀態。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
└── e2e/
    └── advanced-partdesign-gate3g.spec.ts                  # [NEW] Gate 3.G 實測修復與進階 PartDesign 全量 E2E 套件
docs/
├── MASTER_PLAN.md                                          # [EDIT] 勾選 Task 3.43 ～ Task 3.50 並紀錄 Gate 3.G 簽核
├── ARCHITECTURE_MAPPING.md                                 # [EDIT] 同步最終測試矩陣清單
└── freecad_vs_freewebcad_module_comparison_catalog.md      # [EDIT] 同步最終 LOC 與實作對照狀態
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run` 全數通過。
- [ ] `npm run test:occt` 全數通過。
- [ ] `npm run test:e2e` 全數 PASS（含 `advanced-partdesign-gate3g.spec.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
