# Task 2.11：2D 雙軸矩陣線性陣列（`Rows × Columns`）、槽口運動學測試與進階草圖真實 OCCT 成面測試（解鎖 Gate 2.B）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.10 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.11：2D 雙軸矩陣線性陣列（Rows × Columns）、槽口運動學測試與進階草圖真實 OCCT 成面測試（解鎖 Gate 2.B）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：2D 矩陣陣列擴充 + 槽口/陣列 PlaneGCS 運動學測試 + OCCT WASM 真實 `makeWireFaces` 成面驗證。
   - **零 C++ 讀取**：FreeCAD `SketchObject::addCopy` 矩形陣列規格與 OCCT 成面驗證要求已完整整理於下方【FreeCAD 規格對照與資料契約摘要】，執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律、`OCCTScope` RAII 規範與自我檢查閘門）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖資料契約、第 3.2 節 PlaneGCS 與 OCCT 成面規範）
   - `docs/PHASE3_PRECHECK_AGENT_CHECKLIST.md`（重點閱讀第 3.2、3.3、6.3 節與第 8 節 Gate 2.B）
   - `FreeWebCad/src/types/sketch.ts`（閱讀 `LinearPatternConfig`）
   - `FreeWebCad/src/viewport/tools/PatternEntitiesTool.ts`（閱讀 `executeLinearPattern`、`executeCircularPattern`）
   - `FreeWebCad/src/ui/LeftPanel/PatternPropertyPanel.tsx`（閱讀線性陣列 UI 控制項）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（閱讀 `activePatternConfig` 黃色虛線預覽繪製）
   - `FreeWebCad/src/workers/sketch/DragKinematics.ts`（閱讀 `SLOT` 拖曳運動學）
   - `FreeWebCad/src/workers/__tests__/sketchAndTopology.occt.test.ts`（參考既有真實 OCCT 成面測試寫法與 `OCCTScope` 使用方式）

---

#### 【FreeCAD 規格對照與資料契約摘要】

