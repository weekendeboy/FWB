# Task 3.7：DAG `tipFeatureId` 實體指針隔離、除料兩側對稱 (`MID_PLANE`) 補齊與 Worker TNP 拓撲重定位回寫閉環

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.6 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.7：DAG tipFeatureId 實體指針隔離、除料兩側對稱 (MID_PLANE) 補齊與 Worker TNP 拓撲重定位回寫閉環

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：WASM 幾何核心、DAG 增量重算管線、TNP 拓撲同步與特徵狀態資料流任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！所有 OCCT API 與資料契約完全依據 `docs/ARCHITECTURE_MAPPING.md` 與前端 TypeScript 代碼。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCTScope 記憶體零洩漏規範與自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/test-reports/phase3-audit/FAILURE_REGISTER.md`（精確研讀 `P3-FAIL-03`、`P3-FAIL-04`、`P3-FAIL-07` 根因分析）
   - `FreeWebCad/src/types/features.ts`
   - `FreeWebCad/src/types/worker-rpc.ts`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/store/useSketchStore.ts`
   - `FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/src/workers/cad/cad.worker.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決 `P3-FAIL-03`（P1 資料流缺陷：新建草圖或基準面覆寫 `body.tipFeatureId` 破壞除料與特徵預覽）**：
   - **根因**：`useSketchStore.ts`（第 660 行 `confirmSketch`）與 `useCadStore.ts`（第 249 行 `addFeature`）在新增任何特徵時，無條件執行 `body.tipFeatureId = feature.id`。當使用者在 `Pad1` 實體表面新建 `Sketch2` 準備挖孔時，`tipFeatureId` 被覆寫為 `'sketch-2'`；緊接著開啟 `Pocket`、`Groove`、`Fillet`、`Chamfer`、`Shell` 或 `Pattern` 預覽時，`cad.worker.ts` 透過 `shapeRegistry.get(activeBody.tipFeatureId)` 索取基底實體，拿到的卻是 2D 草圖面或 `undefined`，導致預覽與 `THROUGH_ALL` 跨距計算失效！
   - **目標**：
     - 嚴格定義 `PartBody.tipFeatureId` 為「目前模型有效之最末端 **3D 實體特徵（Solid Feature）** ID」。
     - `SKETCH` 與 `DATUM_PLANE` 屬於輔助參考節點，新增或編輯時**絕對不得覆寫 `tipFeatureId`**。
     - 在 `cad.worker.ts` 實作智慧基底實體解析器 `resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id)`，確保預覽與編輯中段特徵時 100% 取得正確的上游 3D 實體。

2. **徹底解決 `P3-FAIL-04`（P1 幾何缺失：`PocketPropertyManager` 兩側對稱 `MID_PLANE` 無作用）**：
   - **根因**：`PocketPropertyManager.tsx` 的結束條件下拉選單提供 `MID_PLANE`（兩側對稱），但 `PocketFeature` 介面缺乏 `isSymmetric?: boolean` 欄位，面板組裝特徵時丟失該狀態，且 `DAGEngine.ts` 與 `cad.worker.ts` 呼叫 `makePrism` 時漏傳 `isSymmetric`，導致選擇「兩側對稱」實際卻執行單向除料。
   - **目標**：補齊 `PocketFeature.isSymmetric` 型別、UI 傳遞、`cad.worker.ts` 預覽與 `DAGEngine.ts` 布林切削重算管線。

3. **徹底解決 `P3-FAIL-07`（P2 拓撲同步斷路：Worker 內 TNP 尋回之最新 `localIndex` 與表面草圖 `plane` 未回寫主執行緒 Store）**：
   - **根因**：`DAGEngine.ts` 在 Worker 內執行 `recomputeDocument` 時，會透過 `TNPEngine.resolveSubShapeRef` 自動修復因上游拓撲變更而洗牌的 `localIndex`，並重新提取表面草圖的 `sk.plane` 與更新 `activeBody.tipFeatureId`。但因為 Worker 接收的是 Comlink 結構化複製（Structured Clone）的 `doc` 副本，且 `recomputeDocument` 僅回傳 `TransferableMeshPayload[]`，所有修復成果在重算結束後被丟棄在 Worker 內，主執行緒 `useCadStore.document` 仍停留在舊索引與舊平面！
   - **目標**：建立 Worker 端重算元資料同步契約（`getLastRecomputeMetadata`），在每次 `useCadStore.recomputeDocument()` 完成網格更新時，自動將 Worker 內 TNP 修復後的子圖元參照、更新後的表面草圖 `plane`、基準面 `placement` 與最新 `tipFeatureId` 無損寫回主執行緒 `useCadStore.document`。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                        # [EDIT] PocketFeature 新增 isSymmetric?: boolean
│   └── worker-rpc.ts                                      # [EDIT] 新增 DAGRecomputeMetadata 與 CADWorkerAPI.getLastRecomputeMetadata
├── store/
│   ├── useCadStore.ts                                     # [EDIT] 保護 tipFeatureId 不被草圖/基準面污染，重算後同步 Worker TNP 元資料
│   └── useSketchStore.ts                                  # [EDIT] confirmSketch 新增草圖時不覆寫 body.tipFeatureId
├── ui/LeftPanel/
│   └── PocketPropertyManager.tsx                          # [EDIT] 預覽與確認時傳遞 isSymmetric: endCondition === 'MID_PLANE'
└── workers/
    ├── cad/
    │   ├── DAGEngine.ts                                   # [EDIT] POCKET 傳入 isSymmetric，收集並暴露 TNP 修復元資料與正確 tipFeatureId
    │   └── cad.worker.ts                                  # [EDIT] 實作 resolveBaseSolidShape，POCKET 預覽傳入 isSymmetric，暴露 getLastRecomputeMetadata
    └── __tests__/
        └── dagEngine.test.ts                              # [EDIT] 新增 tipFeatureId 保護、Pocket MID_PLANE 與 TNP 元資料回寫測試
```

