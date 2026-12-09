# Task 3.63: 308-2 調理機旋轉切刀全 UI 技術債清零修復（放樣除料共面退化與三點弧誤吸附）
# File: docs/tasks/task-3.63-exam-308-2-loft-coplanar-and-arc-snap-remediation.md

- **所屬階段**：Phase 3 後續品質加固（接續 Task 3.62 之後）
- **任務類型**：幾何核心布林強健度補強與 2D 草圖鎖點精準度修復
- **依賴前置**：Task 3.62（`docs/tasks/task-3.62-exam-308-1-operational-debt-remediation.md`）

---

## 一、任務目標

徹底清除在繪製與驗證 `15200-1060308 2/3 (308-2 調理機旋轉切刀)` 時浮現之 **2 項核心技術債**，使 E2E 全 UI 測試無需任何座標微調繞道即可一次通過雙重 STEP 驗收：

1. **DEBT-308-2-01（`makeLoft` 放樣除料共面極薄截切退化自動 1μm 法向微偏移保護）**：
   - **問題現象**：當 `Subtractive LOFT`（`operation: 'SUBTRACT'`）之上截面位於 `Z = 0.75`（與基底實體頂面完全共面）且端面與基底斜邊共面接觸時，OCCT `BRepAlgoAPI_Cut_3` 在部分離散網格／浮點條件下會靜默回傳未切除之原實體（`featureErrors` 為空但切除體積為 `0 mm³`）。
   - **根因修復**：於 `FreeWebCad/src/workers/cad/operations/makeLoft.ts` 執行 `operation === 'SUBTRACT'` 時，比對 `baseVol`、`toolVol` 與 `resVol`。若 `toolVol > 1e-4` 但 `|resVol - baseVol| < 1e-3`（表示布林差集因共面退化失效），自動沿首末截面連線軸向以 `gp_Trsf` + `BRepBuilderAPI_Transform_2` 進行 `±0.001 mm`（1 微米）微偏移重試 `cutShapes`，並將棄置中間形體納入 `OCCTScope` 釋放。
2. **DEBT-308-2-02（`useSketchOverlayInteraction` 三點弧第 3 點 `arcStep === 2` 過濾軸線／邊線誤吸附）**：
   - **問題現象**：使用三點弧（`ARC` / `3POINT`）指定第 3 點（弧上經過點）時，若經過點靠近 `Y = 0` 或 `X = 0` 基準軸或鄰近曲線，`handlePointerMove` 仍套用 `ON_ENTITY`／軸線吸附，導致 `R55`、`R52.5` 等大圓弧曲率失真（造成 `2.5%–3.2%` 體積誤差）。
   - **根因修復**：於 `FreeWebCad/src/viewport/sketchOverlay/useSketchOverlayInteraction.ts` 抽離純函式 `filterSnapForActiveTool(...)`，當 `activeTool === 'ARC' && arcMode === '3POINT' && arcStep === 2` 時僅保留明確點位鎖點（`ENDPOINT` / `CENTER` / `ORIGIN` / `MIDPOINT`），過濾 `ON_ENTITY` 與軸線誤吸附。
3. **DEBT-308-2-03（移除 `exam-308-2-blade.spec.ts` 臨時繞道並完成全鏈路復核）**：
   - 將 `FreeWebCad/e2e/exam-308-2-blade.spec.ts` 之 `基準面5` 還原為精確 `Z = 0.75 mm`、三點弧還原為自然 `0.5` 中點參數，並通過階段一無頭測試、階段二全 UI Playwright 雙重 STEP 驗收與 `GEMINI.md` 鐵律五 Self-Check Gate。

---

## 二、修改與新增檔案邊界

- `docs/tasks/task-3.63-exam-308-2-loft-coplanar-and-arc-snap-remediation.md` [NEW]
- `FreeWebCad/src/workers/cad/operations/makeLoft.ts` [EDIT]
- `FreeWebCad/src/viewport/sketchOverlay/useSketchOverlayInteraction.ts` [EDIT]
- `FreeWebCad/src/workers/__tests__/task363LoftCoplanarAndArcSnap.occt.test.ts` [NEW]
- `FreeWebCad/e2e/exam-308-2-blade.spec.ts` [EDIT]

---

## 三、驗收標準與 Self-Check Gate

1. `tsc --noEmit` 零型別錯誤。
2. `vitest.occt.config.ts` 執行 `task363LoftCoplanarAndArcSnap.occt.test.ts` 與 `exam-308-2-headless.occt.test.ts` 全數通過。
3. Playwright 全 UI E2E `e2e/exam-308-2-blade.spec.ts`（使用精確 `Z = 0.75` 與自然 `0.5` 中點）全數通過雙重 STEP 驗收閘門。
4. `vite build` 正式打包零錯誤。
