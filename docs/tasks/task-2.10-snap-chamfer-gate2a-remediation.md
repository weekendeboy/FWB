# Task 2.10：Zero Fake Snap 完形（`ON_ENTITY` / `QUADRANT`）、倒角 `ANGLE_DISTANCE` 真實約束與 Gate 2.A 完整驗收測試

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.9 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.10：Zero Fake Snap 完形（ON_ENTITY / QUADRANT）、倒角 ANGLE_DISTANCE 真實約束與 Gate 2.A 完整驗收測試

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：前端草圖吸附推論與倒角幾何/約束建立 + PlaneGCS 單元測試任務。
   - **零 C++ 讀取**：所有 FreeCAD C++ 標頭檔（`Constraints.h`、`GCS.h`、`SketchObject.h`）已於規劃階段完成精準點讀並完整抄錄於下方【FreeCAD 規格對照與資料契約摘要】，執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 下的任何 `.h` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與自我檢查閘門）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖資料契約、第 3.2 節 PlaneGCS 約束對應表）
   - `docs/PHASE3_PRECHECK_AGENT_CHECKLIST.md`（重點閱讀第 2.1、2.2、2.3、3.1 節與第 8 節 Gate 2.A）
   - `FreeWebCad/src/store/useSketchStore.ts`（重點閱讀 `SnapType`、`SnapInference` 型別定義）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（重點閱讀 `buildSnapConstraintsForPoint`、`findSnapInference`、`drawSnapIndicator` 與圓角/倒角提交邏輯）
   - `FreeWebCad/src/viewport/tools/FilletChamferTool.ts`（重點閱讀 `computeFillet`、`computeChamfer`）
   - `FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx`（重點閱讀 `applySelectedAction` 與 `ANGLE_DISTANCE` 模式）
   - `FreeWebCad/src/workers/sketch/GCSMapper.ts`（唯讀確認 `POINT_ON_CURVE`、`HORIZONTAL`、`VERTICAL`、`ANGLE` 的 `subIndex` 與參數綁定規則）

---

#### 【FreeCAD 規格對照與資料契約摘要】

1. **FreeCAD `Constraints.h` (L49-L120) & `GCS.h` (L273-L688) 吸附與象限點約束語意**：
   - **`ON_ENTITY`（點在曲線/線段上，`ConstraintType::PointOnLine = 6` / `PointOnCircle` / `PointOnArc`）**：
     - 當游標吸附至直線（`LINE`）、圓（`CIRCLE`）或圓弧（`ARC`）曲線本體（且未命中端點、中點、圓心或四象限點）時，建立 `POINT_ON_CURVE` 約束：
       ```ts
       {
         id: crypto.randomUUID(),
         type: 'POINT_ON_CURVE',
         targets: [pointTarget, { entityId: snap.targetEntityId, subIndex: -1 }],
         isDriving: true,
       }
       ```
     - 若呼叫端傳入 `onCurveOnly = true`（例如繪製圓時以圓周接觸目標圖元），則維持既有 `TANGENT` 約束邏輯。
   - **`QUADRANT`（圓/圓弧四象限點：0° 右、90° 上、180° 左、270° 下）**：
     - 在 PlaneGCS 中，單一 `POINT_ON_CURVE` 僅扣除 `1 DOF`（點可沿圓周滑動）。要將點永久鎖死在圓或圓弧的象限位置（扣除 `2 DOF` 且零冗餘衝突），必須同時建立 **2 條正交約束**：
       1. `POINT_ON_CURVE`：`targets: [pointTarget, { entityId: snap.targetEntityId, subIndex: -1 }]`（鎖定半徑距離 `-1 DOF`）。
       2. 軸向對齊圓心（`subIndex: 2`）：
          - 當象限為 **90°（頂部 `(cx, cy + r)`）或 270°（底部 `(cx, cy - r)`）** 時，該點與圓心的 X 座標相等（垂直對齊），建立 `VERTICAL` 約束：
            `targets: [pointTarget, { entityId: snap.targetEntityId, subIndex: 2 }]`（對應 `GCS::addConstraintVertical(p1, p2)` 即 `p.x == center.x`，`-1 DOF`）。
          - 當象限為 **0°（右側 `(cx + r, cy)`）或 180°（左側 `(cx - r, cy)`）** 時，該點與圓心的 Y 座標相等（水平對齊），建立 `HORIZONTAL` 約束：
            `targets: [pointTarget, { entityId: snap.targetEntityId, subIndex: 2 }]`（對應 `GCS::addConstraintHorizontal(p1, p2)` 即 `p.y == center.y`，`-1 DOF`）。
     - 若目標為 `ARC`，僅當該象限角 $\theta \in \{0, \frac{\pi}{2}, \pi, \frac{3\pi}{2}\}$ 落在圓弧逆時針掃掠範圍 `[startAngle, endAngle]` 內時，才觸發 `QUADRANT` 吸附。

