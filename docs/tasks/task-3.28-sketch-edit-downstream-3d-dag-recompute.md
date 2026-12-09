# Task 3.28：前置草圖編輯確認與全域參數變更後之全鏈路 DAG 下游 3D 特徵聯動更新修復

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.25 (Gate 3.C) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.28：前置草圖編輯確認與全域參數變更後之全鏈路 DAG 下游 3D 特徵聯動更新修復

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：參數化草圖狀態確認流、DAG 相依圖譜與指紋傳遞、DatumPlane 連鎖重算及全域設計變數變動後經由 Worker 重解與 3D 重算全閉環修復。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/store/useSketchStore.ts`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/src/workers/cad/cad.worker.ts`
   - `FreeWebCad/src/utils/datumPlanes.ts`
   - `FreeWebCad/src/utils/sketchPlaneMath.ts`
   - `FreeWebCad/src/workers/__tests__/dagEngine.test.ts`
   - `FreeWebCad/src/store/__tests__/sketchRemediation.test.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決問題三（更新／編輯前面的草圖後，後面的 3D 實體沒有跟著更新）**：
   我們已定位出 **四層連鎖斷鏈缺陷**，本任務必須將其全數徹底打通：
   - **斷鏈一（最直接主因 — `useSketchStore.ts` `confirmSketch` 編輯分支與兄弟路徑漏掉 `recomputeDocument()`）**：
     - 在 `useSketchStore.ts` 約第 673-708 行，當編輯既有草圖（`initialSnapshot !== null`）後點擊綠勾（`ConfirmationCorner`）、Ribbon「結束草圖」或 `D` / `Enter` 執行 `confirmSketch()` 時，雖然將新的 `sf.entities`、`sf.constraints`、`sf.plane` 寫入 `useCadStore`，但隨後**僅呼叫 `cadWorker.tessellateSketchProfile` + `addMeshPayload`，完全沒有呼叫 `await useCadStore.getState().recomputeDocument()`**！
     - 結果導致下游已建立的 `Pad`、`Pocket`、`Revolve`、`Groove`、`Fillet`、`Chamfer`、`Shell`、`Pattern`、`Mirror` 與依附草圖全部停留在舊 B-Rep 形體。
     - 相同遺漏亦存在於：`confirmSketch()` 於回溯狀態（`rollbackIndex >= 0`）中段插入新草圖、`setSketchAttachment()`（變更支撐偏移／反轉方向）以及 `reattachSketchPlane()`（更換支撐平面）。此外在草圖已被成型特徵吸收隱藏（`!sf.isVisible`）時，直接手動 `addMeshPayload` 會殘留孤立草圖線框，應交由 `recomputeDocument()` 作為視埠網格單一真值來源。
   - **斷鏈二（`DAGEngine.ts` 跨回溯快取過期漏算 + `DATUM_PLANE` 相依圖譜與重算斷層）**：
     - **隱蔽跨回溯漏算**：在 `DAGEngine.computeFingerprint` 中，`PAD` / `POCKET` / `REVOLVE` / `GROOVE` 只雜湊字串 `sketchId` 與上游實體指紋，並**未把引用草圖的實質內容指紋（`sketchFingerprint`）納入雜湊**！若使用者先回溯至 `Sketch1` 編輯草圖再確認，隨後把回溯棒拉回末端恢復 `Pad1`，此時 `Sketch1` 已於上一輪更新快取而不再於本輪標記 `dirty`，`Pad1` 將錯誤命中 `ShapeRegistry` 舊快取而輸出變形前的舊實體！
     - **基準面相依斷層**：`DAGEngine.buildDependencyGraph()` 缺乏 `DATUM_PLANE` 分支（漏登錄 `referenceFace` / `referenceEdge` / `referenceFace2` / `referencePlaneId` / `referencePlaneId2`），且 `SKETCH.supportPlaneId` 以 `!startsWith('plane-')` 過濾會誤傷使用者基準面 ID；`DATUM_PLANE` 因不寫入 `shapeRegistry` 導致 `!this.shapeRegistry.has(feat.id)` 每輪必判 dirty；且 `recomputeDocument` 僅粗糙處理 `mode === 'OFFSET' && referenceFace`（甚至沿用舊 `dp.placement.rotation` 未重算旋轉四元數！），未處理 `ANGLE` / `MIDPLANE` / `referencePlaneId` 連鎖重算，也未同步更新附著於該 `DATUM_PLANE` 之下游草圖 `sk.plane`。
   - **斷鏈三（`useCadStore.ts` 修改全域設計變數未聯動重解草圖與 3D 重算）**：
     - 當使用者於變數管理表修改全域變數（`setGlobalVariable` / `removeGlobalVariable`）進而改變草圖尺寸約束數值時，目前僅靜態更新 `constraint.value` 與文字表達式，**未透過 `workerPool.getSketchWorker().solveSketch` 重算草圖頂點位置，亦未觸發 `recomputeDocument()`**，導致改了全域參數後 3D 仍紋絲不動。
   - **斷鏈四（`DAGEngine.ts` 草圖最新幾何平面跨層傳遞與元資料同步）**：
     - `PAD` / `POCKET` / `REVOLVE` / `GROOVE` 等造型特徵於 Worker 重算時必須取得該輪最新計算完畢的草圖平面（含隨表面／基準面移動旋轉後的新 `activePlane`），並於 `repairedFeatures` 正確回傳 updated `DATUM_PLANE.placement` 與 `SKETCH.plane` 供 `useCadStore` 同步回寫。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── store/
│   ├── useSketchStore.ts                                  # [EDIT] confirmSketch(編輯與中段插入)、setSketchAttachment、reattachSketchPlane 全閉環觸發 recomputeDocument()
│   ├── useCadStore.ts                                     # [EDIT] 全域變數變動觸發 Sketch Worker 約束重解 + DAG 3D 重算（嚴守鐵律三零直接 import planegcs）
│   └── __tests__/
│       └── sketchUpdateDownstreamSync.test.ts             # [NEW] 驗證 editSketch -> confirmSketch、setSketchAttachment、reattachSketchPlane 觸發 recomputeDocument 與選取連動
└── workers/
    ├── cad/
    │   └── DAGEngine.ts                                   # [EDIT] 補齊引用草圖/基準面指紋聯動、DATUM_PLANE 全模式重算、相依圖譜與下游草圖平面同步
    └── __tests__/
        └── sketchEditDownstreamRecompute.occt.test.ts     # [NEW] 真實 OCCT WASM 端到端回歸：改前面草圖尺寸 -> Pad1/Sketch2(面/基準面)/Pad2/Fillet 全鏈重算與體積/包圍盒變化硬斷言
```

