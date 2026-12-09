# 電腦輔助立體製圖丙級 15200-1060308（1/3 調理機旋轉座）全 UI 操作卡點與技術債報告
# File: docs/bugs/308-1-operational-debt-report.md

- **整理日期**：2026-11-24
- **關聯基準案例**：`15200-1060308 (308-1 調理機旋轉座)`
  - Headless 基準建模：`FreeWebCad/src/workers/__tests__/exam-308-1-headless.occt.test.ts`（階段一、二、三 3/3 通過）
  - 100% 全 UI Playwright E2E：`FreeWebCad/e2e/exam-308-1-rotary-base.spec.ts`
- **背景說明**：
  在以 100% 純前端 UI 完成 `308-1 調理機旋轉座` 建模（包含多段旋轉草圖、三柱肋條聯集、6-10° 側面拔模、`38.5°` 斜肩伸長除料凹穴、圓角群與底盤凸耳螺絲孔）的過程中，雖可藉由手動替代步驟（例如改用 `PAD` + `BOOLEAN` 切割、暫關 StatusBar `Snap`、改選 World 軸或自行軌道旋轉視角）完成該題驗收，但過程中具體暴露了 **8 項影響真實工程操作流暢度與幾何強健性的技術債（`DEBT-308-1-01` ～ `DEBT-308-1-08`）**。
  為貫徹 SolidWorks 對齊體驗與「一題一突破、全庫舉一反三」原則，特建立本報告並發起 **`Task 3.62`** 進行系統性清零修補。

---

## 一、技術債清單總覽

| 編號 | 模組領域 | 問題現象與操作卡點 | 影響範圍 / 檔案 |
| :--- | :--- | :--- | :--- |
| **DEBT-308-1-01** | 3D 伸長除料 (`POCKET`) | **伸長除料缺少拔模角 (`draftAngle`) 功能與 UI 控制項**：製作斜肩內凹袋或單步驟拔模除料時，無法在 `PocketPropertyManager` 直接設定 `-60° ~ +60°` 拔模斜度（含預覽、Executor 與 DAG 指紋快取） | `src/types/features.ts`、`src/ui/LeftPanel/PocketPropertyManager.tsx`、`src/workers/cad/dagFeatureExecutor.ts`、`src/workers/cad/cad.worker.ts`、`src/workers/cad/dagFingerprint.ts` |
| **DEBT-308-1-02** | 多實體布林 (`BOOLEAN`) | **預設工具本體清單重複勾選已被上游消耗的獨立本體**：建立多組不合併凸塊並分階段布林聯集／切割後，再開第二個 `Boolean` 面板時，`defaultToolIds` 仍會將前一步已被 `BOOLEAN` / `SPLIT_BODY` 併合吃掉的工具特徵預設勾選 | `src/ui/LeftPanel/BooleanPropertyManager.tsx` |
| **DEBT-308-1-03** | 2D 草圖繪製鎖點與約束 | **微傾斜邊遭水平／垂直強制吸附鎖平＋缺少 Ribbon「自動約束」快速切換鈕**：繪製接近水平／垂直但實為 1°~1.9° 微斜線（如旋轉外廓斜壁、拔模斜線）時，舊版 `HORIZ_VERT_ANGLE_TOL_RAD = 2.0°` 直接將端點吸附拉平並塞入 `[H]`/`[V]` 約束；且僅 `StatusBar` 有小圖示可關閉自動約束，草圖 Ribbon 無按鈕、`sketchDrawToolsHandler` 亦未完整遵守開關 | `src/viewport/interaction/snapInference.ts`、`src/viewport/sketchOverlay/sketchDrawToolsHandler.ts`、`src/ui/CommandManager/SketchRibbon.tsx` |
| **DEBT-308-1-04** | 旋轉 (`REVOLVE` / `GROOVE`) 預設軸線 | **無建構中心線時未智慧推論草圖主軸 (`u-axis`)**：許多圖紙會用閉合輪廓的一條實線邊貼齊原點水平軸 (`y=0`) 並全輪廓位於單側 (`y >= 0` 或 `y <= 0`)，但 `GroovePropertyManager` 與 `RevolvePropertyManager` 未自動偵測此拓撲，導致無建構線時分別死板預設為 `'v-axis'` 或 `'axis-y'`，造成旋轉成錯軸或自交報錯 | `src/ui/LeftPanel/GroovePropertyManager.tsx`、`src/ui/LeftPanel/RevolvePropertyManager.tsx`（共用 `revolveAxisInference.ts`） |
| **DEBT-308-1-05** | 視埠導覽 UI (`Space` / Heads-Up) | **視角方位快顯選單未落地實作**：`useUIStore` 已定義 `isOrientationDialogOpen`、`hotkeys.ts` 按 `Space` 會切換該狀態、`HeadsUpViewToolbar` 也有按鈕，但畫面完全沒有渲染前／後／左／右／上／下／等角快顯選單，導致全 UI 測試與使用者無法透過工具列或空白鍵點擊標準視角 | `src/viewport/HeadsUpViewToolbar.tsx`、`src/viewport/hooks/useThreeScene.ts` |
| **DEBT-308-1-06** | OCCT 布林碎片＆拔模預覽競態 | **(A) 共面布林運算偶發殘留極微碎片 (`volume < 1e-3 mm³`)**：旋轉體／柱體共面切割後偶見多餘退化碎片 (`SOLIDS > 1`)；**(B) 拔模預覽防抖未於 Confirm/Cancel 取消**：`DraftPropertyManager` 雖已加 150ms 防抖與 token，但按下確定／取消當下未清除待發送計時器與推進 token，容易在關閉後仍排程無效預覽 RPC | `src/workers/cad/operations/booleanOps.ts`、`src/ui/LeftPanel/DraftPropertyManager.tsx` |
| **DEBT-308-1-07** | `PAD` 負拔模回填與多面拾取 | **`PadPropertyManager` 已開放 `-60° ~ +60°`，惟編輯既有負拔模特徵時 `hasDraft` 判斷誤濾負值**：`editingFeature.draftAngle > 0` 會導致負角度重開編輯面板時勾選框失效；另需固化 `CADViewport` 對 `'DRAFT'` 多面選取路徑之保護 | `src/ui/LeftPanel/PadPropertyManager.tsx`、`src/viewport/CADViewport.tsx` |
| **DEBT-308-1-08** | E2E 工具鏈與 STEP 解析完備度 | **`fullUiCadHelper.ts` 缺少 `surfaceOfRevolution` 計數與 `assertClean()`，且缺 `setStandardViewUI`**：OCCT 旋轉面有時輸出 `SURFACE_OF_REVOLUTION` 而非 `TOROIDAL_SURFACE`，加上各 `.spec.ts` 需手動逐行比對 `errorMonitor` 三項空陣列與無法經由標準視角選單切鏡頭 | `e2e/helpers/fullUiCadHelper.ts`、`e2e/exam-308-1-rotary-base.spec.ts` |

