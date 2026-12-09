# Task 3.10：Phase 1～3 維度一「底層幾何」深度審計（Vitest + OCCT Wasm B-Rep 拓撲 + PlaneGCS 雅可比矩陣滿秩檢測）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.9 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.10：Phase 1～3 維度一「底層幾何」深度審計（Vitest + OCCT Wasm B-Rep 拓撲 + PlaneGCS 雅可比矩陣滿秩檢測，僅記錄問題至統一登錄冊）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：Phase 1 ～ Phase 3 底層幾何演算法、OCCT B-Rep 拓撲不變量與 PlaneGCS 雅可比矩陣滿秩**唯讀深度審計任務（Audit-Only）**。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
   - **唯讀審計鐵律**：**嚴禁修改 `FreeWebCad/src/` 下任何業務實作檔案**來掩蓋問題！若測試發現幾何偏差、拓撲錯誤、TNP 尋回失敗或雅可比秩虧，必須將測試斷言轉為捕獲記錄模式（或標記 Audit 診斷輸出），並將所有問題詳實寫入統一問題登錄冊 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第一章：Task 3.10 底層幾何檢測問題清單（`P13-GEOM-XX`）】。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope 規範）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律與證據鏈要求）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（統一問題登錄冊）
   - `FreeWebCad/src/workers/sketchSolver.ts`
   - `FreeWebCad/src/workers/sketchGenerators.ts`
   - `FreeWebCad/src/workers/makeWireFace.ts`
   - `FreeWebCad/src/workers/dagEngine.ts`
   - `FreeWebCad/src/workers/TNPEngine.ts`

---

#### 【核心審計目標与檢測規格（維度一：底層幾何 Vitest + OCCT Wasm）】

請建立全量底層幾何審計測試套件 `FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts`，對階段一至階段三執行以下三大核心幾何審計：

1. **【G-AUDIT-1：PlaneGCS 雅可比矩陣滿秩（Full-Rank Jacobian）與 2D 運動學不變量審計】**：
   - **21 種基礎與進階約束滿秩檢驗**：逐一並組合測試 `COINCIDENT`、`HORIZONTAL`、`VERTICAL`、`PARALLEL`、`PERPENDICULAR`、`TANGENT`、`EQUAL`、`SYMMETRIC`、`MIDPOINT`、`CONCENTRIC`、`COLLINEAR`、`DISTANCE`、`DISTANCE_X`、`DISTANCE_Y`、`RADIUS`、`DIAMETER`、`ANGLE`、`ARC_LENGTH`、`LOCK`、`BLOCK`、`ANGLE_DISTANCE`，驗證求解後：
     - `has_conflicting() === false` 且 `has_redundant() === false`（確認約束系統雅可比矩陣列滿秩 $\text{rank}(J) = m$，無奇異退化或隱藏冗餘列）。
     - 驗證求解器回報之剩餘自由度 `dof` 與理論公式 $\text{DOF} = \sum \text{DOF}_{\text{entity}} - \sum \text{rank}(C_i)$ 完全吻合。
   - **複合產生器與陣列/鏡射拓撲滿秩檢驗**：檢驗角落矩形、中心矩形、直槽口、圓心圓弧槽口、三點圓弧槽口、圓角矩形、正多邊形、2D 雙軸線性陣列（`Rows × Columns`）、環狀陣列、對稱鏡射、等距偏移（Offset）與 PowerTrim 修剪後之約束圖，確認零過約束衝突、零隱性秩虧。
   - **DSU 連通分量隔離與 `dragSolve` 運動學審計**：驗證當子分量 A 故意注入衝突約束時，獨立子分量 B 仍能 100% 正常求解並支援 `dragSolve` 運動學拖曳而不受污染。

2. **【G-AUDIT-2：2D 奇偶巢狀成面（`makeWireFace`）與 Phase 1 I/O 幾何往返無損審計】**：
   - **多重巢狀島嶼奇偶成面**：測試「外框 + 內孔 + 孔內實心島嶼（3 層巢狀）」與「含圓弧/槽口/B-Spline 複合封閉輪廓」經 `makeWireFace` 產出之 `TopoDS_Face`：
     - 驗證 `BRepCheck_Analyzer(face, true).IsValid_1() === true`。
     - 透過 `GProp_GProps` + `BRepGProp.SurfaceProperties_1` 計算真實面積，與解析幾何面積公式誤差必須 $< 0.1\%$。
   - **Phase 1 I/O 座標與四元數往返審計**：檢驗 `.FCStd` Placement 四元數 $(q_x, q_y, q_z, q_w)$ 轉 `gp_Trsf`、`.wcad` 專案封裝、STEP / STL / DXF (含 Bulge 圓弧) / SVG 匯出入往返後之幾何頂點、邊界框（Bounding Box）與體積誤差 $< 0.1\%$。

3. **【G-AUDIT-3：Phase 3 全 10 種 3D 特徵 B-Rep 拓撲合法性、DAG 重算與 TNP 洗牌保護審計】**：
   - **全特徵鏈 B-Rep 拓撲與解析體積驗算**：針對 `Pad`（Blind / MidPlane / UpToNext / UpToFace）、`Pocket`（含 `isSymmetric: true` 兩側對稱）、`Revolve`、`Groove`、`Fillet`、`Chamfer`（對稱與雙距離非對稱）、`Shell`（向內掏空與向外增厚）、`LinearPattern`、`CircularPattern`、`Mirror` 建立複合特徵鏈：
     - 驗證每一步產出之 `TopoDS_Shape` 均通過 `BRepCheck_Analyzer.IsValid_1() === true`。
     - 驗證封閉實體（Closed Solid）體積與解析公式誤差 $< 0.1\%$。
   - **TNP 拓撲命名保護（`TNPEngine`）洗牌壓力審計**：當上游草圖新增內部孔洞或大幅變更尺寸導致 OCCT `TopExp::MapShapes` 子圖元索引完全洗牌時，驗證 `TNPEngine.resolveSubShape` 能否憑藉 `TopoFingerprint`（面積/長度、質心、法向、曲面類型）尋回下游圓角邊與表面草圖支撐面，並記錄任何尋回失敗或誤判之邊界案例。

4. **【統一問題登錄】**：
   - 將審計過程中發現的所有底層幾何、雅可比矩陣、B-Rep 拓撲或 TNP 問題，按 `P13-GEOM-01`, `P13-GEOM-02`... 編號，詳細記錄（含重現數據、期望值、實際值、觸發檔案與行號）至 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第一章】與【零、統計總表】。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/
├── src/workers/__tests__/
│   └── phase1To3GeometryJacobianAudit.occt.test.ts            # [NEW] 維度一底層幾何、雅可比滿秩與 B-Rep 拓撲全量審計測試
└── test-reports/phase1-to-3-deep-audit/
    └── UNIFIED_FAILURE_REGISTER.md                            # [EDIT] 寫入第一章 P13-GEOM-XX 問題記錄與更新統計表
docs/
└── MASTER_PLAN.md                                             # [EDIT] 將 Task 3.10 標記為 [x]
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 errors**。
2. `npm.cmd run test:occt -- src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts`：**審計測試完整執行完畢**（所有發現之問題已取證並寫入 `UNIFIED_FAILURE_REGISTER.md`）。
3. 確認 `FreeWebCad/src/` 下既有業務代碼 `git diff` 為零修改（100% 遵守唯讀審計原則）。
```
