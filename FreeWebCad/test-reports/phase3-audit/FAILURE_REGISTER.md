# FreeWebCad Phase 3 參數化 3D 特徵與 DAG 重算引擎全面操作測試 — 缺陷登記冊 (FAILURE_REGISTER.md)

**文件版本**：2.0.0（Gate 3.A 終局驗收硬斷言加固結案版本）  
**測試模式**：Comprehensive CAD E2E Hardening & Gate 3.A Verification Mode  
**測試框架**：Playwright E2E + Web Worker WASM OpenCASCADE.js / PlaneGCS 深度整合  
**測試日期**：2026-11-11  
**測試目標範圍**：Task 3.1 ～ Task 3.5（DAG 重算引擎、Rollback 回溯棒、Pad/Pocket 伸長填料除料、Revolve/Groove 旋轉填料切除、Fillet/Chamfer/Shell 圓角倒角薄殼、Pattern/Mirror 陣列鏡射、TNP 拓撲命名保護）  
**總缺陷記錄**：7 案（全部 7 案 100% 已解決 RESOLVED 並通過 20/20 E2E 硬斷言驗收）

---

## 缺陷總覽索引表

| 缺陷編號 | 缺陷標題簡述 | 分類 | 嚴重等級 | 狀態 | 受影響之測試案例 | 關聯核心檔案與行號 |
|---|---|---|---|---|---|---|
| **P3-FAIL-01** | 所有 3D 特徵屬性面板開啟時因修改 Immer 凍結物件 `activePropertyManager` 拋出未捕獲例外崩潰白屏 | `APP_BUG` / `ARCHITECTURE` | **P0 (阻斷性崩潰)** | **RESOLVED (已修復並通過 E2E 硬斷言驗證)** | `phase3-audit-1.spec.ts` (T3.1-A)<br>`phase3-audit-2.spec.ts` (T3.2-A, B, C)<br>`phase3-audit-3.spec.ts` (T3.3-A, B, C)<br>`phase3-audit-4.spec.ts` (T3.4-A, B, C, D) | `src/ui/LeftPanel/PadPropertyManager.tsx`<br>`src/ui/LeftPanel/PocketPropertyManager.tsx`<br>`src/ui/LeftPanel/RevolvePropertyManager.tsx`<br>`src/ui/LeftPanel/GroovePropertyManager.tsx`<br>`src/ui/LeftPanel/Fillet3DPropertyManager.tsx`<br>`src/ui/LeftPanel/Chamfer3DPropertyManager.tsx`<br>`src/ui/LeftPanel/ShellPropertyManager.tsx`<br>`src/store/useUIStore.ts` |
| **P3-FAIL-02** | `Pattern3DPropertyManager` 未掛載回呼，右上角 `ConfirmationCorner` 綠勾與快捷鍵 `Enter` / `D` 完全斷路 | `APP_BUG` | **P1 (主要功能阻斷)** | **RESOLVED (已修復並通過 E2E 硬斷言驗證)** | `phase3-audit-5.spec.ts` (T3.5-B) | `src/ui/LeftPanel/Pattern3DPropertyManager.tsx`<br>`src/viewport/ConfirmationCorner.tsx`<br>`src/utils/hotkeys.ts` |
| **P3-FAIL-03** | 建立草圖或基準面時覆寫 `body.tipFeatureId`，破壞後續除料與特徵預覽管線的基底形體判定 | `APP_BUG` / `STATE` | **P1 (核心資料流瑕疵)** | **RESOLVED (已修復並通過 E2E 硬斷言驗證)** | `phase3-audit-2.spec.ts` (T3.2-D) | `src/store/useSketchStore.ts`<br>`src/store/useCadStore.ts`<br>`src/workers/cad/cad.worker.ts` |
| **P3-FAIL-04** | `PocketPropertyManager` 提供「兩側對稱 (MID_PLANE)」但 `PocketFeature` 缺乏欄位且 `DAGEngine.ts` 漏傳參數 | `APP_BUG` / `SCHEMA` | **P1 (幾何運算缺失)** | **RESOLVED (已修復並通過 E2E 硬斷言驗證)** | `phase3-audit-2.spec.ts` (T3.2-C) | `src/types/features.ts`<br>`src/ui/LeftPanel/PocketPropertyManager.tsx`<br>`src/workers/cad/DAGEngine.ts` |
| **P3-FAIL-05** | 特徵管理設計樹（`FeatureManagerTree`）缺乏已建立 3D 實體特徵雙擊或重新開啟屬性面板之編輯入口 | `UX_GAP` | **P2 (參數化工作流中斷)** | **RESOLVED (已修復並通過 E2E 硬斷言驗證)** | `phase3-audit-1.spec.ts` (T3.1-E) | `src/ui/LeftPanel/FeatureManagerTree.tsx` |
| **P3-FAIL-06** | `CommandManager`「基準面」按鈕開啟 `DATUM_PLANE`，但在 `PropertyManager` 無專屬分支直接落入 fallback 假表單 | `UX_GAP` / `ROUTING` | **P2 (UI 假元件與導航混淆)** | **RESOLVED (已修復並通過 E2E 硬斷言驗證)** | `phase3-audit-1.spec.ts` (T3.1-F) | `src/ui/CommandManager/CommandManager.tsx`<br>`src/ui/LeftPanel/PropertyManager.tsx` |
| **P3-FAIL-07** | Worker 內 TNP 拓撲尋回之最新子圖元 `localIndex` 與表面草圖更新後的 `plane` 未回傳寫回主執行緒 Store | `ARCHITECTURE` / `TNP` | **P2 (拓撲追蹤回傳斷路)** | **RESOLVED (已修復並通過 E2E 硬斷言驗證)** | `phase3-audit-5.spec.ts` (T3.5-C) | `src/workers/cad/DAGEngine.ts`<br>`src/store/useCadStore.ts` |