---

#### 【核心技術規格與實作步驟】

##### 1. `useSketchStore.ts` 確認與平面變更觸發 DAG 重算閉環
- 修改 `confirmSketch()`：
  - 記錄 `const wasEditing = stateBeforeConfirm.initialSnapshot !== null;` 與當前是否為回溯狀態或存在其他依賴特徵。
  - 完成 `useCadStore` 中 `SketchFeature` 更新（與 `useHistoryStore` 快照同步）並清理 `isSketching` 狀態後：
    - 若 `wasEditing` 為真、或文件特徵清單中存在該草圖的下游特徵（或位於回溯狀態中段插入），**統一執行 `await useCadStore.getState().recomputeDocument()`**（若僅為尚無下游依賴且剛新建於末端之純草圖，可保持既有流程或同樣交由 `recomputeDocument()` 生成可見線框）；
    - 嚴禁對已隱藏消耗草圖（`!sf.isVisible`）再手動呼叫 `cadWorker.tessellateSketchProfile` + `addMeshPayload` 製造幽靈線框殘影，確保 `recomputeDocument()` 回傳的 `payloads` 成為 3D 視埠唯一顯示來源。
- 修改 `setSketchAttachment()` 與 `reattachSketchPlane()`：
  - 更新 `sf.supportPlaneId`、`sf.supportFaceRef`、`sf.attachmentOffset`、`sf.isPlaneReversed`、`sf.plane` 等狀態後，同步呼叫 `await useCadStore.getState().recomputeDocument()`，讓依附該草圖之 3D 特徵立即隨附著變更重算。

