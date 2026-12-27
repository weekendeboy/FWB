# Task 4.8 — 雙階段隔離沙盒干涉檢驗與 OCCT #0032960 烘焙間隙分析

- **所屬階段**：Phase 4B（閉環運動學、干涉與動態剖面）
- **狀態**：✅ 已完成（Gate 4.B 簽核）
- **前置依賴**：Task 4.7

## 核心交付
- [`FreeWebCad/src/utils/interferenceBroadPhase.ts`](../../FreeWebCad/src/utils/interferenceBroadPhase.ts)：World AABB Sweep-and-Prune + 15 軸 OBB SAT 寬相位粗篩。
- [`FreeWebCad/src/workers/cad/assembly/interferenceKernel.ts`](../../FreeWebCad/src/workers/cad/assembly/interferenceKernel.ts)：`FwcKernelFacade.FuzzyBoolean(2, ..., SetNonDestructive=true, fuzzy=1e-4)` + 四層貼合接觸過濾（`V` 與 `t_eff = 2V/S` 雙門檻）；間隙計算採 `BRepBuilderAPI_Transform_2(..., true)` 烘焙相對矩陣移除 `TopLoc_Location`（繞過 OCCT 7.6.2 Bug `#0032960`）。
- [`FreeWebCad/src/workers/cad/interferenceSandbox.worker.ts`](../../FreeWebCad/src/workers/cad/interferenceSandbox.worker.ts) & [`interferenceSandboxPool.ts`](../../FreeWebCad/src/workers/interferenceSandboxPool.ts)：單對 4,000 ms Watchdog 硬 `terminate()` 回收與 512 MB 自動輪替。
- [`FreeWebCad/src/ui/Dialogs/InterferenceModal.tsx`](../../FreeWebCad/src/ui/Dialogs/InterferenceModal.tsx) 與 `window.fwcHeadless.asm.checkInterference`。

## 驗收結果
- `interferenceAndMass.occt.test.ts`：10 組緊貼接觸 0% 誤報、5 組重疊體積誤差 `< 0.1%`、間隙 `1.0 / 2.5 / 10.0 mm` 誤差 `< 1e-4 mm`、零 WASM Heap 增長。
- `interferenceSandboxPool.test.ts`：逾時硬擊殺並無縫重啟續算下一對。
