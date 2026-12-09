/goal 建立 Web Worker 雙執行緒架構、Comlink RPC 通訊、OpenCASCADE.js 分塊 WASM 重組加載器、OCCTScope RAII 記憶體回收管家與 ShapeRegistry 快取
<!-- 指定執行模型：Argon | 前置依賴任務：Task 1.1 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務為 WASM 核心加載與執行緒架構任務，指定模型為 `Argon`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 1.2 節（執行緒邊界）、第 2.6 節（Worker Comlink RPC 簽章）與第 5 節（WASM 強制釋放清單、`OCCTScope` 實作樣式、`ShapeRegistry` 生命週期）。
- **允許精準點讀**：允許讀取 `FreeWebCad/public/occ/manifest.json` 與 `FreeWebCad/public/occ/opencascade.wasm.js` 核對 Emscripten 初始化簽章，**嚴禁全局搜尋或讀取 C++ 參考目錄**。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/worker-rpc.ts
export interface CADWorkerAPI {
  initKernel(wasmBinary: ArrayBuffer): Promise<boolean>;
  recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]>;
  generateFeaturePreview(doc: DocumentTree, activeFeature: FeatureNode): Promise<TransferableMeshPayload | null>;
  loadBrepStream(featureId: string, brepBuffer: ArrayBuffer): Promise<TransferableMeshPayload>;
  exportSTEP(doc: DocumentTree): Promise<ArrayBuffer>;
  exportSTL(doc: DocumentTree, linearDeflection: number): Promise<ArrayBuffer>;
  disposeFeatureShape(featureId: string): Promise<void>;
  disposeAll(): Promise<void>;
}

// FreeWebCad/src/workers/cad/OCCTScope.ts
export interface Deletable {
  delete(): void;
  isDeleted?: boolean;
}
export class OCCTScope {
  private tracker: Deletable[] = [];
  public track<T extends Deletable>(obj: T): T;
  public trackAll<T extends Deletable>(objs: T[]): T[];
  public dispose(): void;
}
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **分塊 WASM 重組加載器**：
   - `[NEW] FreeWebCad/src/workers/cad/OCCTLoader.ts`：
     - 讀取 `public/occ/manifest.json`，依序非同步下載 `opencascade.wasm.part0.bin` ～ `part3.bin`。
     - 計算總長度並配置單一 `Uint8Array`，將 4 個分塊二進位流按位移無縫拼接還原完整的 WASM 二進位 Buffer。
     - 引入膠水程式碼 `opencascade.wasm.js`（`self.initOpenCascade`），傳入 `wasmBinary` 完成 WASM 實例化。
     - 提供加載進度回調（0% ～ 100%），供前端 StatusBar 顯示進度。

2. **RAII 記憶體管理與形體快取池**：
   - `[NEW] FreeWebCad/src/workers/cad/OCCTScope.ts`：
     - 實作 RAII Disposer，所有 C++ 暫存實例（包含 `gp_*`、`BRepBuilderAPI_*`、`BRepPrimAPI_*`、`TopExp_Explorer`、臨時 `TopoDS_Shape` 等）透過 `.track()` 登記。
     - 在 `finally` 區塊呼叫 `.dispose()` 逆序執行 `.delete()` 釋放，防止解構順序錯誤引發底層崩潰。
   - `[NEW] FreeWebCad/src/workers/cad/ShapeRegistry.ts`：
     - 維護 `Map<string, oc.TopoDS_Shape>` 快取。
     - 實作覆寫防洩漏：當相同 `featureId` 重新賦值時，必須先對舊 `TopoDS_Shape` 呼叫 `.delete()` 再存入新形體。
     - 支援 `delete(featureId)` 與 `clear()` 釋放全部快取。

3. **雙 Worker 進入點與 Comlink 封裝**：
   - `[NEW] FreeWebCad/src/workers/cad/cad.worker.ts`：
     - OpenCASCADE.js 專屬 Worker，透過 Comlink 暴露 `CADWorkerAPI`。
   - `[NEW] FreeWebCad/src/workers/sketch/sketch.worker.ts`：
     - 草圖求解 Worker 進入點骨架（後續整合 PlaneGCS），透過 Comlink 暴露 `SketchWorkerAPI`。
   - `[NEW] FreeWebCad/src/workers/workerPool.ts`：
     - 主執行緒單例 Worker 管理器，負責 Worker 實例化、Comlink RPC Wrap 與生命週期監控。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 執行緒與依賴隔離檢查：確認主執行緒檔案絕對無 `import ... from 'opencascade.js'`。
2. 記憶體釋放驗證：檢查所有在 Worker 內測試建立的 `new oc.*()` 實例皆經由 `OCCTScope` 登記或在 `ShapeRegistry` 中受控管理。
3. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vite build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 1.2` 更新為 `[x] Task 1.2`。
6. **止損機制**：若遇 WASM 初始化崩潰或型別錯誤連續 2 次無法排除，立即停手並精確回報錯誤訊息與原因。
