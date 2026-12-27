# Task 4.7 — 進階與機械結合 (Width / Symmetric / Limit / Gear / Screw)

- **所屬階段**：Phase 4B（閉環運動學、干涉與動態剖面）
- **狀態**：✅ 已完成（Gate 4.B 簽核）
- **前置依賴**：Task 4.6

## 核心交付
- [`FreeWebCad/src/workers/assembly/advancedMateResiduals.ts`](../../FreeWebCad/src/workers/assembly/advancedMateResiduals.ts)：
  - `WIDTH`（`CENTERED` / `FREE` / `DIMENSION` / `PERCENT`，剛性正交中平面基底）。
  - `SYMMETRIC`（三剛體 A/B/C 點對稱與鏡像法向平面對稱）。
  - `LIMIT_DISTANCE` / `LIMIT_ANGLE`（Active-Set 單/雙邊不等式與拉格朗日乘數 $\lambda$ 釋放）。
  - `GEAR` / `SCREW`（連續 Phase Unwrapping 展開角追蹤與初始參考角鎖存 `initializeMechanicalMateRef`）。
- [`MatePropertyManager.tsx`](../../FreeWebCad/src/ui/LeftPanel/MatePropertyManager.tsx)、[`MatePopupToolbar.tsx`](../../FreeWebCad/src/viewport/MatePopupToolbar.tsx)、[`assemblyController.ts`](../../FreeWebCad/src/utils/assemblyController.ts)、[`headlessAssemblyBridge.ts`](../../FreeWebCad/src/utils/headlessAssemblyBridge.ts)。

## 驗收結果
- `advancedMates.test.ts` 3/3 PASS：6 大進階結合中心差分雅可比誤差全部 `< 1e-7`；`LIMIT_DISTANCE` 撞牆鉗制與拉回即時釋放；`GEAR` 2:1 三圈與 `SCREW` 5 mm/rev 三圈（精確進給 `15.0 mm`）無跳變。
