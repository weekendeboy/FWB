# GEMINI.md — Web-Native Parametric 3D CAD 專案最高開發憲法

本專案為 **100% 純前端網頁版參數化 3D CAD 系統**（無任何後端運算伺服器）。所有代理人在每次對話啟動、規劃（`/plan`）與寫碼（`/goal`）時，必須無條件遵守以下五大鐵律。

---

## 專案技術棧與互動定案（嚴禁擅自變更套件或架構）

- **前端核心**：`Vite` + `React 19` + `TypeScript (Strict Mode, 禁用 any)` + `TailwindCSS v4` + `Zustand 5 (搭配 Immer)`
- **3D 視埠渲染**：`Three.js` + `three-mesh-bvh`（獨立拆分渲染 Face Mesh、Edge LineSegments、Vertex Points）
- **雙 WASM 幾何與求解核心**：`OpenCASCADE.js`（3D B-Rep 核心）+ `@salusoft89/planegcs`（FreeCAD 同源 2D 草圖約束求解器）
- **執行緒與本地儲存**：`Web Workers` + `Comlink`（`Transferable ArrayBuffer` 零拷貝傳輸）+ `OPFS` 本地防崩潰自動備份 + `fflate`（`.FCStd` / `.wcad` 解壓封裝）
- **UI / UX 唯一標準**：**SolidWorks 專業工程風格**，純滑鼠 + 鍵盤快捷鍵驅動（**嚴禁新增任何內建程式碼/腳本編輯器或 Python/Pyodide 環境**）。

---

## 鐵律一：優先讀取對照表與 C++ 參考庫「禁止全庫盲搜」協定

工作區內的 **FreeCAD** 與 **OCCT (OpenCASCADE)** 原始碼目錄（如 `refs/FreeCAD`、`refs/OCCT`、`FreeCAD-main`）僅供唯讀演算法與標頭檔查核，**絕對禁止編譯**，且受嚴格的讀取管制以保護 Context 額度：

1. **開工第一步必讀輕量總索引（按需點讀取代盲讀全文）**：
   - 除建立對照表本身的初始化任務（Task 0.1）外，每次新對話開始執行任何寫碼或規劃任務前，**第一步必須先讀取 `docs/INDEX.md`**（或 `docs/ARCHITECTURE_MAPPING.md` 目錄導覽 `L1–L50`），依該索引中的「任務類型最小必讀清單」，只以 `StartLine–EndLine` 點讀當前任務所需的章節，**嚴禁開工無差別整份讀入 `250 KB` 的兩份大字典全文**。
2. **嚴禁對 C++ 目錄執行全局搜尋**：
   - **絕對禁止**對 FreeCAD 與 OCCT 參考目錄執行全文檢索（`grep` / `ripgrep`）、模糊檔案搜尋或遞迴列出全目錄樹。
3. **依任務性質執行「兩段式精準點讀（Sniper Read）」**：
   - **純前端 UI / Zustand 狀態 / Playwright E2E 任務**：**零 C++ 讀取**。僅依 `docs/INDEX.md` 讀取 `docs/ARCHITECTURE_MAPPING.md` 第 1～2 節相關段落、`docs/guides/cad-full-ui-modeling-playbook.md` 對應章節與 `FreeWebCad/` 下局部目標檔案（超過 200 行的檔案先定位行號再局部讀取），嚴禁開啟任何 `.h`、`.hxx`、`.cpp` 檔案。
   - **WASM 幾何核心 / `.FCStd` 解析 / 約束求解任務**：先依 `docs/INDEX.md` 點讀 `docs/ARCHITECTURE_MAPPING.md` 第 2/4/5 節與 `docs/freecad_vs_freewebcad_module_comparison_catalog.md` 第 5～6 節（`L176–L226`），僅在需要核對細節時，**精準點讀（指定明確檔案路徑與行號範圍）** 當前任務檔 `docs/tasks/task-X.X.md` 或對照表中列出的 1 至 3 個 `.hxx` / `.cpp` 檔案。
4. **工具鏈永久隔離**：
   - 嚴禁移除或放寬 `.gitignore`、`tsconfig.json`（`exclude`）、`vite.config.ts`（`server.watch.ignored` 與 `optimizeDeps.exclude`）及 ESLint 對 C++ 參考原始碼目錄的排除設定。

---

## 鐵律二：OCCT WASM 零幻覺與記憶體零洩漏規範

