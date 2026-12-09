# Task 3.92: P1 Stage 2 — 共用草圖多輪廓選取接入 3D 特徵管線與 DAG（Pad / Pocket / Revolve / Groove）

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.90（`contourResolver.ts` 與 `SelectedContours` 契約完工）
**執行模型建議**：`Argon`（涉及純 2D 模組解耦、向後相容 `makeWireFace.ts` 橋接、`dagFeatureExecutor.ts` / `dagFingerprint.ts` / `DAGEngine.ts` 共用草圖多特徵重用、`selectedContourIds` 傳遞與 `cad.worker.ts` 輪廓解析 RPC）
**設計規格藍本**：[p1-stage1-contour-resolver.md](file:///d:/AI%20test/FWC/docs/tasks/p1-stage1-contour-resolver.md)（後續整合階段 Stage 2 — 影響功能 302-2、305-1、304-1）

---

## 一、背景與目標（對應 P1 Stage 2）

Task 3.90 建立了獨立的 `contourResolver.ts` 核心，但尚未接通 `makeWireFace.ts`、`PAD` / `POCKET` / `REVOLVE` / `GROOVE` 特徵資料契約、DAG 依賴重算及 Worker RPC。本任務完成「共用草圖多輪廓選取」在 Worker 與型別契約層的全鏈路打通：

1. **純 2D 輪廓解析模組解耦（遵守 `GEMINI.md` 鐵律三）**：
   - 將純數學 2D 解析核心 `resolveSketchContours2D`（零 `opencascade.js` 依賴）抽離至 `FreeWebCad/src/utils/contourResolver2D.ts`，並由 `contourResolver.ts` 完整 re-export，確保主執行緒 UI/視埠預覽與 CAD Worker 共用同一份演算法而不違反執行緒隔離或重複邏輯。
2. **特徵與 RPC 資料契約擴充（`src/types/features.ts`、`src/types/worker-rpc.ts`）**：
   - 向後相容於 `PadFeature`、`PocketFeature`、`RevolveFeature`、`GrooveFeature`（以及 `SurfaceExtrudeFeature` / `SurfaceRevolveFeature`）新增可選欄位 `selectedContourIds?: string[]` 與 `selectedContours?: SelectedContours`；
   - `CADWorkerAPI` 新增 `resolveSketchContours(sketchId: string)` RPC（回傳 `ContourRegion[]` 與 `ContourResolveDiagnostics`）。
3. **`makeWireFace.ts` 智慧向後相容橋接**：
   - 新增/擴充選項支援傳入 `selectedContourIds` / `selectedContours`；
   - 當明確指定輪廓篩選，或草圖偵測包含交點切分／T 型交點／懸掛毛刺時自動橋接呼叫 `resolveContours` 成面；未指定篩選之既有乾淨封閉草圖 100% 維持既有 `makeWireFace.occt.test.ts` 行為零回歸。
4. **DAG 共用草圖多特徵重用與預覽接線（`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`DAGEngine.ts`、`cad.worker.ts`）**：
   - `PAD`、`POCKET`、`REVOLVE`、`GROOVE` 與 `generateFeaturePreview` 均讀取 `selectedContourIds` / `selectedContours` 並傳遞至輪廓成面管線；
   - 支援同一張共用草圖同時被多個下游特徵引用（如上半區 `PAD` + 左下區二次 `PAD` + 右下區 `POCKET`）；
   - `dagFingerprint.ts` 將 `selectedContourIds`（及 `selectedContours` 摘要）納入 `computeFingerprint`，確保切換所選輪廓精準觸發特徵與下游依賴局部重算；
   - `cad.worker.ts` 實作 `resolveSketchContours` RPC（可重用當前草圖或文件內之草圖圖元）。
5. **真實 OCCT WASM 整合測試（`src/workers/__tests__/sharedSketchContours3D.occt.test.ts`）**：
   - 驗證單一共用草圖（T 型切分 3 區）分階 `PAD`＋`POCKET` 體積精確度、弦割圓局部弓形 `REVOLVE`／`GROOVE`、Bullseye 島嶼分別伸長以及修改 `selectedContourIds` 觸發 DAG 正確重算與 `OCCTScope` 零洩漏。

---

## 二、嚴格施工邊界

- **Strict File Allowlist（僅限 Worker / Types / Utils 層與對應測試）**：
  - `FreeWebCad/src/utils/contourResolver2D.ts`（新增純 TS 2D 解析層）
  - `FreeWebCad/src/workers/cad/operations/contourResolver.ts`（調整改由 `contourResolver2D.ts` re-export，消除重複）
  - `FreeWebCad/src/types/features.ts`、`FreeWebCad/src/types/worker-rpc.ts`
  - `FreeWebCad/src/workers/cad/operations/makeWireFace.ts`
  - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts`、`FreeWebCad/src/workers/cad/dagFingerprint.ts`、`FreeWebCad/src/workers/cad/DAGEngine.ts`、`FreeWebCad/src/workers/cad/cad.worker.ts`
  - `FreeWebCad/src/workers/__tests__/sharedSketchContours3D.occt.test.ts`（新增）
- **明確禁改清單**：嚴禁修改任何 `src/ui/**`、`src/viewport/**`、`src/store/**` 檔案（留待 Task 3.93 專責實作）。
- **零 C++ 盲搜**：依 `GEMINI.md` 鐵律一，嚴禁搜尋或讀取 `.h`/`.hxx`/`.cpp` 檔案。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/utils/contourResolver2D.ts` | 新增 | 抽離純 2D `resolveSketchContours2D`（零 OCCT 依賴，雙端共用） |
| `FreeWebCad/src/workers/cad/operations/contourResolver.ts` | 修改 | Re-export `resolveSketchContours2D` 並對接純 2D 模組 |
| `FreeWebCad/src/types/features.ts` | 修改 | `Pad`/`Pocket`/`Revolve`/`Groove`/`SurfaceExtrude`/`SurfaceRevolve` 新增可選 `selectedContourIds`、`selectedContours` |
| `FreeWebCad/src/types/worker-rpc.ts` | 修改 | `CADWorkerAPI` 新增 `resolveSketchContours` RPC 契約 |
| `FreeWebCad/src/workers/cad/operations/makeWireFace.ts` | 修改 | 支援 `selectedContourIds`/`selectedContours` 與交點切分草圖自動橋接 `resolveContours` |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | `PAD`/`POCKET`/`REVOLVE`/`GROOVE` 傳遞輪廓篩選至成面並保留共用草圖多特徵執行能力 |
| `FreeWebCad/src/workers/cad/dagFingerprint.ts` | 修改 | 將 `selectedContourIds`/`selectedContours` 納入特徵指紋計算 |
| `FreeWebCad/src/workers/cad/DAGEngine.ts` | 修改 | 共用草圖多特徵依賴追蹤與局部重算支援 |
| `FreeWebCad/src/workers/cad/cad.worker.ts` | 修改 | 實作 `resolveSketchContours` RPC 與 `generateFeaturePreview` 輪廓篩選傳遞 |
| `FreeWebCad/src/workers/__tests__/sharedSketchContours3D.occt.test.ts` | 新增 | 共用草圖多輪廓 3D 成型、DAG 重算與 `OCCTScope` 零洩漏 OCCT 整合測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/sharedSketchContours3D.occt.test.ts src/workers/__tests__/contourResolver.occt.test.ts src/workers/__tests__/makeWireFace.occt.test.ts`**：全數 PASS 且既有 `makeWireFace` / `makePrism` / `makeRevol` 零回歸。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **執行緒隔離**：`contourResolver2D.ts` 零 `opencascade.js` 引用；無污染 C++ 參考目錄。