2. **FreeCAD `SketchObject.h` (L449-L502) & `GCS.h` (L358-L370) 倒角 `ANGLE_DISTANCE` 約束與原子回滾規格**：
   - **幾何裁切點計算（支援任意兩線夾角 $\theta$）**：
     - 設 `line1` 自交點 $P$ 指向保留端的單位向量為 $\hat{u}_1$，`line2` 自交點 $P$ 指向保留端的單位向量為 $\hat{u}_2$，兩線夾角 $\theta = \arccos(\text{clamp}(\hat{u}_1 \cdot \hat{u}_2, -1, 1)) \in (0, \pi)$。
     - 在 `ANGLE_DISTANCE` 模式下，使用者輸入距離 $d_1 > 0$（沿 `line1` 裁切距離）與倒角角度 $\alpha_{\text{deg}} \in (0^\circ, 180^\circ - \theta_{\text{deg}})$（倒角斜線與 `line1` 在角隅三角形內的夾角 $\alpha = \alpha_{\text{deg}} \cdot \frac{\pi}{180}$）：
       - 必須驗證 $\alpha > 10^{-4}$ 且 $\theta + \alpha < \pi - 10^{-4}$；若超出幾何可行範圍則拋出明確錯誤。
       - 依據三角形正弦定理（Law of Sines），角隅三角形 $\triangle P T_1 T_2$ 中，$\angle T_1 P T_2 = \theta$，$\angle P T_1 T_2 = \alpha$，則第三角 $\angle P T_2 T_1 = \pi - (\theta + \alpha)$，故沿 `line2` 的裁切距離 $d_2$ 為：
         $$d_2 = d_1 \cdot \frac{\sin(\alpha)}{\sin(\theta + \alpha)}$$
         （特例驗證：當兩線正交 $\theta = 90^\circ$ 時，$\sin(90^\circ + \alpha) = \cos(\alpha)$，恰退化為 $d_2 = d_1 \tan(\alpha)$！）
   - **真實 `DISTANCE` + `ANGLE` 約束建立（`DOF = 0` 無衝突）**：
     - 在 `computeChamfer` 的 `options` 擴充：
       ```ts
       export interface ChamferOptions {
         preserveCorner?: boolean;
         mode?: 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE';
         angleDeg?: number;
       }
       ```
     - 當 `options?.mode === 'ANGLE_DISTANCE'` 且提供合法 `angleDeg` 時：
       1. **距離約束（`DISTANCE`）**：
          - 若 `preserveCorner === true`：在 `virtualCornerPoint`（`subIndex: 0`）與 `line1` 裁切端點（`subIndex: l1End`）之間建立 `DISTANCE`（`value: distance1`），**不再對 `line2` 建立第二條 `DISTANCE`**（否則與 `ANGLE` 形成過約束！）。
          - 若 `preserveCorner === false`：在 `newChamferLine` 本體（`targets: [{ entityId: chamferLineId, subIndex: -1 }]`）建立長度 `DISTANCE`（`value: Math.hypot(T2.x - T1.x, T2.y - T1.y)`），或對 `line1` 建立等效無衝突距離約束。
       2. **角度約束（`ANGLE`）**：
          - `GCSMapper.ts` 的 `ANGLE` 約束呼叫 `sys.add_constraint_l2l_angle_ll(l1, l2, angleParam, tagId, isDriving, 1.0)`，其內部定義為直線 1 方向向量 $\vec{v}_1 = (p_{1,\text{end}} - p_{1,\text{start}})$ 與直線 2 方向向量 $\vec{v}_2 = (p_{2,\text{end}} - p_{2,\text{start}})$ 的有向夾角。
          - 為確保 PlaneGCS 求解器在代入 `ANGLE` 約束時**零跳變、零翻轉且 100% 收斂**，建立 `ANGLE` 約束（`targets: [{ entityId: line1.id, subIndex: -1 }, { entityId: chamferLineId, subIndex: -1 }]`）時，必須根據裁切後 `updatedLine1` 的向量 $(x_2 - x_1, y_2 - y_1)$ 與 `newChamferLine` 的向量 $(T_2.x - T_1.x, T_2.y - T_1.y)$ 計算與 `GCSMapper` 一致的初始正夾角（或統一 `newChamferLine` 起終點方向使夾角精確等於 `angleDeg` 或 `180 - angleDeg`），確保代入 `solveSketch()` 後 `status === 'SOLVED'`、`conflictingConstraints.length === 0`、且當兩原邊完全固定時 `dof === 0`！
   - **圓角与倒角失敗原子回滾保護**：
     - 在 `FilletPropertyPanel.tsx` 與 `SketchOverlay.tsx` 執行圓角/倒角時：
       1. 先呼叫 `pushSketchSnapshot()` 記錄操作前完整草圖狀態。
       2. 若 `computeFillet` / `computeChamfer` 拋出例外，或隨後 `const res = await solveSketch()` 回傳 `res.status === 'FAILED' || res.status === 'OVER_CONSTRAINED' || res.conflictingConstraints.length > 0`，必須立即呼叫 `undoSketch()` + `await solveSketch()` 100% 還原至操作前快照，並透過 `setStatusMessage` 顯示錯誤原因。

