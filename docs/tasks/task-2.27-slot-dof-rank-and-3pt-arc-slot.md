# Task 2.27：槽口滿秩約束拓撲、圓弧槽口獨立純量約束與三點圓弧槽口任意象限拱向

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.26 | 程式碼根目錄：FreeWebCad/ -->

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：槽口幾何產生器、PlaneGCS 滿秩約束矩陣設計與圓弧槽口多步互動。
   - **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄。
   - **嚴格檔案邊界**：僅允許修改 `FreeWebCad/src/utils/sketchGeometry.ts`、`FreeWebCad/src/viewport/generators/slotDecomposer.ts`、`FreeWebCad/src/viewport/SketchOverlay.tsx` 及對應單元測試檔。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、架構邊界與防雷規範）
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/viewport/generators/slotDecomposer.ts`（直槽口與中心槽口約束拓撲）
   - `FreeWebCad/src/utils/sketchGeometry.ts`（`generateArcSlot`、`generate3PointArcSlot`、`arcFromThreePoints`）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（L2050-L2150 三點圓弧槽口與圓弧槽口提交邏輯）

---

#### 【核心問題與技術目標】

##### 1. 直槽口、中心槽口拖曳圓弧端點歪斜變形 (DEF-31)
- **根因分析**：
  在 `slotDecomposer.ts` 中，槽口由「2 條直線 + 2 條圓弧 + 1 條中心線」組成（共 22 個參數自由度）。
  先前設定了 4 個端點重合（$-8$ DOF）、2 個圓心重合至中心線端點（$-4$ DOF）、1 個等半徑（$-1$ DOF）以及僅頂邊與底邊對左側圓弧的相切（$-2$ DOF）。
  右側圓弧未被施加直接相切或垂直約束，導致在 `dragSolve` 拖曳右側圓弧端點或側邊時，右側圓弧端點可相對中心線斜向滑移，形成平行四邊形剪切變形（殘留 2 個不合幾何定義的剪切 DOF）！
- **實作規格**：
  1. 重新設計槽口滿秩拓撲約束：
     - 4 個端點 `COINCIDENT` 閉合（$-8$ DOF）
     - 中心線兩端分別與左右圓弧圓心 `COINCIDENT`（$-4$ DOF）
     - 兩側圓弧 `EQUAL_RADIUS`（$-1$ DOF）
     - 頂邊與左弧 `TANGENT`（$-1$ DOF）
     - 底邊與左弧 `TANGENT`（$-1$ DOF）
     - 頂邊與右弧 `TANGENT`（$-1$ DOF，消除右側平行剪切自由度）
     - 頂邊與底邊 `PARALLEL`（若與雙側切線冗餘，改以垂直約束或精確滿秩方程替換）
  2. 檢驗 PlaneGCS WASM 求解器雅可比矩陣：自由直槽口剛體 + 尺寸需恰好剩餘 `DOF = 5`（中心槽口含中心點時亦為 5），且無任何冗餘或衝突。拖曳圓弧任一點時，直邊與圓弧始終維持切向正交，絕不變形。

##### 2. 圓弧槽口（Centerpoint Arc Slot）打開或畫完即過度定義 (DEF-32)
- **根因分析**：
  在 `sketchGeometry.ts` 的 `generateArcSlot`（L578-L683）中，產出了「1 條建構中心導引弧 + 4 條實體圓弧」（共 25 個自由度）。
  目標自由度為 `DOF = 6`（中心點座標 2 + 中心半徑 1 + 兩端角度 2 + 槽寬 1），即需要恰好 19 條獨立約束。
  但現行代碼塞入了：4 端點重合（$-8$）+ 內外弧對中心弧同心（$-4$）+ 兩端圓心重合（$-4$）+ 2 條相切（$-2$）+ 1 條端部等半徑（$-1$），看似 $8+4+4+2+1 = 19$，但在 PlaneGCS 幾何約束中，某些約束（如同心加上兩端相切）對弧長與半徑產生了依賴耦合，引發部分冗餘（`partially_redundant`），導致求解器判定衝突或過約束！
- **實作規格**：
  1. 使用精準的獨立純量幾何約束組合：
     - 4 個端點重合 `COINCIDENT`（$-8$ DOF）
     - 內弧、外弧與中心弧同心 `CONCENTRIC`（$-4$ DOF）
     - 兩端蓋弧心與中心導引弧端點重合 `COINCIDENT`（$-4$ DOF）
     - 兩端蓋弧等半徑 `EQUAL_RADIUS`（$-1$ DOF）
     - 內外槽寬相切 `TANGENT`：僅保留單側一處相切約束（$-1$ DOF，確定槽寬半徑）
     - 確保總獨立約束恰好扣除 19 DOF，無多餘同心或重複切線。
  2. 在單元測試中直接呼叫 `PlaneGCSSolver` 驗證生成的圓弧槽口在未標註尺寸前 `status === 'SOLVED'`，`conflictingConstraints.length === 0`，`dof === 6`！

##### 3. 三點圓弧槽口在不同象限只能往單一方向畫弧 (DEF-33)
- **根因分析**：
  在 `sketchGeometry.ts` 的 `generate3PointArcSlot`（L707）中直接呼叫了 `arcFromThreePoints(p1, pThrough, p2)`，而 `arcFromThreePoints`（L83）具有防線外外積硬性判定：
  ```ts
  const D = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (D <= 1e-10) return null; // 非逆時針排序直接拋棄
  ```
  這導致當第三點（通過點）位於弦線的順時針側時，`arcFromThreePoints` 直接回傳 `null`，觸發了 L720 的退化共線備援，使得圓弧槽口在右/下/左/上象限時無法順應滑鼠即時拱起方向，只能往單一方向產生圓弧！
- **實作規格**：
  1. 在 `generate3PointArcSlot` 中，改為採用已實作好的 `arcFromStartEndAndPoint(p1, p2, pThrough)`（或修正三點圓弧幾何計算）：
     - 無論通過點位於弦線哪一側，計算真實外接圓圓心 $(c_x, c_y)$ 與半徑 $R$；
     - 計算 $p_1 \to p_2$ 經過 $p_{\text{through}}$ 的實際有向掃掠路徑，動態確定中心引導圓弧的起點與終點角度。
  2. 同步修正 `SketchOverlay.tsx` 的預覽繪製（L4873-L4910），確保在第一、二、三、四象限無論游標往弦的哪一側拖曳，三點圓弧槽口皆能平滑雙向拱起並正確著色。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── utils/
│   │   └── sketchGeometry.ts            # generateArcSlot 約束解耦，generate3PointArcSlot 支援任意象限拱向
│   ├── viewport/
│   │   ├── generators/
│   │   │   └── slotDecomposer.ts        # 槽口滿秩拓撲無剪切變形
│   │   └── SketchOverlay.tsx            # 三點圓弧槽口 4 步互動與雙向預覽繪製
└── src/viewport/__tests__/
    └── slotTopologyHardening.test.ts    # [NEW] 涵蓋 4 種槽口滿秩、無剪切與任意拱向的求解測試
```

---

#### 【強制 Self-Check Gate 驗收標準】
1. `npx tsc --noEmit`：0 errors。
2. `npx vitest run src/viewport/__tests__/slotTopologyHardening.test.ts`：100% PASS。
3. `npx vitest run`：全數 PASS。
4. `npm run build`：打包 0 errors。
