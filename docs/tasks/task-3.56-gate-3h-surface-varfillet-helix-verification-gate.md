# Task 3.56：Gate 3.H 終局品質驗收閘門 — 變化半徑圓角、螺旋螺紋掃掠與自由曲面混合建模全量驗收套件

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.52 ～ Task 3.55 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.56：Gate 3.H 終局品質驗收閘門 — 變化半徑圓角、螺旋螺紋掃掠與自由曲面混合建模全量驗收套件

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：對 `Task 3.52 ～ Task 3.55` 所交付的 **變化半徑圓角 (`VARIABLE FILLET`)**、**3D 螺旋曲線與實體螺紋掃掠 (`HELIX` + `SWEEP AUXILIARY_SPINE`)**、以及 **全套自由曲面建模與實曲混合操作 (`Surface/`)** 執行全 UI Playwright 端到端硬斷言驗收、執行全量五大自我檢查閘門，並簽核更新 `docs/MASTER_PLAN.md`、`docs/ARCHITECTURE_MAPPING.md` 與 `docs/freecad_vs_freewebcad_module_comparison_catalog.md`（將 `Surface/` 正式由 `N/A` 升級為已實作）。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁對 `FreeCAD-main/` 或 `refs/` 目錄執行任何搜尋或開啟任何 `.h`/`.cpp` 檔案**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與自我檢查閘門）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律與硬斷言規範）
   - `docs/guides/cad-full-ui-modeling-playbook.md`（全 UI 建模、STEP 解析雙重閘門與避坑規範）
   - `docs/MASTER_PLAN.md`、`docs/ARCHITECTURE_MAPPING.md`、`docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/tasks/task-3.52` ～ `task-3.55` 規格檔
   - `FreeWebCad/e2e/helpers/fullUiCadHelper.ts` & `FreeWebCad/e2e/advanced-partdesign-gate3g.spec.ts`

---

#### 【核心驗收範圍與硬斷言要求】

1. **擴充或驗證 `fullUiCadHelper.ts` 並新建 Gate 3.H 100% 全 UI Playwright E2E 驗收套件（`FreeWebCad/e2e/advanced-surface-varfillet-helix-gate3h.spec.ts`）**：
   嚴格遵守 `docs/guides/cad-full-ui-modeling-playbook.md`：100% 透過真實瀏覽器 UI 點擊／鍵盤操作，禁止呼叫 Store 直接注入圖元或特徵，`window.__test_bridge__` 僅限唯讀量測與像素座標換算，每次 STEP 匯出均須執行開新檔清空 ➔ `OpenFileDialog` 重讀閉環驗證與 `inspectStepFileContent` 解析硬斷言：
   - **測項 1（變化半徑圓角 `Task 3.52`）**：
     - 全 UI 建立 $20\times 20\times 20$ 方塊 ➔ 點選「圓角 (Fillet)」➔ 切換為 **「變化半徑 (Variable)」** ➔ 點選單條上緣邊（避開基準面截胡），分別填入起點半徑 `R5`、終點半徑 `R1.5` 並新增中點控制站 `(u=0.5, R=2.5)` ➔ 確認套用。
     - 硬斷言 `featureErrors` 為 `{}`、實測體積嚴格介於固定 `R5` 與固定 `R1.5` 之間、STEP 匯出 `solids === 1` 且重讀後包圍盒三軸差異 `<= 0.5 mm`。
   - **測項 2（3D 螺旋線與實體螺紋切削／凸牙掃掠 `Task 3.53`）**：
     - 全 UI 建立 $Ø20 \times H16\text{ mm}$ 圓柱 ➔ 開啟 **「螺旋曲線 (Helix)」** 設 `R=10, pitch=3, revolutions=3, RIGHT_HAND` ➔ 驗證視埠渲染 `CURVE` 網格無誤 ➔ 於前基準面草圖繪製 $60^\circ$ 三角牙型截面並執行「掃掠除料」選取螺旋線路徑（預設 `AUXILIARY_SPINE` 防扭轉）➔ 硬斷言 `featureErrors === {}`、體積精確小於原圓柱（切出真實螺旋牙槽）、STEP 匯出 `solids === 1` 與重讀誤差 `<= 0.5 mm`。
     - 同測瓶蓋外凸牙／蝸桿式 `SWEEP (ADD)` 熔接為單一合法實體。
   - **測項 3（自由曲面建立、延伸與加厚成實體 `Task 3.54 & 3.55`）**：
     - 切換頂部 **「曲面 (Surfaces)」** Ribbon 分頁 ➔ 建立邊界空間曲線或方塊表面＋草圖邊線，執行 **`SURFACE_FILL`（Filling 填充曲面）** 與 **`SURFACE_GEOMFILL`（Coons 網格曲面）** ➔ 硬斷言獨立曲面本體正確顯示、無覆蓋實體樹結構。
     - 對該曲面依序執行 **`SURFACE_EXTEND`（延伸 `3 mm`）** ➔ **`SURFACE_THICKEN`（雙向/單側加厚 `2 mm`）** ➔ 硬斷言原自由曲面已被吸收隱藏且產出合法正體積單體實心（STEP `solids === 1`、`bsplineSurfaces >= 1`）。
   - **測項 4（曲面縫合轉實體、曲面切除實體與替換面 `Task 3.55`）**：
     - 建構多片圍合曲面執行 **`SURFACE_SEW`（勾選生成實體 `tryFormSolid`）** 驗證成功轉化為閉合 Solid；
     - 建立方塊實體＋翹曲自由曲面，實測 **`CUT_WITH_SURFACE`（含反轉保留側切換）** 與 **`REPLACE_FACE`（替換方塊頂面為隆起自由曲面）** ➔ 硬斷言 `MANIFOLD_SOLID_BREP === 1`、STEP 匯出包含 `B_SPLINE_SURFACE`、新建空白文件後以 `OpenFileDialog` 重讀三軸包圍盒誤差 `<= 0.5 mm` 並保存各測試之等角截圖至 `test-results/gate3h/`。

