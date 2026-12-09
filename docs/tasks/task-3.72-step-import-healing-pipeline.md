# Task 3.72: STEP 匯入拓撲健檢、自動修復與水密縫合轉實體管線（階段一 P0）

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.70（`installOCCTExceptionBridge` C++ RTTI 例外橋接、`ShapeFix_Shape_2`、`BRepCheck_Analyzer` 與 `BRepBuilderAPI_Sewing` 契約）
**執行模型建議**：`Argon`（涉及 OCCT WASM 拓撲健檢、漸進容差縫合、`OrientClosedSolid` 與 MEMFS / `OCCTScope` 記憶體管理）

---

## 一、背景與目標（對應計畫書階段一 P0）

目前 [stepReader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/stepReader.ts) 的 `readStepStream` 與 `loadStepToMesh` 在呼叫 `STEPControl_Reader_1.TransferRoots()` 與 `OneShape()` 後，僅檢查形體是否為 `IsNull()`，便直接快取至 `shapeRegistry` 並進行網格細分。來自 SolidWorks / NX / Creo 等第三方商業 CAD 的外部 `.step` / `.stp` 檔案若帶有微小縫隙、退化邊、自相交修剪或尚未封閉成 `Solid` 的開放 `Shell` / `Compound`，直接匯入後會在二次加工（`POCKET`、`FILLET`、`CHAMFER`、`THICK_SOLID`）時失敗。

本任務目標為建置**防禦性外部 STEP 匯入修復管線**，達成：
1. **健康實體零額外開銷放行**：先以 `BRepCheck_Analyzer` 與 `TopoDS_Solid` 檢查；若已通過有效性驗證且包含有效封閉 `Solid`，直接放行不進行多餘幾何運算。
2. **自動修復與漸進容差水密縫合**：對檢出異常、自由邊或開放殼層之形體，依序啟動 `ShapeFix_Shape_2` → 漸進容差 `BRepBuilderAPI_Sewing`（`1e-4` → `1e-3`）→ 封閉殼層升格 `BRepBuilderAPI_MakeSolid_3` → `BRepLib.OrientClosedSolid` → 二次 `ShapeFix_Shape_2` 驗證。
3. **嚴重損毀安全降級與健康度回饋**：若幾何嚴重損毀無法閉合為實體，仍安全載入為可視曲面／殼層（絕不黑屏或閃退），並回傳精確的拓撲健康度摘要供前端狀態提示。
4. **區隔內部 round-trip 與外部匯入**：保留 [filletHybridRecovery.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/filletHybridRecovery.ts) 內部 `readStepStream` 的純淨讀取契約（可透過選擇性參數控制是否執行匯入修復），避免干擾混合圓角之 `XSAlgo` 療癒流程。

---

## 二、具體技術規格

### 1. 匯入健康診斷與修復引擎（`stepReader.ts`）
在 [stepReader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/stepReader.ts) 實作可單獨測試的 `healImportedStepShape(oc, rawShape, scope)`（並匯出診斷型別 `StepImportHealthReport`）：
- **Step A — 初始健檢**：
  - 以 `TopExp_Explorer_2` 統計 `TopAbs_SOLID`、`TopAbs_SHELL`、`TopAbs_FACE` 數量。
  - 呼叫 `new oc.BRepCheck_Analyzer(rawShape, true)` 檢查 `IsValid_1(rawShape)`。
  - 若 `solidCount > 0` 且 `shellCount >= solidCount` 且 `isValid === true`，直接回傳原始形體（狀態 `'HEALTHY_SOLID'`）。
- **Step B — `ShapeFix_Shape_2` 預修補**：
  - 若 `isValid === false`，在 `OCCTScope` 內呼叫 `ShapeFix_Shape_2`（設定精準度 `SetPrecision(1e-4)`、`SetMaxTolerance(1e-2)`、`Perform(progress)`），擷取修復後形體。