---

#### 【核心技術規格】

##### 1. `PartBody.tipFeatureId` 實體指針隔離與 `resolveBaseSolidShape`
- 定義輔助判斷函式：
  ```ts
  export function isSolidFeature(feat: FeatureNode): boolean {
    return feat.type !== 'SKETCH' && feat.type !== 'DATUM_PLANE';
  }
  ```
- **`useSketchStore.ts`（第 652-661 行 `confirmSketch`）**：
  - 移除 `body.tipFeatureId = newFeature.id;`（新建草圖絕不修改 `tipFeatureId`）。
- **`useCadStore.ts`（`addFeature`、`removeFeature`、`setRollbackIndex`、`toggleFeatureSuppression`）**：
  - 在 `addFeature` 中：僅當 `feature.type !== 'SKETCH' && feature.type !== 'DATUM_PLANE'` 時，才設定 `activeBody.tipFeatureId = feature.id`。
  - 在 `removeFeature`、`toggleFeatureSuppression` 與 `setRollbackIndex` 中：由當前有效特徵清單（考慮 `rollbackIndex` 且排除 `isSuppressed`）由後往前尋找最後一個 `isSolidFeature(f)` 節點，將其 ID 設為 `activeBody.tipFeatureId`（若無則設為 `null`）。
- **`cad.worker.ts` 智慧基底實體查找器 `resolveBaseSolidShape`**：
  ```ts
  function resolveBaseSolidShape(
    activeBody: PartBody | undefined,
    rollbackIndex: number | undefined,
    activeFeatureId?: string
  ): TopoDS_Shape | undefined {
    if (!activeBody) return undefined;
    const rIdx = rollbackIndex ?? -1;
    const effective = rIdx >= 0 ? activeBody.features.slice(0, rIdx + 1) : activeBody.features;

    // 若 activeFeatureId 已存在於清單中（編輯既有特徵模式），僅搜尋該特徵之前的節點
    const existingIdx = activeFeatureId ? effective.findIndex((f) => f.id === activeFeatureId) : -1;
    const searchLimit = existingIdx >= 0 ? existingIdx : effective.length;

    for (let i = searchLimit - 1; i >= 0; i--) {
      const f = effective[i];
      if (!f.isSuppressed && f.type !== 'SKETCH' && f.type !== 'DATUM_PLANE') {
        const s = shapeRegistry.get(f.id);
        if (s && !s.IsNull()) return s;
      }
    }
    return undefined;
  }
  ```
  - 將 `cad.worker.ts` 內 `generateFeaturePreview` 中所有 `POCKET`、`REVOLVE`、`GROOVE`、`FILLET`、`CHAMFER`、`THICK_SOLID`、`LINEAR_PATTERN`、`CIRCULAR_PATTERN`、`MIRRORED` 的 `baseShape` 取得方式，統一替換為 `resolveBaseSolidShape(activeBody, doc.rollbackIndex, activeFeature.id)`！

