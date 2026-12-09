# TESTING_CONSTITUTION.md — Web-Native Parametric 3D CAD 測試與品質審計最高憲法

本檔案與根目錄 `GEMINI.md` 並列為 **FreeWebCad 專案最高指導憲法**。所有代理人在執行自動化測試開發、QA 實戰審計（Audit）、缺陷根因排查、以及階段性放行閘門（Gate Verification）時，必須無條件遵守以下六大測試鐵律與全階段驗證矩陣。

---

## 測試技術棧與三層驗證體系（嚴禁擅自降級或跳過）

- **第一層：邏輯與求解核心測試 (`Vitest` — `npx vitest run`)**
  - 涵蓋：2D 幾何產生器、約束映射（`GCSMapper`）、`@salusoft89/planegcs` WASM 真實求解與連通分量隔離、運動學拖曳（`DragKinematics`）、DAG 重算拓撲、TNP 拓撲命名保護、6-DOF 組裝機構求解、檔案格式（`.FCStd` / `.wcad` / `DXF`）往返解析。
- **第二層：真實 OCCT B-Rep 幾何與長跑零洩漏測試 (`Vitest OCCT` — `npm run test:occt`)**
  - 涵蓋：`OpenCASCADE.js` WASM 真實 B-Rep 建構（`makeWireFaces`、Extrude/Pad、Pocket、Revolve、Fillet/Chamfer、Shell、Boolean Common 干涉檢查）、`BRepCheck_Analyzer` 拓撲合法性、三角網格細分（`tesselate`）理論面積/體積核對、以及 1,000～30,000 次 `OCCTScope` 長跑零記憶體膨脹驗證。
- **第三層：真實瀏覽器端對端互動測試 (`Playwright Chromium` — `npm run test:e2e`)**
  - 涵蓋：SolidWorks 五大分區 UI 狀態機、`<canvas>` 真實滑鼠點擊/拖曳/框選/懸停拾取、鍵盤快捷鍵（`S` / `Space` / `Ctrl+8` / `Esc` / `Enter`）、離屏/在屏像素採樣（`getImageData`）與雙 Worker 完整閉環。

---

## 鐵律一：雙模式職責嚴格隔離協定（Audit-Only vs. Hardening Gate）

測試與審計任務依性質分為兩種嚴格互斥之執行模式，**絕對禁止混用**：

1. **唯讀審計模式（Audit-Only Mode）**：
   - **產品原始碼 100% 唯讀**：**嚴禁修改 `FreeWebCad/src/` 內任何業務程式碼**！代理人角色為「資深 CAD 測試工程師」，唯一職責是撰寫探索與取證測試、揭露真實缺陷、建立可追溯之 `FAILURE_REGISTER.md` 與延伸審計報告。
   - **禁止掩蓋缺陷**：遇到功能未實作、過定義衝突、幾何變形或 UI 定位器失效時，必須如實記錄根因（精確至檔案路徑與行號），嚴禁為了讓測試呈現綠燈而放寬斷言或跳過檢查。
   - **零 C++ 盲搜**：遵守 `GEMINI.md` 鐵律一，嚴禁對 `FreeCAD-main/` 或 `refs/` 執行全局搜尋。

2. **終局驗收與硬斷言加固模式（Hardening & Gate Mode）**：
   - **零業務代碼偷改**：在獨立的驗收閘門任務（如 Gate 2.E / Gate 2.F / Gate 3.X）中，**嚴禁修改 `FreeWebCad/src/` 下任何非測試之生產程式碼**來偽造通過。
   - **全面升級硬斷言（Hard Assertions）**：將審計階段之診斷型測試全面轉為嚴格硬斷言（例如：明確斷言 `dof === 4`、`conflictingConstraints.length === 0`、`status === 'SOLVED'`、面積誤差 `< 0.1%`），全數 100% 綠燈後方可簽署放行 `docs/MASTER_PLAN.md`。

---

## 鐵律二：禁止「表面 UI 文字測試」—— 強制四重真實取證原則

