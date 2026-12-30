---
name: tablet-exam-e2e-testing
description: >-
  Runbook for building, auditing, recording, and debugging FreeWebCAD full-UI
  tablet Playwright E2E exam specs (tablet-landscape / tablet-portrait). Use
  when writing or running *.tablet.spec.ts exams, configuring the virtual finger
  occlusion overlay, recording PW_VIDEO=on videos without wiping outputs,
  fixing tablet 2D sketch over-constraints, or resolving multi-body raycast
  occlusion and symmetric-split variable fillet edges.
---

# 平板全 UI 考題 Playwright E2E 測試與避坑手冊

## 1. 假手指遮擋覆蓋層規範（Test-Only）

- **零正式碼污染**：假手指覆蓋層僅實作於 `FreeWebCad/e2e/tablet/helpers/tabletExamHelper.ts`（純 `pointer-events: none` SVG），嚴禁修改正式 `src/`。
- **正確手勢角度**：
  - 右手單指點選固定朝右下延伸：**`rotate(-45)`（`angleDeg: -45`）**（修正先前誤用 `+45°` 造成方向顛倒）。
  - 雙指捏合／平移採左右對向：**`+40°` / `-40°`**。
- **雙重遮擋驗證**：關鍵觸控點（抽屜關係按鈕、`CadNumericKeypad`、3D 選面／選邊、雙指縮放）一律搭配程式化 `auditFingerOcclusion`（斷言 `hasCriticalOcclusion: false`），並以 `read_file` 目視覆核輸出截圖。

## 2. 完整錄影 (`PW_VIDEO=on`) 與產物隔離

- **錄影指令（Windows PowerShell 5.1，`BypassSandbox: true`）**：
  ```powershell
  Set-Location "d:\AI test\FWC\FreeWebCad"
  $env:PW_VIDEO = "on"
  & ".\node-v24.21.0-win-x64\node.exe" .\node_modules\@playwright\test\cli.js test e2e/tablet/<spec>.tablet.spec.ts --project=tablet-landscape --project=tablet-portrait --workers=1 --trace=off --reporter=line
  ```
- **跑完立刻搬移 `.webm`**：Playwright 每次開跑前都會清空 `FreeWebCad/test-results/`；測試通過後須立即將錄得的 `video.webm` 複製保留至 `FreeWebCad/test-results/tablet-<id>/<id>-tablet-<orientation>.webm`，避免後續重跑覆蓋遺失。
- **截圖與匯出隔離**：所有假手指截圖、Stage 截圖與匯出 STEP 一律寫入 `FreeWebCad/test-results/tablet-<id>/`，**嚴禁**寫入受版控的 `FreeWebCad/e2e/screenshots/`。

## 3. 雙視埠矩陣與直向取景

- **單視埠略過不動全域設定**：僅需橫向驗證之考題，於 spec 內以 `test.skip(testInfo.project.name === 'tablet-portrait', ...)` 略過，勿修改 `playwright.config.ts`。
- **直向取景防裁切（`834×1194`）**：繪圖前使用 `fitSketchPointsInTabletViewport`（搭配 `extraPoints` 納入尺寸標註點與 `minFillRatio` / `maxFillRatio`），避免寬草圖於直向畫面左右截斷。

## 4. 平板 2D 草圖與 3D 拾取避坑鐵律（301-1 實戰歸納）

1. **避免重複自動約束導致過定義**：
   - 觸控繪線常已自動建立 `HORIZONTAL` / `VERTICAL` 約束；手動施加幾何關係前先檢查目標圖元是否已有同類約束（如 `ensureVerticalRelationTabletUI`），防止 `REDUNDANT / OVER_CONSTRAINED`。
   - 離開每張關鍵草圖前以 `assertSketchFullyConstrained` 強制斷言：`dof === 0`、`conflicting === []`、`redundant === []`。
2. **掃出毛胚寬度預留餘量（避免切線擦邊不對稱）**：
   - 當掃出毛胚後續需與圓柱輪廓執行 `COMMON` 交集裁切時，掃出截面半寬須大於目標圓柱半徑（如 `SWEEP_HALF_WIDTH = 30` vs `R26`），避開 PlaneGCS 微小求解殘差造成的切線擦邊與下游圓角 `±Z` 不對稱。
3. **多本體 `MULTI_SELECT` 射線遮擋避坑（`Pad(55)` 案例）**：
   - 場上存在未合併之獨立工具實體（`mergeSolids: false`）時，對主實體執行 `Shift` 多選面必須傳入依相機視線算出的避障 `triFilterBody`（例如 `t => t.center.x > 25 || t.center.z > 13.5`），防止射線先擊中工具體並將工具體頂面誤納入 `selectedSubShapes`。
   - 進入 `SurfaceOffset` 點擊「加入已選面」後，務必斷言面板顯示之 `目標表面 (N)` 完全等於 `vf2TopFaces.length`。
4. **對稱接縫拆邊之變化半徑圓角處理**：
   - 若全約束建模使對稱弧於頂點處對稱一分為二（如 `301-1` 之 `(-26, 20, 0)` 拆為 `idx:9` 與 `idx:11`），僅在嚴格驗證「雙半弧共享頂點 `(-26, *, 0)`、長度差 `<= 0.25 mm` 且 `mid.z` 正負相對」前提下，分別於接縫端點給定峰值半徑會合（`R3 → R15` / `R15 → R3`、`SMOOTH`）。
   - **嚴禁降標**：最終面數（如 `50F`）、曲面分類（`P/C/K/T/B`）、體積誤差（`<= 2%`）、排序包圍盒（`<= 0.5 mm`）、`keypadCount` 門檻與 STEP 匯出→重讀雙重閘門一律維持 100% 嚴格不放寬。