##### 2. `PocketFeature` 兩側對稱 (`isSymmetric`) 完整串接
- **`src/types/features.ts`**：
  ```ts
  export interface PocketFeature extends BaseFeatureNode {
    type: 'POCKET';
    sketchId: string;
    depth: number;
    isThroughAll: boolean;
    isSymmetric?: boolean;
    isReversed: boolean;
  }
  ```
- **`src/ui/LeftPanel/PocketPropertyManager.tsx`**：
  - 在 `tempPocket`（預覽）與 `newPocket`（確認）中均加入 `isSymmetric: endCondition === 'MID_PLANE',`。
  - 當 `endCondition !== 'THROUGH_ALL'` 時（包含 `'BLIND'` 與 `'MID_PLANE'`）皆顯示深度輸入框。
- **`src/workers/cad/DAGEngine.ts` 與 `src/workers/cad/cad.worker.ts`**：
  - 在 `POCKET` 呼叫 `makePrism` 時，傳入：
    ```ts
    {
      profileShape: sketchShape,
      normal,
      depth: pocket.depth,
      isSymmetric: pocket.isSymmetric ?? false,
      isReversed: pocket.isReversed,
      isThroughAll: pocket.isThroughAll,
      baseShapeForThroughAll: currentSolidShape, // 預覽中為 baseShape
      planeOrigin: skFeat?.plane.origin ?? { x: 0, y: 0, z: 0 },
    }
    ```
  - 同時在 `DAGEngine.computeFingerprint` 的 `case 'POCKET':` 指紋字串中加入 `:${f.isSymmetric ? 1 : 0}`，確保切換對稱屬性時觸發快取失效與重算！

##### 3. Worker 端 TNP 拓撲重定位與表面草圖平面回寫主執行緒
- 在 `src/types/worker-rpc.ts` 新增：
  ```ts
  export interface DAGRepairedFeatureUpdate {
    featureId: string;
    supportFaceRef?: TopoSubShapeRef;
    plane?: SketchPlaneDefinition;
    referenceFace?: TopoSubShapeRef;
    placement?: Placement;
    targetEdges?: TopoSubShapeRef[];
    openingFaces?: TopoSubShapeRef[];
    mirrorPlaneRef?: string | TopoSubShapeRef;
  }

  export interface DAGRecomputeMetadata {
    bodyId: string;
    tipFeatureId: string | null;
    repairedFeatures: DAGRepairedFeatureUpdate[];
  }
  ```
  並在 `CADWorkerAPI` 介面新增：
  ```ts
  getLastRecomputeMetadata(): Promise<DAGRecomputeMetadata | null>;
  ```
- 在 `DAGEngine.ts` 中：
  - 第 922 行改為：`activeBody.tipFeatureId = currentSolidFeatureId;`（若無任何實體則為 `null`）。
  - 每次 `recomputeDocument` 執行時，記錄所有經過 TNP 更新的特徵參數（如 `SKETCH` 的 `supportFaceRef` 與 `plane`、`FILLET`/`CHAMFER` 的 `targetEdges`、`THICK_SOLID` 的 `openingFaces`、`MIRRORED` 的 `mirrorPlaneRef`、`DATUM_PLANE` 的 `referenceFace` 與 `placement`）至 `this.lastRecomputeMetadata`。
- 在 `useCadStore.ts` 的 `recomputeDocument` 中：
  ```ts
  const payloads = await cadWorker.recomputeDocument(doc);
  get().setMeshPayloads(payloads);
  if (typeof cadWorker.getLastRecomputeMetadata === 'function') {
    const meta = await cadWorker.getLastRecomputeMetadata();
    if (meta) {
      set((state) => {
        if (!state.document) return;
        const body = state.document.bodies.find((b) => b.id === meta.bodyId) ?? state.document.bodies[0];
        if (!body) return;
        body.tipFeatureId = meta.tipFeatureId;
        for (const upd of meta.repairedFeatures) {
          const feat = body.features.find((f) => f.id === upd.featureId);
          if (feat) Object.assign(feat, upd);
        }
      });
    }
  }
  ```

---

#### 【強制自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 型別錯誤**。
2. `npx vitest run` & `npm.cmd run test:occt`：**包含新增之 `tipFeatureId` 保護、Pocket `MID_PLANE` 體積切削與 TNP 元資料回寫測試全數 100% PASS**。
3. `npx vite build`：**正式打包 0 錯誤**。
```
