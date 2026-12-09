/goal 於 Sketch Worker 整合 @salusoft89/planegcs WASM 變分求解器、建立幾何圖元與約束映射器 (GCSMapper) 及 DOF 自由度衝突診斷引擎
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.1 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及約束求解器底層數值方法與 FreeCAD 同源參數映射，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 3.2 節（草圖工作台與 `planegcs` 求解映射）與第 2.2 節（約束定義及 `SketchSolveResult`）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄之 `src/Mod/Sketcher/App/planegcs/GCS.h` 與 `src/Mod/Sketcher/App/planegcs/Constraints.h` (行號 L49-L88)，嚴禁全局檢索。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/sketch.ts
export type SketchConstraintType =
  | 'COINCIDENT' | 'HORIZONTAL' | 'VERTICAL' | 'PARALLEL' | 'PERPENDICULAR'
  | 'TANGENT' | 'CONCENTRIC' | 'EQUAL_LENGTH' | 'EQUAL_RADIUS'
  | 'DISTANCE' | 'DISTANCE_X' | 'DISTANCE_Y' | 'ANGLE' | 'FIXED'
  | 'POINT_ON_CURVE' | 'MIDPOINT' | 'SYMMETRIC';

export interface SketchSolveResult {
  status: SketchSolverStatus;
  dof: number;
  entities: Record<string, SketchEntity>;
  conflictingConstraints: string[];
  redundantConstraints: string[];
}

// planegcs 求解系統核心方法 (ARCHITECTURE_MAPPING 第 3.2 節)
// System::solve_BFGS(), System::solve_LM()
// addConstraintEqual(double* p1, double* p2, int tagId)
// addConstraintP2PDistance(Point& p1, Point& p2, double* distance, int tagId)
// addConstraintParallel(Line& l1, Line& l2, int tagId)
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **PlaneGCS WASM 求解器封裝**：
   - `[NEW] FreeWebCad/src/workers/sketch/PlaneGCSSolver.ts`：
     - 初始化並封裝 `@salusoft89/planegcs` WASM 模組實例。
     - 建立 `GCS.System` 求解系統實例，配置最大迭代次數（如 100）與收斂容許公差（$1 \times 10^{-8}$）。
     - 依據求解結果（收斂 / 不收斂）返回狀態：`FULLY_CONSTRAINED`、`UNDER_CONSTRAINED`、`OVER_CONSTRAINED`、`FAILED`。

2. **圖元與約束參數映射器 (GCSMapper)**：
   - `[NEW] FreeWebCad/src/workers/sketch/GCSMapper.ts`：
     - **參數分配**：為每個草圖圖元的浮點數座標分配連續記憶體指標（`double*`）。例如點分配 `(x, y)` 2 個參數；線分配起點與終點 4 個參數；圓分配圓心 `(cx, cy)` 與半徑 `r` 3 個參數。
     - **約束註冊**：
       - `COINCIDENT`：將目標點對點之 $X$ 與 $Y$ 座標綁定 `addConstraintEqual`。
       - `HORIZONTAL` / `VERTICAL`：限制端點 $Y$ 或 $X$ 差值為 0。
       - `PARALLEL` / `PERPENDICULAR`：綁定 `addConstraintParallel` 與 `addConstraintPerpendicular`。
       - `TANGENT`：線與圓、圓與圓之相切約束。
       - `DISTANCE` / `DISTANCE_X` / `DISTANCE_Y`：距離尺寸驅動。
       - `FIXED`：將座標設定為固定常數不參與求解變量。

3. **自由度分析與衝突診斷**：
   - 求解完畢後讀取剩餘自由度 `sys.dofs`。
   - 呼叫 `identifyConflictingRedundantConstraints()` 分析過定義或互斥之約束清單，將問題約束 ID 標註於 `conflictingConstraints` 與 `redundantConstraints`。

4. **Worker 通訊整合與 Store 更新**：
   - `[EDIT] FreeWebCad/src/workers/sketch/sketch.worker.ts`：
     - 實現 `SketchWorkerAPI.solveSketch(entities, constraints)` Comlink RPC 方法。
   - `[EDIT] FreeWebCad/src/store/useSketchStore.ts`：
     - 接收求解後的收斂頂點座標，更新畫布圖元，並在狀態列顯示目前自由度（例如「欠定義 (DOF: 2)」或「完全定義」）。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 約束求解正確性驗證：編寫單元測試驗證一組矩形加上長寬尺寸與原點重合後，DOF 降為 0 且狀態為 `FULLY_CONSTRAINED`。
2. 過定義診斷驗證：測試同一線段同時添加水平與垂直約束時，能正確回傳 `OVER_CONSTRAINED` 與衝突約束 ID。
3. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vitest run
   pnpm exec vite build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 2.2` 更新為 `[x] Task 2.2`。
6. **止損機制**：若遇 planegcs WASM 記憶體指標崩潰連續 2 次無法排除，立即停手向使用者報告。
