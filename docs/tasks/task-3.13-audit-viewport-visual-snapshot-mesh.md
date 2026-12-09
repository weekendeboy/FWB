# Task 3.13：Phase 1～3 維度四「視埠視覺」深度審計（Playwright Snapshot 3D Canvas 像素著色、模型破面與矩陣偏差檢測）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.9 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.13：Phase 1～3 維度四「視埠視覺」深度審計（Playwright Snapshot 3D Canvas 像素著色、模型破面與矩陣偏差檢測，僅記錄問題至統一登錄冊）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：Phase 1 ～ Phase 3 3D 視埠視覺快照（Playwright Snapshot）、WebGL 像素著色取證、三層網格破面（Watertight Manifold / Cracks）與 Z-up ⇄ Y-up 矩陣/法向偏差**唯讀深度審計任務（Audit-Only）**。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
   - **唯讀審計鐵律**：**嚴禁修改 `FreeWebCad/src/` 下任何業務實作檔案**來掩蓋問題！所有檢測發現之像素著色異常、預覽網格殘影、模型破面/裂縫、退化三角形、翻轉黑面或座標轉換矩陣偏差，必須詳實寫入統一問題登錄冊 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第四章：Task 3.13 視埠視覺與模型破面問題清單（`P13-VIS-XX`）】。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與 Three.js 三層渲染規範）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律與視覺/像素證據鏈規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（統一問題登錄冊）
   - `FreeWebCad/src/viewport/CadViewport.tsx`
   - `FreeWebCad/src/workers/tesselate.ts`
   - `FreeWebCad/src/utils/coordinateSystem.ts`

---

#### 【核心審計目標與檢測規格（維度四：視埠視覺 Playwright Snapshot & Mesh Inspector）】

請建立視埠視覺與網格完整性審計測試套件 `FreeWebCad/e2e/phase1-to-3-audit-viewport-visual.spec.ts` 與 `FreeWebCad/src/viewport/__tests__/phase1To3MeshVisualAudit.test.ts`，執行以下三大視覺與幾何呈現審計：

1. **【V-AUDIT-1：Playwright 3D Canvas 像素著色與視覺 Snapshot 取證】**：
   - **多視角實體像素著色與明暗梯度檢驗**：
     - 建立含凹槽、圓角與貫穿孔之複合 3D 實體，切換至等角視圖（Isometric）、前視圖（Front）、上視圖（Top）、右視圖（Right）及草圖 `Ctrl+8`（正視於），擷取視埠 Canvas 截圖（存於 `FreeWebCad/test-reports/phase1-to-3-deep-audit/snapshots/`）並透過 `canvas` / WebGL `readPixels` 讀取像素緩衝區：
     - 驗證模型投影區非黑屏、非白屏、非全透明，且不同法向之實體表面具備明顯之光照灰階/色相差異；驗證貫穿孔中心像素穿透顯示背景色。
   - **3D 黃色半透明預覽網格（Preview Mesh）渲染與清除殘影檢驗**：
     - 開啟 `Pad` / `Revolve` / `Fillet` 屬性面板時，採樣預覽幾何區域像素，驗證呈現半透明黃色預覽色相（$R > 180, G > 140, B < 100$），且當點擊確認或紅叉取消後，預覽網格 100% 從場景移除（無重疊 Z-Fighting 或殘影）。
   - **2D 草圖 Even-Odd 奇偶挖空著色與自由度顏色檢驗**：
     - 在草圖模式下繪製「外矩形 + 內圓孔」，採樣外環填充區與內孔中心像素，驗證外環呈現半透明淡藍著色、內孔中心恢復為背景色（`evenodd` 挖空生效），且欠定義圖元（藍）、完全定義圖元（黑）、過約束圖元（紅）之線條色彩與狀態列吻合。

