# Task 2.21：PlaneGCS 求解器連通分量隔離 (Connected Components Isolation)、直徑尺寸契約與圓弧圓心拖曳運動學

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.20 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.21：PlaneGCS 求解器連通分量隔離、直徑尺寸契約與圓弧圓心拖曳運動學

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：WASM 幾何求解核心架構、約束資料契約與拖曳運動學任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！所有 API 與演算法完全依據 `docs/ARCHITECTURE_MAPPING.md` 與前端 TypeScript 代碼。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCT/WASM 零洩漏規範與自我檢查閘門）
   - `test-reports/phase2-audit/FAILURE_REGISTER.md`（Issue 2, 14 根因分析）
   - `test-reports/phase2-audit/WAVE2_EXTRAPOLATION_AUDIT.md`（DEF-11, DEF-13, DEF-14, DEF-17 精確定義）
   - `FreeWebCad/src/types/sketch.ts`（約束與圖元型別定義）
   - `FreeWebCad/src/workers/sketch/PlaneGCSSolver.ts`（GCS 求解器核心）
   - `FreeWebCad/src/workers/sketch/GCSMapper.ts`（PlaneGCS WASM 參數映射器）
   - `FreeWebCad/src/workers/sketch/DragKinematics.ts`（頂點與曲線拖曳求解）
   - `FreeWebCad/src/store/useSketchStore.ts`（草圖 Zustand Store）
   - `FreeWebCad/src/viewport/SmartDimensionOverlay.tsx`（智慧尺寸標註互動）
   - `FreeWebCad/src/ui/Dialogs/DimensionInputPopover.tsx` & `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`

---

#### 【核心問題與技術目標】
1. **解決 DEF-13 & DEF-14 (Issue 2 局部過定義凍結全域)**：
   - 目前 `PlaneGCSSolver.solve()` 是整張草圖「全有或全無」（Monolithic）求解。一旦草圖任一局部過定義（`OVER_CONSTRAINED`），全域 `apply_solution()` 被跳過，導致其他與衝突圖元毫無關聯的正常圖元，其尺寸標註修改無法生效，甚至觸發 Store 層連坐回滾。
   - **目標**：以圖論連通分量（Connected Components via Union-Find）對草圖圖元與啟用約束進行分組隔離求解。已收斂的子圖正常套用新座標，僅真正衝突的子圖保留原狀並回報衝突清單。
2. **解決 DEF-17 (Issue 14 圓形直徑變兩倍)**：
   - 目前標註圓形時要求輸入半徑而非直徑 `Ø`；若直接標註直徑，既有代碼將數值直接當成半徑傳入 GCS，造成直徑放大 2 倍（直徑 50 變成 100）。
   - **目標**：在約束系統引入 `'DIAMETER'`（或 `isDiameter: true`），標註圓形時預設直徑 `Ø`，輸入 50 時半徑 $r = 25$、直徑 $2r = 50$。同時在尺寸 Popover 與約束面板完整顯示 `Ø` 前綴符號。
3. **解決 DEF-11 (圓弧圓心 DragKinematics 支援)**：
   - 目前 `DragKinematics.ts` 僅支援 LINE、SLOT、CIRCLE，在拖曳圓弧時若 `subIndex === 2`（圓心）會靜默跳過，導致無法藉由拖曳圓心平移圓弧，亦無法在拖曳弧身時調整半徑。
   - **目標**：完善圓弧圓心平移與弧身半徑拖曳運動學。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── sketch.ts                                          # 擴充 SketchConstraintType 與直徑約束定義
├── workers/sketch/
│   ├── PlaneGCSSolver.ts                                  # 連通分量 Union-Find 劃分與獨立子圖求解
│   ├── GCSMapper.ts                                       # DIAMETERConstraint 映射 (r = val/2) 與 Driven 回算
│   ├── DragKinematics.ts                                  # 圓弧圓心 (subIndex: 2) 與弧線 (-1) 拖曳支援
│   └── __tests__/
│       ├── planeGCSSolver.test.ts                         # 連通分量隔離求解與直徑約束單元測試
│       └── dragKinematics.test.ts                         # 圓弧圓心與弧線拖曳單元測試
├── store/
│   └── useSketchStore.ts                                  # 支援局部求解成功與部分更新，消除全域連坐
├── viewport/
│   └── SmartDimensionOverlay.tsx                          # 圓形標註產出 DIAMETER 約束與 Ø 符號
└── ui/
    ├── Dialogs/
    │   └── DimensionInputPopover.tsx                      # 尺寸修改對話框顯示 Ø 前綴
    └── LeftPanel/
        └── SketchRelationsPanel.tsx                       # 約束管理面板直徑約束顯示與 Ø 符號