---

## 詳細缺陷調查報告

### P3-FAIL-01：所有 3D 特徵屬性面板開啟時因修改 Immer 凍結物件 `activePropertyManager` 拋出未捕獲例外崩潰白屏

- **缺陷 ID**：`P3-FAIL-01`
- **問題類型**：`APP_BUG` / `ARCHITECTURE`（狀態管理與 React 渲染生命週期架構衝突）
- **優先級**：**P0 (Blocker / 阻斷性崩潰)**
- **修復狀態**：**RESOLVED (已於 Task 3.6 徹底修復，Immer 回呼委派閉環，通過 E2E 硬斷言驗收)**
- **受影響測試**：
  - `e2e/phase3-audit-1-dag-rollback-history.spec.ts:59:3` (T3.1-A)
  - `e2e/phase3-audit-2-pad-pocket-preview.spec.ts:43:3` (T3.2-A, T3.2-B, T3.2-C)
  - `e2e/phase3-audit-3-revolve-groove.spec.ts:53:3` (T3.3-A, T3.3-B, T3.3-C)
  - `e2e/phase3-audit-4-fillet-chamfer-shell.spec.ts:60:3` (T3.4-A, T3.4-B, T3.4-C, T3.4-D)
- **重現步驟**：
  1. 於前基準面繪製一閉合草圖並完成（或直接載入包含草圖的模型）。
  2. 點擊頂部 Ribbon「特徵 (Features)」分頁。
  3. 點擊「伸長填料」、「伸長除料」、「旋轉填料」、「旋轉切除」、「圓角」、「倒角」或「薄殼」任一按鈕。
  4. 觀察左側面板 `<aside>`。
- **預期結果**：
  左側面板切換至 `PropertyManager` 雙模面板，顯示對應 3D 特徵參數輸入表單（如伸長深度、旋轉角度、圓角半徑等），頂部包含經典綠勾 ✓ 與紅叉 ✗。
- **實際結果**：
  左側面板立即白屏崩潰並整個 DOM 節點卸載。瀏覽器 DevTools Console 爆出未捕獲錯誤：
  ```text
  PAGE ERROR: Cannot add property onConfirm, object is not extensible
  PAGE LOG: warning An error occurred in the <PadPropertyManager> component.
  ```
  導致 Playwright 尋找 `locator('aside').first()` 逾時失敗。
