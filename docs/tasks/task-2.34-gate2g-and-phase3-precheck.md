# Task 2.34：階段二終局總驗收 Gate 2.G、Phase 3 介面預檢與文件同步（正式邁向 Phase 3）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.30, Task 2.31, Task 2.32, Task 2.33 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.34：階段二終局總驗收 Gate 2.G、Phase 3 介面預檢與文件同步（正式邁向 Phase 3）

#### 【第一步：雙憲法開工點讀（嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md）】
1. **本任務性質**：Task 2.30 ～ Task 2.33 聯合端到端驗證、真實 OCCT WASM 成面與記憶體零洩漏回歸、Phase 3（Task 3.1 ～ 3.3）前置契約完形預檢與權威架構字典檔同步。
   - **零業務代碼修改原則**：除非在全量測試中發現明確回歸瑕疵，本任務以**終局驗收測試與文件簽核（Gate 2.G）**為主，不得任意改動已穩定的業務功能邏輯。
   - **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與收工前五項自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`
   - `docs/tasks/task-2.30-sketch-topology-auto-heal.md`
   - `docs/tasks/task-2.31-parametric-expression-engine.md`
   - `docs/tasks/task-2.32-dxf-svg-2d-exchange.md`
   - `docs/tasks/task-2.33-3d-surface-attachment-and-projection.md`

---

#### 【核心問題與技術目標（Gate 2.G 終局放行與 Phase 3 前置）】

##### 1. 建立 Gate 2.G 跨模組聯合驗收測試套件（`gate2GPhase3Readiness.test.ts`）
- 新建 `FreeWebCad/src/workers/__tests__/gate2GPhase3Readiness.test.ts`（及必要之 OCCT 整合測試），端到端串聯驗證 Task 2.30 ～ Task 2.33 四大能力：
  1. **拓撲自動修復 ➔ 真實成面閉環**：構造同時含有 T-Junction、$0.5\text{ mm}$ 過長毛刺與 $0.02\text{ mm}$ 微小間隙的瑕疵草圖，驗證執行 `autoHealSketchTopology` 後 `canMakeWireFace === true`，且送入 `makeWireFaces` 成功建立封閉輪廓。
  2. **全域設計變數 ➔ 跨尺寸公式 ➔ PlaneGCS 變分求解閉環**：定義文件變數 `PlateWidth = 80`, `HoleRatio = 0.25`，建立矩形寬度綁定 `"= PlateWidth"`、內部圓孔直徑綁定 `"= PlateWidth * HoleRatio"`；當更新 `PlateWidth = 120` 時，驗證矩形寬度自動變為 $120\text{ mm}$、圓孔半徑自動變為 $15\text{ mm}$（直徑 $30\text{ mm}$），且 PlaneGCS 求解 `FULLY_CONSTRAINED` 零衝突。
  3. **DXF Bulge 圓弧多段線與 SVG Path 匯入 ➔ 自動縫合 ➔ 3D 平面投影閉環**：將含 Bulge 圓弧的 DXF `LWPOLYLINE` 與含 `<path>` 的 SVG 匯入草圖，驗證座標 Y-up 方向正確、端點無縫閉合。
  4. **3D 表面草圖附著偏移、法向翻轉與跨草圖投影閉環**：驗證在偏移 $+25\text{ mm}$ 且反轉法向的草圖平面上，透過 `projectOtherSketchEntitiesToPlane` 投影基底草圖圖元後，3D 空間頂點座標與理論矩陣變換誤差 $< 10^{-5}\text{ mm}$。

##### 2. Phase 3（Task 3.1 DAGEngine / Task 3.2 Pad & Pocket / Task 3.3 Revolve）前置契約對齊檢查
- 逐一核對以下 Phase 3 核心介面契約是否 100% 就緒：
  - `SketchFeature`：具備 `id`, `supportPlaneId`, `plane: SketchPlaneDefinition`, `supportFaceRef?: TopoSubShapeRef`, `attachmentOffset?: number`, `isPlaneReversed?: boolean`, `entities`, `constraints`。
  - `makeWireFaces`：支援單一草圖內多外框與多內孔（Bullseye 奇偶嵌套分類）之 `TopoDS_Face[]` 生成，且所有中間 C++ 實例 100% 由 `OCCTScope` 追蹤釋放。
  - 建構線（`isConstruction: true`）在 `makeWireFaces` 中被嚴格過濾不參與實體成面，但保留於 `SketchFeature.entities` 供 Task 3.3 `RevolveFeature.axisRef` 讀取作為旋轉軸 `gp_Ax1`。

##### 3. 權威架構文件同步更新与簽核
- 更新 `docs/ARCHITECTURE_MAPPING.md`：
  - 在第 1.1 節目錄骨架補入 `src/io/svg/SvgReader.ts` 與 `SvgWriter.ts`。
  - 在第 2.2 / 2.3 節同步 `SketchDiagnosticReport`、`SketchConstraint.expression`、`DocumentTree.variables` 與 `SketchFeature.attachmentOffset` 契約。
  - 在第 5.6 節測試對照表新增 Task 2.30 ～ Task 2.34（Gate 2.G）測試套件索引。
- 更新 `docs/MASTER_PLAN.md`：
  - 在 Phase 2 子任務進度總表補入 `Task 2.30` ～ `Task 2.34 (Gate 2.G)` 並標記為 `[x]`，正式簽核解鎖 `Task 3.1`（參數化 DAG 特徵樹重算引擎）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/workers/__tests__/
│   └── gate2GPhase3Readiness.test.ts                      # [NEW] Gate 2.G 跨模組端到端驗證與 Phase 3 前置預檢測試
docs/
├── ARCHITECTURE_MAPPING.md                                # 同步 SVG I/O、全域變數、草圖偏移契約與測試索引表
├── SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md           # 將 A11, C6, F1, F2, F5 狀態更新為 DONE (Task 2.30~2.33)
└── MASTER_PLAN.md                                         # 補入 Task 2.30~2.34 進度並簽署 Gate 2.G 放行 Phase 3
```

---

#### 【Gate 2.G 終局驗收放行標準（DoD）】
必須於 `FreeWebCad/` 目錄下實際執行並確認以下項目全數 100% 通過：
1. `npx tsc --noEmit`：**0 errors**。
2. `npx vitest run`：**包含 `gate2GPhase3Readiness.test.ts` 在內之全量單元測試 100% PASS**。
3. `npm.cmd run test:occt`：**全量真實 OCCT WASM 成面與記憶體零洩漏測試 100% PASS**。
4. `npx vite build`：**正式環境打包 0 errors**。
5. `docs/MASTER_PLAN.md` & `docs/ARCHITECTURE_MAPPING.md`：**完成進度總表勾選與 Gate 2.G 正式簽核**。
```