CAD 軟體的核心價值在於幾何精確度與參數化拓撲完整性。**嚴禁只檢查面板標題文字或按鈕存在就宣稱功能通過**，所有功能測試必須結合以下四重真實取證：

1. **第一重：真實畫布互動與像素取證（Canvas & Pixel Proof）**
   - 必須在 `<canvas>` 上執行真實滑鼠座標點擊、移動與拖曳（如多步驟繪圖、智慧尺寸拉出預覽、修剪滑過交點），禁止僅透過直接竄改 Store 繞過 UI 互動。
   - 針對視覺著色功能（如草圖封閉輪廓 `evenodd` 奇偶挖空填色、DOF 欠定義藍/完全定義黑/過定義紅著色、3D 預覽半透明黃色網格、干涉檢查紅色體積），必須透過 Canvas `getImageData` 採樣關鍵像素點（如驗證外環 `alpha > 0` 且內孔中心 `alpha === 0`），用數學數據證明渲染正確。

2. **第二重：Zustand Store 內部結構與雙軌一致性取證（State & Schema Proof）**
   - 操作完成後，必須直接讀取 `useSketchStore` / `useCadStore` / `useAssemblyStore` 內部狀態，精確斷言生成的 `entities` 數量與型別、`constraints` 種類與 `targets`（包含 `entityId` 與 `subIndex: 0 | 1 | 2 | -1`）。
   - **嚴防「工具函式與畫布雙軌分裂」**：必須驗證 `SketchOverlay.tsx` / 3D 工具實際寫入 Store 的資料結構，與底層 `sketchGeometry.ts` / `generators/` 定義完全一致（例如：槽口必須拆解為獨立 `LINE` + `ARC` + 建構線，而非殘留舊版單一複合型別）。

3. **第三重：WASM 求解器數學與運動學取證（Solver & Kinematics Proof）**
   - **禁止只看圖形畫出來像不像**：每次產生圖元或施加約束後，必須驗證 `@salusoft89/planegcs` 回傳之真實求解狀態：
     - 自由度（`dof`）必須精確吻合理論值（如：未鎖原點之邊角/中心矩形 `dof === 4`、自由直槽口 `dof === 5`、圓弧槽口 `dof === 6`）。
     - 雅可比矩陣滿秩無奇異：`has_conflicting() === false`、`has_redundant() === false`、`has_partially_redundant() === false`。
   - **強制運動學拖曳壓力測試（`dragSolve` Invariant Check）**：
     - 幾何產生器產出圖元後，必須在測試中呼叫 `dragSolve` 模擬拉動其端點、圓心（`subIndex: 2`）或邊線，斷言拖曳後幾何特徵不發生崩潰或平行四邊形剪切變形（例如：拉動槽口圓弧端點時，跑道直邊與半圓弧必須始終保持正交相切；局部區域過定義時，其他獨立連通分量 `Connected Components` 的尺寸修改與拖曳必須 100% 正常運作）。

4. **第四重：OCCT B-Rep 拓撲合法性與幾何不變量取證（B-Rep & Memory Proof）**
   - 2D 草圖輪廓或 3D 特徵建模後，必須送入真實 `OpenCASCADE.js` WASM 核心：
     - 驗證 `face.IsNull() === false` 且 `BRepCheck_Analyzer.IsValid_1(shape) === true`。
     - 透過 `tesselateShape` 計算三角網格總面積／體積，與解析幾何理論公式（如帶孔矩形 $A = W \cdot H - \sum \pi r_i^2$、直槽口 $A = 2rL + \pi r^2$）比對，誤差必須在容許公差內。
     - 執行 1,000 次以上迴圈壓測，驗證 `OCCTScope` 回收後 `(oc as any).HEAPU8.byteLength` 零階梯式成長。

---

## 鐵律三：「舉一反三」延伸審計與幾何不變量排查法則

