# Task 3.71: `301-1` 實戰發現之 3D 視埠選取穩定性與屬性面板交互修復 (Viewport & PropertyManager UI Ergonomics Remediation)

**狀態**：待實作 (`[ ]`)
**依賴**：Task 3.70（`301-1` 全幾何與 E2E 閉環完檢）
**執行模型建議**：`3.8 High`（純前端 React / Three.js 視埠與 PropertyManager 狀態交互修復，零 C++ 讀取）

---

## 一、背景與問題來源

在完成丙級立體製圖 `301-1`（水龍頭把手 Stage 1 → Stage 2 → Stage 3）100% 全 UI 模擬建模過程中，實證暴露出 4 項不影響底層幾何運算、但會明顯干擾真實操作流暢度與引發誤選／誤消的前端 UI 缺陷：

1. **切換選邊／選面模式或顯示樣式時，視埠鏡頭被強制 `zoomToFit()` 重置**（`FreeWebCad/src/viewport/hooks/useMeshSync.ts` `L163–L177` vs. `L502–L510`）：
   - `L502–L510` 已存在僅更新 `viewportStyle` 與 `selectionMode` 的輕量 `useEffect`，但 `L177` 的大型網格重建 `useEffect` 依賴陣列仍殘留 `viewportStyle` 與 `selectionMode`。
   - 造成使用者先拉近／轉好內腔或小邊線視角後，一旦開啟 `圓角`／`倒角`（切換 `selectionMode` 至 `'EDGE'`），整組網格會被重建並呼叫 `controllerRef.current?.zoomToFit()`，將相機鏡頭強行拉回全局。
2. **多子圖元 3D 拾取模式下誤觸基準面會清空已選清單**（`FreeWebCad/src/viewport/CADViewport.tsx` `L862–L867`, `L948–L972`）：
   - `L1083` 點擊空白處已具備 `!activeProp` 防呆保護；但開啟 `FILLET` / `CHAMFER` / `THICK_SOLID` / `DRAFT` / `SURFACE_OFFSET` / `REPLACE_FACE`（`isMultiSubShapeOp`）時，若游標射線貼近基準面或穿過薄殼空腔命中 `isDatumHit`，仍會進入基準面選取分支並於 `L952` 呼叫 `setSelectedSubShapes([])`，一次清光先前選好的全部邊線或表面。
3. **`BooleanPropertyManager` 預設工具清單漏排除已被 `CUT_WITH_SURFACE` 裁切的原始未合併實體**（`FreeWebCad/src/ui/LeftPanel/BooleanPropertyManager.tsx` `L38–L83`）：
   - `computeDefaultBooleanToolIds` 目前僅將上游 `BOOLEAN` 與 `SPLIT_BODY` 消耗之工具本體納入 `consumedToolIds`（`L45–L60`），未排除 `CUT_WITH_SURFACE` 的 `targetSolidFeatureId`。
   - 進行「未合併填料 (`mergeSolids: false`) ➔ `CUT_WITH_SURFACE` 裁切 ➔ `BOOLEAN (Cut)`」造型時，面板會同時將「裁切後實體」與「未裁切的原始填料」一起預設勾選，容易造成使用者誤將整根原始實體從主體減除。
4. **變化半徑圓角 (`VARIABLE`) 的「相切傳播」無法於選邊前預先關閉**（`FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx` `L812–L820`, `L1021–L1029`）：
   - `CONSTANT` 模式在未選邊時即顯示 `相切傳播 (Tangent Propagation)` checkbox；但 `VARIABLE` 模式將該控制項包在 `{filletMode === 'VARIABLE' && focusedDraft && (...)}` 內部（`L825`, `L1021`），使用者必須先點選第 1 條邊（此時預設已啟用相切傳播並連帶帶入相鄰邊線）後才能取消勾選。

---

## 二、具體實作規範（嚴格限定前端 UI / Viewport 邊界）

### 1. 解除 `useMeshSync` 切換模式時的相機重置 (`useMeshSync.ts`)
- 在 `FreeWebCad/src/viewport/hooks/useMeshSync.ts` 中，使用 `useRef` 同步最新 `viewportStyle` 與 `selectionMode` 供 `L163–L164` 建立新 mesh group 時套用初始樣式與選取模式，並將 `viewportStyle` 與 `selectionMode` **移出 `L177` 主網格重建 `useEffect` 依賴陣列**。
- 確認切換 `EDGE` / `FACE` / `ALL` 或更改著色線框模式時，僅執行 `L502–L510` 輕量更新，不再清空重建 Three.js `BufferGeometry` 也不再呼叫 `zoomToFit()`。