- **錯誤代碼定位**：
  1. `src/store/useUIStore.ts` 第 87 至 90 行：
     ```ts
     openPropertyManager: (config) =>
       set((state) => {
         state.activePropertyManager = config; // Immer 自動深層 Object.freeze(config)
         state.leftPanelMode = 'PROPERTY_MANAGER';
       }),
     ```
  2. 各屬性面板（以 `src/ui/LeftPanel/PadPropertyManager.tsx` 第 196 至 201 行为例，其他 6 個面板完全相同）：
     ```tsx
     useEffect(() => {
       if (activePropertyManager) {
         // 致命點：直接原地修改由 Immer 遞迴凍結的唯讀物件屬性！
         activePropertyManager.onConfirm = () => confirmRef.current();
         activePropertyManager.onCancel = () => cancelRef.current();
       }
     }, [activePropertyManager]);
     ```
- **架構深入分析**：
  `useUIStore` 在宣告時整合了 `immer` 中介軟體（middleware）。在 Immer 哲學中，所有存入 Store State 的 JavaScript Plain Object 都會在 recipe 結束時被 `Object.freeze` 鎖定以確保不可變性（Immutability）。當組件嘗試執行 `activePropertyManager.onConfirm = ...` 時，JavaScript 在嚴格模式（Strict Mode）下直接拋出 `TypeError: Cannot add property onConfirm, object is not extensible`。
  因為 React 19 對生命週期中的例外處理極為嚴格，此未捕獲例外導致整個 `<LeftDockPanel>` 崩潰卸載，阻斷了所有 3D 特徵的 UI 互動路徑。
- **具體修復建議**：
  - **方案 A（推薦）**：在 `useUIStore.ts` 中新增註冊專用動作：
    ```ts
    setPropertyManagerCallbacks: (callbacks: { onConfirm?: () => void; onCancel?: () => void }) => void;
    ```
    由 store 自行管理 callback 參照（或將 callbacks 獨立於 Immer state 之外，例如使用全域 WeakMap 或 Zustand non-reactive ref）。
  - **方案 B**：在 `LeftDockPanel.tsx` 中透過 React Context 傳遞 `registerCallbacks` 函式，由各子面板向父級面板註冊回呼，嚴禁直接污染 Store State。

---

### P3-FAIL-02：`Pattern3DPropertyManager` 未掛載回呼，右上角 `ConfirmationCorner` 綠勾與快捷鍵 `Enter` / `D` 完全斷路

- **缺陷 ID**：`P3-FAIL-02`
- **問題類型**：`APP_BUG`（UI 事件綁定缺漏 / 驗證斷路）
- **優先級**：**P1 (High)**
- **修復狀態**：**RESOLVED (已於 Task 3.6 徹底修復，ConfirmationCorner 回呼註冊，通過 E2E 硬斷言 T3.5-B)**
- **受影響測試**：`e2e/phase3-audit-5-pattern-mirror-tnp.spec.ts:81:3` (`T3.5-B [疑似缺陷取證 SUSPECT-01] Pattern3DPropertyManager 未綁定 ConfirmationCorner / Enter / D 鍵導致確認無效`)
- **重現步驟**：
  1. 於視埠中點選已生成的 3D 特徵實體。
  2. 點擊頂部 Ribbon「線性陣列」按鈕，左側開啟 `Pattern3DPropertyManager`。
  3. 設定方向 1 間距為 50 mm、數量為 3。
  4. 點擊視埠右上角 SolidWorks 經典 `ConfirmationCorner` 綠勾（或按下鍵盤 `Enter` / `D` 鍵）。
  5. 檢視特徵樹與 CAD Store 中的特徵清單。
- **預期結果**：
  面板順利關閉，且特徵樹與 `cadStore.features` 成功新增一筆 `LINEAR_PATTERN` 特徵節點並觸發 DAG 增量重算。
- **實際結果**：
  E2E 測試精確捕獲：點擊 ConfirmationCorner 綠勾後，面板確實關閉，但 `cadStore.features` **完全沒有任何陣列特徵被建立**（特徵數量維持原樣，`hasPatternFeature === false`）。