---

#### 【實作檔案邊界與功能規格】

##### 1. `[EDIT]` `FreeWebCad/src/store/useSketchStore.ts`
- 擴充 `SnapType` 與 `SnapInference`：
  ```ts
  export type SnapType =
    | 'ORIGIN'
    | 'ENDPOINT'
    | 'MIDPOINT'
    | 'CENTER'
    | 'INTERSECTION'
    | 'GRID'
    | 'ON_ENTITY'
    | 'QUADRANT';

  export interface SnapInference {
    point: Point2D;
    type: SnapType;
    targetEntityId?: string;
    targetSubIndex?: number;
    secondaryEntityId?: string;
    quadrantAxis?: 'HORIZONTAL' | 'VERTICAL';
    guideHorizontal?: boolean;
    guideVertical?: boolean;
  }
  ```

##### 2. `[EDIT]` `FreeWebCad/src/viewport/SketchOverlay.tsx`
- **擴充 `findSnapInference`**：
  - 在檢測完 `ORIGIN`、`ENDPOINT`、`CENTER`、`MIDPOINT` 後，且在 `INTERSECTION` / `GRID` 之前或適當優先序：
    1. **檢測 `QUADRANT`（優先於一般 `ON_ENTITY`）**：
       - 走訪所有 `CIRCLE` 與 `ARC`：計算四個象限點：
         - `0` rad：`(cx + r, cy)`，`quadrantAxis: 'HORIZONTAL'`（與圓心水平對齊 $y = cy$）
         - `π/2` rad：`(cx, cy + r)`，`quadrantAxis: 'VERTICAL'`（與圓心垂直對齊 $x = cx$）
         - `π` rad：`(cx - r, cy)`，`quadrantAxis: 'HORIZONTAL'`（與圓心水平對齊 $y = cy$）
         - `3π/2` rad：`(cx, cy - r)`，`quadrantAxis: 'VERTICAL'`（與圓心垂直對齊 $x = cx$）
       - 對 `ARC`，檢查該象限角度是否落在 `isAngleBetweenCCW(angle, arc.startAngle, arc.endAngle)` 範圍內（且與起終點距離 `> 1e-4` 以免搶奪 `ENDPOINT`）。
       - 若游標與象限點的距離 `< thresholdWorld`，回傳 `type: 'QUADRANT'`、`targetEntityId: entity.id`、`targetSubIndex: 2`、`quadrantAxis`。
    2. **檢測 `ON_ENTITY`**：
       - 走訪所有 `LINE`、`CIRCLE`、`ARC`：計算游標在圖元上的最近投影點 `projPoint`：
         - `LINE`：線段內投影參數 $t \in (0.02, 0.98)$ 上的最近點。
         - `CIRCLE`：圓周上最近點 $(cx + r \cos\theta, cy + r \sin\theta)$。
         - `ARC`：當 $\theta$ 落在 `isAngleBetweenCCW(theta, arc.startAngle, arc.endAngle)` 內時，圓弧上最近點。
       - 若距離 `< thresholdWorld`，回傳 `type: 'ON_ENTITY'`、`point: projPoint`、`targetEntityId: entity.id`。