```
**⚠️ 邊界警語：本任務嚴格禁止修改 `src/viewport/SketchOverlay.tsx`！**

---

#### 【幾何、數學與演算法規格】

##### 1. 連通分量隔離求解演算法 (`PlaneGCSSolver.ts`)
- **圖的建立**：
  - 節點（Nodes）：所有有效 `entities`。
  - 邊（Edges）：所有啟用（`isActive !== false`）且為驅動（`isDriven !== true`）的 `constraints`。每條約束將其 `targets` 中涉及的 `entityId` 兩兩相連。若約束涉及點鎖定（如固定座標、鎖原點），該節點仍屬於獨立圖元，但由 GCS 直接約束。
- **Union-Find 分組**：
  - 以 Disjoint Set Union (DSU) 將所有圖元劃分成互不相交的連通子集 $\{ C_1, C_2, \dots, C_k \}$。
  - 將約束指派到對應的子集 $C_m$。
- **子圖分批求解**：
  - 對於孤立無約束圖元（$|C_i| = 1$ 且無約束），直接標記為 `UNDER_CONSTRAINED`（自由度為圖元本徵 DOF），不呼叫 GCS WASM。
  - 對於含有約束的子集 $C_m$：
    - 建立微型 GCS 系統（或在單一 GCS 系統內隔離求解）。
    - 求解該子集：若 $C_m$ 狀態為 `SOLVED` 或 `UNDER_CONSTRAINED`，將該子集內圖元的最新座標寫回（`apply_solution`）。
    - 若 $C_m$ 出現 `OVER_CONSTRAINED` 或 `FAILED`，僅保留該子集圖元的原始座標，不寫回，並將該子集的衝突約束加總至全域回報之 `conflictingConstraints`。
  - 全域 `SketchSolveResult`：
    - `entities`：所有子圖座標合併結果。
    - `status`：若任一子圖衝突，整體標記 `OVER_CONSTRAINED`，但已求解子圖座標依然更新！
    - `dof`：各子圖剩餘自由度總和。

##### 2. 直徑約束資料契約與映射 (`types/sketch.ts` & `GCSMapper.ts`)
- **型別定義**：
  - 在 `SketchConstraintType` 新增 `'DIAMETER'`（或於 `SketchConstraint` 新增 `isDiameter?: boolean`）。
  - 直徑約束之 `targets` 包含 1 個 `CIRCLE` 圖元。
- **GCSMapper 映射規格**：
  - ⚠️ **防雷條款**：**嚴禁修改既有 `case 'DISTANCE':` 對 `CIRCLE` 的半徑映射**（半徑仍直接使用 `c.value`），以保持所有既有測試 100% 向下相容！
  - 新增 `case 'DIAMETER':`：
    ```ts
    const radiusVal = c.value / 2;
    // 呼叫 GCS 的 addCircleRadius 或等價 API，半徑設為 radiusVal
    ```
  - **從動尺寸同步（`syncDrivenConstraintValues`）**：
    - 若為 `DIAMETER`，回算值必須為 $\text{value} = 2 \times \text{circle.radius}$。
- **UI 呈現規格**：
  - `SmartDimensionOverlay.tsx`：當選取單一 `CIRCLE` 圖元時，建立 `type: 'DIAMETER'` 約束，標註浮動文字格式化為 `Ø${value.toFixed(1)}`。
  - `DimensionInputPopover.tsx` 與 `SketchRelationsPanel.tsx`：若約束為 `DIAMETER`，數值輸入框前加上 `Ø` 標籤，顯示與編輯均為直徑值。

##### 3. 圓弧運動學支援 (`DragKinematics.ts`)
- **圓弧資料結構**：`ArcEntity` 包含 `center: Point2D`、`radius: number`、`startAngle: number`、`endAngle: number`。
- **`subIndex: 2`（圓心拖曳）**：
  - 計算滑鼠位移向量 $\Delta \mathbf{p} = \mathbf{p}_{\text{curr}} - \mathbf{p}_{\text{start}}$。
  - 更新圓心：$\text{center}' = \text{center} + \Delta \mathbf{p}$。
  - 起點與終點端點（`start` 與 `end`）同步平移 $\Delta \mathbf{p}$，半徑與張角保持不變。
- **`subIndex: -1`（弧身拖曳）**：
  - 計算滑鼠游標至圓心的距離 $d = \|\mathbf{p}_{\text{mouse}} - \text{center}\|$。
  - 若 $d > 10^{-3}$，更新半徑 $\text{radius}' = d$。
  - 起終點依據當前 `startAngle` 與 `endAngle` 同步外推或內縮。

---

#### 【強制自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：0 型別錯誤。
2. `npx vitest run src/workers/sketch/__tests__/planeGCSSolver.test.ts`：
   - 包含既有半徑測試與新增之「連通分量局部衝突時其他圖元尺寸縮放測試」、「圓形直徑 50 約束半徑為 25 測試」100% PASS。
3. `npx vitest run src/workers/sketch/__tests__/dragKinematics.test.ts`：圓弧圓心與弧身拖曳 100% PASS。
4. `npx vitest run`：全部單元測試全數通過（320+ passed）。
5. `npx vite build`：正式打包 0 errors。
```