##### 2. `DAGEngine.ts` 指紋耦合強化與 `DATUM_PLANE` 鏈路升級
- **精確基準面排除清單**：
  - 定義 `const DEFAULT_DATUM_PLANE_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);`，於 `buildDependencyGraph` 取代粗糙的 `.startsWith('plane-')` 判斷。
- **`buildDependencyGraph` 補齊 `DATUM_PLANE` 分支**：
  - 將 `dp.referenceFace?.sourceFeatureId`、`dp.referenceEdge?.sourceFeatureId`、`dp.referenceFace2?.sourceFeatureId`、`dp.referencePlaneId`（若非預設三平面）與 `dp.referencePlaneId2`（若非預設三平面）全數登錄為 `upList`，確保任何上游實體或上游基準面變化時，下游 `DATUM_PLANE` 與建立於其上的 `SKETCH` / `PAD` 皆自動進入 `downstreamMap` 傳播清單。
- **跨回溯完全一致之 `computeFingerprint`**：
  - 在 `recomputeDocument` 維護 `evaluatedFingerprints = new Map<string, string>()`，為每個有效特徵儲存本輪最新完整指紋。
  - 在 `computeFingerprint` 傳入額外依賴參照指紋字典或輔助解析：
    - `SKETCH`：除現有 `sk.plane` / `entities` / `constraints` / `supportFaceRef` 外，另納入 `upstreamSolidFingerprint`（當 `supportFaceRef` 存在時）及 `evaluatedFingerprints.get(sk.supportPlaneId)`（當 `supportPlaneId` 為自訂基準面時）。
    - `PAD` / `POCKET` / `REVOLVE` / `GROOVE`（及引用草圖之擴充造型特徵）：將 `evaluatedFingerprints.get(feat.sketchId)` 直接寫入 `parts`，徹底消除「先回溯改草圖、後推進回溯棒」時命中舊快取之漏算 Bug！
    - `DATUM_PLANE`：納入其所引用之 `referenceFace?.sourceFeatureId` / `referenceEdge?.sourceFeatureId` / `referenceFace2?.sourceFeatureId` 上游指紋與 `referencePlaneId` / `referencePlaneId2` 指紋；同時在 `DAGEngine` 透過專屬 `nonSolidFingerprints` 或允許無形體特徵僅在 `fp !== lastFp || isDirty` 時判斷是否重算（不再錯誤依賴 `!this.shapeRegistry.has(feat.id)`）。
- **`DATUM_PLANE` 三模式全重算與下游草圖同步**：
  - 複用 `FreeWebCad/src/utils/datumPlanes.ts` 既有核准數學函式（`computeOffsetDatumPlane`、`computeAngleDatumPlane`、`computeMidDatumPlane`）及 `extractPlaneFromSolidFace` / 邊線方向萃取輔助函式（若 `referenceEdge` 為直線邊，使用 OCCT `BRepAdaptor_Curve` 或既有線段端點萃取旋轉軸方向與錨點，嚴禁重複撰寫向量數學，且 100% 納入 `OCCTScope` RAII 管理並核對 OCCT API 簽章無臆測！）：
    - `OFFSET`：支援自實體表面（透過 TNP `resolveSubShapeRef` + `extractPlaneFromSolidFace`）或自既有基準面（從 `evaluatedDatumPlanes` 或 `DEFAULT_DATUM_PLANES` 讀取原點/法向/xDir）計算最新 `position` 與 `rotation`。
    - `ANGLE`：支援基準面/表面與旋轉邊線重算旋轉後新法向與四元數 `placement.rotation`。
    - `MIDPLANE`：支援兩實體面或兩基準面重算對稱中間面 `placement`。
    - 結果同時寫入 `evaluatedDatumPlanes.set(dp.id, updatedPlaneDef)`、`dp.placement` 與 `repairedFeatures`。
  - **下游 `SKETCH` 平面同步**：
    - 在 `SKETCH` 分支中，若 `sk.supportPlaneId` 存在於 `evaluatedDatumPlanes` 且無 `supportFaceRef`（即草圖畫在某個動態自訂 `DATUM_PLANE` 上），自動由最新 `evaluatedDatumPlanes.get(sk.supportPlaneId)` 套用 `applySketchPlaneAttachment` 更新 `activePlane` 與 `sk.plane`，並將 updated `plane` 推送至 `repairedFeatures`！
    - 同時維護 `evaluatedSketchPlanes.set(feat.id, activePlane)`，確保緊接在後的 `PAD` / `POCKET` / `REVOLVE` / `GROOVE` 直接取用該最新 `activePlane` 的 `normal` 與 `origin`。