1. **FreeCAD `SketchObject.h` (L535-L548) `addCopy` 雙方向矩形陣列（`Rows × Columns`）規格**：
   - FreeCAD 原始簽章：
     ```cpp
     int addCopy(
         const std::vector<int>& geoIdList,
         const Base::Vector3d& displacement,
         bool moveonly = false,
         bool clone = false,
         int csize = 2,
         int rsize = 1,
         bool constraindisplacement = false,
         double perpscale = 1.0
     );
     ```
   - **雙軸展開幾何與約束語意（嚴守五大基底圖元 `'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT'` 契約）**：
     - 擴充 `src/types/sketch.ts` 中的 `LinearPatternConfig`（100% 向下相容單方向呼叫）：
       ```ts
       export interface LinearPatternConfig {
         sourceEntityIds: string[];
         dirX: number;         // Direction 1 (Columns / X軸) 單位向量 X
         dirY: number;         // Direction 1 (Columns / X軸) 單位向量 Y
         count: number;        // Direction 1 總行數 (Columns >= 1)
         spacing: number;      // Direction 1 間距 (mm > 0)
         dir2X?: number;       // Direction 2 (Rows / Y軸) 單位向量 X（預設 0）
         dir2Y?: number;       // Direction 2 (Rows / Y軸) 單位向量 Y（預設 1）
         count2?: number;      // Direction 2 總列數 (Rows >= 1，預設 1)
         spacing2?: number;    // Direction 2 間距 (mm > 0，預設 20)
       }
       ```
     - **合法性條件**：`count >= 1`、`count2 = config.count2 ?? 1 >= 1`，且總實例數 `count * count2 >= 2`（即允許 `count = 3, count2 = 2` 產生 $3 \times 2 - 1 = 5$ 組複本，也允許 `count = 1, count2 = 3` 僅沿第二方向陣列）。當 `count > 1` 時 `spacing > 1e-4`；當 `count2 > 1` 時 `(spacing2 ?? 20) > 1e-4`。兩個方向向量 $(u_{1x}, u_{1y})$ 與 $(u_{2x}, u_{2y})$ 當 `count > 1 && count2 > 1` 時不可平行（$|u_{1x} u_{2y} - u_{1y} u_{2x}| > 10^{-3}$）。
     - **複本座標偏移公式**：
       對矩陣索引 $(r, c)$，其中 $r \in [0, \text{count2} - 1]$、$c \in [0, \text{count} - 1]$ 且 $(r, c) \neq (0, 0)$：
       $$\Delta x_{r,c} = c \cdot \text{spacing} \cdot u_{1x} + r \cdot \text{spacing2} \cdot u_{2x}$$
       $$\Delta y_{r,c} = c \cdot \text{spacing} \cdot u_{1y} + r \cdot \text{spacing2} \cdot u_{2y}$$
     - **矩陣拓撲約束鏈（確保 PlaneGCS 求解零衝突且剛體方向不歪斜）**：
       1. **每個複本對原始圖元 $(0, 0)$ 的幾何尺寸/方向相等約束**：
          - `LINE`：`EQUAL_LENGTH` + `PARALLEL`（與原始 `LINE` 平行且等長）。
          - `CIRCLE` / `ARC`：`EQUAL_RADIUS`。
          - `SLOT`：`EQUAL_RADIUS` + 中心距相等（或透過兩端圓心對齊鎖定）。
          - 同一個複本 $(r, c)$ 內部原本相連的端點：保持內部 `COINCIDENT` 拓撲閉合。
       2. **相鄰實例間距約束（Grid Link）**：
          - 對於第一列 $(0, c)$ 且 $c > 0$，或任意列 $(r, c)$ 且 $c > 0$：連結 $(r, c-1)$ 與 $(r, c)$ 的代表錨點（Anchor Point）：
            - 若 Direction 1 為純水平（$|u_{1y}| < 10^{-6}$）：建立 `DISTANCE_X`（`value: spacing`）+ `HORIZONTAL`（鎖定 $\Delta x = \pm \text{spacing}, \Delta y = 0$，共 `-2 DOF`）。
            - 若 Direction 1 為純垂直（$|u_{1x}| < 10^{-6}$）：建立 `DISTANCE_Y`（`value: spacing`）+ `VERTICAL`。
            - 若 Direction 1 為自訂斜角：建立 `DISTANCE`（`value: spacing`）+ `DISTANCE_X`（`value: Math.abs(spacing * u1x)`，當 $|u_{1x}| > 10^{-4}$ 且 $|u_{1y}| > 10^{-4}$ 時，或透過輔助構造線/分開鎖定防止繞錨點旋轉）。
          - 對於第一行 $(r, 0)$ 且 $r > 0$：連結 $(r-1, 0)$ 與 $(r, 0)$ 的代表錨點：
            - 若 Direction 2 為純垂直（$|u_{2x}| < 10^{-6}$）：建立 `DISTANCE_Y`（`value: spacing2`）+ `VERTICAL`（鎖定 $\Delta y = \pm \text{spacing2}, \Delta x = 0$，共 `-2 DOF`）。
            - 若 Direction 2 為純水平（$|u_{2y}| < 10^{-6}$）：建立 `DISTANCE_X`（`value: spacing2`）+ `HORIZONTAL`。
            - 若 Direction 2 為自訂斜角：建立 `DISTANCE`（`value: spacing2`）。
          - **注意防過約束**：對於 $(r > 0, c > 0)$ 的內部節點，只需連結左鄰 $(r, c-1) \to (r, c)$（Direction 1 間距 + 對齊），**切勿同時對左鄰 $(r, c-1)$ 與上鄰 $(r-1, c)$ 重複施加雙向全鎖定座標約束**，以免形成閉環過約束（Over-constrained Loop）！
          - 若單一實例包含多個互不相連的子圖元，子圖元各自相對複本第 0 個圖元錨點保持一致偏移鎖定，防止子圖元各自漂移。

