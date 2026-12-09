# Task 3.1：參數化特徵樹有向無環圖（DAG）重算引擎與 Rollback 回溯棒

> **所屬階段**：Phase 3 — 3D 參數化特徵建模與拓撲命名保護 (PartDesign & TNP)
> **預估工時**：1.5 週
> **前置依賴任務**：Task 2.34（Gate 2.G 階段二終局總驗收與 Phase 3 預檢）、Task 1.6（V1/V4 子圖元索引契約）

---

## 1. 任務目標與範圍 (Goal & Scope)

1. 實作 `DAGEngine.ts`：負責解析 `DocumentTree` 內的 `PartBody` 特徵序列（`FeatureNode[]`），建構特徵相依有向無環圖（DAG），並在特徵新增、編輯、抑制或回溯時執行增量拓撲重算。
2. 實作 **SolidWorks Rollback Bar（回溯棒）** 與 **抑制特徵（Suppress Feature）** 完整閉環：允許用戶拖曳回溯棒至任意特徵節點或切換抑制狀態，自動重算並過濾後續特徵，在回溯棒上方插入新草圖或 3D 特徵。
3. 整合 **3D 表面草圖附著重算（Task 2.33 銜接）** 與 **全域設計變數表（Task 2.31 銜接）**：當上游 3D 實體表面因重算改變位置或法向時，附著於該表面（`supportFaceRef`）的下游 `SKETCH` 自動重新提取平面並成面。
4. 串聯 **50 步 Undo / Redo 歷史快照堆疊（`useHistoryStore.ts`）** 與 **3D 視埠子圖元選取（`selectedSubShapes: TopoSubShapeRef[]`）**，供後續圓角、倒角、薄殼與陣列特徵直接消費。

---

## 2. 厳格檔案邊界 (Strict File Boundaries)

### 允許新增或修改的檔案 (`[NEW]` / `[EDIT]`)
- `[NEW] FreeWebCad/src/workers/cad/DAGEngine.ts`
- `[EDIT] FreeWebCad/src/workers/cad/cad.worker.ts`
- `[EDIT] FreeWebCad/src/store/useCadStore.ts`
- `[EDIT] FreeWebCad/src/store/useHistoryStore.ts`
- `[EDIT] FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`
- `[EDIT] FreeWebCad/src/viewport/CADViewport.tsx`
- `[NEW] FreeWebCad/src/workers/__tests__/dagEngine.test.ts`

### 唯讀參考索引 (Read-Only Reference Index)
- `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
- `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節、第 2.3 節、第 5.3–5.4 節）
- `FreeWebCad/src/types/document.ts`、`FreeWebCad/src/types/features.ts`、`FreeWebCad/src/types/tnp.ts`
- **精準點讀 C++ 原始碼（限制最多 3 個檔案，僅在需要核對演算法時開啟）**：
  1. `FreeCAD-main/src/Mod/PartDesign/App/Body.h`（查閱 `Tip` 指標與特徵序列組織）
  2. `FreeCAD-main/src/Mod/PartDesign/App/Body.cpp`（L45-L180：查閱 `insertObject` 與單一連續實體鏈邏輯）
  3. `FreeCAD-main/src/App/Document.cpp`（查閱 `recompute()` 拓撲排序與 Dirty 標記傳播）

---

## 3. 核心技術規格 (Core Technical Specifications)

1. **DAG 相依性與 Dirty Propagation（髒標記傳播）**：
   - 每個 `FeatureNode` 透過 `parentFeatureId`、`sketchId`、`supportFaceRef.sourceFeatureId`、`targetEdges[].sourceFeatureId`、`openingFaces[].sourceFeatureId`、`sourceFeatureIds` 建立上游相依邊。
   - 維護每個特徵節點最後一次成功運算的參數指紋（Parameter Fingerprint）：
     - 對 `SKETCH` 特徵，指紋須包含 `plane`、`supportFaceRef`、`attachmentOffset`、`isPlaneReversed`、`entities` 與 `constraints`。
     - 對 3D 實體特徵（`PAD`, `POCKET`, `REVOLVE`, `GROOVE`, `FILLET`, `CHAMFER`, `THICK_SOLID`, `LINEAR_PATTERN`, `CIRCULAR_PATTERN`, `MIRRORED`），指紋須包含特徵自身參數以及上游基底實體（`tipSolidFeatureId`）的版本號。
   - 當某節點 $F_i$ 的參數指紋改變時，僅將 $F_i$ 及其所有下游相依節點標記為 `Dirty`。
   - 未標記為 `Dirty` 的上游節點直接從 `ShapeRegistry.get(featureId)` 讀取已快取的 `TopoDS_Shape`，實現毫秒級局部增量重算。
