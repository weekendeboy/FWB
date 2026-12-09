# Task 3.97: Gate 3.L — 共用草圖輪廓解析與 OCCT/視埠五大效能引擎終局品質驗收閘門

**狀態**：待實作 (`[ ]`)
**依賴**：Task 3.93（P1 全端完工）、Task 3.94（P3 視埠加速與 VRAM 治理完工）、Task 3.96（P3 啟動加速與 Worker 熱回收完工）
**執行模型建議**：`3.8 High`（全 UI Playwright E2E 硬斷言驗收、效能與 VRAM 零洩漏量測、五大自我檢查閘門與文件契約簽核；**零 C++ 讀取**）
**設計規格藍本**：[p1-stage1-contour-resolver.md](file:///d:/AI%20test/FWC/docs/tasks/p1-stage1-contour-resolver.md) ～ [p3-stage1-perf-kernel-core.md](file:///d:/AI%20test/FWC/docs/tasks/p3-stage1-perf-kernel-core.md)

---

## 一、背景與目標（P1 Stage 1～3 ＋ P3 Stage 1～4 終局整合品質閘門 Gate 3.L）

在完成 Task 3.90～3.96（涵蓋共用草圖輪廓解析 `ContourResolver`＋`selectedContours` 全端互動、非破壞性單次批次多工具布林 `batchBooleanShapes`、全域尺度自適應解析光滑法線細分、`faceRanges`/`edgeRanges` $O(\log F)$ 拾取與 $O(1)$ 切片高亮、DAG 快取／預覽降載／四階段 TNP 演變及平行 WASM 啟動＋Worker 熱回收）後，比照 Gate 3.G～3.K 建立終局品質驗收閘門 **Gate 3.L**，以真實瀏覽器全 UI 操作與 STEP 往返閉環驗證全鏈路零斷層且既有功能零回歸。

---

## 二、具體技術規格與驗收項目

### 1. 新增 Gate 3.L 全 UI Playwright E2E 驗收套件（`FreeWebCad/e2e/contour-resolver-and-perf-gate3l.spec.ts`）
嚴格遵守 `docs/guides/cad-full-ui-modeling-playbook.md`（100% 真實 UI 點擊／鍵盤操作，禁止直接注入 Store，零 `pageerror` / console error，匯出 STEP 後均開新檔以 `OpenFileDialog` 重讀閉環驗證）：

1. **測項 1（共用草圖 T 型切分＋多區域分階成型 — P1 Stage 1～3）**：
   - 全 UI 於前基準面繪製 100×100 外框＋水平中線 `(0,50)–(100,50)`＋下半垂直中線 `(50,0)–(50,50)`（3 個基本封閉區）並退出草圖；
   - 啟動 `PAD` 透過「所選輪廓（Selected Contours）」於視埠點選上半區拉伸 `20 mm`；
   - 於特徵樹重新選取同一共用草圖啟動第二次 `PAD` 點選左下區拉伸 `40 mm`，再對右下區執行 `PAD`（`10 mm`）或 `POCKET`；
   - 斷言總體積精確等於理論數學真值，且 STEP 匯出重讀 `solids === 1`、包圍盒與面數完全吻合。
2. **測項 2（弦割圓弓形／懸掛毛刺剝離與 Bullseye 巢狀島嶼個別選取 — P1 Stage 1～3）**：
   - 全 UI 建立含外部毛刺之弦割圓草圖或 Bullseye（外框＋圓孔＋中央島嶼）草圖，透過所選輪廓選取單一弓形或中央島嶼單獨伸長；
   - 斷言毛刺不破壞成面、體積精確吻合解析公式，並通過 STEP 重讀閉環。
3. **測項 3（多孔批次布林＋光滑法線＋BVH `firstHitOnly` & $O(1)$ 切片高亮 — P3 Stage 1～3）**：
   - 全 UI 建立含多圓孔／凸台陣列之零件，驗證屬性面板拖曳預覽流暢（`PREVIEW` 降載）與確認後正式細分（`QUALITY` 光滑曲面）；
   - 滑鼠懸停與點選圓孔內壁／外側面，斷言選取高亮位置與拓撲面 100% 精準對齊無錯位。
4. **測項 4（VRAM 與長時建模穩定性＋熱回收重水合閉環 — P3 Stage 2 & 4）**：
   - 連續執行多輪尺寸編輯與特徵重算，驗證無 WebGL 資源持續累積洩漏；觸發／測試環境驗證高水位熱回收重水合後仍可正常續建特徵並完成 STEP 匯出。

### 2. 全量回歸與文件簽核
- **無頭單元／OCCT／壓測全量通過**：包含 Task 3.90～3.96 所有新增測試（`contourResolver.occt.test.ts`、`p3Stage1PerfKernelCore.occt.test.ts`、`sharedSketchContours3D.occt.test.ts`、`p3Stage3DagCacheAndTnpEvolution.occt.test.ts`、`p3Stage4LoaderAndHotRecycle.test.ts`、`selectedContoursUi.test.tsx`、`contourRegionOverlay.test.ts`、`p3Stage2ViewportPerfAndVram.test.ts`）及全庫零回歸。
- **Playwright E2E 全量回歸（`BypassSandbox: true`）**：`contour-resolver-and-perf-gate3l.spec.ts` 及既有 `gate3g`～`gate3k`、`exam-301-1`～`exam-308-3` 全數 PASS 零回歸。
- **文件同步簽核**：
  - 更新 [MASTER_PLAN.md](file:///d:/AI%20test/FWC/docs/MASTER_PLAN.md)：勾選 `[x] Task 3.90 ～ Task 3.97` 並記錄 Gate 3.L 實測數據。
  - 更新 [ARCHITECTURE_MAPPING.md](file:///d:/AI%20test/FWC/docs/ARCHITECTURE_MAPPING.md)：同步新增模組（`contourResolver.ts`、`contourResolver2D.ts`、`subShapeRangeLookup.ts`、`SelectedContoursSection.tsx`）、RPC／網格／輪廓契約與 Gate 3.L 測試矩陣。
  - 更新 [freecad_vs_freewebcad_module_comparison_catalog.md](file:///d:/AI%20test/FWC/docs/freecad_vs_freewebcad_module_comparison_catalog.md)：同步模組對照與全庫 LOC 統計。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/e2e/contour-resolver-and-perf-gate3l.spec.ts` | 新增 | Gate 3.L 全 UI E2E 驗收套件（覆蓋 P1 Stage 1～3 與 P3 Stage 1～4 四大場景＋STEP 閉環） |
| `docs/MASTER_PLAN.md` | 修改 | 勾選 `Task 3.90 ～ Task 3.97` 並紀錄 Gate 3.L 實測驗收數據 |
| `docs/ARCHITECTURE_MAPPING.md` | 修改 | 同步目錄骨架、輪廓與網格區間契約及 Gate 3.L 測試矩陣 |
| `docs/freecad_vs_freewebcad_module_comparison_catalog.md` | 修改 | 同步模組對照與全庫檔案數／LOC 統計 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試 100% PASS。
3. **`npx vitest run -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：全量 OCCT 整合測試 100% PASS。
4. **`npm run test:occt:stress`**：全量 WASM 記憶體洩漏壓測 `HEAPU8.byteLength` 嚴格零增長 100% PASS。
5. **Playwright E2E (`BypassSandbox: true`)**：`e2e/contour-resolver-and-perf-gate3l.spec.ts` 與既有 `gate3g`～`gate3k`、`exam-*` 全數 100% PASS。
6. **`npm run build`**：`vite build` 正式打包零錯誤，零 C++ 目錄污染。
