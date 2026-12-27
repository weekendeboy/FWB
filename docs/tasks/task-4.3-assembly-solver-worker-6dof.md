# Task 4.3: 零 WASM `Assembly Solver Worker`（8 標準結合、雙重縮放 LM 與 SVD/QR）

- **階段**：Phase 4A（最小可行組合與基礎結合）
- **權威設計**：`docs/reports/phase4-assembly-architecture-research.md` §2.1, §2.2
- **範圍與交付**：
  1. `FreeWebCad/src/workers/assembly/so3Math.ts`：`expSO3` / `logSO3`、四元數/3×3 矩陣、Cholesky（含主元消去回退）、單邊 Jacobi SVD、Householder 列主元 QR 與條件數計算。
  2. `FreeWebCad/src/workers/assembly/mateResiduals.ts`：8 大標準結合（`COINCIDENT` / `CONCENTRIC` / `PARALLEL` / `PERPENDICULAR` / `TANGENT` / `DISTANCE` / `ANGLE` / `LOCK`）雙重無因次化殘差與解析雅可比（含半球立體投影與零角奇異防護）。
  3. `FreeWebCad/src/workers/assembly/analyticalFastPath.ts`：並查集連通分量拆解與無環開鏈閉式 BFS 快解。
  4. `FreeWebCad/src/workers/assembly/KinematicSolver.ts`：混合求解管線 + 四階段 SVD 左零空間衝突見證 / 列主元 QR 冗餘診斷。
  5. `FreeWebCad/src/workers/assembly/assembly.worker.ts`（零 WASM）與 `workerPool.ts` 整合。
- **驗收**：`mateResiduals.test.ts`（8 結合解析雅可比 vs 中心差分誤差 `< 1e-7`、雙重縮放條件數 `< 50`）與 `kinematicSolver.test.ts`（栓孔 DOF、衝突定位零誤報、相容冗餘不誤報紅叉）100% PASS。