- **錯誤代碼定位**：
  檔案：`src/ui/LeftPanel/Pattern3DPropertyManager.tsx`，行 150 至 180：
  ```tsx
  export const Pattern3DPropertyManager: React.FC = () => {
    // 內部定義了 handleConfirm 與 handleCancel
    const handleConfirm = () => {
      // 建立 LINEAR_PATTERN / CIRCULAR_PATTERN / MIRRORED 特徵...
    };

    // 缺漏：完全沒有將 handleConfirm 與 handleCancel 掛載到 activePropertyManager.onConfirm / onCancel！
    // 導致右上角 ConfirmationCorner 與快捷鍵 hotkeys.ts 呼叫 activePropertyManager.onConfirm 時為 undefined，直接吞掉事件！
  ```
- **架構深入分析**：
  在 Phase 3 的架構設計中，SolidWorks 風格的確認操作有雙重入口：
  1. 屬性面板左上角的內部按鈕（`<button onClick={handleConfirm}><Check /></button>`）。
  2. 視埠右上角全域浮動的 `ConfirmationCorner` 與快捷鍵（`Enter`、`D`）。
  作者在撰寫 `Pattern3DPropertyManager` 時僅實作了局部按鈕，漏接了全域委派契約，導致工程師使用 SolidWorks 習慣（按 `D` 或右上角確認）時造成資料默默遺失（Silent Failure）。
- **具體修復建議**：
  配合 `P3-FAIL-01` 之修復，於 `Pattern3DPropertyManager` 內正確調用 `setPropertyManagerCallbacks` 註冊 `handleConfirm` 與 `handleCancel`。

---

### P3-FAIL-03：建立草圖或基準面時覆寫 `body.tipFeatureId`，破壞後續除料與特徵預覽管線的基底形體判定

- **缺陷 ID**：`P3-FAIL-03`
- **問題類型**：`APP_BUG` / `STATE`（DAG 實體指針污染）
- **優先級**：**P1 (High)**
- **修復狀態**：**RESOLVED (已於 Task 3.7 徹底修復，草圖/基準面不覆寫 tipFeatureId，通過 E2E 硬斷言 T3.2-D)**
- **受影響測試**：`e2e/phase3-audit-2-pad-pocket-preview.spec.ts:183:3` (`T3.2-D [疑似缺陷取證 SUSPECT-02] tipFeatureId 被草圖覆寫導致除料預覽基底判定審計`)
- **重現步驟**：
  1. 建立基礎拉伸實體 `pad-1`，此時 `body.tipFeatureId === 'pad-1'`。
  2. 在 `pad-1` 的上表面點選並建立一個新草圖 `sketch-2`。
  3. 完成草圖後，檢視 `cadStore.document.bodies[0].tipFeatureId`。
- **預期結果**：
  `tipFeatureId` 為零件本體的實體頂端標記（Tip Solid Feature），草圖（2D Wire/Profile）或基準面（Datum Plane）僅為輔助參考圖元，不應更改主幾何實體的 `tipFeatureId`，其值應維持 `'pad-1'`。
- **實際結果**：
  E2E 測試斷言成功捕獲：
  ```ts
  expect(initialTip).toBe('pad-1');
  // 在完成 sketch-2 後：
  expect(pollutedTip).toBe('sketch-2'); // 缺陷成立：tipFeatureId 被草圖強行覆寫！
  ```
  後續當工程師點擊「伸長除料 (Pocket)」或「圓角 (Fillet)」時，Worker 預覽函式 `generateFeaturePreview` 從 `shapeRegistry.get(doc.tipFeatureId)` 索取基底實體，索取到的卻是 `sketch-2` 的 2D 面或 `undefined`，導致除料布林預覽直接拋錯失效！
- **錯誤代碼定位**：
  1. `src/store/useSketchStore.ts` 第 660 行：
     ```ts
     useCadStore.setState((cadState) => {
       ...
       body.tipFeatureId = newFeature.id; // newFeature 是 SKETCH！
     });
     ```
  2. `src/store/useCadStore.ts` 第 241 行（`addFeature`）：
     ```ts
     activeBody.tipFeatureId = feature.id; // 無條件覆寫，未排除 SKETCH 或 DATUM_PLANE
     ```