##### 3. `useCadStore.ts` 全域變數變動聯動（遵守鐵律三雙執行緒隔離）
- 檢查 `setGlobalVariable` 與 `removeGlobalVariable`：
  - 保留既有同步返回值契約 `{ success, error? }` 避免破壞現有呼叫方，同時於變數實際寫入成功並更新文件內所有草圖與特徵參數表達式後，排程一個背景非同步協同更新函式（可命名為 `syncParametricDependentsAfterVariableChange()`）：
    1. 針對受影響的 `SKETCH`（約束中含有表達式 `expression` 者），若環境支援 `Worker`，透過 `workerPool.getSketchWorker().solveSketch(sk.entities, sk.constraints)` 重新求收斂幾何座標並原子寫回 `useCadStore` 中對應草圖之 `entities`；
    2. 隨後呼叫 `await get().recomputeDocument()`，讓整個 3D 實體自動隨全域設計變數同步變大／縮小／移動。
  - **嚴禁**在 `useCadStore.ts` 直接 `import '@salusoft89/planegcs'` 或 `opencascade.js`！

##### 4. 單元與真實 OCCT WASM 測試
- `sketchUpdateDownstreamSync.test.ts`：驗證編輯已消耗草圖後 `confirmSketch()`、變更附著偏移 `setSketchAttachment()` 與變更支撐面 `reattachSketchPlane()` 均明確呼叫 `useCadStore.getState().recomputeDocument()` 且無幽靈線框。
- `sketchEditDownstreamRecompute.occt.test.ts`：呼叫真實 OpenCASCADE.js WASM 執行 `DAGEngine.recomputeDocument` 驗證：
  1. `Sketch1(40x40) -> Pad1(depth=20)` 建構完成後，修改 `Sketch1` 矩形寬度至 `80`，直接重算驗證 `Pad1` 新包圍盒 `x` 範圍由 `40` 擴張至 `80`、體積翻倍（`recomputedCount >= 2`）。
  2. 連鎖特徵 `Pad1 -> Sketch2(頂面附著或 DatumPlane OFFSET) -> Pad2 -> Fillet1` 在 `Sketch1` 高度／位置調整後，所有下游特徵同步偏移／重算且無失敗。
  3. 先回溯至 `Sketch1` 並修改尺寸、確認重算後再將回溯棒還原至 `-1`，驗證 `Pad1` 必觸發重算而非命中過期快取。
  4. 所有暫存 C++ 物件與置換 `ShapeRegistry` 實例皆正確 `.delete()` 釋放，長跑無記憶體洩漏。

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（嚴禁使用 `any`）。
- [ ] `npx vitest run src/store/__tests__/sketchUpdateDownstreamSync.test.ts src/store/__tests__/sketchRemediation.test.ts src/workers/__tests__/dagEngine.test.ts` 全數通過。
- [ ] `npm run test:occt -- src/workers/__tests__/sketchEditDownstreamRecompute.occt.test.ts` 真實 OCCT WASM 測試通過且 `ShapeRegistry` / `OCCTScope` 記憶體釋放路徑完整。
- [ ] 確認主執行緒 UI/Store 層未直接 `import` `opencascade.js` 或 `@salusoft89/planegcs`（遵守鐵律三）。
- [ ] `npm run build` 正式打包零錯誤。
```
