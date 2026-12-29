# FreeWebCAD 輕量文件總索引與按需讀檔地圖（Token Optimization Index）

> **目的**：取代每次開工整份讀入 `250 KB` 的 `ARCHITECTURE_MAPPING.md`（2,074 行）與 `freecad_vs_freewebcad_module_comparison_catalog.md`（331 行 / 超長表格行），改採 **「先讀本索引 ➔ 依任務類型只點讀目標行號區間」**，開局最高可節省 4～6 萬 Input Tokens。
>
> **現行基線（2026-12-29，Phase 4 完工簽核）**：客製 **`occt-8.0.2-bce8225`**（`V8_0_2`、Emscripten `6.0.1`、純 `exnref`、3 分塊 / `24.05 MiB` raw / `7.31 MiB` gzip vs `17.7 MiB` 基線、`custom-occt-8.0.yml` + `FwcPrismBuilder` + 守衛式 `FwcXcafFacade` + `occtCompat.ts`）、單元測試 **124 檔（989/989 通過）**、真實 OCCT 8.0.2 測試 **114 支 `.occt.test.*`（567/567 通過）**、E2E **66 支 `.spec.ts`**（Gate 4A–4C **11/11 通過**）、**Headless Phase 1–5**、**9/9 OCCT 歷史債清零**與 **Phase 4A/4B/4C（Gate 4.A/4.B/4.C）組合件全系統**已完工簽核。

---

## 一、依任務類型最小必讀清單（Task-Scoped Reading Matrix）

| 任務類型 | 必讀（精準範圍） | 禁止／免讀 |
| :--- | :--- | :--- |
| **純前端 UI / React / Zustand / Ribbon** | `docs/INDEX.md` + `ARCHITECTURE_MAPPING.md` 第 1～2 節相關區段（`L53–L481` / `L738–L1079`） | 免讀第 3～5 節 OCCT 簽章表、免讀任何 `.h`/`.hxx`/`.cpp` |
| **Phase 4A 組合圖：Task 4.1 / 4.2 / 4.4 (`.wcasm` / UI / SmartMate / Headless)** | `docs/INDEX.md` + `docs/reports/phase4-assembly-architecture-research.md` §1/§4 + 對應 `docs/tasks/task-4.X-*.md` | 零 C++ 讀取；勿重複新建已存在之 `AssemblyRibbon.tsx` / `hotkeys.ts` |
| **Phase 4A/4B 組合圖：Task 4.3 / 4.6–4.9 (6-DOF 求解 / 干涉 / 剖面)** | `docs/INDEX.md` + `docs/reports/phase4-assembly-architecture-research.md` §2/§3 + `ARCHITECTURE_MAPPING.md` 第 2.4/4.4 節 | 僅允許查核 `src/types/occ.ts` 或指定 `FCBRepAlgoAPI_Common.cpp` |
| **Headless AI 幾何交易管線** | `docs/INDEX.md` + `types/headless.ts` / `types/headlessBridge.ts` + `workers/cad/headless/commandSchema.ts` | 免讀舊版 UI 面板與 `catalog.md` 全文 |
| **新零件建模：階段一（無頭 OCCT）** | 先跑 `inspect-step.mjs` 取 `.stp` 基準 + `cad-full-ui-modeling-playbook.md`（`§1–§4`, `§6.1`, `§7.1`） | 免讀雙邊全庫對照表、免讀 `§5` UI 拾取細節 |
| **新零件建模：階段二（全 UI E2E）** | 階段一定案之《特徵樹＋每步 `{ step, faces, vol }` 基準》+ `cad-full-ui-modeling-playbook.md`（`§2.2`, `§5`, `§6`, `§7.2–§7.3`） | 建議**開新對話或 `/compact` 後啟動**；免讀 70KB 舊 `spec.ts` 全文 |
| **OCCT WASM / Worker / TNP / `.FCStd`** | `docs/INDEX.md` + `ARCHITECTURE_MAPPING.md` 第 2/4/5 節對應行段 + `catalog.md` 第 5/6/8.5 節（`L176–L226`, `L318–L331`） | 嚴禁對 `FreeCAD-main/` 或 OCCT 參考目錄執行全域搜尋 |

---

## 二、`docs/ARCHITECTURE_MAPPING.md` 精準行號地圖（共 2,074 行）

