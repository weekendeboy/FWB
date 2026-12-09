/goal 實作 SolidWorks 個別圖元自由度著色 (Per-entity DOF Coloring 黑/藍)、開放端點檢測高亮 (Highlight Open Vertices)、2D 自相交與重疊線段預檢器及 2D⇄3D 成面容差對齊
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.8 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及變分求解器自由度矩陣分析、圖元拓撲度數診斷、線段自相交檢驗與 B-Rep 線框成面容差對齊，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 2.2 節（草圖求解結果契約）、第 3.2 節（PlaneGCS 診斷方法）與第 4.2 節（`BRepBuilderAPI_MakeWire / MakeFace` 成面演算法），以及 `docs/ISSUES_AND_SOLUTIONS.md`（歷史問題 2.6 封閉輪廓著色、1.4 Canvas 路徑隔離與 2D⇄3D 容差零斷層）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄以下核心標頭檔區段，嚴禁全庫盲搜：
  1. `FreeCAD-main/src/Mod/Sketcher/App/SketchObject.h` (L715-L750)：核對 `getLastDoF()`、`evaluateConstraints()` 與草圖圖元驗證邏輯。
  2. `FreeCAD-main/src/Mod/Sketcher/App/planegcs/GCS.h` (L90-L135)：核對 `System::dofs` 自由度統計與欠定義參數偵測。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/sketch.ts (求解結果契約擴充個別圖元診斷)
export interface SketchSolveResult {
  status: SketchSolverStatus;
  dof: number;
  entities: Record<string, SketchEntity>;
  conflictingConstraints: string[];
  redundantConstraints: string[];
  // 個別圖元定義狀態映射表：true 代表完全定義 (無自由度，著黑色)；false 代表欠定義 (具自由度，著藍色)
  entityDofMap?: Record<string, boolean>;
}