2. **真實 OCCT WASM 成面測試（`makeWireFaces` + `BRepCheck_Analyzer` + 面積理論值）規範**：
   - 所有階段二進階草圖工具產生的封閉輪廓，在送入 `TopologyBuilder.ts` 的 `makeWireFaces(entities, plane)` 時：
     - 必須自動忽略 `isConstruction === true` 的建構幾何（如正多邊形的內切/外接建構圓、圓弧槽口的建構中心弧）以及獨立的 `POINT` 圖元（如正多邊形中心點、圓角/倒角 `preserveCorner: true` 產生的虛擬角隅點）。
     - 必須通過 `BRepCheck_Analyzer.IsValid()`，且透過 `BRepGProp.SurfaceProperties_1(face, props, false, false)` 量測之 3D 曲面面積 `props.Mass()` 與解析幾何理論面積誤差 `< 1e-2 mm²`：
       - **圓角矩形（含 `preserveCorner: true`）**：寬 $W$、高 $H$、四個或單一圓角半徑 $R$：單角面積扣除 $(1 - \frac{\pi}{4}) R^2$。
       - **倒角矩形（`EQUAL_DISTANCE` 與 `ANGLE_DISTANCE`）**：寬 $W$、高 $H$、倒角邊長 $d_1, d_2$：單角面積扣除 $\frac{1}{2} d_1 d_2$。
       - **正 $N$ 邊形**：外接圓半徑 $R$ 時面積 $A = \frac{1}{2} N R^2 \sin(\frac{2\pi}{N})$；內切圓半徑 $r$ 時面積 $A = N r^2 \tan(\frac{\pi}{N})$。
       - **直槽口（Straight Slot）**：中心距 $L$、半徑 $r$：面積 $A = 2 r L + \pi r^2$。
       - **圓弧槽口（Arc Slot）**：中心弧半徑 $R_c$、張角 $\Delta\theta = \theta_2 - \theta_1 \in (0, 2\pi)$、槽半徑 $r$（且 $R_c > r$）：
         $$A = \Delta\theta \cdot \left((R_c + r)^2 - (R_c - r)^2\right) \cdot \frac{1}{2} + \pi r^2 = 2 R_c r \Delta\theta + \pi r^2$$

---

#### 【實作檔案邊界與功能規格】

##### 1. `[EDIT]` `FreeWebCad/src/types/sketch.ts`
- 在 `LinearPatternConfig` 新增選填欄位 `dir2X?: number`、`dir2Y?: number`、`count2?: number`、`spacing2?: number`。

##### 2. `[EDIT]` `FreeWebCad/src/viewport/tools/PatternEntitiesTool.ts`
- 擴充 `executeLinearPattern(entities, constraints, config)`：
  - 支援雙迴圈 `r = 0 .. count2 - 1`、`c = 0 .. count - 1`（略過 `r === 0 && c === 0`）。
  - 實作無閉環衝突的矩陣錨點約束鏈（列首 `(r, 0)` 連向 `(r-1, 0)` 的 `DISTANCE_Y` + `VERTICAL`；列內 `(r, c)` 連向 `(r, c-1)` 的 `DISTANCE_X` + `HORIZONTAL`），以及每個複本的 `EQUAL_LENGTH`、`PARALLEL`、`EQUAL_RADIUS` 與內部 `COINCIDENT`。

##### 3. `[EDIT]` `FreeWebCad/src/ui/LeftPanel/PatternPropertyPanel.tsx` & `FreeWebCad/src/viewport/SketchOverlay.tsx`
- 在 `PatternPropertyPanel.tsx` 的線性陣列面板新增 **方向 2（Direction 2 / Y 軸）** 區塊：
  - 列數 `count2`（整數輸入，`>= 1`，預設 `1`）
  - 列間距 `spacing2`（支援 `parseMathExpression`，預設 `"20"` mm）
  - 方向 2 模式（`Y_AXIS` 正交 Y 軸 `(0, 1)`、`NEG_Y_AXIS` `(0, -1)`、`CUSTOM` 自訂角度）
  - 加入執行後若 `solveSketch()` 失敗或衝突則呼叫 `undoSketch()` 回滾的保護。
- 在 `SketchOverlay.tsx` 的黃色虛線陣列預覽中，同步走訪 `r = 0 .. count2 - 1` 與 `c = 0 .. count - 1` 繪製雙軸陣列即時預覽。