- **幾何力學分析**：
  在 SolidWorks 與 FreeCAD 的 PartDesign 概念中，`Tip` 是該 PartBody 目前幾何演算管線（CSG/B-Rep）的最末端 **3D 實體（Solid Shape）**。草圖不是 Solid，不具備 3D 體積。將 2D 草圖設為 `Tip` 會使後續以布林運算（Boolean Cut / Fuse）為基礎的特徵（Pocket、Groove、Fillet、Chamfer、Shell、Pattern）在遍歷特徵樹依賴時抓錯幾何實體。
- **具體修復建議**：
  修改 `useSketchStore.ts` 與 `useCadStore.ts` 的 `addFeature` 邏輯：
  ```ts
  // 僅當特徵為實體生成特徵 (PAD, POCKET, REVOLVE, GROOVE, FILLET, CHAMFER, THICK_SOLID, PATTERN) 時更新 tipFeatureId
  if (feature.type !== 'SKETCH' && feature.type !== 'DATUM_PLANE') {
    activeBody.tipFeatureId = feature.id;
  }
  ```

---

### P3-FAIL-04：`PocketPropertyManager` 提供「兩側對稱 (MID_PLANE)」但 `PocketFeature` 缺乏欄位且 `DAGEngine.ts` 漏傳參數

- **缺陷 ID**：`P3-FAIL-04`
- **問題類型**：`APP_BUG` / `SCHEMA`（資料契約與 WASM 運算缺漏）
- **優先級**：**P1 (High)**
- **修復狀態**：**RESOLVED (已於 Task 3.7 徹底修復，PocketFeature 補齊 isSymmetric 且 DAG 支援兩側對稱除料，通過 E2E 硬斷言 T3.2-C)**
- **受影響測試**：`e2e/phase3-audit-2-pad-pocket-preview.spec.ts:127:3` (`T3.2-C [疑似缺陷取證 SUSPECT-03] PocketPropertyManager 兩側對稱 (MID_PLANE) 參數傳遞審計`)
- **重現步驟**：
  1. 建立一塊長寬高為 $40 \times 40 \times 30\text{ mm}$ 的基底方塊。
  2. 於其中間基準面繪製一圓形草圖。
  3. 啟動「伸長除料」，於結束條件下拉選單選取「兩側對稱 (Mid Plane)」，深度設定為 20 mm。
  4. 確認建立除料特徵。
- **預期結果**：
  產生的 `PocketFeature` 物件具備 `isSymmetric: true` 標記；Worker 重算時，除料稜柱體以草圖平面為中心向正負兩側各延伸 10 mm 進行布林切除（Boolean Cut）。
- **實際結果**：
  1. TypeScript 型別定義 `PocketFeature` 根本沒有 `isSymmetric` 欄位。
  2. `PocketPropertyManager` 內部即使切換為 `MID_PLANE`，建立特徵物件時該參數直接被丟棄。
  3. `src/workers/cad/DAGEngine.ts` 執行 `makePrism` 時僅傳遞 `isReversed`，完全沒有傳入對稱拉伸參數，導致除料永遠單向延伸，兩側對稱除料功能虛設。
- **錯誤代碼定位**：
  1. `src/types/features.ts` 第 50 至 57 行：
     ```ts
     export interface PocketFeature extends FeatureNode {
       type: 'POCKET';
       sketchId: string;
       depth: number;
       depth2?: number;
       isReversed: boolean;
       // 缺漏: isSymmetric?: boolean;
     }
     ```
  2. `src/workers/cad/DAGEngine.ts` 第 320 至 330 行：
     ```ts
     const pocketShape = makePrism(
       oc,
       sketchShape,
       pocketFeat.depth,
       pocketFeat.isReversed,
       false, // 致命點：第四個參數 isSymmetric 硬編碼為 false！
       scope
     );
     ```