- **目錄導覽**：`L1–L50`
- **第 1 節｜Web 前端目錄骨架、執行緒邊界與座標系**：`L53–L407`
  - 目錄樹與職責：`L55–L338` ｜ 執行緒隔離：`L339–L371` ｜ UI 分區：`L372–L384` ｜ 座標系：`L385–L407`
- **第 2 節｜TypeScript 資料契約與 Worker RPC**：`L408–L1209`
  - 數學與 TNP：`L412–L481` ｜ 2D 草圖型別：`L482–L737` ｜ `DocumentTree` / 42 特徵：`L738–L950`
  - 組裝型別：`L951–L1001` ｜ 網格零拷貝與 RPC 介面：`L1002–L1209`
- **第 3 節｜FreeCAD C++ 精準點讀路徑表**：`L1210–L1266`
  - `.FCStd`：`L1214–L1224` ｜ Sketcher：`L1225–L1243` ｜ PartDesign/TNP：`L1244–L1256` ｜ Assembly：`L1257–L1266`
- **第 4 節｜`opencascade.js` 多載簽章速查表**：`L1267–L1768`
  - `gp_*` / `TopLoc_*`：`L1271–L1310` ｜ `BRepBuilderAPI_*`：`L1311–L1376` ｜ `BRepPrimAPI_*`：`L1377–L1436`
  - `BRepAlgoAPI_*` / `UnifySameDomain`：`L1437–L1476` ｜ `BRepFilletAPI_*` / `BRepOffsetAPI_*` / `BRepGProp`：`L1477–L1583`
  - `BRepMesh_*` / `BRep_Tool`：`L1584–L1658` ｜ `TopExp` / `TopoDS` / `SubShapeIndex`：`L1659–L1736` ｜ `STEPControl_*`：`L1737–L1768`
- **第 5 節｜`OCCTScope` 記憶體釋放、Three.js GPU 釋放與 Gate 矩陣**：`L1769–L2074`

---

## 三、`docs/freecad_vs_freewebcad_module_comparison_catalog.md` 精準行號地圖（共 331 行）

> **注意**：此檔單行表格極長，請務必以 `StartLine–EndLine` 僅讀取所需章節（每次 15–40 行）。

- **一、雙邊架構全景總覽**：`L1–L17`
- **二、`root` / `store` / `types` / `utils` 對照**：`L18–L68`
- **三、`ui/`（Ribbon / LeftPanel / StatusBar）對照**：`L69–L131`
- **四、`viewport/`（Three.js / 2D 草圖互動工具）對照**：`L132–L175`
- **五、`workers/cad`（OCCT）與 `workers/sketch`（PlaneGCS）對照**：`L176–L212`
- **六、I/O 交換格式對照**：`L213–L226`
- **七、未實作 Workbench 清單（含 `Assembly/` Phase 4 狀態）**：`L227–L260`
- **八、Defect Audit Register、Stage 6–8 / P0 與 Post-Gate 3.K 新增子系統（8.5）**：`L261–L331`

---

## 四、`docs/guides/cad-full-ui-modeling-playbook.md` 精準行號地圖

- **§1 輸入解析與防呆核對**：`L7–L37`
- **§2 兩階段驗證流程與閘門**：`L39–L67`
- **§3 2D 草圖避坑鐵律**：`L70–L101`
- **§4 3D 特徵順序黃金法則**：`L105–L145`
- **§5 全 UI 拾取避坑與里程碑檢查**：`L148–L177`
- **§6 標準 STEP 雙重驗收閘門**：`L180–L209`
- **§7 測試指令、Selector 與低 Token 停損**：`L212–L244`

---

## 五、低 Token 工程操作準則

1. **STEP 基準一鍵提取**：先跑 `FreeWebCad/scripts/inspect-step.mjs` 取得精確體積、面數、曲面分類、排序包圍盒與圓柱半徑，不要開瀏覽器試探或手算。
2. **長檔局部點讀**：超過 `200` 行的 `.ts`/`.tsx`/`.spec.ts` 先用搜尋定位目標函式或錯誤行號，再以 `StartLine–EndLine`（`<= 150` 行）局部讀取。
3. **兩階段隔離對話**：階段一無頭測試驗收通過後，用新對話或 `/compact` 接續階段二全 UI E2E，只交接定案特徵樹與 `{ step, faces, vol }` JSON 基準。
4. **集中驗證不重複跑**：所有修改完成後統一跑一次 Self-Check Gate（`tsc --noEmit`、目標測試、`vite build`），回覆僅提供精簡對照表與結果。