2. **單一連續實體鏈（Single-Solid Body Chain）與 `TransferableMeshPayload[]` 輸出契約**：
   - `DATUM_PLANE`：計算基準面 `Placement`（若含 `referenceFace` 與 `offsetDistance`，由上游實體面提取法向偏移）。
   - `SKETCH`：
     - 若含 `supportFaceRef`，透過 `buildSubShapeIndex` / `getSubShape` 從上游實體取得 `TopoDS_Face`，以 `BRepAdaptor_Surface_2(face, true)` 提取最新平面原點與法向，套用 `attachmentOffset` 與 `isPlaneReversed` 更新草圖空間平面。
     - 呼叫 `makeWireFaces(oc, sketch.entities, sketch.plane, scope)` 生成 `TopoDS_Face[]`（若為多重外框，打包為 `TopoDS_Compound` 或單一 `TopoDS_Face` 存入 `ShapeRegistry`）。
   - 3D 實體特徵：依序演進當前 `PartBody` 的最新主實體（`tipSolidShape`），每個步驟將結果 `TopoDS_Shape` 存入 `ShapeRegistry.register(feature.id, resultShape)`（覆寫時由 `ShapeRegistry` 自動對舊實例呼叫 `.delete()`）。
   - `recomputeDocument(doc)` 回傳生效之最終實體網格（`featureId` 對應當前 `tipFeatureId`）及可見參考特徵網格，並透過 `Comlink.transfer(payloads, transferables)` 零拷貝回傳主執行緒。
3. **Rollback Bar（回溯棒）與 Suppress（抑制）機制**：
   - `PartBody.rollbackIndex`：整數索引（`-1` 代表不回溯，執行全部特徵；`>= 0` 代表僅重算 `index <= rollbackIndex` 的特徵）。
   - `useCadStore.addFeature(feature)` 必須與 `useSketchStore.confirmSketch` 對齊：當 `rollbackIndex >= 0` 時，新特徵必須插入至 `rollbackIndex + 1` 位置並將 `rollbackIndex` 推進 `+1`（而非盲目 `.push()` 到陣列末尾）。
   - `FeatureNode.isSuppressed === true` 時，重算管線跳過該特徵；若跳過某特徵導致下游特徵遺失必要幾何（例如被抑制的 `Pad` 之上建有 `Fillet`），下游特徵自動標記為 `Warning / Suppressed by dependency`，不拋出未捕捉例外崩潰。
4. **Undo / Redo 快照（`useHistoryStore.ts`）與視埠子圖元選取（`CADViewport.tsx`）**：
   - 在 `useCadStore` 執行 `addFeature`、`updateFeature`、`removeFeature`、`toggleFeatureSuppression`、`setRollbackIndex` 前，自動呼叫 `useHistoryStore.getState().pushSnapshot(currentDocument)`（上限 50 步深拷貝 JSON 快照）。
   - 當非草圖模式下觸發 `Undo` / `Redo` 時，還原 `DocumentTree` 並自動呼叫 `workerPool.getCADWorker().recomputeDocument(restoredDoc)` 更新 3D 視埠網格（同時對被替換的舊 Three.js `BufferGeometry` / `boundsTree` / `Material` 呼叫 `.dispose()`）。
   - 在 `CADViewport.tsx` 點選 3D 實體的 `FACE`、`EDGE`、`VERTEX` 時（`Ctrl` 多選或單選），除更新 `selectedIds` 外，同步解析 `${featureId}:${type}:${localIndex}` 並寫入 `useCadStore.selectedSubShapes: TopoSubShapeRef[]`，供 `PropertyManager` 與後續修飾特徵直接讀取。

---

## 4. 驗收標準与測試案例 (Acceptance Criteria & Test Cases)

1. **增量重算驗證**：在具有 3 個連續特徵的特徵樹中修改第 2 個特徵的參數，驗證第 1 個特徵直接命中 `ShapeRegistry` 快取（重算次數 = 0），第 2、3 個特徵依序重算。
2. **Rollback 回溯與插入驗證**：將 Rollback Bar 拖曳至第 1 個特徵後，視埠僅顯示第 1 個特徵的幾何；此時呼叫 `addFeature` 新增特徵，確認新特徵插入在第 1 與原第 2 個特徵之間，且將 Rollback Bar 拉回底端後全數特徵正常重算。
3. **Undo / Redo 記憶體安全驗證**：連續執行 20 次參數修改與 Undo / Redo，確認 `ShapeRegistry` 覆寫時正確呼叫 `.delete()`，WASM 記憶體無洩漏且 Three.js 舊網格正確釋放。
4. **視埠子圖元選取驗證**：點選 3D 實體表面或邊線時，`useCadStore.getState().selectedSubShapes` 正確填入 `{ sourceFeatureId, shapeType: 'FACE' | 'EDGE', localIndex }`。

---

## 5. 強制自我檢查協定 (Self-Check Protocol)

完成本任務後，代理人必須於終端機實際執行以下指令並確認全數通過：
```powershell
cd FreeWebCad
npx.cmd tsc --noEmit
npx.cmd vitest run
npm.cmd run test:occt
npx.cmd vite build
```
- [ ] `tsc --noEmit` 零錯誤、零 `any`。
- [ ] `vitest run` 與 `npm run test:occt` 全數通過。
- [ ] `vite build` 打包成功。
- [ ] 確認 `ShapeRegistry` 覆寫與移除時 100% 呼叫舊 `TopoDS_Shape.delete()`，主執行緒舊 `BufferGeometry` 與 `Material` 100% 呼叫 `.dispose()`。
