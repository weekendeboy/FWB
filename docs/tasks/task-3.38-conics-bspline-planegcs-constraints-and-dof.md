# Task 3.38：PlaneGCS 二維圓錐曲線與 B-Spline 約束求解映射、運動學拖曳與自由度分析器加固

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.37 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.38：PlaneGCS 二維圓錐曲線與 B-Spline 約束求解映射、運動學拖曳與自由度分析器加固

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：深耕 `@salusoft89/planegcs` WASM 求解層，建立圓錐曲線（橢圓、橢圓弧、雙曲線、雙曲弧、拋物線、拋物弧）與 B-Spline 曲線在 GCS 系統中的圖元推入映射、幾何約束橋接（點在曲線上、切線、同心、等長軸、等焦距、節點切向）、欠定義特徵點即時動態拖曳（`SpecialTag = -1`）與雅可比矩陣滿秩自由度（DOF）分析。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖契約與第 3.2 節 PlaneGCS 映射清冊）
   - `FreeWebCad/src/types/sketch.ts`（草圖圖元與約束型別）
   - `FreeWebCad/src/workers/sketch/sketchSolver.ts`（草圖約束求解調度器）
   - `FreeWebCad/src/workers/sketch/gcsWrapper.ts`（PlaneGCS WASM 封裝層）
   - `FreeWebCad/src/workers/sketch/dragHandler.ts`（滑鼠動態拖曳運動學處理器）
   - `FreeWebCad/src/workers/sketch/dofCalculator.ts`（自由度與欠定義著色分析器）

---

#### 【核心問題與技術目標】

1. **PlaneGCS WASM 圖元轉換映射（`FreeWebCad/src/workers/sketch/gcsWrapper.ts` & `sketchSolver.ts`）**：
   - 封裝 `@salusoft89/planegcs` 內建圖元類別至草圖圖元推入流程：
     - **橢圓與橢圓弧**：透過 `make_ellipse` 與 `make_arc_of_ellipse` 將 `SketchEllipseEntity` / `SketchArcOfEllipseEntity` 映射至 PlaneGCS。註冊中心點、長軸方向、長軸半徑與短軸半徑參數。
     - **雙曲線與雙曲弧**：透過 `make_hyperbola` 與 `make_arc_of_hyperbola` 映射，註冊中心點、頂點半軸、漸近線方向與參數區間。
     - **拋物線與拋物弧**：透過 `make_parabola` 與 `make_arc_of_parabola` 映射，註冊焦點、頂點、焦距與參數區間。
     - **B-Spline 曲線**：透過 `make_bspline` 映射，註冊控制點陣列（Poles）、次數（Degree）、節點向量（Knots）、多重度（Mults）與權重（Weights）。
   - 求解收斂後，將 PlaneGCS 傳回的數值解精確回填至前端圖元資料結構（更新 Center、Radii、Rotation、StartAngle/EndAngle、Poles 座標）。

2. **幾何約束與尺寸約束映射擴充（`sketchSolver.ts`）**：
   - 支援下列約束施加於圓錐曲線與 B-Spline：
     - `COINCIDENT`：端點重合（橢圓弧、雙曲弧、拋物弧之起終點，B-Spline 之起終點或控制多邊形頂點）。
     - `POINT_ON_CURVE`：點約束在橢圓、雙曲線、拋物線或 B-Spline 曲線上（呼叫 `add_constraint_point_on_ellipse`、`add_constraint_point_on_hyperbolic_arc`、`add_constraint_point_on_parabolic_arc`、`add_constraint_point_on_bspline`）。
     - `TANGENT`：直線與橢圓相切（`add_constraint_tangent_le`）、圓/弧與橢圓相切、B-Spline 節點處切線方向約束（`add_constraint_tangent_at_bspline_knot`）。
     - `CONCENTRIC`：圓/弧/橢圓間同心約束。
     - `EQUAL_RADIUS`：雙橢圓長軸或短軸等長（`add_constraint_equal_radii_ee`）、雙拋物線等焦距（`add_constraint_equal_focus`）。
     - `HORIZONTAL` / `VERTICAL`：橢圓長軸方向或特徵點對齊。
     - 尺寸約束：長軸半徑標註、短軸半徑標註、焦距尺寸標註、起終點弧度標註。