當發現任何單一工具或單一角度的缺陷時，**絕對禁止「頭痛醫頭、腳痛醫腳」僅測單一路徑**。測試代理人必須自動啟動以下四維度的「舉一反三（Extrapolation Audit）」排查矩陣：

1. **維度 A：全象限與參考點零偏誤排查（Quadrant & Origin Invariance）**
   - **防雷背景**：幾何演算法常因誤用 `(0, 0)` 原點計算外積（如 $x_1 y_2 - y_1 x_2 < 0$）或未隔離原點軸導引線，導致在特定象限失效。
   - **強制測試**：
     - 任何繪圖或編輯工具（如三點圓弧、三點圓弧槽口、圓角/倒角、智慧尺寸）必須在 **第一、二、三、四象限** 及 **跨越座標軸** 的位置各測一次。
     - 繪製斜線或多邊形時，當第 2 點經過原點水平/垂直導引虛線（$y \approx 0$ 或 $x \approx 0$）時，必須驗證**僅吸附座標點，絕不誤將斜線本體強制加上 `HORIZONTAL` / `VERTICAL` 約束**。

2. **維度 B：順時針與逆時針雙向掃掠排查（CW / CCW & Major/Minor Arc Invariance）**
   - **防雷背景**：底層圓弧雖統一以逆時針（CCW, `startAngle < endAngle`）儲存，但使用者互動可能順時針或逆時針拉動，且可能畫小於 $180^\circ$（劣弧）或大於 $180^\circ$（優弧）。
   - **強制測試**：
     - 凡涉及角度與圓弧之工具（圓心弧、三點弧、相切弧、圓弧槽口、三點圓弧槽口、環狀陣列、旋轉變形），必須同時測試 **逆時針拉動（CCW）**、**順時針拉動（CW）**、**小角度（$< 90^\circ$）** 與 **跨越 $180^\circ$ 優弧（$> 200^\circ$）** 四種組合。
     - 當順時針建立圓弧而交換 `startAngle` 與 `endAngle` 時，必須驗證起終點 `subIndex: 0 / 1` 的端點重合約束是否同步對應至正確的物理端點，且鏡射（Mirror）、等距（Offset）、陣列（Pattern）、旋轉（Rotate）後圓弧不會翻轉成 $360^\circ - \theta$ 的補弧。

3. **維度 C：同族姊妹工具普查（Sibling Tool Matrix）**
   - 一個產生器或編修工具出問題，同族工具必有高度風險。必須成組普查：
     - **矩形家族（6 種）**：邊角矩形、中心矩形、三點邊角矩形、三點中心矩形、平行四邊形、圓角矩形。
     - **槽口家族（4 種）**：直槽口、中心槽口、圓弧槽口、三點圓弧槽口。
     - **圓與弧家族（5 種）**：圓心圓、三點圓、圓心弧、三點弧、相切弧。
     - **拾取目標點家族（4 類）**：草圖原點（`ORIGIN`）、獨立點（`POINT`）、線/弧端點（`subIndex: 0 | 1`）、圓心與弧心（`subIndex: 2`）。驗證一處拾取（如智慧尺寸或手動約束），必須四類點目標全測！

4. **維度 D：連續操作與約束疊加去重排查（Sequential Operation & Deduplication）**
   - **防雷背景**：單次操作正常，但連續操作同一交點或邊線時，新舊約束疊加會造成過度定義。
   - **強制測試**：
     - **連續修剪/延伸**：兩條相交線 $L_1, L_2$，先剪 $L_1$ 產生 `POINT_ON_CURVE`，再剪 $L_2$ 至同一交點產生 `COINCIDENT` 時，必須斷言系統已自動掃除舊的 `POINT_ON_CURVE`，交點處 `0 衝突、0 冗餘`。
     - **連續圓角/倒角**：對同一個矩形連續倒 2 至 4 個角，或對「直線＋圓弧」、「圓弧＋圓弧」執行圓角與倒角，驗證既有水平/垂直/重合約束無損遷移且無回滾消失。
     - **多層嵌套（Bullseye）**：測試 1 層（單一外框）、2 層（外框＋內孔）、3 層（外框＋內孔＋孔內島嶼）的畫布著色與 OCCT 成面。