### 2. 多子圖元拾取模式忽略基準面清空攔截 (`CADViewport.tsx`)
- 在 `FreeWebCad/src/viewport/CADViewport.tsx` 將 `isMultiSubShapeOp` 的判斷提前至射線檢測階段（或涵蓋所有僅選取模型子圖元的 `activeProp` 狀態）：
  - 當 `isMultiSubShapeOp` 為 `true` 時，略過基準面命中判定（`isDatumHit = false`），確保游標穿過開口或靠近基準面點選時，射線優先拾取模型 `EDGE` / `FACE` 且**絕不觸發 `setSelectedSubShapes([])`**。
  - 點選非目標處仍保留現有 `!activeProp` 保護機制。

### 3. `computeDefaultBooleanToolIds` 納入 `CUT_WITH_SURFACE` 消耗追蹤 (`BooleanPropertyManager.tsx`)
- 在 `FreeWebCad/src/ui/LeftPanel/BooleanPropertyManager.tsx` 的 `computeDefaultBooleanToolIds` 中：
  - 掃描上游未抑制特徵時新增 `else if (feat.type === 'CUT_WITH_SURFACE' && feat.targetSolidFeatureId)`，將被曲面切除取代之原始獨立實體 `feat.targetSolidFeatureId` 加入 `consumedToolIds`。
  - 補充對應單元測試（覆蓋 `PAD(mergeSolids=false) -> CUT_WITH_SURFACE -> BOOLEAN` 預設僅勾選裁切後實體，不含原始未裁切實體）。

### 4. `Fillet3DPropertyManager` 共用化「相切傳播」開關位置 (`Fillet3DPropertyManager.tsx`)
- 將「相切傳播 (`Tangent Propagation`)」checkbox 移出 `CONSTANT` 區塊與 `focusedDraft` 條件區塊，改置於 `filletMode` 共用區（無論 `CONSTANT` 或 `VARIABLE`，在選邊前即可預先勾選／取消）。
- 確認 `CONSTANT` 與 `VARIABLE` 切換或重讀編輯既有圓角特徵時，`tangentPropagation` 狀態與預覽／確認寫入皆維持單一資料源。

---

## 三、影響檔案與邊界清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `FreeWebCad/src/viewport/hooks/useMeshSync.ts` | 修改 | 移出 `selectionMode` / `viewportStyle` 對網格重建與 `zoomToFit()` 的依賴 |
| `FreeWebCad/src/viewport/CADViewport.tsx` | 修改 | `isMultiSubShapeOp` 模式下禁止 `isDatumHit` 攔截與清空 `selectedSubShapes` |
| `FreeWebCad/src/ui/LeftPanel/BooleanPropertyManager.tsx` | 修改 | `computeDefaultBooleanToolIds` 排除已被 `CUT_WITH_SURFACE` 裁切之原始實體 |
| `FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx` | 修改 | 將 `相切傳播` checkbox 提到 `CONSTANT` / `VARIABLE` 共用區（選邊前可切換） |
| `FreeWebCad/src/ui/__tests__/task371UiErgonomics.test.tsx` | 新增 | 覆蓋 `computeDefaultBooleanToolIds`、`Fillet3DPropertyManager` 選邊前切換 `相切傳播` 與 `useMeshSync` 鏡頭不重置驗證 |
| `docs/guides/cad-full-ui-modeling-playbook.md` | 更新 | 視修復後結果精簡 `§4.6.4` 與 `§5.1.6` 舊有權宜注意事項 |

---

## 四、驗收閘門與自我檢查標準 (`GEMINI.md` 鐵律五)

1. **`tsc --noEmit`**：零型別錯誤（嚴格模式，零 `any`）。
2. **`vitest run --pool=forks --no-file-parallelism`**：全量純單元／UI 元件測試全數通過（含新增 `task371UiErgonomics.test.tsx`）。
3. **關鍵 Playwright E2E 回歸驗證**（`BypassSandbox: true`）：
   - `e2e/exam-301-1-faucet-handle.spec.ts` 全通過且雙重 STEP 閘門不回歸。
   - `e2e/advanced-surface-varfillet-helix-gate3h.spec.ts` 全通過不回歸。
4. **`vite build`**：正式建置零錯誤。
5. **執行緒與資源規範**：零 C++ 參考目錄讀取與異動，不更動 Worker 記憶體生命週期契約。
