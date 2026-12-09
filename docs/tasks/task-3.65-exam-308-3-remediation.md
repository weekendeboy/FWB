# Task 3.65: 308-3 調理機上座全 UI 與幾何核心技術債清零修復
# File: docs/tasks/task-3.65-exam-308-3-remediation.md

- **所屬階段**：Phase 3 後續品質加固（接續 Task 3.64 之後）
- **任務類型**：2D 草圖圓角 `Line+Arc` 約束求解與相切尖點拔模強化 ＋ UI 面板狀態迴圈／工具列交互與 3D 相機強健度修復
- **依賴前置**：Task 3.64（`docs/tasks/task-3.64-exam-302-1-ui-and-kernel-remediation.md`）

---

## 一、任務目標

徹底清除在繪製與驗證 `15200-1060308 3/3 (308-3 調理機上座)` 時浮現之 **5 項核心技術債**：

1. **DEBT-308-3-01（`filletChamferMath` / `computeCurveFillet` / `sketchSolver` 之 `Line+Arc` 圓角半徑保留與 4 角 `preserveCorner` 求解修復）**：
   - 修正 `migrateCornerConstraints` 的 `preserveCorner = true` 分支誤改 `ARC` 半徑為弦長之缺陷，並根治 `Line+Arc` 連續四角倒圓角（如進料筒 `R46`/`R18` + 雙 `VERTICAL` 線段 `X=±10`）時因 `COINCIDENT` 與整曲線 `TANGENT` Jacobian 重疊／虛擬角隅遷移造成的冗餘與第 4 角過定義衝突，使預設勾選 `保留角隅約束` 亦能穩定收斂通過。
2. **DEBT-308-3-02（相切反折尖點輪廓 `X=0` 在 `makeWireFace` / `makePrism` 套用 `1.5°` 拔模之拓撲穩定化）**：
   - 解決內弧（`rIn47 = |vBot47|`）與水平底邊在 `x = 0` 形成相切反折尖點或微偏移交錯時，導致 `makeWireFaces` 非流形或 `BRepOffsetAPI_DraftAngle` 自交失敗之問題（全程遵守 `OCCTScope` 釋放），移除測試中 `xInBot = -0.8` 臨時繞道。
3. **DEBT-308-3-03（`DraftPropertyManager` 無限迴圈根治、同級面板 `useEffect` 盤點與 `SketchRibbon` 交互審視）**：
   - 鎖定 `DraftPropertyManager.tsx` `selectedSubShapes` `useEffect` 防無限更新修復並補齊單元測試；同級盤點其他 `*PropertyManager.tsx` 無類似迴圈；檢視 `SketchRibbon` 修改工具點擊行為避免二次點擊意外退回 `SELECT` 或殘留選取干擾。
4. **DEBT-308-3-04（`makeThickSolid` 坍縮圓角退讓與 `datumPlanes` `1e-12` 精度回歸鎖定）**：
   - 為本次引入的 `findCollapsingFilletFaces` / `shellWithCollapsingFilletDefeatureFallback`（`makeThickSolid.ts`）與 `cleanZero` `1e-12` 精度修正（`datumPlanes.ts`）補齊專門回歸測試與 `OCCTScope` 零洩漏驗證。
5. **DEBT-308-3-05（3D 動態旋轉支點視角保護與 E2E 測試去繞道復核）**：
   - 審視 `CADViewport` / `ViewportController` 與 `exam-308-3-upper-housing.spec.ts` / `fullUiCadHelper.ts` 鏡頭旋轉與邊線點選穩定性，清理 E2E 測試中的臨時繞道並全程通過雙重 STEP 驗收。

---

## 二、修改與新增檔案邊界

- `docs/tasks/task-3.65-exam-308-3-remediation.md` [NEW]
- `FreeWebCad/src/viewport/tools/fillet/filletChamferMath.ts` [EDIT]
- `FreeWebCad/src/viewport/tools/fillet/computeCurveFillet.ts` [EDIT]
- `FreeWebCad/src/viewport/tools/FilletChamferTool.ts` [EDIT]
- `FreeWebCad/src/workers/sketch/sketchSolver.ts` [EDIT]（視求解器診斷需求）
- `FreeWebCad/src/workers/cad/operations/makeWireFace.ts` [EDIT]
- `FreeWebCad/src/workers/cad/operations/makePrism.ts` [EDIT]
- `FreeWebCad/src/workers/cad/operations/makeThickSolid.ts` [AUDIT / EDIT]
- `FreeWebCad/src/utils/datumPlanes.ts` [AUDIT / EDIT]
- `FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx` [EDIT]
- `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx` / `src/viewport/sketchOverlay/` [AUDIT / EDIT]
- `FreeWebCad/src/viewport/__tests__/filletChamfer.test.ts` [EDIT]
- `FreeWebCad/src/ui/LeftPanel/__tests__/draftPropertyManager.test.tsx`（或既有 UI 測試）[NEW / EDIT]
- `FreeWebCad/src/workers/__tests__/task365UpperHousingRemediation.occt.test.ts` [NEW]
- `FreeWebCad/e2e/exam-308-3-upper-housing.spec.ts` [EDIT]

---

## 三、驗收標準與 Self-Check Gate

1. `tsc --noEmit` 零型別錯誤。
2. `vitest run`（相關單元與 React UI 測試）＋ `vitest.occt.config.ts`（含 `task365UpperHousingRemediation.occt.test.ts` 與 `exam-308-3-headless.occt.test.ts`）全數通過。
3. Playwright 全 UI E2E `e2e/exam-308-3-upper-housing.spec.ts` 全數通過雙重 STEP 驗收且 `0 console.error`、`0 pageerror`、`0 featureErrors`。
4. `vite build` 正式打包零錯誤。
