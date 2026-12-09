# Task 3.61：Gate 3.I 終局品質驗收閘門 — 實體分割、分模線階梯拔模、草圖文字與曲面包覆浮雕全量驗收套件

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.57 ～ Task 3.60 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.61：Gate 3.I 終局品質驗收閘門 — 實體分割、分模線階梯拔模、草圖文字與曲面包覆浮雕全量驗收套件

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：對 `Task 3.57 ～ Task 3.60` 所交付的 **實體分割/切片/布林碎片 (`SPLIT_BODY`)**、**進階分模線與階梯拔模 (`PARTING_LINE_DRAFT` / `STEP_DRAFT`)**、**2D 草圖向量文字 (`SKETCH_TEXT` / `DrawSketchHandlerText`)**、以及 **曲面包覆浮雕 (`EMBOSS_WRAP`)** 執行 100% 全 UI Playwright 端到端硬斷言驗收、全量五大品質檢查閘門，並完成 `docs/MASTER_PLAN.md`、`docs/ARCHITECTURE_MAPPING.md` 與 `docs/freecad_vs_freewebcad_module_comparison_catalog.md` 之 Stage 8 簽核升級（將 `DrawSketchHandlerText` 由規劃升級為已實作）。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁對 `FreeCAD-main/` 或 `refs/` 目錄執行任何搜尋或開啟任何 `.h`/`.cpp` 檔案**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與自我檢查閘門）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律與硬斷言規範）
   - `docs/guides/cad-full-ui-modeling-playbook.md`（全 UI 建模、STEP 解析雙重閘門與避坑規範）
   - `docs/MASTER_PLAN.md`、`docs/ARCHITECTURE_MAPPING.md`、`docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/tasks/task-3.57` ～ `task-3.60` 規格檔
   - `FreeWebCad/e2e/helpers/fullUiCadHelper.ts` & `FreeWebCad/e2e/advanced-surface-varfillet-helix-gate3h.spec.ts`

---

#### 【核心驗收範圍與硬斷言要求】

1. **建立 Gate 3.I 100% 全 UI Playwright E2E 驗收套件（`FreeWebCad/e2e/advanced-split-draft-text-wrap-gate3i.spec.ts` [NEW]）**：
   嚴格遵守 `docs/guides/cad-full-ui-modeling-playbook.md`：100% 透過真實瀏覽器 UI 按鈕點擊、視埠座標點選與鍵盤操作，禁止直接注入 Store 圖元與特徵，每次 STEP 匯出均須執行「開新檔清空 ➔ `OpenFileDialog` 重讀閉環」與 `inspectStepFileContent` 解析硬斷言：
   - **測項 1（實體分割 `SPLIT`、切片分離 `SLICE_APART` 與布林碎片 `BOOLEAN_FRAGMENTS` — `Task 3.57`）**：
     - 全 UI 建立 $20\times 20\times 20\text{ mm}$ 方塊並新增角度基準面（或翹曲填充曲面），點選 **「分割 (Split)」** 切換 `SPLIT` 只保留單塊並驗證體積準確切半；另切換 `SLICE_APART` 切分為 4 塊獨立實心（`solids === 4`）並透過重疊凸塊驗證 `BOOLEAN_FRAGMENTS` 拆為 3 個互斥碎片，STEP 匯出與重讀包圍盒誤差 `<= 0.5 mm`。
   - **測項 2（分模線與雙向／階梯拔模 — `Task 3.58`）**：
     - 全 UI 建立階梯凸台或方塊＋中線分模草圖，點選 **「拔模 (Draft)」** 切換至 **「分模線 (Parting Line)」** 與 **「階梯拔模 (Step Draft)」**，啟用側壁自動分割＋雙向非對稱拔模（$+5^\circ$ / $-3^\circ$） ➔ 硬斷言 `featureErrors === {}`、`MANIFOLD_SOLID_BREP === 1`、頂底截面積嚴格對齊斜率方向、STEP 往返誤差 `<= 0.5 mm`。
   - **測項 3（2D 草圖向量文字與沿弧排字凸字/凹字 — `Task 3.59`）**：
     - 全 UI 建立 $60\times 25\times 6\text{ mm}$ 底板 ➔ 正面開啟 2D 草圖 ➔ 點選 **「文字 (Text)」** 輸入 `"FWC-08"`（必含內島孔 `'0'` 與 `'8'`）確認套用後拉伸凸字 (`PAD +2 mm`) ➔ 硬斷言 `featureErrors === {}`、實測體積嚴格符合空心字型增料（比無孔填滿情況更小、顯著大於純基板！）；同測沿 `ARC` 路徑排字並執行 `POCKET (-1.5 mm)` 雕刻，STEP 重讀閉環通過。
   - **測項 4（圓柱／自由曲面包覆與浮雕／蝕刻 — `Task 3.60`）**：
     - 全 UI 建立 $Ø30\times H40\text{ mm}$ 圓柱體 ➔ 於前基準面建立文字＋邊框草圖 ➔ 點選 **「包覆 (Wrap)」** 選取圓柱側面分別測試 **`EMBOSS (+1.5 mm)`**、**`DEBOSS (-1.5 mm)`** 與 **`SCRIBE`** ➔ 硬斷言 `featureErrors === {}`、`EMBOSS` 體積 $> V_{cyl}$ 且徑向包圍盒半徑擴張約 `1.5 mm`、`DEBOSS` 體積 $< V_{cyl}$、`SCRIBE` 體積不變但表面拓撲面數增加；匯出 STEP 驗證包含 `CYLINDRICAL_SURFACE` 與單體 `MANIFOLD_SOLID_BREP`、新建空白檔案重讀三軸誤差 `<= 0.5 mm`，並保存所有測項等角視圖截圖至 `test-results/gate3i/`。