3. **欠定義圖元特徵點運動學拖曳（`dragHandler.ts`）**：
   - 支援 SolidWorks 式特徵點直接滑鼠拖曳（`SpecialTag = -1`）：
     - **拖曳橢圓中心點**：整體平移橢圓，保持尺寸與方向不變（若未固定）。
     - **拖曳長軸頂點 / 短軸頂點**：動態拉伸長/短半徑，並同步轉動橢圓旋轉角 $\theta$。
     - **拖曳焦點 (Foci)**：即時調整焦距與軸向。
     - **拖曳橢圓弧/雙曲弧/拋物弧端點**：即時滑動參數角度範圍，其他曲線主體約束維持不變。
     - **拖曳 B-Spline 控制點 (Poles)**：單一控制點連續拖曳，觸發 GCS 局部求解或即時 De Boor 演算法重新取樣，畫布平滑刷新。

4. **DOF 自由度計算與部分冗餘/衝突分析（`dofCalculator.ts`）**：
   - 建立精確自由度基礎公式：
     - 自由橢圓：5 DOF（中心 $X, Y$ + 長軸 $a$ + 短軸 $b$ + 旋轉角 $\theta$）。
     - 自由橢圓弧：7 DOF（5 + 起始角 + 結束角）。
     - 自由拋物線：4 DOF（頂點 $X, Y$ + 焦距 $p$ + 旋轉角 $\theta$）。
     - 自由雙曲線：5 DOF（中心 $X, Y$ + 實半軸 $a$ + 虛半軸 $b$ + 旋轉角 $\theta$）。
     - 自由 $n$ 階 B-Spline（$m$ 個控制點）：$2m$ DOF（若無固定節點約束）。
   - 約束依序施加時精確扣除自由度，並與 PlaneGCS 雅可比矩陣奇異值分解比對，準確識別過定義（`OVER_CONSTRAINED`）、部分冗餘（`partiallyRedundantConstraints`）與欠定義圖元著色（`entityDofMap`）。

5. **單元測試套件（`conicsAndBSplinePlaneGCS.test.ts`）**：
   - 新建 `FreeWebCad/src/workers/__tests__/conicsAndBSplinePlaneGCS.test.ts`：
     - 測試 1：未約束橢圓初始化具有 5 DOF，依序加入中心固定（-2 DOF）、水平長軸（-1 DOF）、長軸尺寸（-1 DOF）、短軸尺寸（-1 DOF）後成功達成 `FULLY_CONSTRAINED`（DOF = 0）。
     - 測試 2：橢圓與直線相切約束求解，驗證切點座標落在橢圓方程式 $\frac{x^2}{a^2} + \frac{y^2}{b^2} = 1$ 上且誤差 $< 10^{-6}$。
     - 測試 3：點在 B-Spline 曲線上之約束求解與精確收斂。
     - 測試 4：連續 20 步滑鼠拖曳長軸端點，GCS 於每步均 $< 15\text{ms}$ 內收斂且無數值崩潰。
     - 測試 5：500 次重算長跑測試，確認無殘留閉包或記憶體洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── sketch.ts                                           # [EDIT] 擴充圓錐曲線與 B-Spline 特殊約束型別（EQUAL_RADII 等）
├── workers/
│   ├── sketch/
│   │   ├── gcsWrapper.ts                                   # [EDIT] 封裝 PlaneGCS 圓錐曲線與 B-Spline 圖元推入與回填
│   │   ├── sketchSolver.ts                                 # [EDIT] 約束分派器納入圓錐曲線與 B-Spline 特殊約束映射
│   │   ├── dragHandler.ts                                  # [EDIT] 支援橢圓中心、長短軸頂點與 B-Spline 控制點運動學拖曳
│   │   └── dofCalculator.ts                                # [EDIT] 支援圓錐曲線與 B-Spline DOF 基準計算與雅可比分析
│   └── __tests__/
│       └── conicsAndBSplinePlaneGCS.test.ts                # [NEW] PlaneGCS 圓錐曲線與 B-Spline 求解、約束與拖曳單元測試
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `conicsAndBSplinePlaneGCS.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