##### 4. `[NEW]` `FreeWebCad/src/viewport/__tests__/pattern2dAndSlotGate2B.test.ts`
- 使用真實 `@salusoft89/planegcs` WASM 驗證：
  1. **2D `Rows × Columns` 線性陣列求解穩定性**：
     - 測試單一圓形、單一直線、以及封閉矩形（4 條相連 `LINE`）進行 $3 \times 2$（`count: 3, count2: 2, spacing: 25, spacing2: 15`）雙軸陣列。
     - 驗證 `solveSketchWithGCS` 回傳 `status === 'SOLVED'`、`conflictingConstraints.length === 0`，修改 `DISTANCE_X` 或 `DISTANCE_Y` 約束值後重算，所有列與行的複本座標精確平移且矩形複本保持正交不歪斜！
  2. **`SLOT` 標註半徑/中心距後 DOF 扣除與 `DragKinematics` 測試**：
     - 驗證 `SLOT` 圖元加上 `RADIUS` 與兩圓心 `DISTANCE` 後 DOF 正確扣除。
     - 驗證 `solveDragWithKinematics` 分別拖曳 `SLOT` 的 `center1`（`subIndex: 0`）、`center2`（`subIndex: 1`）、槽邊控制半徑、以及整體平移時，`SLOT` 的 `center1`、`center2`、`radius` 更新符合預期且不發散。

##### 5. `[NEW]` `FreeWebCad/src/workers/__tests__/advancedSketchContours.occt.test.ts`
- 使用真實 `opencascade.js` WASM 與 `OCCTScope`（嚴守鐵律二記憶體零洩漏規範），針對以下 **10 種階段二進階草圖輪廓** 逐一執行 `makeWireFaces` + `BRepCheck_Analyzer` + `BRepGProp.SurfaceProperties_1` 面積驗證：
  1. **圓角矩形（`computeFillet` 含 `preserveCorner: true` 虛擬角隅點過濾）**：$40 \times 20$ 矩形單角 $R = 5$，理論面積 $800 - 25(1 - \frac{\pi}{4}) \approx 794.635\text{ mm}^2$。
  2. **倒角矩形（`computeChamfer` 之 `EQUAL_DISTANCE` 與 `ANGLE_DISTANCE`）**：$40 \times 20$ 矩形單角 $d_1 = 6, \alpha = 45^\circ$（含 `preserveCorner: true`），理論面積 $800 - 18 = 782\text{ mm}^2$。
  3. **PowerTrim 修剪後之 T 型/L 型連通封閉輪廓**：兩個相交矩形經 `computeTrim` 剪除內部分隔線後形成單一封閉 L 型或十字輪廓成面驗證。
  4. **Split 分割後與新線段構成之封閉輪廓**：矩形一邊經 `computeSplit` 分割為兩段並拉起成五邊形屋頂輪廓成面驗證。
  5. **Mirror 鏡射對稱封閉輪廓**：右半開放折線以 Y 軸鏡射後首尾閉合形成對稱六邊形輪廓成面驗證。
  6. **Linear Pattern（$2 \times 2$ 雙軸矩陣陣列）多島嶼輪廓**：$2 \times 2$ 圓形陣列產生 4 個獨立封閉 Face（驗證每個 Face 皆 valid 且總面積 $= 4 \pi r^2$）。
  7. **Circular Pattern（環狀陣列）多島嶼輪廓**：3 個環狀陣列圓形產生 3 個獨立封閉 Face 驗證。
  8. **Regular Polygon（正六邊形，含建構圓 `isConstruction: true` 與中心點 `POINT` 自動過濾）**：外接圓半徑 $R = 10$，理論面積 $\frac{3\sqrt{3}}{2} \times 100 \approx 259.8076\text{ mm}^2$。
  9. **Centerpoint Straight Slot（中心點直槽口，含中心點 `POINT` 過濾）**：$L = 20, r = 5$，理論面積 $2(5)(20) + 25\pi \approx 278.5398\text{ mm}^2$。
  10. **Arc Slot（圓弧槽口，含建構中心弧 `isConstruction: true` 過濾）**：$R_c = 20, \theta_1 = 0, \theta_2 = \frac{\pi}{2}, r = 4$，理論面積 $2(20)(4)(\frac{\pi}{2}) + 16\pi = 96\pi \approx 301.5929\text{ mm}^2$。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含 `pattern2dAndSlotGate2B.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：包含新增之 `advancedSketchContours.occt.test.ts` 在內的所有 OCCT 測試 **100% PASS**，且所有 C++ 暫存實例與回傳之 `TopoDS_Face` 100% 納入 `OCCTScope` 或於 `finally` 呼叫 `.delete()` 釋放。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個 PlaneGCS 或 OCCT 成面問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報。
```