2. **全量五大品質驗證閘門執行（於 Windows 非沙盒環境執行 `vitest.occt` 與 `playwright`）**：
   - `tsc --noEmit`（零型別錯誤，嚴禁 `any`）
   - `vitest run --pool=forks --no-file-parallelism`（100% 通過）
   - `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism`（100% 通過，含 `makeSplit`、`partingLineDraft`、`sketchTextExtrude`、`embossWrap` 與 100+ 次零洩漏驗證）
   - Playwright E2E（執行 `advanced-split-draft-text-wrap-gate3i.spec.ts` 與回歸套件 `advanced-surface-varfillet-helix-gate3h.spec.ts`、`advanced-partdesign-gate3g.spec.ts`、`exam-308-*.spec.ts` 確認 0 回歸）
   - `vite build`（正式打包零錯誤）

3. **文件同步與 Stage 8 終局進度簽核**：
   - 更新 `docs/MASTER_PLAN.md`：勾選 `[x] Task 3.57 ～ Task 3.61` 並記錄 Gate 3.I 實測數據與結果。
   - 更新 `docs/ARCHITECTURE_MAPPING.md`：於目錄骨架、OCCT 第 4 節補齊驗證通過之 `BRepAlgoAPI_BuilderAlgo_1`、`BRepFeat_SplitShape_2`、`BRepProj_Projection_1`、`Geom2d_BSplineCurve` 與 `Geom_CylindricalSurface`/`OffsetSurface` 實戰用法，並補齊 Stage 8 Gate 3.I 測試矩陣。
   - 更新 `docs/freecad_vs_freewebcad_module_comparison_catalog.md`：將 Section 4.2 **`DrawSketchHandlerText`** 由規劃升級為已實作，更新 Section 8.3 勾選 `[x]` 並同步全庫最新檔案數與精確 LOC 統計。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
└── e2e/
    └── advanced-split-draft-text-wrap-gate3i.spec.ts       # [NEW] Gate 3.I 全 UI 驗收套件 (含 STEP 閉環與截圖)
docs/
├── MASTER_PLAN.md                                          # [EDIT] 勾選 Task 3.57 ～ Task 3.61 並紀錄 Gate 3.I 簽核
├── ARCHITECTURE_MAPPING.md                                 # [EDIT] 同步目錄骨架、OCCT 第 4 節新簽章與 Gate 3.I 矩陣
└── freecad_vs_freewebcad_module_comparison_catalog.md      # [EDIT] DrawSketchHandlerText 升級為已實作並同步 LOC
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全數通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism` 全數通過。
- [ ] Playwright `advanced-split-draft-text-wrap-gate3i.spec.ts` 100% PASS（無回歸破壞既有 `gate3g` / `gate3h` / `exam-308-*`）。
- [ ] `vite build` 正式打包零錯誤。
````
