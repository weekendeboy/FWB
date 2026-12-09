# Task 2.30：草圖拓撲強健度與自動修復（T-Junction 分割／過長延伸修剪／微短碎片熔接／3D 建模安全防護網）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.29 (Gate 2.F) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.30：草圖拓撲強健度與自動修復（T-Junction 分割／過長延伸修剪／微短碎片熔接／3D 建模安全防護網）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：草圖 2D 拓撲深層健康診斷與自動修復引擎、成面預檢安全防護網（3D Extrude / Revolve Pre-flight Safety Net）。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務屬於純前端 2D 拓撲幾何演算法、Zustand 狀態與 CAD Worker TS 預檢整合，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與不新增複合圖元型別之邊界）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`（第 4.2 節 `SketchDiagnostics.ts` 映射索引）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖資料契約、第 4.2 節 `makeWireFace.ts` 規範）
   - `FreeWebCad/src/viewport/SketchDiagnostics.ts`（全檔閱讀，重點檢查 `computeSketchDiagnostics`、`findMissingCoincidences` 與 `autoRepairMissingCoincidences`）
   - `FreeWebCad/src/viewport/tools/ExtendSplitTool.ts` & `FreeWebCad/src/viewport/tools/PowerTrimTool.ts`（參考圖元分割與約束無損遷移實作）
   - `FreeWebCad/src/workers/cad/operations/makeWireFace.ts`（閱讀 `extractOpenProfileDetails` 與成面容差處理）
   - `FreeWebCad/src/store/useSketchStore.ts` & `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`

---

#### 【核心問題與技術目標（3D 建模安全防護網）】

在進入 Phase 3（3D 伸長填料 Pad / 除料 Pocket / 旋轉 Revolve）之前，使用者繪製或從外部匯入的 2D 草圖常含有「肉眼難辨的拓撲瑕疵」：例如端點落在另一線段中段形成 **T-Junction（丁字交點）**、轉角兩線交叉穿出形成 **Over-shoot Whiskers（過長毛刺鬚邊）**、或修剪殘留極短的微米級碎線。這些瑕疵送入 OCCT `BRepBuilderAPI_MakeWire` / `MakeFace` 時會導致成面失敗或後續布林運算崩潰。

##### 1. 擴充 `SketchDiagnosticReport` 精準定位 T-Junction 與過長毛刺端點
- 在 `FreeWebCad/src/types/sketch.ts` 的 `SketchDiagnosticReport` 擴充結構化診斷資訊：
  - `tJunctions?: Array<{ endpointTarget: ConstraintTarget; hostEntityId: string; point: Point2D; paramT: number }>`：檢測任一非建構圖元（`LINE`、`ARC`）之端點落在另一條 `LINE` 或 `ARC` 內部中段（距離 $\le 10^{-3}\text{ mm}$ 且非首尾端點）的 T 型接觸點。
  - `danglingWhiskers?: Array<{ entityId: string; trimEndSubIndex: 0 | 1; intersectionPoint: Point2D; length: number }>`：檢測兩圖元交叉後，其中一端懸空（度數為 1）且懸空段長度 $\le \text{maxWhiskerLength}$（預設 $2.0\text{ mm}$）的過長穿出毛刺。
- 在 `SketchDiagnostics.ts` 的 `computeSketchDiagnostics` 中完整實作上述兩項檢測，確保 `canMakeWireFace` 在存在 `tJunctions` 或 `danglingWhiskers` 時準確回傳 `false`。

##### 2. 一鍵拓撲自動修復引擎（`autoHealSketchTopology`）
- 在 `FreeWebCad/src/viewport/SketchDiagnostics.ts` 新增並匯出 `autoHealSketchTopology(entities, constraints, options?: { maxGap?: number; maxWhiskerLength?: number; splitTJunctions?: boolean })`：
  1. **階段一：退化與完全重複圖元清除**：自動剔除長度/半徑 $\le 10^{-4}\text{ mm}$ 的退化圖元及完全重疊的重複圖元，並清理關聯孤兒約束。
  2. **階段二：過長毛刺自動修剪（Whisker Auto-Trim）**：針對檢測到的 `danglingWhiskers`，自動將穿出交點的懸空微短端點裁切回交點 `intersectionPoint`，並補齊交點 `COINCIDENT` 約束。
  3. **階段三：T-Junction 自動分割與縫合（當 `splitTJunctions === true` 時）**：若 T-Junction 的端點直接分割宿主線段能消除懸空端點或形成合法迴路，支援將宿主圖元於 `point` 處無損分割為兩段並建立三方端點 `COINCIDENT`（或提供明確的 T-Junction 定位高亮供使用者一鍵分割/修剪）。
  4. **階段四：微隙端點自動縫合（Missing Coincidences Repair）**：串接既有 `autoRepairMissingCoincidences(entities, constraints, maxGap)`，將間隙 $\le \text{maxGap}$（預設 $0.05\text{ mm}$）的開放端點對齊中點並補上 `COINCIDENT`。
  - 回傳 `{ entities, constraints, summary: { removedDegenerates: number; trimmedWhiskers: number; splitTJunctions: number; repairedCoincidences: number }, canMakeWireFace: boolean }`。

##### 3. Store 與 `SketchRelationsPanel.tsx` 3D 成面預檢防護網 UI 閉環
- 在 `useSketchStore.ts` 新增 `autoHealSketch: (options?: { maxGap?: number; maxWhiskerLength?: number }) => Promise<{ repairedTotal: number; canMakeWireFace: boolean }>`（執行前強制呼叫 `pushSketchSnapshot()` 支援 `Ctrl+Z` 一鍵復原，修復後自動觸發 `solveSketch()`）。
- 在 `SketchRelationsPanel.tsx` 的「草圖拓撲與成面預檢診斷」區塊：
  - 新增顯示 **3D 成面就緒狀態徽章**（`✓ 可安全生成 3D 特徵` 綠色徽章 vs. `⚠ 存在拓撲瑕疵，無法直接成面` 琥珀色警示）。
  - 顯示 `T-Junction 丁字交點` 與 `過長穿出毛刺` 數量，並提供 **「一鍵全自動拓撲修復 (Auto-Heal Sketch)」** 按鈕。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── types/
│   │   └── sketch.ts                                      # 擴充 SketchDiagnosticReport (tJunctions, danglingWhiskers)
│   ├── viewport/
│   │   └── SketchDiagnostics.ts                           # 實作 T-Junction / 毛刺檢測與 autoHealSketchTopology 引擎
│   ├── store/
│   │   └── useSketchStore.ts                              # 新增 autoHealSketch Action (含 Undo 快照與 GCS 重算)
│   └── ui/LeftPanel/
│       └── SketchRelationsPanel.tsx                       # 3D 成面安全狀態徽章與一鍵全自動拓撲修復按鈕
└── src/viewport/__tests__/
    └── sketchTopologyAutoHeal.test.ts                     # [NEW] 涵蓋 T-Junction、毛刺修剪、微隙縫合與 Undo 復原之完整測試
```

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】
宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any`）。
2. `npx vitest run src/viewport/__tests__/sketchTopologyAutoHeal.test.ts`：**100% PASS**。
3. `npx vitest run`：全專案所有單元測試 **100% PASS**。
4. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
5. `npx vite build`：正式環境打包 **0 errors**。
```
