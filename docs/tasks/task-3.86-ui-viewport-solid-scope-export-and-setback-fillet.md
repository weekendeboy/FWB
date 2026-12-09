# Task 3.86: 多實體 Scope／單體匯出與圓角頂點縮進（Setback）前端 UI 及視埠互動

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.85（Worker Scope 全擴充、單體匯出 RPC 與 Setback 預覽/TNP 回寫就緒）
**執行模型建議**：`3.8 High`（純前端 React / Zustand / Three.js 視埠互動任務，嚴格遵守 `GEMINI.md` 鐵律一：**零 C++ 讀取**）
**設計規格藍本**：[p0-stage1.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage1.md) (Stage 3)、[p0-stage6.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage6.md) (Stage 6C)

---

## 一、背景與目標（對應 `p0-stage1.md` Stage 3 ＋ `p0-stage6.md` Stage 6C）

Worker 端已於 Task 3.78、3.83、3.84、3.85 建立完整多實體血統管理、單體 STEP/STL 匯出 RPC 與七階段圓角頂點縮進引擎。本任務在純前端 UI 與 Three.js 視埠補齊操作閉環：

1. **多實體目錄呈現、單體高亮拾取與右鍵單體匯出（Stage 1C）**：
   - **`useCadStore.ts`**：儲存最新 `solidCatalog`（依 `bodyId` 索引 `SolidCatalogEntry[]`）、處理 `DAGRepairedFeatureUpdate.targetSolidKeys` 自動轉址寫回，並提供透過 Worker RPC 執行單體 `exportSolidSTEP` / `exportSolidSTL` 下載的 Store action。
   - **`FeatureManagerTree.tsx`**：於 Body 節點下呈現「實體本體（Solid Bodies）」群組，列出各持久化 `solidKey`（顯示名稱與體積），支援點選高亮視埠對應單體，並於右鍵選單提供「匯出單體 STEP (.stp)」與「匯出單體 Binary STL (.stl)」。
   - **視埠單體高亮與拾取（`RenderPipeline.ts` / `useMeshSync.ts` / `SelectionRaycaster.ts` / `CADViewport.tsx`）**：依 `solidCatalog` 與面歸屬映射高亮指定 `solidKey` 之表面網格（確保舊 `BufferGeometry`/`Material` 銷毀時 100% 呼叫 `.dispose()`），並支援於「特徵範圍（Feature Scope）」選取槽開啟時在視埠直接點選目標單體加入 `targetSolidKeys`。
   - **共用 Scope 選取元件（`FeatureScopeSection.tsx` [NEW]）**：提供 SolidWorks 風格「特徵影響範圍（Feature Scope）」切換（`所有實體 ALL_BODIES` / `自動選擇 AUTO_SELECTED` / `所選實體 SELECTED_BODIES`）與目標實體標籤清單，接入 `PadPropertyManager.tsx`、`PocketPropertyManager.tsx`、`RevolvePropertyManager.tsx`、`GroovePropertyManager.tsx`、`HolePropertyManager.tsx`、`SweepPropertyManager.tsx`、`LoftPropertyManager.tsx`、`RibPropertyManager.tsx`。
2. **圓角頂點縮進（Setback）UI 與 `FILLET` 編輯模式同步頂點選取（Stage 6C）**：
   - **`Fillet3DPropertyManager.tsx`**：新增「縮進頂點（Setback Vertices）」區段：
     - 顯示已選頂點清單，點選頂點時自動帶入匯聚於該頂點的邊線並計算／顯示自然停止距離下限 $d_i^{\min}$ 提示；
     - 為每條匯聚邊提供縮進距離 `setbackDistance` 數值輸入框（支援即時預覽 `previewMode: true` 與無效距離警告）；
     - 提供補丁連續性切換（`G1` / `G2`）、肩比滑桿（`shoulderRatio`，預設 `0.65`，範圍 `0.60–0.67`）與 `allowQuadFallback` 切換。
   - **`SelectionRaycaster.ts` / `CADViewport.tsx`**：於 `FILLET` 編輯模式啟用頂點縮進槽位時，支援視埠同步點選匯聚頂點（`VERTEX`）並保留已選邊線不被清空。

---

## 二、嚴格施工邊界

- **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/`、`refs/` 或任何 `.h`/`.hxx`/`.cpp` 檔案。
- **主執行緒零 WASM 引入**：嚴禁在 `src/ui/*`、`src/store/*`、`src/viewport/*` 直接引入 `opencascade.js` 或 `@salusoft89/planegcs`。
- **建議順序**：若與 Task 3.87 / 3.88 接續執行，留意 `FeatureManagerTree.tsx`、`CADViewport.tsx` 與 `SelectionRaycaster.ts` 之修改不覆蓋彼此新增邏輯。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/store/useCadStore.ts` | 修改 | 維護 `solidCatalog`、回寫 `targetSolidKeys` 轉址與單體 STEP/STL 匯出呼叫 |
| `FreeWebCad/src/ui/LeftPanel/components/FeatureScopeSection.tsx` | 新增 | 共用特徵範圍（`ALL_BODIES` / `AUTO_SELECTED` / `SELECTED_BODIES`）UI 元件 |
| `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`（及 `Pocket` / `Revolve` / `Groove` / `Hole` / `Sweep` / `Loft` / `Rib`） | 修改 | 接入 `FeatureScopeSection`（支援從視埠／目錄點選目標 `solidKey`） |
| `FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx` | 修改 | 新增 Setback 頂點清單、匯聚邊縮進距離輸入框（含 $d_i^{\min}$ 下限顯示）、`G1`/`G2` 與肩比滑桿 |
| `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx` | 修改 | 顯示 Solid Bodies 單體目錄節點、點擊高亮與右鍵單體匯出 STEP / STL |
| `FreeWebCad/src/viewport/RenderPipeline.ts`、`useMeshSync.ts`、`SelectionRaycaster.ts`、`CADViewport.tsx` | 修改 | 單體分塊網格高亮與 `SELECTED_BODIES` 拾取；`FILLET` 模式同步點選匯聚 `VERTEX`；嚴格呼叫 `.dispose()` |
| `FreeWebCad/src/ui/__tests__/solidScopeAndSetbackUi.test.tsx` | 新增 | 前端單元測試：Scope UI 切換與 `targetSolidKeys` 更新、`Fillet3DPropertyManager` Setback 表單與下限驗證、單體匯出呼叫鏈 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試（含 `solidScopeAndSetbackUi.test.tsx`）100% PASS。
3. **`npm run build`**：`vite build` 正式打包零錯誤。
4. **GPU 資源與隔離檢查**：Three.js 單體高亮與重繪無 `BufferGeometry`/`Material` 洩漏；主執行緒零 WASM import、零 C++ 目錄接觸。