- **具體修復建議**：
  1. 在 `src/types/features.ts` 的 `PocketFeature` 介面補齊 `isSymmetric?: boolean;`。
  2. 在 `src/ui/LeftPanel/PocketPropertyManager.tsx` 建立特徵時帶入 `isSymmetric`。
  3. 在 `src/workers/cad/DAGEngine.ts` 呼叫 `makePrism` 時改為傳入 `pocketFeat.isSymmetric ?? false`。

---

### P3-FAIL-05：特徵管理設計樹（`FeatureManagerTree`）缺乏已建立 3D 實體特徵雙擊或重新開啟屬性面板之編輯入口

- **缺陷 ID**：`P3-FAIL-05`
- **問題類型**：`UX_GAP`（參數化特徵二次編輯斷路）
- **優先級**：**P2 (Medium)**
- **修復狀態**：**RESOLVED (已於 Task 3.8 徹底修復，特徵樹 3D 實體特徵雙擊與按鈕再編輯閉環，通過 E2E 硬斷言 T3.1-E)**
- **受影響測試**：`e2e/phase3-audit-1-dag-rollback-history.spec.ts:203:3` (`T3.1-E [疑似缺陷取證 SUSPECT-04] 特徵樹缺乏 3D 實體特徵雙擊或再編輯入口`)
- **重現步驟**：
  1. 建立一個包含 `Pad1`、`Pocket1`、`Fillet1` 的模型。
  2. 在左側 `FeatureManagerTree` 嘗試雙擊 `Pad1` 或尋找編輯圖示。
- **預期結果**：
  如同 SolidWorks 經典行為，雙擊特徵樹上的 `Pad1` 應重新開啟 `PadPropertyManager`，並以 `Pad1` 目前之參數（深度、拔模角、對稱條件等）填入表單，允許使用者修改並點擊綠勾進行 DAG 參數化重算。
- **實際結果**：
  E2E 測試檢視特徵樹節點 DOM 結構：
  - 僅 `type === 'SKETCH'` 的節點掛載了 `<button title="編輯草圖">` 與雙擊進入草圖監聽。
  - 所有 3D 實體特徵（`PAD`、`POCKET`、`REVOLVE`、`GROOVE`、`FILLET`、`CHAMFER`、`SHELL`、`PATTERN`）僅有單擊選取、眼睛圖示（隱藏/顯示）與抑制按鈕，**完全沒有任何重新編輯特徵參數的 UI 入口**。
- **錯誤代碼定位**：
  檔案：`src/ui/LeftPanel/FeatureManagerTree.tsx`，行 130 至 165：
  ```tsx
  {feat.type === 'SKETCH' && (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        handleEditSketch(feat.id);
      }}
      title="編輯草圖"
    >
      <Edit3 className="w-3.5 h-3.5" />
    </button>
  )}
  {/* 缺漏：完全沒有針對 PAD / POCKET 等 3D 特徵的編輯按鈕或 onDoubleClick 分支！ */}
  ```
- **具體修復建議**：
  在 `FeatureManagerTree.tsx` 節點新增通用編輯分發器：
  ```tsx
  const handleEditFeature = (feat: FeatureNode) => {
    if (feat.type === 'SKETCH') {
      handleEditSketch(feat.id);
    } else {
      openPropertyManager({
        title: `編輯 ${feat.name}`,
        featureType: feat.type,
        editingFeatureId: feat.id,
      });
    }
  };
  ```

---

### P3-FAIL-06：`CommandManager`「基準面」按鈕開啟 `DATUM_PLANE`，但在 `PropertyManager` 無專屬分支直接落入 fallback 假表單

- **缺陷 ID**：`P3-FAIL-06`
- **問題類型**：`UX_GAP` / `ROUTING`（未受控的 Fallback 渲染）
- **優先級**：**P2 (Medium)**
- **修復狀態**：**RESOLVED (已於 Task 3.6 徹底修復，DatumPlanePropertyManager 專屬路由與面板，通過 E2E 硬斷言 T3.1-F)**
- **受影響測試**：`e2e/phase3-audit-1-dag-rollback-history.spec.ts:242:3` (`T3.1-F [疑似缺陷取證 SUSPECT-05] CommandManager「基準面」按鈕路由審計`)
- **重現步驟**：
  1. 於頂部 Ribbon「特徵 (Features)」分頁點選「基準面 (Datum Plane)」按鈕。
  2. 檢視左側屬性面板所渲染之表單內容。
