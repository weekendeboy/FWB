# Task 3.29：Gate 3.D 手動測試三大缺陷端到端回歸驗收與終局品質放行閘門（解鎖 Phase 4）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.26 ～ Task 3.28 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.29：Gate 3.D 手動測試三大缺陷端到端回歸驗收與終局品質放行閘門（解鎖 Phase 4）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：手動測試三大核心缺陷端到端 Playwright E2E 自動化防禦、全量品質閘門執行與 `MASTER_PLAN.md` Gate 3.D 終局放行簽核。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `docs/tasks/task-3.26-bvh-indirect-face-selection-and-highlight.md`
   - `docs/tasks/task-3.27-rollback-bar-drag-and-dag-sync.md`
   - `docs/tasks/task-3.28-sketch-edit-downstream-3d-dag-recompute.md`
   - `FreeWebCad/e2e/phase3-audit-1-dag-rollback-history.spec.ts`
   - `FreeWebCad/e2e/manual-issues-regression-gate3c.spec.ts`

---

#### 【核心問題與技術目標】

1. **新建 Playwright E2E 三大缺陷端到端硬斷言回歸套件（`manual-issues-regression-gate3d.spec.ts`）**：
   - **測項一（防禦「點面出現大量散落土黃色三角形」— BVH `indirect: true` 整面拾取與持續天藍高亮）**：
     - 透過 UI 建立含圓角／孔洞或至少超過 `12`（實戰建議 `> 40`）個三角面之 3D 伸長實體，確保觸發 `three-mesh-bvh` 空間分割葉節點。
     - 於 3D 視埠滑鼠移動並單擊實體頂面，硬斷言：
       1. BVH 建樹後 `faceGeometry.getIndex()!.array` 與對應 `meshPayload.faceIndices` 之元素順序完全一致（零原地重排）；
       2. 高亮面網格與持久天藍選取面網格（`0x0284c7`）所收集之三角形頂點 **100% 共面**（所有三角面法向與主法向點積 `> 0.999`）且 **涵蓋該 B-Rep `localIndex` 全數三角面**，絕無跨面散落之土黃色三角片！
   - **測項二（防禦「回溯棒無法拉動」— 真正滑鼠按住拖曳回溯棒向上下調度與重算）**：
     - 依序建立 `Sketch1 -> Pad1 -> Sketch2 -> Pad2 -> Fillet1` 多特徵設計樹。
     - 以 Playwright 真實滑鼠指標（`mouse.move` -> `mouse.down` -> 跨列 `mouse.move` -> `mouse.up`）將 `回溯棒 (Rollback Bar)` 往上拖曳停放在 `Pad1` 之後、`Sketch2` 之前：
       1. 硬斷言 `useCadStore.rollbackIndex` 準確落於 `Pad1` 索引，`Pad2` 與 `Fillet1` 於特徵樹顯示為已回溯灰化狀態，`selectedSubShapes` 已清空，且視埠 `meshPayloads` 幾何包圍盒退回僅含 `Pad1` 體積！
       2. 接續再以真實滑鼠按住行內 `ROLLBACK` 橫條向上拖至預設基準面之後（將所有使用者建模特徵完全回溯清空），硬斷言 3D 視埠實體網格正確清空、無殘留實體；最後將回溯棒拖回特徵樹底端釋放，硬斷言 `rollbackIndex === -1` 且完整 `Fillet1` 實體恢復呈現！
   - **測項三（防禦「前面草圖更新 3D 沒有跟著更新」— 編輯上游草圖後下游所有 3D 特徵自動同步重算）**：
     - 建立 `Sketch1`（`40 x 40` 含標註尺寸）-> `Pad1`（`depth: 20`）-> 依附於 `Pad1` 頂面或偏移基準面之 `Sketch2` -> `Pad2`（或 `Fillet1`）。
     - 在特徵樹點擊／雙擊編輯最上游 `Sketch1`，將草圖寬度自 `40` 修改為 `80` 並點擊右上角確認綠勾（`✓`）或結束草圖：
       1. 不手動點擊任何額外重新計算按鈕，等待背景 Worker 增量重算完成；
       2. 硬斷言 `useCadStore.meshPayloads` 中主實體之包圍盒 X 寬度由 `40` 自動擴張為 `80`，下游 `Pad2` / `Fillet1` 同步保留且已消耗之 `Sketch1` 保持隱藏（無藍底／孤立幽靈線框殘影）。
       3. 補測情境：先將回溯棒拉至 `Sketch1` 編輯尺寸並推進回溯棒至末端，硬斷言下游 `Pad1` 必重算生效而不命中舊快取；以及變更全域設計變數連動更新 3D 實體尺寸。
2. **執行專案全量品質驗證閘門（嚴禁任何測試跳過或放寬斷言）**：
   - `npx tsc --noEmit`（零型別錯誤）
   - `npx vitest run`（全量單元測試 100% PASS）
   - `npm run test:occt`（全量真實 OCCT WASM 幾何測試 100% PASS）
   - `npm run test:e2e`（全量 Playwright E2E 測試 100% PASS，含 Gate 3.C 與 Gate 3.D 回歸套件）
   - `npm run build`（Vite 正式生產打包零錯誤）
3. **簽核 `docs/MASTER_PLAN.md` Gate 3.D 里程碑並正式解鎖 Phase 4（Task 4.1）**。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
└── e2e/
    └── manual-issues-regression-gate3d.spec.ts            # [NEW] 三大手動測試缺陷端到端回歸 Playwright 硬斷言套件
docs/
└── MASTER_PLAN.md                                         # [EDIT] 勾選 Task 3.26 ～ Task 3.29 並簽核 Gate 3.D 解鎖 Phase 4
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run` 全數通過。
- [ ] `npm run test:occt` 全數通過。
- [ ] `npm run test:e2e`（含 `e2e/manual-issues-regression-gate3d.spec.ts` 與 `e2e/phase3-audit-1-dag-rollback-history.spec.ts`）全數 PASS。
- [ ] `npm run build` 正式打包零錯誤。
- [ ] `docs/MASTER_PLAN.md` 完成 Gate 3.D 簽核，正式解鎖 Phase 4（Task 4.1）。
```