JavaScript GC **不會**自動回收 Emscripten WASM 線性記憶體中的 C++ 實例，任何遺漏都會導致連續建模後瀏覽器 OOM 崩潰：

1. **禁止臆測 `opencascade.js` API 與多載後綴**：
   - 所有建構子後綴（如 `_1`、`_2`、`_3`）、向下轉型（如 `oc.TopoDS.Face_1(shape)`）與列舉值，必須 100% 依據 `docs/ARCHITECTURE_MAPPING.md` 或點讀之 OCCT `.hxx` 標頭檔，嚴禁憑直覺猜測。
2. **強制使用 `OCCTScope`（RAII Disposer）管理暫存物件**：
   - 在 CAD Worker 內執行任何幾何運算、拓撲走訪或網格細分時，所有中間產物（包含 `gp_Pnt`、`gp_Vec`、`gp_Dir`、`gp_Ax1`、`gp_Ax2`、`gp_Ax3`、`gp_Pln`、`gp_Trsf`、`TopLoc_Location`、`BRepBuilderAPI_*`、`BRepPrimAPI_*`、`BRepAlgoAPI_*`、`BRepFilletAPI_*`、`TopExp_Explorer`、暫存 `TopoDS_Shape` 與 `Handle_*`）必須納入 `try ... finally` 的 `OCCTScope` 自動回收：
   ```ts
   const scope = new OCCTScope();
   try {
     const pnt = scope.track(new oc.gp_Pnt_3(x, y, z));
     const dir = scope.track(new oc.gp_Dir_4(0, 0, 1));
     // 僅最終需存入 ShapeRegistry 快取的結果 Shape 不放入當前臨時 scope，
     // 但舊版被覆寫的快取 Shape 必須由 ShapeRegistry 明確呼叫 .delete() 釋放！
   } finally {
     scope.dispose(); // 逆序呼叫所有暫存物件的 .delete()
   }
   ```
3. **Three.js GPU 資源釋放**：
   - 當特徵重算更新網格或移除零件時，主執行緒必須對舊的 `BufferGeometry`（含 BVH boundsTree）與專屬 `Material` 呼叫 `.dispose()`，嚴禁直接覆寫引用造成 WebGL 顯存洩漏。

---

## 鐵律三：雙執行緒嚴格隔離與零拷貝傳輸

1. **主執行緒零重度運算**：主執行緒（UI 層）**嚴禁直接 `import` `opencascade.js` 或 `@salusoft89/planegcs`**，所有幾何建模、`.FCStd` / `.STEP` 解析、草圖求解與組裝 6-DOF 求解必須 100% 封裝於 Web Worker 內。
2. **零拷貝傳遞網格緩衝區**：Worker 將 `TopoDS_Shape` 細分為三角網格與邊線索引後，必須打包為 `Float32Array` 與 `Uint32Array`，並透過 `Comlink.transfer(payload, [buffers...])` 轉移記憶體所有權回傳主執行緒，禁止使用 JSON 序列化陣列。

---

## 鐵律四：架構邊界與 SolidWorks UX 一致性

1. **遵守目錄骨架與檔案邊界**：新增或修改檔案時，路徑與命名必須嚴格對齊 `docs/ARCHITECTURE_MAPPING.md` 的【前端目錄骨架】，且不得跨越當前 `/goal` 任務指定的檔案邊界偷跑未授權功能。
2. **SolidWorks 互動對齊**：
   - 維持五大分區：`CommandManager`、左側雙模面板（`FeatureManager` ⇄ 指令執行中切換 `PropertyManager` 含綠勾 `✓` / 紅叉 `✗`）、視埠頂端 `Heads-Up 工具列`、視埠右上角 `Confirmation Corner`、底部 `Status Bar`（含 MMGS 單位與草圖定義狀態）。
   - 維持標準滑鼠與快捷鍵：中鍵旋轉、`Ctrl+中鍵`平移、滾輪對準游標縮放；左至右實線藍框（完全包含選取）、右至左虛線綠框（碰觸即選取）；支援 `S`、`Space`、`Ctrl+8`、`D`、`Enter`、`Esc`。

---

## 鐵律五：收工前強制自我檢查閘門與「兩次不過止損機制」