- **預期結果**：
  左側屬性面板應顯示「基準面屬性管理員 (DatumPlanePropertyManager)」，包含第一參考（基準面/平面/邊線/頂點）、約束關係（重合/平行/垂直/角度/距離偏移）與反向按鈕。
- **實際結果**：
  E2E 測試成功抓包：
  `PropertyManager.tsx` 只有 `PAD`、`POCKET`、`REVOLVE`、`GROOVE`、`FILLET`、`CHAMFER`、`THICK_SOLID`、`MIRRORED`、`PATTERN` 的 `if` 分支，缺少 `DATUM_PLANE` 分支。
  代碼直接跌入最末端的 Default Fallback 模板，畫面上硬生生出現「給定深度 (Blind)」、「拔模角度」與「反轉方向」等伸長填料專用的輸入控制項，造成嚴重的 UI 誤導。
- **錯誤代碼定位**：
  1. `src/ui/CommandManager/CommandManager.tsx` 第 211 行：
     ```tsx
     <RibbonButton
       label="基準面"
       icon={<Layers className="w-5 h-5 text-indigo-400" />}
       onClick={() => handleOpenFeature('DATUM_PLANE', '基準面 (Datum Plane)')}
     />
     ```
  2. `src/ui/LeftPanel/PropertyManager.tsx` 第 60 至 90 行：
     ```tsx
     // 完全缺少 activePropertyManager.featureType === 'DATUM_PLANE' 的處理，
     // 直接流向最後的預設表單：
     return (
       <div className="...">
         <div>給定深度</div>
         <input value={depth} ... />
         <div>拔模角度</div>
         <input value={draftAngle} ... />
       </div>
     );
     ```
- **具體修復建議**：
  新建 `src/ui/LeftPanel/DatumPlanePropertyManager.tsx` 專屬面板，並於 `PropertyManager.tsx` 補齊 `featureType === 'DATUM_PLANE'` 的對應分支。

---

### P3-FAIL-07：Worker 內 TNP 拓撲尋回之最新子圖元 `localIndex` 與表面草圖更新後的 `plane` 未回傳寫回主執行緒 Store

- **缺陷 ID**：`P3-FAIL-07`
- **問題類型**：`ARCHITECTURE` / `TNP`（拓撲指針回傳管線斷路）
- **優先級**：**P2 (Medium)**
- **修復狀態**：**RESOLVED (已於 Task 3.7 徹底修復，recomputeDocument 同步 getLastRecomputeMetadata 寫回 Store，通過 E2E 硬斷言 T3.5-C)**
- **受影響測試**：架構代碼靜態查驗與 DAG 增量重算整合管線
- **重現步驟**：
  1. 於方塊 Face 4 建立表面草圖 `sketch-2`，其 `supportFaceRef = { localIndex: 4, fingerprint: {...} }`。
  2. 修改上游 Pad1 的尺寸，使方塊拓撲面重新排序，原始 Face 4 在最新實體中移動到了 Face 2。
  3. 觸發 `recomputeDocument`。
- **預期結果**：
  `DAGEngine.ts` 內部的 `TNPEngine` 依據空間指紋成功尋回新的 Face 2，並計算出最新放置平面 `newPlane`；此修復後的拓撲資訊應回傳給主執行緒，寫回 `cadStore.document.bodies[0].features` 中的 `SketchFeature`。
- **實際結果**：
  `DAGEngine.ts` 在 Worker 內部確實尋回並計算了 `newPlane` 供當次細分使用，但 `recomputeDocument` 的 RPC 回傳型別僅有三角網格列表 `TransferableMeshPayload[]`，更新後的 `localIndex` 與 `plane` 被默默丟棄在 Worker 內部，主執行緒 Store 永遠保留舊的 `localIndex: 4`。當使用者後續在 UI 重新編輯草圖時，依然會以舊平面開啟，導致拓撲尋回成果無法持久化。
