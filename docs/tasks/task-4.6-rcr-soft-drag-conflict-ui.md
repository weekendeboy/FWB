# Task 4.6 — 連通分量拆解、剛體叢集約簡 (RCR)、60 FPS Soft-Target 拖曳與衝突高亮 UI

- **所屬階段**：Phase 4B（閉環運動學、干涉與動態剖面）
- **狀態**：✅ 已完成（Gate 4.B 簽核）
- **前置依賴**：Task 4.5（Gate 4.A）

## 核心交付
- [`FreeWebCad/src/workers/assembly/rigidClusterReduction.ts`](../../FreeWebCad/src/workers/assembly/rigidClusterReduction.ts)：以 Union-Find 將相容 `LOCK` 剛體團摺疊為超級剛體（Super-Body），保留衝突 `LOCK` 邊交由 LM + SVD 定位。
- [`FreeWebCad/src/workers/assembly/KinematicSolver.ts`](../../FreeWebCad/src/workers/assembly/KinematicSolver.ts)：整合 RCR、拖曳子步內插（`> 0.2 * Lc`）、非抓持自由度阻尼（`1e-4`）、硬約束拋光、`dragMode` 跳過 SVD/QR 與 `preAlignMateHemisphere`。
- [`FreeWebCad/src/viewport/AssemblyDragController.ts`](../../FreeWebCad/src/viewport/AssemblyDragController.ts)：Latest-Wins Coalescing 拖曳期直寫 `Float64Array` 至 Three.js `Object3D`，零 React/Zustand 重繪。
- [`FreeWebCad/src/viewport/AssemblyRenderer.ts`](../../FreeWebCad/src/viewport/AssemblyRenderer.ts) & [`AssemblyManagerTree.tsx`](../../FreeWebCad/src/ui/LeftPanel/AssemblyManagerTree.tsx)：衝突實例玫瑰紅高亮與樹狀圖診斷橫幅（快速抑制/刪除）。

## 驗收結果
- `rcrAndDragKinematics.test.ts`：30 剛體鏈摺疊為 1 叢集（`rcrReducedVariableCount = 0`）、3D 空間曲柄滑塊與平面四連桿 360° 連續拖曳零跳支且硬約束殘差 `< 1e-8`、10 組衝突注入測試 100% 精準定位零誤報。