// 草圖即時診斷回傳結構
export interface SketchDiagnosticReport {
  openVertices: Point2D[];            // 懸空開放端點 (非建構線端點度數 === 1)
  selfIntersections: Point2D[];       // 自相交異常節點
  overlappingSegments: string[][];    // 共線重疊之線段 ID 對
  canMakeWireFace: boolean;           // 是否符合成面流形標準
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄：

### 1. 個別圖元自由度分析引擎 (DOF Analyzer)
- `[NEW] FreeWebCad/src/workers/sketch/DOFAnalyzer.ts`：
  - 封裝於 Sketch Worker 內，配合 PlaneGCS 變分求解器。
  - **參數自由度映射**：
    - 取得 PlaneGCS 內部所有未知數 double 指標。
    - 分析與各圖元關聯的參數（例如點的 X/Y，線的 startX/startY/endX/endY，圓的 centerX/centerY/radius）。
    - 透過約束方程式相依性矩陣或局部擾動剛度判定：若某圖元的所有幾何參數皆受到足夠的獨立約束約束（無未約束自由度），標記該圖元為完全定義（`true`）。
    - 回傳 `entityDofMap: Record<string, boolean>`。
- `[EDIT] FreeWebCad/src/workers/sketch/PlaneGCSSolver.ts`：
  - 在 `solve()` 流程完成後，呼叫 `DOFAnalyzer` 生成 `entityDofMap` 並封裝至 `SketchSolveResult` 返回主執行緒。

### 2. 視埠即時拓撲診斷器 (Sketch Diagnostics Engine)
- `[NEW] FreeWebCad/src/viewport/SketchDiagnostics.ts`：
  - **開放端點檢測 (Open Vertices Detector)**：
    - 遍歷所有非建構線（`!isConstruction`）的線段與圓弧端點。
    - 以 $1\ \mu\text{m}$ 為容差建立頂點鄰接表（Adjacency Graph），統計各頂點連接度數（Degree）。
    - 若度數等於 1，標定為懸空開放端點（`openVertices`），表示該處存在未閉合的微小縫隙。
  - **自相交檢測 (Self-Intersection Detector)**：
    - 快速檢測草圖中所有實體線段與圓弧之間的相交情況。
    - 排除正常首尾相接之端點；若存在中途交叉穿透（交叉交點），標定為自相交（`selfIntersections`）。
  - **重疊邊線檢測 (Overlapping Segments)**：
    - 檢測共線且區間重疊的多條線段，標記警告。

### 3. Canvas 2D 視覺化渲染升級 (SolidWorks 專業色彩體系)
- `[EDIT] FreeWebCad/src/viewport/SketchOverlay.tsx`：
  - **個別圖元自由度著色 (Per-entity Coloring)**：
    - 完全定義圖元（`entityDofMap[id] === true`）：繪製為 SolidWorks 經典**工程深黑色（`#0f172a`）**。
    - 欠定義圖元（`entityDofMap[id] === false`）：繪製為 SolidWorks 經典**高亮藍色（`#3b82f6`）**。
    - 選取圖元：維持青藍色（`#06b6d4`）；衝突/過定義圖元：維持紅色（`#ef4444`）。
  - **開放端點檢測高亮標記**：
    - 對於檢測出的懸空開放端點，繪製醒目的**琥珀色發光警示圓圈（Amber Ring，`#f59e0b`）**，內附十字標記，讓使用者瞬間鎖定未接合的破口位置。
  - **自相交紅圈警示**：
    - 在自相交座標處繪製紅色警告標記（`#ef4444`）。
  - **封閉面著色精確聯動**：
    - 唯有在 `openVertices.length === 0` 且 `selfIntersections.length === 0` 時，才對封閉輪廓著淡藍色（`rgba(56, 189, 248, 0.12)`）；一旦出現破口，底色立即消失。

### 4. 2D 閉環著色與 3D `makeWireFace.ts` 容差零斷層對齊
- `[EDIT] FreeWebCad/src/viewport/SketchOverlay.tsx`：
  - 將 2D 閉環追蹤容差從原先粗放的 $80\ \mu\text{m}$ 嚴格校準收斂為與 CAD Worker 完全一致的 $1\ \mu\text{m}$（`1e-3 mm`）。
- `[EDIT] FreeWebCad/src/workers/cad/operations/makeWireFace.ts`：
  - 強化 Wire Builder 拓撲容差驗證，確保 2D Canvas 呈現淡藍著色的任何草圖，送至 OCCT WASM 執行 `BRepBuilderAPI_MakeWire / MakeFace` 時 100% 成功成面，零 `IsDone() === false` 例外。
- `[EDIT] FreeWebCad/src/ui/StatusBar/StatusBar.tsx`：
  - 狀態列草圖定義狀態細化：除全域狀態外，增加顯示「完全定義圖元數 / 總圖元數」（例如：`欠定義 (DOF: 2 | 8/10 完全約束)`）。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. **個別圖元自由度著色驗證**：
   - 繪製一個固定在原點的矩形，為其標註長度與寬度尺寸，確認整張矩形的 4 條線段與 4 個頂點全部轉為 SolidWorks 經典深黑色。
   - 刪除寬度尺寸，確認垂直的兩條邊線與相關頂點瞬間轉回亮藍色，水平邊線維持黑色。
2. **開放端點診斷驗證**：
   - 繪製一個有 $0.005$ mm（5 微米）微小縫隙的未閉合矩形：
     - 確認視埠**未**呈現淡藍色著色。
     - 確認縫隙兩端的端點精確浮現琥珀色（Amber）警示圓圈。
     - 使用重合約束將兩端點接合後，琥珀圈瞬間消失，淡藍色著色立即浮現。
3. **2D⇄3D 成面 100% 零斷層驗證**：
   - 隨機建立包含槽口、圓弧、多邊形組合的封閉輪廓，在視埠呈現淡藍著色時點擊確認草圖，確認呼叫真實 WASM `makeWireFace.ts` 100% 成功生成 `TopoDS_Face`，無任何例外拋出。
4. **進入前端目錄執行自動化測試**：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vitest run src/workers/__tests__/dofDiagnostics.test.ts
   pnpm exec vitest run src/viewport/__tests__/sketchDiagnostics.test.ts
   pnpm exec vitest run --config vitest.occt.config.ts src/workers/__tests__/makeWireFace.occt.test.ts
   pnpm exec vite build
   ```
5. 確認 0 Errors、0 Warnings，無殘留 `any`，WASM 線性記憶體零洩漏。
6. **止損機制**：若遇自由度矩陣分析在過定義草圖下循環或 OCCT 邊線容差不相容連續 2 次無法排除，立即停手向使用者報告。
