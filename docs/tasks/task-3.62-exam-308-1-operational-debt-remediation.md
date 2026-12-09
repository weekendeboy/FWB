# Task 3.62: 308-1 調理機旋轉座全 UI 實作卡點與技術債系統性清零修復
# File: docs/tasks/task-3.62-exam-308-1-operational-debt-remediation.md

- **所屬階段**：Phase 3 後續品質加固（接續 Stage 8 / Task 3.61 之後）
- **任務類型**：全鏈路體驗修復與幾核心強健度補強
- **對應缺陷報告**：`docs/bugs/308-1-operational-debt-report.md`（`DEBT-308-1-01` ～ `DEBT-308-1-08`）
- **依賴前置**：Task 3.61（Gate 3.I）

---

## 一、任務目標

徹底清除在繪製與驗證 `15200-1060308 (308-1 調理機旋轉座)` 時浮現之 **8 項前端互動與幾核心技術債**：

1. **DEBT-308-1-01（`POCKET` 支援拔模角 `-60° ~ +60°`）**：
   - `FreeWebCad/src/types/features.ts`：`PocketFeature` 新增選填欄位 `draftAngle?: number`。
   - `FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx`：比照 `PadPropertyManager.tsx` 加入 `hasDraft` 核取方塊、`draftAngleExpr` 輸入欄（支援數學算式與全域變數，`Math.max(-60, Math.min(60, res.value))`），並於編輯回填、即時預覽及 confirm payload 傳遞 `draftAngle`。
   - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` 與 `FreeWebCad/src/workers/cad/cad.worker.ts`：`case 'POCKET'` 傳遞 `draftAngle: pocket.draftAngle` 與 `planeOrigin: plane.origin` 給 `makePrism(...)`。
   - `FreeWebCad/src/workers/cad/dagFingerprint.ts`：`case 'POCKET'` 加入 `pocket.draftAngle ?? 0`。
2. **DEBT-308-1-02（`BooleanPropertyManager` 排除上游已消耗工具本體）**：
   - `FreeWebCad/src/ui/LeftPanel/BooleanPropertyManager.tsx`：抽離純函式 `computeDefaultBooleanToolIds(upstreamSolidFeatures)`，掃描所有上游 `BOOLEAN`（收集其 `toolBodyFeatureIds` / `targetBodyFeatureId` 中已被合併消耗的本體）與 `SPLIT_BODY` 消耗之工具本體 ID，過濾出尚未被後續布林運算吸收的剩餘獨立本體作為 `defaultToolIds`。
3. **DEBT-308-1-03（2D 草圖微小斜邊鎖點容差收斂與自動約束完整開關）**：
   - `FreeWebCad/src/viewport/interaction/snapInference.ts`：`HORIZ_VERT_PIXEL_TOL` 由 `8` 收斂為 `6`、`HORIZ_VERT_ANGLE_TOL_RAD` 由 `2.0°` 收斂為 `0.75°`，並對無 `sketchToScreen` 情境之世界座標備援檢查亦補上斜率角度檢核（確保微斜 1° 以上的斜邊不被誤吸成水平／垂直）。
   - `FreeWebCad/src/viewport/sketchOverlay/sketchDrawToolsHandler.ts`：`LINE` 與 `RECT (3-point)` 附加 `HORIZONTAL`/`VERTICAL`/`TANGENT`/`PERPENDICULAR`/`PARALLEL` 約束前，必須檢查 `useSketchStore.getState().autoConstraintsEnabled`，並將 3-point 矩形自動推論閾值同步為 `0.75°`。
   - `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`：新增「自動約束」切換鈕，綁定 `useSketchStore` 之 `autoConstraintsEnabled` 與 `setAutoConstraintsEnabled`。
4. **DEBT-308-1-04（`Groove` / `Revolve` 智慧推論草圖 `'u-axis'`）**：
   - 新增共用純函式模組 `FreeWebCad/src/ui/LeftPanel/revolveAxisInference.ts`，匯出 `inferDefaultRevolveAxis(centerlines, regularLines, fallback)`：當無建構中心線時，若存在貼齊 `y=0`（`|start.y| < 1e-3 && |end.y| < 1e-3 && length > 1e-3`）之實線段，且全部實線頂點位於單側半平面（全 `>= -1e-3` 或全 `<= 1e-3`），則優先回傳 `'u-axis'`；否則回傳對應預設軸（`Groove` 為 `'v-axis'`、`Revolve` 為 `'axis-y'`）。
   - `GroovePropertyManager.tsx` 與 `RevolvePropertyManager.tsx` 統一引用此函式，消除重複判斷邏輯。
5. **DEBT-308-1-05（`HeadsUpViewToolbar` 標準視角方位快顯選單與 `Space` 鍵落地）**：
   - `FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx`：訂閱 `isOrientationDialogOpen` 與 `setOrientationDialogOpen`，渲染 SolidWorks 風格 7 向標準視角選單（前視圖 `FRONT`、後視圖 `BACK`、左視圖 `LEFT`、右視圖 `RIGHT`、上視圖 `TOP`、下視圖 `BOTTOM`、等角視圖 `ISOMETRIC`），點擊後派發 `CustomEvent('fwc-set-orientation', { detail: orientation })` 並關閉其他快顯選單。
   - `FreeWebCad/src/viewport/hooks/useThreeScene.ts`：掛載 `fwc-set-orientation` 事件監聽，轉交 `controller.setOrientation(orientation, true)` 執行動畫切換並於 unmount 清理監聽器。
   - 嚴格保持零空 `onClick={() => {}}`，確保通過架構審計測試。
6. **DEBT-308-1-06（OCCT 共面布林退化碎片過濾＋`DraftPropertyManager` 預覽計時器徹底清理）**：
   - `FreeWebCad/src/workers/cad/operations/booleanOps.ts`：新增並匯出 `filterDegenerateSliverSolids(oc, shape, scope, minAbsVolume = 1e-3)`：當複合形體包含至少一個主實體（`maxVol > 1.0`）且存在 `< 1e-3 mm³` 之退化小碎片時，自動濾除該退化碎片並重組清潔單實體/複合體。掛載於 `fuseShapes`、`cutShapes`、`commonShapes`、`runSingleBooleanOp` 輸出保護層。
   - `FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx`：改以 `previewTimerRef` 持有防抖計時器，於 `handleConfirm` 與 `handleCancel` 顯式執行 `clearPendingPreview()`（清除 timer 並遞增 `previewTokenRef.current`）與歸零 `setPreviewMeshPayload(null)`。
7. **DEBT-308-1-07（`PadPropertyManager` 負拔模編輯回填修正＋`CADViewport` 多選保護）**：
   - `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`：修正編輯回填時 `hasDraft` 判定條件為 `editingFeature.draftAngle !== undefined && Math.abs(editingFeature.draftAngle) > 1e-4`，使負拔模特徵再次開啟編輯面板時仍正確勾選與顯示角度。
8. **DEBT-308-1-08（E2E 輔助器補強與驗收檢查強化）**：
   - `FreeWebCad/e2e/helpers/fullUiCadHelper.ts`：
     - `StepInspectionReport` 補齊 `surfaceOfRevolution: number`（統計 `SURFACE_OF_REVOLUTION`）。
     - `CadErrorMonitor` 新增 `assertClean(): Promise<void>` 集中斷言 `pageErrors`、`consoleErrors` 與 `featureErrors` 皆為空。
     - 新增 `setStandardViewUI(page, viewLabel)` 透過 Heads-Up 工具列標準視角快顯選單切換鏡頭。
   - `FreeWebCad/e2e/exam-308-1-rotary-base.spec.ts`：改用 `await errorMonitor.assertClean()` 並維持全流程通過。

---

## 二、預期修改與新增檔案邊界

- `docs/bugs/308-1-operational-debt-report.md` [NEW]
- `docs/tasks/task-3.62-exam-308-1-operational-debt-remediation.md` [NEW]
- `docs/MASTER_PLAN.md` [EDIT]
- `FreeWebCad/src/types/features.ts` [EDIT]
- `FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx` [EDIT]
- `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx` [EDIT]
- `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` [EDIT]
- `FreeWebCad/src/workers/cad/cad.worker.ts` [EDIT]
- `FreeWebCad/src/workers/cad/dagFingerprint.ts` [EDIT]
- `FreeWebCad/src/ui/LeftPanel/BooleanPropertyManager.tsx` [EDIT]
- `FreeWebCad/src/viewport/interaction/snapInference.ts` [EDIT]
- `FreeWebCad/src/viewport/sketchOverlay/sketchDrawToolsHandler.ts` [EDIT]
- `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx` [EDIT]
- `FreeWebCad/src/ui/LeftPanel/revolveAxisInference.ts` [NEW]
- `FreeWebCad/src/ui/LeftPanel/GroovePropertyManager.tsx` [EDIT]
- `FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx` [EDIT]
- `FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx` [EDIT]
- `FreeWebCad/src/viewport/hooks/useThreeScene.ts` [EDIT]
- `FreeWebCad/src/workers/cad/operations/booleanOps.ts` [EDIT]
- `FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx` [EDIT]
- `FreeWebCad/e2e/helpers/fullUiCadHelper.ts` [EDIT]
- `FreeWebCad/e2e/exam-308-1-rotary-base.spec.ts` [EDIT]
- `FreeWebCad/src/viewport/__tests__/task362OperationalDebt.test.ts` [NEW]
- `FreeWebCad/src/workers/__tests__/task362PocketDraftAndSliver.occt.test.ts` [NEW]

---

## 三、驗收標準與 Self-Check Gate

1. `tsc --noEmit` 零型別錯誤，嚴格模式零 `any`。
2. Vitest 單元與架構測試：
   - `task362OperationalDebt.test.ts`、`exam308UiRemediation.test.ts`、`phase1To3SyntaxArchitectureAudit.test.ts`、`validateSketchAndGridSnap.test.ts`、`viewport.test.ts` 全數通過。
3. OCCT WASM 實測：
   - `task362PocketDraftAndSliver.occt.test.ts`（含 `POCKET` 正負拔模、共面退化碎片過濾、以及 WASM 記憶體零洩漏檢查）與 `exam-308-1-headless.occt.test.ts` 全數通過。
4. Playwright 全 UI E2E：
   - `e2e/exam-308-1-rotary-base.spec.ts`（搭配 `assertClean()`）全流程通過。
5. `vite build` 正式打包零錯誤，且確認 `docs/MASTER_PLAN.md` 勾選 `[x] Task 3.62`。