---

## 鐵律四：測試案例原子化與反脆弱結構規範

1. **禁止「大鍋炒連環塞同一 `test()`」導致中途斷言跳過**：
   - 在 Playwright (`e2e/*.spec.ts`) 與 Vitest 中，**每個獨立子工具或子情境必須獨立一個 `test('...', async () => { ... })`**（或搭配 `test.step` + `expect.soft`）。
   - 嚴禁將「邊角矩形、中心矩形、三點矩形、平行四邊形」塞在同一個 `test` 函式內順序執行，避免第一個子項斷言失敗拋出例外後，後方所有子項淪為「未執行盲區（Unverified Blind Spot）」。

2. **互動狀態機完整性測試（State Machine Edge Cases）**：
   - 針對多步點擊工具（如智慧尺寸先點第 1 點再點第 2 點、三點圓弧槽口 4 步點擊）：
     - 必須驗證點選第 1 個點目標（原點/端點/圓心/端點）後，狀態機**嚴禁提前進入單一圖元放置模式（`isPlacing`）**，必須等待第 2 個目標點選後才進入放置預覽。
     - 必須驗證繪圖中途按 `Esc` 鍵的「階梯式退回」：繪圖拉線中按 `Esc` 僅取消當前未完成圖元（保留工具啟用）；無預覽時按 `Esc` 退回選取模式（`SELECT`）；已有選取時按 `Esc` 清空選取集。

3. **圓形直徑 `Ø` 與圓弧半徑 `R` 語意契約分流**：
   - 智慧尺寸標註 `CIRCLE` 時，必須斷言預設產出 `type === 'DIAMETER'`（符號 `Ø`），輸入數值 $D$ 時底層圓半徑精確收斂為 $r = D / 2$；
   - 標註 `ARC` 時維持產出半徑 `DISTANCE`（符號 `R`），且兩者不得互相破壞向下相容性。

---

## 鐵律五：全階段測試覆蓋矩陣（Phase 1 ～ Phase 4 通用準則）

無論測試處於哪一個開發階段，皆須對應執行以下必測檢查項：

| 階段與領域 | 核心必測檢查項（Hard Assertions） |
| :--- | :--- |
| **Phase 1：基礎視埠、BVH 拾取與 IO** | 1. 視埠導覽（中鍵旋轉、`Ctrl+中鍵`平移、滾輪縮放、正視於 `Ctrl+8` 無奇異點翻轉）。<br>2. 藍框（左至右完全包含）與綠框（右至左碰觸即選）及 BVH 點/線/面精確射線拾取。<br>3. `.FCStd` / `STEP` / `DXF` / `.wcad` 匯入與匯出往返（Round-trip）幾何座標與 Placement 四元數零失真。 |
| **Phase 2：2D 草圖、生成拆解與 PlaneGCS** | 1. 全部繪圖產生器圖元拆解契約、初始 DOF、自動推論（$\le 5^\circ$ 水平/垂直）與零衝突檢查。<br>2. 修剪/延伸/分割/圓角/倒角/鏡射/線性與環狀陣列/等距/移動旋轉縮放之約束遷移與拓撲閉合。<br>3. 智慧尺寸全組合：單線 `(DX/DY/Aligned)`、兩線夾角 `ANGLE`、兩平行線距、圓直徑 `Ø`、弧半徑 `R`、以及**任意兩點（原點 `ORIGIN` / 端點 `0,1` / 圓心弧心 `2` / 獨立點）** 與點對線距離。<br>4. 局部過定義連通分量（DSU）隔離求解：一角衝突紅字時，獨立圖元修改尺寸 100% 正常更新。 |
| **Phase 3：3D 參數化特徵、DAG 與 TNP** | 1. DAG 特徵樹重算：修改上游草圖尺寸後，下游 Pad / Pocket / Revolve / Groove 自動重算且網格更新。<br>2. Rollback 回溯棒與 Undo/Redo 快照：回溯後抑制下游特徵，拉回後完整復原且舊 `BufferGeometry` 100% `.dispose()`。<br>3. TNP 拓撲命名保護：上游特徵小幅變更或新增孔洞後，下游依附於邊/面的 Fillet / Chamfer / Shell 透過 `TopoFingerprint` 幾何不變量正確重綁定，不發生跳號崩潰。 |
| **Phase 4：組裝件 6-DOF 結合與系統韌性** | 1. Component Instancing 共享記憶體：插入多個相同零件實例，驗證共用 `TopoDS_Shape` 且各自具備獨立 `gp_Trsf` 矩陣。<br>2. Mates 結合（重合、同軸心、平行、垂直、距離、角度）與 6-DOF 機構動態拖曳收斂。<br>3. AABB 快篩 + `BRepAlgoAPI_Common` 干涉體積精確檢出，以及 OPFS 本地防崩潰自動備份還原。 |