- **擴充 `buildSnapConstraintsForPoint`（匯出供單元測試直接驗證）**：
  - 將 `buildSnapConstraintsForPoint` 加上 `export`（以及 `findSnapInference` 加上 `export` 供單元測試直接呼叫）。
  - 補齊 `snap.type === 'ON_ENTITY'` 與 `snap.type === 'QUADRANT'` 分支：
    - `ON_ENTITY`：若 `onCurveOnly` 為 `true` 則建立 `TANGENT`，否則建立 `POINT_ON_CURVE`（`[target, { entityId: snap.targetEntityId, subIndex: -1 }]`）。
    - `QUADRANT`：若 `onCurveOnly` 為 `true` 則建立 `TANGENT`；否則同時回傳 2 條約束：
      1. `POINT_ON_CURVE`：`[target, { entityId: snap.targetEntityId, subIndex: -1 }]`
      2. `snap.quadrantAxis === 'VERTICAL' ? 'VERTICAL' : 'HORIZONTAL'`：`[target, { entityId: snap.targetEntityId, subIndex: 2 }]`
- **擴充 `drawSnapIndicator`**：
  - 為 `QUADRANT`（菱形 + 十字記號 + `"Quadrant"` 標籤）與 `ON_ENTITY`（沙漏/貼合圓點記號 + `"On Entity"` 標籤）繪製清晰 SolidWorks 黃色吸附徽章。
- **補齊 `SketchOverlay.tsx` 內圓角/倒角提交的原子回滾保護**：
  - 在 `SketchOverlay.tsx` 執行圓角/倒角並呼叫 `solveSketch()` 後，檢查求解結果，若 `res.status === 'FAILED' || res.status === 'OVER_CONSTRAINED' || res.conflictingConstraints.length > 0` 則呼叫 `undoSketch()` + `await solveSketch()` 回滾。

##### 3. `[EDIT]` `FreeWebCad/src/viewport/tools/FilletChamferTool.ts` & `FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx`
- 在 `FilletChamferTool.ts` 擴充 `computeChamfer` 支援 `options?: { preserveCorner?: boolean; mode?: 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE'; angleDeg?: number }`：
  - 實作任意兩線夾角 $\theta$ 下的正弦定理 $d_2 = d_1 \frac{\sin(\alpha)}{\sin(\theta + \alpha)}$ 裁切點計算。
  - 在 `ANGLE_DISTANCE` 模式下產出 `DISTANCE` + `ANGLE` 約束，並確保 `ANGLE` 約束的 `value` 與兩直線向量方向完全匹配（零翻轉、零衝突）。
