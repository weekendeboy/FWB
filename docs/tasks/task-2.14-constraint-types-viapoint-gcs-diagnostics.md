# Task 2.14：約束資料契約擴充（`isActive` / `ARC_LENGTH` / `LOCK` / `BLOCK`）、Via Point 與 GCS 部分冗餘診斷核心加固

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.13 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.14：約束資料契約擴充（isActive / ARC_LENGTH / LOCK / BLOCK）、Via Point 與 GCS 部分冗餘診斷核心加固

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：草圖約束型別契約擴充 + PlaneGCS WASM 求解映射（Via Point / 弧長 / 鎖定 / 啟停用 / 部分冗餘診斷）+ 單元測試任務。
   - **零 C++ 讀取**：所有 FreeCAD C++ 標頭檔（`Constraints.h`、`GCS.h`、`SketchObject.h`）已於規劃階段完成精準點讀並完整抄錄於下方【FreeCAD 規格對照與資料契約摘要】，執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律、RAII 釋放規範與自我檢查閘門）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖資料契約、第 3.2 節 PlaneGCS 約束對應表）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（重點閱讀 Task 2.14 規格與影響範圍）
   - `FreeWebCad/src/types/sketch.ts`（閱讀 `SketchConstraintType`、`SketchConstraint`、`SketchSolveResult`）
   - `FreeWebCad/src/workers/sketch/GCSMapper.ts`（全檔閱讀，重點關注 `registerConstraints`、`mapDiagnostics`、`getTargetPoint`、`getTargetArc`）
   - `FreeWebCad/src/workers/sketch/PlaneGCSSolver.ts`（閱讀 `solve`、`has_redundant`、`has_conflicting`）
   - `FreeWebCad/src/store/useSketchStore.ts`（閱讀 `syncDrivenConstraintValues`、`toggleConstraintDriving`）
   - `FreeWebCad/src/workers/__tests__/planeGCSAllConstraints.test.ts`（參考既有約束測試結構）

---

#### 【FreeCAD 規格對照與資料契約摘要】

1. **FreeCAD `Constraints.h` (L49-L88) & `SketchObject.h` (L372-L380) 約束型別與啟停用規格**：
   - FreeCAD `ConstraintType` 核心列舉定義：
     - `AngleViaPoint = 18`（端點/交點處曲線切線夾角與正交 via point）
     - `ArcLength = 36`（圓弧弧長尺寸 $s = R \cdot \Delta\theta$）
     - `Block = 15`（圖元全參數硬鎖定，直接將圖元所有底層參數固定，不建立額外代數殘差方程式）
     - `Lock`（座標鎖定，將點鎖定於指定 $(x, y)$ 座標）
   - **約束啟用 / 停用（`SketchObject::setActive` / `toggleActive`）**：
     - 在 `SketchConstraint` 新增選填欄位 `isActive?: boolean`（預設 `true`；當 `isActive === false` 時代表該約束被停用/抑制）。
     - 當 `constraint.isActive === false` 時，`GCSMapper.registerConstraints` 與 `detectSemanticContradictions` 必須直接跳過該約束（如同從動尺寸不送入 GCS 方程式），從而釋放其限制的自由度（DOF），但保留該約束物件與數值供隨時重新啟用。

