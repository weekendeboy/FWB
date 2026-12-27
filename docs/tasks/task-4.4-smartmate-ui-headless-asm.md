# Task 4.4: SmartMate 8×8、`MatePopupToolbar`、`MatePropertyManager` 與 Headless `asm.*` API

- **階段**：Phase 4A（最小可行組合與基礎結合）
- **權威設計**：`docs/reports/phase4-assembly-architecture-research.md` §4.1, §4.3
- **範圍與交付**：
  1. `FreeWebCad/src/viewport/SmartMateManager.ts`：完整對稱 8×8 SmartMate 預判矩陣、栓孔複合結合偵測、臨時軸提示與同半球預設對齊。
  2. `FreeWebCad/src/viewport/MatePopupToolbar.tsx`：游標旁 Quick Mates 懸浮列（`Tab` 翻轉、`Lock Rotation`、數值輸入、綠勾/紅叉）。
  3. `FreeWebCad/src/ui/LeftPanel/MatePropertyManager.tsx` 與 `PropertyManager.tsx` 結合路由（對接 Confirmation Corner 與 Enter/Esc）。
  4. `FreeWebCad/src/utils/assemblyController.ts`：整合 UI / WorkerPool（含 Node 無 Worker 回退）/ 原子交易回滾 / `.wcasm` 讀寫。
  5. `FreeWebCad/src/utils/headlessAssemblyBridge.ts` 掛載 `window.fwcHeadless.asm.*`（`createAssembly`、`insertComponent`、`queryEntities`、`addMate`、`getDofReport`、`toggleFix`、`removeMate`、`exportWCASM`、`loadWCASM`）。
- **驗收**：`smartMateManager.test.ts` 與 `headlessAssemblyBridge.test.ts` 100% PASS。