- 在 `FilletPropertyPanel.tsx` 的 `applySelectedAction` 中：
  - 將 `chamferMode === 'ANGLE_DISTANCE'` 轉為呼叫 `computeChamfer(e1, e2, d1, d2, activeSketch.constraints, { preserveCorner, mode: chamferMode, angleDeg })`。
  - 加入 `solveSketch()` 後的衝突檢查與 `undoSketch()` 原子回滾保護。

##### 4. `[NEW]` `FreeWebCad/src/viewport/__tests__/snapAndChamferGate2A.test.ts`
- 使用真實 `@salusoft89/planegcs` WASM（透過 `initPlanegcsWasm` + `solveSketchWithGCS`）完整驗證並覆蓋 `PHASE3_PRECHECK_AGENT_CHECKLIST.md` Gate 2.A 所有測試缺口：
  1. **全類型 Snap 建立與拖曳保持測試**：
     - 測試 `ORIGIN`、`ENDPOINT`、`MIDPOINT`、`CENTER`、`ON_ENTITY`（點在直線/圓/圓弧上）、`QUADRANT`（圓與圓弧的 0°/90°/180°/270° 四象限點）。
     - 驗證透過 `findSnapInference` + `buildSnapConstraintsForPoint` 產生的約束經 PlaneGCS 求解後 `status === 'SOLVED'`、DOF 正確扣除（`ON_ENTITY` `-1 DOF`、`QUADRANT` `-2 DOF`），且改變圓心位置或圓半徑再重新求解後，吸附在 `QUADRANT` 的線段端點依然精確位於新的象限點 `(cx ± r, cy)` / `(cx, cy ± r)`（誤差 `< 1e-5`）！
  2. **倒角 `ANGLE_DISTANCE` 真實約束與 `DOF = 0` 測試**：
     - 測試正交（90°）與非正交（如 60°、120°）兩固定直線，執行 `computeChamfer(..., { preserveCorner: true, mode: 'ANGLE_DISTANCE', angleDeg: 30 })` 與 `preserveCorner: false`。
     - 驗證產出包含 `ANGLE` 與 `DISTANCE` 約束，經 `solveSketchWithGCS` 求解後 `status === 'SOLVED'`、`conflictingConstraints.length === 0`、`dof === 0`，且修改 `ANGLE` 約束數值（例如從 30° 改為 45°）重新求解後，倒角斜線角度與端點位置隨之精確更新！
  3. **`ARC_TANGENT`（切線弧）全象限與起終點覆蓋測試**：
     - 測試從直線起點（`subIndex: 0`）與終點（`subIndex: 1`）出發，分別繪製逆時針（CCW）與順時針（CW，`lambda < 0`）切線弧，驗證 `COINCIDENT` + `TANGENT` 約束在 PlaneGCS 中 100% `SOLVED` 且切線角連續誤差 `< 1e-4 rad`。
  4. **正多邊形（`N = 3, 4, 5, 6, 8`，內切圓 `INSCRIBED` 與外接圓 `CIRCUMSCRIBED`）求解與拖曳運動學測試**：
     - 驗證 `generateRegularPolygon` 針對 `N = 3, 4, 5, 6, 8`（內切與外接）建立後經 `solveSketchWithGCS` 求解 `status === 'SOLVED'`、`conflictingConstraints.length === 0`，當鎖定圓心、半徑與一條水平底邊時 `dof === 0`；未鎖定半徑/旋轉時透過 `dragSolve` 拖曳頂點可平滑縮放與旋轉正多邊形而不散架。
  5. **Polyline 連續線段 ⇄ 切線弧（`A` 鍵）切換與首點閉合迴路測試**：
     - 驗證 Polyline 混合直線與切線弧段，並在回到首點吸附閉合時自動建立首尾 `COINCIDENT` 形成封閉迴路，經 PlaneGCS 求解 `SOLVED` 無衝突。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含新增之 `snapAndChamferGate2A.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：所有 OCCT WASM 真實幾何測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個 PlaneGCS 約束方向或收斂問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報，嚴禁第 3 次盲目重試。
```
