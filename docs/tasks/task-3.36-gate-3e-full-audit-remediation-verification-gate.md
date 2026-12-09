# Task 3.36：Gate 3.E 雙報告全數問題端到端回歸驗收與終局品質放行閘門（解鎖 Phase 4）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.30 ～ Task 3.35 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.36：Gate 3.E 雙報告全數問題端到端回歸驗收與終局品質放行閘門（解鎖 Phase 4）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：`Task 3.30 ～ Task 3.35` 全體修復項目端到端 Playwright E2E 硬斷言自動化防禦、全量 5 大品質驗證閘門執行與 `docs/MASTER_PLAN.md` Gate 3.E 終局放行簽核。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `docs/tasks/task-3.30-3d-picking-tnp-fingerprint-and-occlusion.md`
   - `docs/tasks/task-3.31-3d-pattern-tool-body-and-multidir.md`
   - `docs/tasks/task-3.32-step-wcad-import-dag-error-and-wireface-guard.md`
   - `docs/tasks/task-3.33-3d-shell-revolve-pocket-chamfer-fillet-deepening.md`
   - `docs/tasks/task-3.34-2d-dual-snap-hit-test-and-first-dim-scale.md`
   - `docs/tasks/task-3.35-2d-offset-chain-curve-fillet-slot-trim-mirror.md`
   - `FreeWebCad/e2e/manual-issues-regression-gate3d.spec.ts`

---

#### 【核心問題與技術目標】

1. **新建 Gate 3.E 端到端 Playwright E2E 回歸測試套件（`FreeWebCad/e2e/audit-issues-regression-gate3e.spec.ts`）**：
   以真實 UI 操作、視埠滑鼠互動與 Store/Geometry/BoundingBox 硬斷言覆蓋下列核心修復驗收項：
   - **測項 1（3D 拾取、圓弧圓角與背面遮擋 — Task 3.30）**：
     - 建立圓柱體並切入 `FILLET` 模式點選頂圓弧邊線，硬斷言選中 `EDGE` 指紋 `curveType === 'CIRCLE'`、`areaOrLength > 0`（非寫死 `'LINE'` / `0`）且圓角套用後生成有效實體；
     - 開啟 `REVOLVE` 面板可在 3D 視埠點選草圖中心線/實線或 3D 邊線自動填入 `axisRef`；
     - `EDGE` 模式點選實體前景面中心位置不會穿透誤選實體背面的邊線。
   - **測項 2（3D 陣列工具體、除料孔陣列、方向 2 與獨立多本體 — Task 3.31）**：
     - 建立底座 `Pad1` 與貫穿孔 `Pocket1`，新增 `LINEAR_PATTERN` 僅指定 `sourceFeatureIds: [pocket1Id]`，硬斷言陣列結果體積與貫穿孔數量按預期減少（原孔未被填平）；
     - 驗證 `mergeSolids: false` 可產出獨立多本體 Compound 且無強制融合；方向 2 與 `skippedInstances` 正確生效。
   - **測項 3（STEP 匯入防清空、失敗特徵顯式警示與成面圓交預檢 — Task 3.32）**：
     - 驗證透過 Worker `loadStepStream` 匯入含 `IMPORTED_SOLID` 之文件呼叫 `setDocument()` 與 `recomputeDocument()` 後，視埠模型網格持續顯示（不會被清空歸零）；
     - 故意設定超出界限的 `FILLET` 或無效 `draftAngle`，硬斷言特徵樹該節點明確呈現錯誤標示（`featureErrors[id]` 非空），而上游有效實體維持保留；
     - 驗證包含相交雙圓的草圖被 `makeWireFaces` 預檢明確攔截報錯。
   - **測項 4（3D 無開口薄殼、旋轉跨軸/圓弧軸與 >1200mm 貫穿 — Task 3.33）**：
     - 對無開口面執行中空封閉薄殼（`openingFaces: []`），硬斷言產生合法封閉實體且體積減少；
     - 建立尺寸為 `1250 mm` 的大長方體並執行 `Pocket (Through All)`，硬斷言完全貫穿無殘留底板；
     - 驗證雙距離倒角可指定參照面與反轉方向。
   - **測項 5（2D 複合鎖點、首尺寸等比縮放與幽靈圓防護 — Task 3.34）**：
     - 於草圖中畫線同時對齊水平線與斜線本體（`ON_ENTITY + HORIZONTAL`），硬斷言同時生成 `POINT_ON_CURVE` 與 `HORIZONTAL` 約束；
     - 繪製無約束矩形並標註修改第一個驅動寬度尺寸（如 40 ➔ 200），硬斷言整個矩形高度同步等比例放大 5 倍而無幾何翻轉；
     - 切換工具與點擊圓心標註尺寸不產出幽靈圓。
   - **測項 6（2D 線弧 Offset 閉合、非相交雙弧 Fillet、`SLOT` 修剪與 Mirror DSU — Task 3.35）**：
     - 對「圓角矩形」或「直槽口」執行 `Offset`，硬斷言偏移後端點 $100\%$ 閉合且產出合法 `TopoDS_Face`；
     - 對兩個不相交圓弧執行草圖 `Fillet`，硬斷言成功產生切線過渡圓弧；
     - 對 `SLOT` 執行 `PowerTrim` 與 `Split`、以及封閉多邊形鏡射後求解器維持無過定義（`status !== 'OVER_CONSTRAINED'`）。

2. **執行專案全量 5 大品質驗證閘門（嚴禁任何測試跳過或放寬斷言）**：
   - `npx tsc --noEmit`（零型別錯誤）
   - `npx vitest run`（全量單元測試 100% PASS）
   - `npm run test:occt`（全量真實 OCCT WASM 測試 100% PASS）
   - `npm run test:e2e`（全量 Playwright E2E 測試 100% PASS，含 Gate 3.C、Gate 3.D、Gate 3.E）
   - `npm run build`（Vite 正式生產打包零錯誤）

3. **更新 `docs/MASTER_PLAN.md` 勾選 `Task 3.30 ～ Task 3.36` 並完成 Gate 3.E 放行簽核，正式解鎖 Phase 4（Task 4.1）**。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
└── e2e/
    └── audit-issues-regression-gate3e.spec.ts              # [NEW] Gate 3.E 全量雙報告缺陷端到端回歸驗收 Playwright 套件
docs/
└── MASTER_PLAN.md                                          # [EDIT] 勾選 Task 3.30 ～ Task 3.36 並簽核 Gate 3.E 正式解鎖 Phase 4
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run` 全數通過。
- [ ] `npm run test:occt` 全數通過。
- [ ] `npm run test:e2e` 全數 PASS（含 `audit-issues-regression-gate3e.spec.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
- [ ] `docs/MASTER_PLAN.md` 完成 `Task 3.30 ～ Task 3.36` 勾選與 Gate 3.E 放行簽核，正式解鎖 Phase 4（Task 4.1）。
```