2. **FreeCAD `GCS.h` (L273-L370, L640-L688) & `@salusoft89/planegcs` WASM 綁定簽章對照**：
   - **`ARC_LENGTH`（圓弧弧長尺寸）**：
     - `@salusoft89/planegcs` 已原生導出：`sys.add_constraint_arc_length(a: Arc, dist_param_i: number, tagId: number, driving: boolean, scale: number): void`。
     - 針對目標 `ARC` 圖元（`targets[0]`），將 `constraint.value`（弧長 $s > 0$，單位 mm）透過 `const distParam = this.sys.push_p_param(distVal, true)` 推入，並呼叫 `this.sys.add_constraint_arc_length(arcGeom, distParam, tagId, isDriving, 1.0)`。
     - 在 `useSketchStore.ts` 的 `syncDrivenConstraintValues` 中，若 `c.type === 'ARC_LENGTH'` 且為從動尺寸（`!c.isDriving`），自動回算弧長 `c.value = arc.radius * sweepAngle`。
   - **`Via Point`（曲線與曲線透過共享點之正交 `PERPENDICULAR` 與夾角 `ANGLE`）**：
     - `@salusoft89/planegcs` 原生導出：
       - `sys.add_constraint_angle_via_point(crv1: Curve, crv2: Curve, p: Point, angle_param_i: number, tagId: number, driving: boolean, scale: number): void`
       - `sys.add_constraint_perpendicular_line2arc(p1: Point, p2: Point, a: Arc, tagId: number, driving: boolean, scale: number): void`
       - `sys.add_constraint_perpendicular_arc2line(a: Arc, p1: Point, p2: Point, tagId: number, driving: boolean, scale: number): void`
       - `sys.add_constraint_perpendicular_circle2arc(center: Point, radius_param_i: number, a: Arc, tagId: number, driving: boolean, scale: number): void`
       - `sys.add_constraint_perpendicular_arc2arc(a1: Arc, reverse1: boolean, a2: Arc, reverse2: boolean, tagId: number, driving: boolean, scale: number): void`
     - **映射規則**：
       - 在 `PERPENDICULAR` 分支中：
         1. 若 `targets.length >= 3` 且第 3 個 target 為點 `p`（Via Point），或 `targets.length === 2` 但兩目標包含 `ARC` / `CIRCLE`（例如 `LINE` 與 `ARC`、`CIRCLE` 與 `ARC`、`ARC` 與 `ARC`）：
            - 若提供了 Via Point `pt`（或兩圖元有重合端點），可優先呼叫 `this.sys.add_constraint_angle_via_point(crv1, crv2, ptGeom, halfPiParam, tagId, isDriving, 1.0)`（其中 `halfPiParam = this.sys.push_p_param(Math.PI / 2, true)`），或針對 `LINE` + `ARC` 呼叫 `add_constraint_perpendicular_line2arc`！
       - 在 `ANGLE` 分支中：
         1. 除既有雙直線 `add_constraint_l2l_angle_ll` 外，當 `targets.length >= 3`（`targets[0]` 為曲線 1、`targets[1]` 為曲線 2、`targets[2]` 為 Via Point `p`）或兩條曲線（支援 `LINE`、`CIRCLE`、`ARC`）帶有共享端點時，取得 `crv1 = this.getTargetCurve(targets[0])`、`crv2 = this.getTargetCurve(targets[1])` 與 `ptGeom`，呼叫 `this.sys.add_constraint_angle_via_point(crv1, crv2, ptGeom, angleParam, tagId, isDriving, 1.0)`。
   - **`BLOCK`（圖元全參數硬鎖定）與 `LOCK`（座標鎖定）**：
     - `BLOCK`：將目標圖元（`POINT`、`LINE`、`CIRCLE`、`ARC`、`SLOT`）在 `GCSMapper` 中對應的所有參數直接鎖定於當前數值（使用 `add_constraint_coordinate_x` / `add_constraint_coordinate_y` 或 `add_constraint_equal` 綁定固定參數 `push_p_param(currentVal, true)`），使其剩餘自由度瞬間歸零。
     - `LOCK`：將目標點（或線段端點、圓心）鎖定於 `constraint.valueX ?? currentX` 與 `constraint.valueY ?? currentY`（若僅指定單一軸或預設當前座標，則呼叫 `add_constraint_coordinate_x` 與 `add_constraint_coordinate_y`）。
   - **部分冗餘診斷（Partially Redundant Constraints）**：
     - `@salusoft89/planegcs` 原生提供 `sys.has_partially_redundant(): boolean` 與 `sys.get_partially_redundant(): IntVector`。
     - 在 `SketchSolveResult` 擴充 `partiallyRedundantConstraints?: string[]`。
     - 在 `PlaneGCSSolver.ts` 中，若 `sys.has_partially_redundant()` 為 `true`，讀取 `const partRedVec = sys.get_partially_redundant()` 並在迴圈提取後**務必呼叫 `partRedVec.delete()`** 釋放 C++ `IntVector` 記憶體，再透過 `mapper.mapDiagnostics` 映射為前端約束 ID 清單（同時併入或獨立列於 `partiallyRedundantConstraints`）。

---

#### 【實作檔案邊界與功能規格】

##### 1. `[EDIT]` `FreeWebCad/src/types/sketch.ts`
- 擴充 `SketchConstraintType`：
  - 新增 `'ARC_LENGTH' | 'LOCK' | 'BLOCK'`（保持既有 17 種約束 100% 向下相容）。
- 擴充 `SketchConstraint`：
  - 新增 `isActive?: boolean;`（預設 `true`，`false` 代表停用/抑制該約束）
  - 新增 `name?: string;`（選填，供約束自訂命名）
  - 新增 `valueX?: number; valueY?: number;`（選填，供 `LOCK` 指定鎖定座標）
- 擴充 `SketchSolveResult`：
  - 新增 `partiallyRedundantConstraints?: string[];`