---

## 鐵律六：測試執行環境防雷與收工前強制閘門（Gate DoD）

在 Windows + PowerShell + Vite + Playwright + WebGL/WASM 環境下執行測試時，必須嚴格遵守以下工程紀律：

1. **清除殘留行程與 Vite 快取（杜絕雙 Store 實例分裂）**：
   - **防雷警語**：若背景殘留舊版 Vite 開發伺服器行程（Stale Process），HMR timestamp 分裂會導致瀏覽器內同時載入兩份 `useSketchStore.ts` 實例（造成點擊 Ribbon 按鈕有反應，但 `ConfirmationCorner` 或畫布完全不更新之幽靈現象）！
   - **標準處置**：當發現 UI 與 Store 狀態不同步時，第一步必須檢查並終止殘留之 Node/Vite 行程，清理 `node_modules/.vite` 快取後重新啟動。

2. **Playwright 單一 Worker 序列隔離與沙盒規範**：
   - 由於每個測試皆會啟動 WebGL Context 與雙 WASM Worker（OCCT + PlaneGCS），`playwright.config.ts` 必須維持 `workers: 1` 序列執行，防止多執行緒爭搶 GPU/WASM 記憶體導致假性逾時。
   - PowerShell 中一律呼叫 `npm.cmd` 與 `npx.cmd`（避免觸發 `.ps1` ExecutionPolicy 阻擋）；執行 Playwright 連線本地開發伺服器（`localhost:3000`）時，應啟用 `BypassSandbox: true` 確保 Loopback Socket 通訊順暢。

3. **兩次不過止損機制**：
   - 同一個測試失敗或 WASM 例外，**連續嘗試修復或調整定位器 2 次仍未解決時，嚴禁進行第 3 次盲目重試**。必須立即停手，分析並回報：（1）精確失敗行號與錯誤堆疊、（2）已排除的 2 個假設、（3）Store / DOM 快照證據。

4. **收工前強制五合一驗收閘門（5-in-1 Self-Check Gate）**：
   任何測試加固或品質閘門任務宣告完成（輸出 `<!-- GOAL_COMPLETE -->`）前，必須於 `FreeWebCad/` 目錄下實際跑過並附上以下五項全數通過之數據證明：
   - [ ] `npx.cmd tsc --noEmit`：**0 errors**（Strict TypeScript 零型別錯誤）。
   - [ ] `npx.cmd vitest run`：**100% PASS**（全量單元與 PlaneGCS 求解測試通過）。
   - [ ] `npm.cmd run test:occt`：**100% PASS**（全量真實 OCCT WASM 成面、3D 特徵與長跑零洩漏通過）。
   - [ ] `npm.cmd run test:e2e`：**100% PASS**（全量 Playwright 真實瀏覽器 E2E 測試通過，0 failed, 0 flaky）。
   - [ ] `npm.cmd run build`：**0 errors**（正式生產環境打包通過）。
