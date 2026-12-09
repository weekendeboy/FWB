# FreeWebCAD 輕量文件總索引與按需讀檔地圖（Token Optimization Index）

> **目的**：取代每次開工整份讀入 `250 KB` 的 `ARCHITECTURE_MAPPING.md`（1,989 行）與 `freecad_vs_freewebcad_module_comparison_catalog.md`（320 行 / 超長表格行），改採 **「先讀本索引 ➔ 依任務類型只點讀目標行號區間」**，開局最高可節省 4～6 萬 Input Tokens。

---

## 一、依任務類型最小必讀清單（Task-Scoped Reading Matrix）

| 任務類型 | 必讀（精準範圍） | 禁止／免讀 |
| :--- | :--- | :--- |
| **純前端 UI / React / Zustand / Ribbon** | `docs/INDEX.md` + `ARCHITECTURE_MAPPING.md` 第 1～2 節相關區段（`L53–L461` / `L718–L1038`） | 免讀第 3～5 節 OCCT 簽章表、免讀任何 `.h`/`.hxx`/`.cpp` |
| **新零件建模：階段一（無頭 OCCT）** | 先跑 `inspect-step.mjs` 取 `.stp` 基準 + `cad-full-ui-modeling-playbook.md`（`§1–§4`, `§6.1`, `§7.1`） | 免讀雙邊全庫對照表、免讀 `§5` UI 拾取細節 |
| **新零件建模：階段二（全 UI E2E）** | 階段一定案之《特徵樹＋每步 `{ step, faces, vol }` 基準》+ `cad-full-ui-modeling-playbook.md`（`§2.2`, `§5`, `§6`, `§7.2–§7.3`） | 建議**開新對話或 `/compact` 後啟動**；免讀 70KB 舊 `spec.ts` 全文 |
| **OCCT WASM / Worker / TNP / `.FCStd`** | `docs/INDEX.md` + `ARCHITECTURE_MAPPING.md` 第 2/4/5 節對應行段 + `catalog.md` 第 5/6 節（`L176–L226`） | 嚴禁對 `FreeCAD-main/` 或 OCCT 參考目錄執行全域搜尋 |

---

## 二、`docs/ARCHITECTURE_MAPPING.md` 精準行號地圖（共 1,989 行）

- **目錄導覽**：`L1–L50`
- **第 1 節｜Web 前端目錄骨架、執行緒邊界與座標系**：`L53–L387`
  - 目錄樹與職責：`L55–L320` ｜ 執行緒隔離：`L321–L351` ｜ UI 分區：`L352–L364` ｜ 座標系：`L365–L387`
- **第 2 節｜TypeScript 資料契約與 Worker RPC**：`L388–L1130`
  - 數學與 TNP：`L392–L461` ｜ 2D 草圖型別：`L462–L717` ｜ `DocumentTree` / 36 特徵：`L718–L928`
  - 組裝型別：`L929–L979` ｜ 網格零拷貝與 RPC 介面：`L980–L1130`
- **第 3 節｜FreeCAD C++ 精準點讀路徑表**：`L1131–L1187`
  - `.FCStd`：`L1135–L1145` ｜ Sketcher：`L1146–L1164` ｜ PartDesign/TNP：`L1165–L1177` ｜ Assembly：`L1178–L1187`
- **第 4 節｜`opencascade.js` 多載簽章速查表**：`L1188–L1689`
  - `gp_*` / `TopLoc_*`：`L1192–L1231` ｜ `BRepBuilderAPI_*`：`L1232–L1297` ｜ `BRepPrimAPI_*`：`L1298–L1357`
  - `BRepAlgoAPI_*` / `UnifySameDomain`：`L1358–L1397` ｜ `BRepFilletAPI_*` / `BRepOffsetAPI_*` / `BRepGProp`：`L1398–L1504`
  - `BRepMesh_*` / `BRep_Tool`：`L1505–L1579` ｜ `TopExp` / `TopoDS` / `SubShapeIndex`：`L1580–L1657` ｜ `STEPControl_*`：`L1658–L1689`
- **第 5 節｜`OCCTScope` 記憶體釋放、Three.js GPU 釋放與 Gate 矩陣**：`L1690–L1989`

---

## 三、`docs/freecad_vs_freewebcad_module_comparison_catalog.md` 精準行號地圖（共 320 行）

> **注意**：此檔單行表格極長，請務必以 `StartLine–EndLine` 僅讀取所需章節（每次 15–40 行）。

- **一、雙邊架構全景總覽**：`L1–L17`
- **二、`root` / `store` / `types` / `utils` 對照**：`L18–L68`
- **三、`ui/`（Ribbon / LeftPanel / StatusBar）對照**：`L69–L131`
- **四、`viewport/`（Three.js / 2D 草圖互動工具）對照**：`L132–L175`
- **五、`workers/cad`（OCCT）與 `workers/sketch`（PlaneGCS）對照**：`L176–L212`
- **六、I/O 交換格式對照**：`L213–L226`
- **七、未實作 Workbench 清單**：`L227–L260`
- **八、Defect Audit Register & Stage 6–8 / P0 完工總表**：`L261–L320`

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