##### 2. `[EDIT]` `FreeWebCad/src/workers/sketch/GCSMapper.ts`
- 在 `registerConstraints` 與 `detectSemanticContradictions` 開頭檢查：
  - `if (constraint.isActive === false || !constraint.isDriving) continue;`
- 新增輔助方法 `getTargetCurve(target: ConstraintTarget): GcsLine | GcsCircle | GcsArc | null`：
  - 依序嘗試回傳 `getTargetLine(target) ?? getTargetArc(target) ?? getTargetCircle(target)`。
- 實作 `case 'ARC_LENGTH':`：
  - 取得 `arcGeom = this.getTargetArc(targets[0])`，將 `distVal = Math.max(1e-6, constraint.value ?? 0)` 推入 `distParam = this.sys.push_p_param(distVal, true)`，呼叫 `this.sys.add_constraint_arc_length(arcGeom, distParam, tagId, isDriving, 1.0)`。
- 擴充 `case 'PERPENDICULAR':` 與 `case 'ANGLE':`：
  - 支援曲線與曲線（`LINE` / `ARC` / `CIRCLE`）透過第 3 個點目標（Via Point）或重合端點呼叫 `add_constraint_angle_via_point` / `add_constraint_perpendicular_line2arc`。
- 實作 `case 'LOCK':` 與 `case 'BLOCK':`：
  - `LOCK`：針對目標點綁定 `add_constraint_coordinate_x` 與 `add_constraint_coordinate_y`。
  - `BLOCK`：針對目標圖元（`POINT`、`LINE`、`CIRCLE`、`ARC`、`SLOT`）的所有自由參數（如圓心、半徑、起終點角度与座標）建立固定值約束，完全凍結該圖元。
- 擴充 `mapDiagnostics(conflictingTags, redundantTags, partiallyRedundantTags)`：
  - 轉換並回傳 `{ conflictingConstraints, redundantConstraints, partiallyRedundantConstraints }`。

##### 3. `[EDIT]` `FreeWebCad/src/workers/sketch/PlaneGCSSolver.ts` & `FreeWebCad/src/store/useSketchStore.ts`
- 在 `PlaneGCSSolver.ts`：
  - 檢查 `if (sys.has_partially_redundant())`，提取 `partiallyRedundantTags` 並呼叫 `vec.delete()`。
  - 將 `partiallyRedundantConstraints` 寫入 `SketchSolveResult` 回傳。
- 在 `useSketchStore.ts`：
  - 在 `SketchState` 新增 `partiallyRedundantConstraintIds: string[]`。
  - 新增 Action `toggleConstraintActive: (id: string) => Promise<void>`（切換 `c.isActive = c.isActive === false ? true : false`，儲存快照並重新呼叫 `solveSketch()`）。
  - 在 `syncDrivenConstraintValues` 補齊 `ARC_LENGTH` 從動尺寸回算。

##### 4. `[EDIT]` `FreeWebCad/src/workers/__tests__/planeGCSAllConstraints.test.ts`
- 新增真實 `@salusoft89/planegcs` WASM 測試案例：
  1. **`isActive = false` 約束停用與重啟測試**：驗證停用水平或距離約束後 DOF 立即增加且圖元可自由移動；重新設為 `isActive = true` 後恢復完全約束。
  2. **`ARC_LENGTH` 圓弧弧長約束測試**：固定圓心與起點角度及半徑 $R = 10$，設定 `ARC_LENGTH` 為 $5\pi \approx 15.707963$，驗證求解後圓弧張角精確收斂至 $\frac{\pi}{2}$（90°），誤差 $< 10^{-5}$。
  3. **Via Point `PERPENDICULAR` 與 `ANGLE` 測試**：驗證直線與圓弧在交點處透過 Via Point 建立正交（90°）與指定切線夾角（如 45°）後 `status === 'SOLVED'` 且幾何切線向量夾角誤差 $< 10^{-4}\text{ rad}$。
  4. **`BLOCK` 與 `LOCK` 約束測試**：驗證對未約束的 `LINE`、`CIRCLE`、`ARC` 施加 `BLOCK` 後 DOF 歸零且拖曳其他相連圖元時被 Block 的圖元座標紋絲不動（誤差 $< 10^{-7}$）。
  5. **`partiallyRedundantConstraints` 診斷測試**：驗證在部分冗餘約束情境下 `PlaneGCSSolver` 正確捕獲並回傳 ID 且無 WASM 記憶體洩漏。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含擴充後之 `planeGCSAllConstraints.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個 PlaneGCS WASM 綁定或收斂問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報。
```