---

## 二、排查脈絡與根因摘要

1. **`DEBT-308-1-01`（POCKET 缺拔模）**：
   `makePrism.ts` 底層已完整支援 `draftAngle`（透過 `BRepOffsetAPI_DraftAngle_2`）且 `PadFeature` 已掛載 `draftAngle`；但 `PocketFeature` 型別、UI (`PocketPropertyManager`)、`dagFeatureExecutor` (`case 'POCKET'`)、`cad.worker.ts` 預覽分支與 `dagFingerprint` 皆未接通該欄位，形成 `Pad` 與 `Pocket` 功能不對稱。
2. **`DEBT-308-1-02`（Boolean 工具重複選取）**：
   `BooleanPropertyManager` 計算 `defaultToolIds` 時，僅搜尋上游具備 `mergeSolids === false` 或 `IMPORTED_SOLID` 的特徵，卻未檢查這些特徵是否已被介於其後的上游 `BOOLEAN`（`targetBodyFeatureId` / `toolBodyFeatureIds`）或 `SPLIT_BODY` 消耗，導致第二次開啟 `Boolean` 時誤將舊工具本體再帶入清單。
3. **`DEBT-308-1-03`（2D 鎖點容差過大與自動約束開關未統一）**：
   `snapInference.ts` 中 `HORIZ_VERT_ANGLE_TOL_RAD = (2.0 * Math.PI) / 180` 與 `HORIZ_VERT_PIXEL_TOL = 8` 在高解析或局部放大不足時範圍過寬；且 `sketchDrawToolsHandler.ts` 在推送 `HORIZONTAL` / `VERTICAL` / `TANGENT` / `PERPENDICULAR` / `PARALLEL` 時未檢查 `useSketchStore.getState().autoConstraintsEnabled`，導致就算關閉自動約束仍可能產生幾何推論約束，且 `SketchRibbon.tsx` 也缺乏顯眼的切換鈕。
4. **`DEBT-308-1-04`（旋轉預設軸線推論盲區）**：
   無中心建構線時，既有邏輯不掃描 `regularLines` 是否有一條貼齊 `y=0`（且全輪廓集中在 `y >= 0` 或 `y <= 0` 半平面），錯失 SolidWorks 常見以水平實底線當旋轉軸之直覺推論。
5. **`DEBT-308-1-05`（標準視角方位選單遺失）**：
   架構設計時已在 `useUIStore` 與 `hotkeys.ts` 建立 `isOrientationDialogOpen` 與 `Space` 快捷鍵，並在 `ViewportController` 寫好 `setOrientation(orientation, true)`，唯獨 `HeadsUpViewToolbar.tsx` 最後未掛載對應彈出選單與派發視角切換事件給 `useThreeScene.ts`。
6. **`DEBT-308-1-06`（共面碎片與預覽計時器）**：
   `booleanOps.ts` 完成布林後直接回傳形體；當存在一個極大主體（`> 1.0 mm³`）與極微小退化共面碎片（`< 1e-3 mm³`）時未過濾清理。`DraftPropertyManager.tsx` 關閉前則需明確 `clearTimeout` 與推進 `previewTokenRef.current`。

---

## 三、後續行動

本報告列舉之全數 8 項技術債，納入 **[Task 3.62 任務規格書](../tasks/task-3.62-exam-308-1-operational-debt-remediation.md)** 實作修補並以單元測試、OCCT Headless 測試及 `exam-308-1-rotary-base.spec.ts` 全 UI E2E 驗證閉環收斂。