1. **強制自我檢查閘門（Self-Check Gate）**：
   每次宣告任務完成前，必須實際執行並確認以下五項全數通過（並於回覆末尾附上簡短檢查結果）：
   - `tsc --noEmit` 零型別錯誤。
   - `vitest run` 相關單元/邏輯測試全數通過。
   - `vite build` 正式打包零錯誤。
   - Worker 內新建之 C++ 實例與主執行緒 Three.js 資源 100% 具備釋放路徑。
   - 完全符合 `docs/ARCHITECTURE_MAPPING.md` 契約，無跨目錄污染 C++ 參考庫。
2. **兩次不過即止損機制（防止無效消耗額度）**：
   - 若遇到同一個 WASM 綁定錯誤、OCCT C++ 例外或 3D 矩陣/求解收斂問題，**連續嘗試自我修復 2 次仍未解決時，嚴禁進行第 3 次盲目猜測重試**。
   - 必須立即停手，保留乾淨可檢視的狀態，向使用者精確回報：**（1）錯誤訊息與觸發位置、（2）目前已排除的 2 個假設、（3）建議點讀的 C++ 標頭檔或建議切換更高階模型（`3.8 High` / `Argon`）接手診斷**。
3. **Token 與長對話節流紀律**：
   - **按節點讀與局部檢視**：超過 200 行的 `.ts`/`.tsx`/`.spec.ts` 先搜尋定位行號再做局部讀取（`StartLine–EndLine`），不整份重讀。
   - **兩階段對話切分與 `/compact`**：新零件建模的階段一（無頭驗證）通過後，階段二（全 UI E2E）優先開新對話或先執行 `/compact`，僅攜帶定案特徵樹與基準 JSON；修改完成後集中執行一次 Self-Check Gate，回覆僅列簡潔結果與關鍵數據。

---

## 附錄：本機環境、OCCT 7.6+ 相容層與 Git 紀律

1. **Windows 本機工具鏈路徑（PowerShell 5.1）**：
   - Node / Vitest / Playwright / Vite 一律於 `FreeWebCad/` 下透過 `.\node-v24.21.0-win-x64\node.exe` 執行；Git 使用 `C:\Users\RD093\AppData\Local\Programs\Git\cmd\git.exe`（勿假設全域 PATH 已有 `git` 或 `rg`）。
   - **桌機全量 66 支 Playwright E2E 回歸**：一律統一加上 `--project=chromium --workers=1 --trace=off`（避免預設 `retain-on-failure` 對 298 測項全程錄製 Trace 虛增 ~15–35% 耗時），保持與 Wave 3B/3C 基線同條件對照；平板回歸使用 `e2e/tablet/ --project=tablet-landscape --project=tablet-portrait`。
   - **10 分鐘本地 GPU + 線上 CI 混合全量分工**：本地負責 Gate + 超重圖形考題 `exam-304-1-part.spec.ts`（D3D11 GPU ~6.9m），同時推送 `ci/**` 觸發線上 17 併發 CI（[full-e2e-ci.yml](file:///d:/AI%20test/FWC/.github/workflows/full-e2e-ci.yml)：Gate + 53 非考題 6 分片 + 其餘 12 考題 7 桶 + 平板 3 桶，~8.8m），兩端全綠才合併部署；需要純雲端無人值守全跑時，以 `workflow_dispatch` 開啟 `include_304_1=true`。
   - **GitHub Pages 子路徑打包檢查**：凡修改 `FreeWebCad/index.html`、`FreeWebCad/public/`（含 PWA `manifest.webmanifest`、圖示）或靜態資源載入路徑時，Self-Check Gate 須加跑 `vite build --base=/FWB/` 確認零錯誤與相對路徑相容。
2. **OCCT 7.6+ WASM 相容層與嚴禁降標**：
   - 凡於瀏覽器 Worker（`OCCTLoader.ts`）、Vitest（`loadRealOCCT.ts`）或 Playwright Node（`stepTruthNode.ts`）載入自編 OCCT WASM，一律呼叫 `installOCCT76CompatLayer(oc)`（`FreeWebCad/src/workers/cad/occtCompat.ts`），統一橋接 `Message_ProgressRange`、`BRep_Tool.Triangulation` 與 `BRepTools.Clean`。
   - 嚴禁以放寬面數、體積誤差、拓撲檢查或跳過斷言來製造 PASS。
3. **本機 Git 存檔與遠端推送邊界**：
   - 除非使用者明確要求，**嚴禁主動執行 `git push`**。
   - 重大重構/升級須先於功能分支通過 Self-Check Gate 並提交後，再以 `--no-ff` 合併回 `master` 並依指示建立本機標籤。