- **Step C — 漸進容差 `Sewing` 與升格 `Solid`**：
  - 若形體尚無有效 `Solid`（例如僅含 `Shell` 或鬆散 `Face` 集合）或 `BRepCheck_Analyzer` 仍未通過：
    - 依序以容差 `1e-4`、`1e-3` 建立 `BRepBuilderAPI_Sewing(tol, true, true, true, false)`，加入所有 `TopAbs_FACE` 並呼叫 `Perform(createProgressIndicator(oc, internalScope))`。
    - 走訪 `SewedShape()` 的 `TopAbs_SHELL`，僅對 `NbFreeEdges() === 0`（或水密閉合）之 `Shell` 嘗試 `BRepBuilderAPI_MakeSolid_3` 並呼叫 `oc.BRepLib.OrientClosedSolid(solid)` 校正法向（若有多個封閉 `Solid` 則打包為 `TopoDS_Compound`）。
    - 再執行一輪 `BRepCheck_Analyzer` 確認結果有效；若仍不為合法 `Solid`，安全回退為最佳可用修復殼層／曲面（標記 `'REPAIRED_SHELL'` 或 `'OPEN_SURFACE_FALLBACK'`），絕不回傳 `Null` 導致視埠空白。
- **Step D — 健康度狀態透傳**：
  - 擴充 `TransferableMeshPayload`（[worker-rpc.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/types/worker-rpc.ts)）之選擇性中繼欄位（如 `importHealth?: StepImportHealthReport`），包含 `status`（`'HEALTHY_SOLID' | 'HEALED_SOLID' | 'OPEN_SURFACE_FALLBACK'`）、`repaired`、`solidCount`、`faceCount`、`freeEdgeCount`、`diagnosticMessage`。
  - 前端 [OpenFileDialog.tsx](file:///d:/AI%20test/FWC/FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx) 於 `importStepFileBuffer` 讀取 `payload.importHealth` 後，透過現有狀態列／訊息提示顯示拓撲健康度摘要（若自動縫合轉正為實體則可無痛進入二次特徵建模；若為開放殼層則明確提醒使用者）。

### 2. `OCCTScope` 與記憶體契約
- 所有在 `healImportedStepShape` 內新建之 `BRepCheck_Analyzer`、`ShapeFix_Shape_2`、`Handle_Message_ProgressIndicator_1`、`BRepBuilderAPI_Sewing`、`BRepBuilderAPI_MakeSolid_3`、`TopExp_Explorer_2` 與中間廢棄形體，**必須 100% 由局部 `OCCTScope` 追蹤與逆序釋放**。
- 僅最終回傳供 `shapeRegistry.set` 持有之 `healedShape` 呼叫 `scope.untrack` 移交所有權。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `FreeWebCad/src/types/worker-rpc.ts` | 修改 | 擴充 `StepImportHealthReport` 與 `TransferableMeshPayload.importHealth` 選擇性欄位 |
| `FreeWebCad/src/workers/cad/io/stepReader.ts` | 修改 | 實作 `healImportedStepShape`（`BRepCheck` → `ShapeFix` → 漸進 `Sewing` → `MakeSolid` + `OrientClosedSolid`）與健康報告產生 |
| `FreeWebCad/src/workers/cad/cad.worker.ts` | 修改 | 確認 `loadStepStream` 透過 `transferMeshPayload` 完整傳遞 `importHealth` |
| `FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx` | 修改 | 接收 `payload.importHealth` 並透過狀態列／通知呈現 STEP 匯入修復結果與健康度 |
| `FreeWebCad/src/workers/__tests__/stepImportHealing.occt.test.ts` | 新增 | 含微小縫隙／開放殼層 STEP 匯入修復、有效性驗證、`POCKET` + `FILLET` 二次加工及零洩漏測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`tsc --noEmit`**：零型別錯誤（嚴格模式，零 `any`）。
2. **`vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`vitest -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：
   - 新增 `stepImportHealing.occt.test.ts` 全數通過：含刻意製造微小縫隙（`5e-4 mm`）與開放 `Shell`（僅含表面集合寫入 STEP）之測試檔，匯入修復後通過 `BRepCheck_Analyzer` 並成功執行下游草圖附著 `POCKET` 除料與 `FILLET` 圓角；另驗證嚴重缺面（缺 1 面）之 STEP 不崩潰且安全回報 `OPEN_SURFACE_FALLBACK`；連續修復 100 次 WASM Heap 零增長。
   - 既有 `stepImportDagErrorsAndWireFace.occt.test.ts`、`filletHybridRecovery.occt.test.ts` 全數通過零回歸。
4. **`vite build`**：正式打包零錯誤。
5. **記憶體與隔離檢查**：無讀取或修改任何 C++ 唯讀參考目錄，所有中間 C++ 實例 100% 經 `OCCTScope` 釋放。