2. **【V-AUDIT-2：模型破面（Watertight Manifold / Cracks）與三層網格拓撲審計】**：
   - 針對 `tesselate.ts` 產出之 `TransferableMeshPayload`（`positions`、`normals`、`indices`、`edgePositions`、`faceMap`、`edgeMap`）執行嚴格演算法檢測：
     - **水密無破面檢驗（Half-Edge Watertightness）**：對封閉實體網格建立頂點焊接（空間容差 $10^{-5}$）後的半邊結構（Half-Edge Map），檢驗是否每一條三角形邊皆有且僅有 1 條反向共邊（無破洞裂縫 Boundary Cracks、無非流形邊 Non-Manifold Edges）。
     - **零退化三角形與索引邊界檢驗**：檢查所有三角形面積 $A = \frac{1}{2}\|(\mathbf{v}_1 - \mathbf{v}_0) \times (\mathbf{v}_2 - \mathbf{v}_0)\| > 0$，且所有 `indices` 均在 $[0, \text{vertexCount}-1]$ 合法範圍內。
     - **Face / Edge / Vertex 三層對齊檢驗**：驗證 `edgePositions` 折線頂點與 `positions` 曲面邊界頂點之歐氏距離偏差在弦高公差（Linear Deflection）範圍內，無懸空脫離之邊線。

3. **【V-AUDIT-3：法向量一致性與 Z-up ⇄ Y-up 矩陣偏差審計】**：
   - **法向量單位化與繞序一致性（防翻轉黑面）**：
     - 檢驗 `normals` 陣列每個頂點法向滿足 $\|\mathbf{n}\| = 1 \pm 10^{-4}$ 且無 `NaN`/`Infinity`。
     - 檢驗每個三角形幾何面法向 $\mathbf{n}_{\text{geom}} = (\mathbf{v}_1 - \mathbf{v}_0) \times (\mathbf{v}_2 - \mathbf{v}_0)$ 與三個頂點插值法向之內積 $\mathbf{n}_{\text{geom}} \cdot \mathbf{n}_{\text{vertex}} > 0$，揪出任何法向反轉導致的破面黑斑。
   - **座標系與四元數變換矩陣正交性（Zero Matrix Deviation）**：
     - 驗證 FreeCAD Z-up 轉 Three.js Y-up 變換矩陣、草圖局部平面 `SketchPlane` 基底矩陣 $[\mathbf{u}, \mathbf{v}, \mathbf{n}]$ 與 `.FCStd` Placement 四元數旋轉矩陣 $R$ 均嚴格滿足正交右手系：$$\det(R) = +1 \pm 10^{-6}, \quad \|R^T R - I\|_F < 10^{-6}$$

4. **【統一問題登錄】**：
   - 將審計過程中發現的所有像素著色異常、預覽殘影、Z-Fighting、網格破面裂縫、法向翻轉或矩陣偏差，按 `P13-VIS-01`, `P13-VIS-02`... 編號，詳細記錄（含截圖路徑、像素 RGBA 採樣值、破面特徵與邊索引、觸發檔案與行號）至 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第四章】與【零、統計總表】。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/
├── e2e/
│   └── phase1-to-3-audit-viewport-visual.spec.ts              # [NEW] 維度四 Playwright 3D Canvas 像素著色與視覺 Snapshot 審計
├── src/viewport/__tests__/
│   └── phase1To3MeshVisualAudit.test.ts                       # [NEW] 維度四水密網格破面、退化三角形、法向與矩陣正交偏差審計
└── test-reports/phase1-to-3-deep-audit/
    ├── snapshots/                                             # [NEW] 視埠多視角與預覽狀態視覺取證截圖
    └── UNIFIED_FAILURE_REGISTER.md                            # [EDIT] 寫入第四章 P13-VIS-XX 問題記錄與更新統計表
docs/
└── MASTER_PLAN.md                                             # [EDIT] 將 Task 3.13 標記為 [x]
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 errors**。
2. `npx vitest run src/viewport/__tests__/phase1To3MeshVisualAudit.test.ts`：**網格與矩陣審計測試完整執行完畢**。
3. 於 `FreeWebCad/` 執行 Playwright（使用 `BypassSandbox: true`）：
   `node ./node_modules/@playwright/test/cli.js test e2e/phase1-to-3-audit-viewport-visual.spec.ts --reporter=list`：**視覺 Snapshot 與像素採樣審計完整執行完畢**。
4. 確認 `FreeWebCad/src/` 下既有業務代碼 `git diff` 為零修改（100% 遵守唯讀審計原則）。
```