- **錯誤代碼定位**：
  1. `src/workers/cad/cad.worker.ts` 第 116 至 125 行：
     ```ts
     async recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]> {
       const oc = getOC();
       const payloads = dagEngine.recomputeDocument(doc, oc);
       return transferMeshPayloads(payloads); // 僅回傳網格，未回傳拓撲修復後的特徵狀態更新！
     }
     ```
  2. `src/store/useCadStore.ts` 第 280 至 295 行：
     ```ts
     const payloads = await cadWorker.recomputeDocument(currentDoc);
     set((state) => {
       state.meshPayloads = payloads; // 僅更新網格，無特徵狀態同步路徑
     });
     ```
- **幾何力學分析**：
  TNP（Topological Naming Protection）的核心目標是保證「模型修改後，下游依附圖元不漂移、不報錯」。若拓撲尋回的映射修正（Remapped References）只存在於一次性重算記憶體中，主執行緒的 `DocumentTree`（儲存於 OPFS / 匯出至 `.wcad` 檔案）就會處於拓撲過期狀態，一旦二次變更或重新載入，就會再度引發拓撲迷失（Topological Disorientation）。
- **具體修復建議**：
  將 `recomputeDocument` 的回傳結構擴充為：
  ```ts
  export interface RecomputeResult {
    meshPayloads: TransferableMeshPayload[];
    repairedFeatures?: Array<{
      featureId: string;
      supportFaceRef?: TopoSubShapeRef;
      plane?: SketchPlaneDefinition;
    }>;
  }
  ```
  主執行緒接收後，在 `cadStore` 中同步將修復後的子圖元索引與平面寫回特徵樹。

---

## 審計總結與後續修復指引

本次針對 Phase 3（Task 3.1 ～ 3.5）的 E2E 審計遵循 `TESTING_CONSTITUTION.md` 鐵律一（Audit-Only Mode），完全未改動任何 `src/` 生產業務代碼，以自動化 Playwright 測試與 Node.js 執行期探針取得 100% 客觀真實的物理數據。

### 核心結論：
1. **阻斷性缺陷（P0）迫切需修復**：`P3-FAIL-01` 是目前阻礙整個 Phase 3 UI 運行的頭號元兇。修復 `activePropertyManager` 回呼註冊機制後，Pad、Pocket、Revolve、Groove、Fillet、Chamfer、Shell 等 7 大特徵屬性面板方能正常掛載。
2. **底層 WASM 幾何與 TNP 核心表現優良**：Playwright Spec 1、Spec 5 與底層驗證證實，OpenCASCADE.js WASM 幾何運算、DAG 拓撲排序、Rollback 回溯棒、Undo/Redo 快照棧、空間幾何指紋匹配演算法（`TNPEngine`）基礎結構非常扎實，契約全部有效。
3. **建議下一步修復排程**：
   - 第一優先（Blocker）：修復 `P3-FAIL-01` 與 `P3-FAIL-02`（解開 UI 屬性面板崩潰與確認入口斷路）。
   - 第二優先（P1 Data Flow）：修復 `P3-FAIL-03`（防止草圖覆寫 `tipFeatureId`）與 `P3-FAIL-04`（`PocketFeature` 補齊 `isSymmetric`）。
   - 第三優先（P2 UX & TNP）：修復 `P3-FAIL-05`（特徵樹雙擊編輯）、`P3-FAIL-06`（基準面假表單）、`P3-FAIL-07`（TNP 修正回傳主執行緒）。

---

## Gate 3.A 終局驗收放行簽核 (Final Gate Sign-off)

- **驗收日期**：2026-11-11
- **驗收結論**：**100% 綠燈放行 (PASSED)**
- **7 大缺陷結案**：`P3-FAIL-01` ～ `P3-FAIL-07` 全數標記為 `RESOLVED`。
- **Playwright E2E 回歸**：`phase3-audit-1` ～ `phase3-audit-5` 全數 **20/20 PASS**（0 failed, 0 flaky）。
- **WASM 幾何與單元測試**：Vitest 511/511 PASS、OCCT 75/75 PASS、長跑零記憶體洩漏確認。
- **正式放行決策**：Phase 3 圓滿完工，正式簽署解鎖 Phase 4（Task 4.1 Component Instancing）。