2. **全量五大品質驗證閘門執行（於 Windows 非沙盒環境執行 `vitest.occt` 與 `playwright`）**：
   - `tsc --noEmit`（零型別錯誤，嚴禁 `any`）
   - `vitest run --pool=forks --no-file-parallelism`（100% 通過）
   - `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism`（100% 通過，包含所有 `OCCTScope` 迴圈零洩漏驗證）
   - Playwright E2E（執行 `advanced-surface-varfillet-helix-gate3h.spec.ts` 與回歸套件 `advanced-partdesign-gate3g.spec.ts` 及 `exam-308-*.spec.ts` 確認無任何回歸破壞）
   - `vite build`（正式打包零錯誤）

3. **文件同步與模組進度簽核**：
   - 更新 `docs/MASTER_PLAN.md`：勾選 `[x] Task 3.52 ～ Task 3.56` 並記錄 Gate 3.H 實測數據與結果。
   - 更新 `docs/ARCHITECTURE_MAPPING.md`：於第 1 節目錄骨架與第 4 節 OCCT WASM 多載簽章速查表補齊本次新增且實測驗證通過的 `BRepFilletAPI_MakeFillet.Add_3/Add_5`、`BRepOffsetAPI_MakeFilling`、`GeomFill_BSplineCurves`、`BRepBuilderAPI_Sewing`、`BRepAlgoAPI_Splitter_1`、`BRepLib.ExtendFace/OrientClosedSolid/BuildCurve3d`、`MakePipeShell.SetMode_5` 等簽章，並補齊 Stage 7 Gate 3.H 測試矩陣。
   - 更新 `docs/freecad_vs_freewebcad_module_comparison_catalog.md`：將第 20 項 **`Surface/`** 由 `N/A` 正式標註為已完整實作並同步全庫檔案數與精確 LOC 統計。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
└── e2e/
    └── advanced-surface-varfillet-helix-gate3h.spec.ts     # [NEW] Gate 3.H 全 UI 驗收套件 (含 STEP 閉環與截圖)
docs/
├── MASTER_PLAN.md                                          # [EDIT] 勾選 Task 3.52 ～ Task 3.56 並紀錄 Gate 3.H 簽核
├── ARCHITECTURE_MAPPING.md                                 # [EDIT] 同步目錄骨架、OCCT 第 4 節新簽章與 Gate 3.H 矩陣
└── freecad_vs_freewebcad_module_comparison_catalog.md      # [EDIT] Surface/ 由 N/A 更新為已實作並同步 LOC
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全數通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism` 全數通過。
- [ ] Playwright `advanced-surface-varfillet-helix-gate3h.spec.ts` 100% PASS（無回歸破壞既有 `gate3g` 與 `exam-308-*`）。
- [ ] `vite build` 正式打包零錯誤。
````
