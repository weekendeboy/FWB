# Phase 1 ～ Phase 3 五大檢測維度統一問題登錄冊 (UNIFIED FAILURE REGISTER)

> **審計憲法聲明**：本檔案為 `Task 3.10 ～ Task 3.14` 五大檢測維度之**唯一統一問題匯總中心**。
> - **唯讀審計鐵律**：執行 `Task 3.10 ～ Task 3.14` 時，代理人**嚴禁修改 `FreeWebCad/src/` 下的業務實作代碼**來掩蓋問題，所有檢測發現之幾何偏差、雅可比秩虧、語法/契約斷裂、DOM/UI 互動崩潰、視埠破面/像素異常、記憶體洩漏與極端輸入白屏問題，必須 100% 忠實記錄於本檔案對應章節。
> - **下游分析銜接**：`Task 3.15` 將讀取本檔案全部登錄問題，進行跨模組根因分析（RCA），並據此排定與產出 `Task 3.16 ～ Task 3.2X` 修補任務規格書。

---

## 零、五維度審計執行狀態與問題統計總表

| 任務編號 | 檢測維度 | 檢測工具與方法 | 審計執行狀態 | 發現問題總數 | P0 (崩潰/OOM) | P1 (功能失效/破面) | P2 (精度/邊界缺陷) | P3 (UX/視覺瑕疵) | 修復狀態 |
| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Task 3.10** | **1. 底層幾何** | `Vitest + OCCT / PlaneGCS Wasm` | `COMPLETED` | 5 | 0 | 3 | 2 | 0 | **5/5 RESOLVED** |
| **Task 3.11** | **2. 前端語法** | `TSC + Vite Build + 架構契約掃描` | `COMPLETED` | 8 | 0 | 1 | 7 | 0 | **8/8 RESOLVED** |
| **Task 3.12** | **3. 互動導航** | `Playwright E2E (DOM / 點擊 / 回呼)` | `COMPLETED` | 8 | 0 | 3 | 5 | 0 | **8/8 RESOLVED** |
| **Task 3.13** | **4. 視埠視覺** | `Playwright Snapshot (像素 / 破面 / 矩陣)` | `COMPLETED` | 4 | 0 | 0 | 3 | 1 | **4/4 RESOLVED** |
| **Task 3.14** | **5. 極端邊界** | `CDP Heap Profiling / Chaos Fuzzing` | `COMPLETED` | 5 | 0 | 3 | 2 | 0 | **5/5 RESOLVED** |
| **合計** | **全階段五維度** | **Phase 1 ～ Phase 3 全量體檢** | `COMPLETED` | **30** | **0** | **10** | **19** | **1** | **30/30 RESOLVED** |

### 0.1 Gate 3.B 終局驗收結論
> **【Gate 3.B 驗收簽核】**：**30/30 缺陷全數修復通過 (RESOLVED)**。
> 歷經 Task 3.16（幾何拓撲與精度修復）、Task 3.17（語法架構與狀態解耦）、Task 3.18（SolidWorks UX 與導航互動）、Task 3.19（視埠渲染、極端邊界與記憶體修復），五大維度全部 30 項缺陷已於 Task 3.20 全面轉正為嚴格硬斷言（Hard Assertions 100% PASS）。
> 經自我檢查閘門驗證（`tsc --noEmit`、`vitest run`、`test:occt`、`test:e2e`、`vite build`）全量零錯誤通過，階段一至階段三技術債徹底清零，正式放行解鎖 Phase 4（Task 4.1 組裝件實例化記憶體共享）。

---

## 一、【Task 3.10】維度一：底層幾何檢測問題清單（`P13-GEOM-XX`）
*檢測範圍：几何度演算法、B-Rep 拓撲合法性（`BRepCheck_Analyzer`）、體積/面積理論誤差、TNP 拓撲命名保護、PlaneGCS 雅可比矩陣滿秩（$\text{rank}(J)$ 無奇異、無衝突/冗餘、DSU 分量隔離）。*

### 1.0 維度一問題清冊總覽

| 缺陷編號 | 嚴重等級 | 幾何類別 | 缺陷標題 | 觸發位置 | 狀態 |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **P13-GEOM-01** | **P1** | `JACOBIAN` | DragKinematics 欠缺連通分量 (DSU) 隔離，獨立子圖過定義導致全域拖曳凍結失效 | `FreeWebCad/src/workers/sketch/DragKinematics.ts:L78-L90` | `RESOLVED` |
| **P13-GEOM-02** | **P2** | `TNP` | TNP 拓撲命名保護在特徵大尺度放大（>5x）時因面積比率權重過大導致匹配降級 | `FreeWebCad/src/workers/cad/TNPEngine.ts:L383-L389` | `RESOLVED` |
| **P13-GEOM-03** | **P1** | `BREP_TOPOLOGY` | makeWireFace 於內孔與外框相切時產生非流形 (Non-Manifold) 破面 | `FreeWebCad/src/workers/cad/operations/makeWireFace.ts:L583-L592` | `RESOLVED` |
| **P13-GEOM-04** | **P2** | `BREP_TOPOLOGY` | 3D 雙距離非對稱倒角 (Chamfer Add_3) 欠缺參考基準面手動指定介面 | `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts:L46-L75` | `RESOLVED` |
| **P13-GEOM-05** | **P1** | `IO_FIDELITY` | STEPControl_Writer.Transfer Embind 簽章參數缺失導致匯出崩潰 (預期 3 個參數，僅傳入 2 個) | `FreeWebCad/src/workers/cad/io/stepWriter.ts:L32` | `RESOLVED` |

---

### P13-GEOM-01：DragKinematics 欠缺連通分量 (DSU) 隔離，獨立子圖過定義導致全域拖曳凍結失效

- **嚴重等級**：`P1`（核心功能局部失效）
- **幾何類別**：`JACOBIAN`（約束求解與運動學）
- **觸發檔案與行號**：[DragKinematics.ts](file:///FreeWebCad/src/workers/sketch/DragKinematics.ts#L78-L90)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts` -> `1.3.1 DSU 連通分量隔離測試`
- **重現步驟與數據**：
  1. 在同一個草圖中建立互不相連的兩個獨立幾何子圖：
     - 子圖 A：線段 `l_bad`，包含互相矛盾的約束 `HORIZONTAL` + `VERTICAL` + `DISTANCE: 50`。
     - 子圖 B：獨立圓 `c_good`（圓心 `(100, 100)`，半徑 `10`，帶有 `DIAMETER: 20` 約束）。
  2. 使用者在視埠中用滑鼠拖曳獨立子圖 B 之圓心，嘗試移動至目標座標 `(110, 110)`，觸發 `solver.dragSolve()`。
- **期望行為**：
  - 依據約束求解器獨立性原則與 DSU 分量隔離規範，子圖 A 與子圖 B 無任何拓撲與幾何共享參數。子圖 A 雖處於矛盾過定義狀態，但拖曳獨立子圖 B 時，求解器應僅求解子圖 B 所在的連通分量，成功將 `c_good` 圓心移動至 `(110, 110)`。
- **實際行為**：
  - `dragSolve` 回傳之 `c_good` 圓心座標仍停留在原點 `(100, 100)`，拖曳完全凍結失效。
- **深層根因分析 (RCA)**：
  - 在 `DragKinematics.solve` 內部，程式碼未調用 `DisjointSet` (DSU) 針對當前被拖曳之圖元（`draggedEntityId`）萃取其連通子圖，而是直接執行：
    ```ts
    mapper.registerEntities(entities);      // 註冊全草圖所有圖元
    mapper.registerConstraints(constraints); // 註冊全草圖所有約束
    ```
    將包含矛盾衝突的子圖 A 約束全部載入同一個底層 `PlaneGCS.GcsSystem` 實例。
  - 當調用 `sys.solve_system(Algorithm.LevenbergMarquardt)` 及後備 `sys.solve_system(Algorithm.DogLeg)` 時，由於全域方程式存在固有矛盾無解，求解器回傳錯誤狀態代碼，導致 `sys.apply_solution()` 被跳過，所有圖元皆未獲更新。
- **修復建議**：
  - 在 `DragKinematics.solve` 註冊圖元與約束前，先以 DSU 或 BFS/DFS 圖遍歷演算法找出與 `draggedEntityId` 相關聯的圖元與約束子集，僅將該連通分量送入 `sys` 求解；或於全域求解失敗時，隔離衝突約束所屬圖元後對當前圖元進行局部二階逼近。

---

### P13-GEOM-02：TNP 拓撲命名保護在特徵大尺度放大（>5x）時因面積比率權重過大導致匹配降級

- **嚴重等級**：`P2`（幾何邊界/精度缺陷）
- **幾何類別**：`TNP`（拓撲命名保護）
- **觸發檔案與行號**：[TNPEngine.ts](file:///FreeWebCad/src/workers/cad/TNPEngine.ts#L383-L389)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts` -> `3.2.3 TNP 指紋比對公差測試`
- **重現步驟與數據**：
  1. 建立基準實體（如 `10 × 10 × 20` mm 之 Pad），在其頂面建立子圖元參照 `TopoSubShapeRef`（表面法向為 `(0, 1, 0)`，面積 `100` mm²）。
  2. 上游特徵尺寸進行大幅度參數化調整（放大 5 倍至 `50 × 50 × 20` mm，頂面面積增大至 `2500` mm²，面積增加 25 倍）。
  3. 呼叫 `TNPEngine.resolveSubShape` 尋回下游特徵依附的頂面。
- **期望行為**：
  - 由於該頂面之幾何拓撲屬性、法向量 `(0, 1, 0)`、曲面類型（平面 `GeomAbs_Plane`）均保持嚴格一致，匹配演算法應能以良好信心度（`matchScore < 1.0`）確信尋回。
- **實際行為**：
  - 匹配演算法計算所得之 `matchScore` 劣化至 `14.828`（遠高於正常匹配閥值 `1.0`），在更複雜的多面模型中極易被其他面積相近但法向不一致的干擾面誤判搶占。
- **深層根因分析 (RCA)**：
  - `TNPEngine.ts` 第 383～388 行計算面積長度差異的公式為：
    ```ts
    const sizeDiff = Math.abs(candFp.areaOrLength - targetFp.areaOrLength) / Math.max(targetFp.areaOrLength, 1e-3);
    const score = 1.0 * (dist / charLength) + 1.0 * normalDiff + 0.5 * sizeDiff;
    ```
  - 當幾何尺寸等比放大 5 倍時，面積比率差距項 `sizeDiff = (2500 - 100) / 100 = 24.0`，乘以權重 `0.5` 後貢獻了高達 `12.0` 的懲罰分，直接淹沒了法向量差異項 `normalDiff = 0` 與無量綱幾何不變量特徵。
- **修復建議**：
  - 將尺度懲罰改採對數壓縮尺度 $\ln(1 + |A_1 - A_2| / \max(A_1, A_2))$ 或歸一化比例因子 $\frac{|A_1 - A_2|}{A_1 + A_2} \in [0, 1)$，避免高倍率放大時線性爆炸。

---

### P13-GEOM-03：makeWireFace 於內孔與外框相切時產生非流形 (Non-Manifold) 破面

- **嚴重等級**：`P1`（核心功能失效/破面）
- **幾何類別**：`BREP_TOPOLOGY`（2D 成面與 B-Rep 拓撲合法性）
- **觸發檔案與行號**：[makeWireFace.ts](file:///FreeWebCad/src/workers/cad/operations/makeWireFace.ts#L583-L592)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts` -> `2.1.3 邊界相切成面非流形取證`
- **重現步驟與數據**：
  1. 建立外框矩形 `[-50, -50]` 至 `[50, 50]`。
  2. 建立內孔圓形（圓心 `(40, 0)`，半徑 `10`），該圓的最右側頂點恰好落在外框直線 `x = 50` 上，構成幾何相切接觸。
  3. 調用 `makeWireFaces()` 產生 `TopoDS_Face`。
  4. 使用 `BRepCheck_Analyzer` 檢驗生成之表面拓撲。
- **期望行為**：
  - 成面器應對相切退化邊界具備容錯與防禦能力，若無法形成合法流形面域，應拋出明確語意錯誤或進行微相交縫合分離，產出之面域必須滿足 `BRepCheck_Analyzer.IsValid_1() === true`。
- **實際行為**：
  - `BRepCheck_Analyzer.IsValid_1(face)` 回傳 `false`（拓撲檢驗不合格，產生非流形破面）。
- **深層根因分析 (RCA)**：
  - `makeWireFace.ts` 直接調用 OCCT 的 `BRepBuilderAPI_MakeFace_15.Add(holeWire)` 將相切內環加入外框面域。
  - 依據 OCCT OpenCASCADE 核心拓撲不變量規範，`BRepBuilderAPI_MakeFace` 要求所有加入之內部孔洞環（Hole Wires）必須嚴格位於面域內部（Strictly Interior）。
  - 當內環與外框在邊界單點相切時，外框邊與內環在切點處共享了同一個奇異頂點（Singular Contact Vertex），導致該點的入射邊分支數 $> 2$，破壞了 2-Manifold 流形拓撲結構，導致後續拉伸（Pad）或布林運算必定崩潰或無法計算體積。
- **修復建議**：
  - 在 `makeWireFace` 進行內外孔嵌套前，以 2D 多邊形/曲線求交演算法檢測內外環邊界最小距離。若距離在公差閾值（如 $< 10^{-4}$ mm）以內相切，自動進行多邊形布林布運算（Boolean Cut / Split）融合成單一複合外環，或向使用者報出「草圖孔洞與外框相切導致非流形」之提示。

---

### P13-GEOM-04：3D 雙距離非對稱倒角 (Chamfer Add_3) 欠缺參考基準面手動指定介面

- **嚴重等級**：`P2`（幾何邊界/定向缺陷）
- **幾何類別**：`BREP_TOPOLOGY`（3D 特徵建模）
- **觸發檔案與行號**：[makeFilletChamfer.ts](file:///FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts#L46-L75)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts` -> `3.1.6 倒角特徵非對稱雙距離定向`
- **重現步驟與數據**：
  1. 建立基準立方體實體。
  2. 對其頂部邊線套用非對稱雙距離倒角（`distance = 2` mm, `distance2 = 5` mm）。
  3. 檢視倒角建立邏輯與所選取之參考面。
- **期望行為**：
  - 非對稱倒角 `(d1, d2)` 應允許特徵參數或使用者介面明確指定 `refFace`（基準參照面），確保 `distance` 與 `distance2` 分別精確沿著選定面與相鄰面切削，並在模型回溯重算時維持定向不變。
- **實際行為**：
  - `findAdjacentFace` 內部直接透過 `TopExp_Explorer_2` 遍歷實體所有表面，並直接回傳探索到的第 1 個相鄰面作為 `refFace`。
- **深層根因分析 (RCA)**：
  - OCCT `BRepFilletAPI_MakeChamfer.Add_3(d1, d2, edge, face)` 的方向性嚴格依賴於傳入的 `face`。
  - 當前實作中未提供外部傳入 `refFaceId` 之通道，而是由 `findAdjacentFace` 採取拓撲遍歷盲取第 1 個面：
    ```ts
    while (faceExp.More()) {
      // 遍歷所有面，取第一個含有該邊的面
      if (curEdgeShape.IsSame(edge)) return oc.TopoDS.Face_1(curFaceShape);
      ...
    }
    ```
  - 當上游特徵樹重建、零件發生旋轉或幾何微調導致 OCCT 內部拓撲儲存順序顛倒時，`findAdjacentFace` 取到的面可能發生切換，導致 `distance` 與 `distance2` 方向反轉 90 度，造成幾何特徵非預期變更。
- **修復建議**：
  - 在 `ChamferFeature` 型別定義中新增可選欄位 `refFaceSubShapeRef?: TopoSubShapeRef`，並在 `makeChamfer` 中優先使用使用者指定或 TNP 尋回的參照面調用 `Add_3`。

---

### P13-GEOM-05：STEPControl_Writer.Transfer Embind 簽章參數缺失導致匯出崩潰 (預期 3 個參數，僅傳入 2 個)

- **嚴重等級**：`P1`（核心功能崩潰/匯出中斷）
- **幾何類別**：`IO_FIDELITY`（WASM Embind 契約與檔案匯出入）
- **觸發檔案與行號**：[stepWriter.ts](file:///FreeWebCad/src/workers/cad/io/stepWriter.ts#L32)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts` -> `2.2.3 STEP 檔案匯出入契約`
- **重現步驟與數據**：
  1. 在 CAD Worker 中建立任意合法實體（如 `BRepPrimAPI_MakeBox` 方塊）。
  2. 呼叫 `exportStepFromShapes([box], oc)` 嘗試匯出 STEP 格式資料。
- **期望行為**：
  - `exportStepFromShapes` 應順暢調用 OCCT WASM 核心，在虛擬檔案系統中寫入標準 STEP AP214/AP203 檔案並回傳二進位 `Uint8Array` 緩衝區。
- **實際行為**：
  - 執行階段直接拋出例外崩潰：`BindingError: function STEPControl_Writer.Transfer called with 2 arguments, expected 3 args!`，導致 Worker 崩潰任務中斷。
- **深層根因分析 (RCA)**：
  - 檢視 `FreeWebCad/src/workers/cad/io/stepWriter.ts` 第 32 行：
    ```ts
    writer.Transfer(shape, modelType);
    ```
  - 在 `opencascade.js` WASM Embind 的 C++ 介面封裝中，`STEPControl_Writer.Transfer` 的簽章宣告為：
    ```cpp
    IFSelect_ReturnStatus Transfer(
      const TopoDS_Shape& shape,
      const STEPControl_StepModelType mode = STEPControl_AsIs,
      const Standard_Boolean compgraph = Standard_True
    );
    ```
  - 由於 WASM Embind 未對預設引數（Default Arguments）提供多載縮減，必須傳入完整的 3 個參數。傳入 2 個參數違反了 Embind 嚴格型別反射契約，觸發執行階段 BindingError 拋出。
- **修復建議**：
  - 將呼叫簽章修正為補齊第 3 個布林參數 `compgraph: true`：
    ```ts
    writer.Transfer(shape, modelType, true);
    ```

---

## 二、【Task 3.11】維度二：前端語法與靜態架構契約問題清單（`P13-SYNTAX-XX`）
*檢測範圍：`tsc --noEmit` 嚴格型別、Zero-Any、禁用語法（`eval`/`new Function`）、主執行緒與 Worker 雙執行緒隔離、Store Action/PropertyManager 契約完整性、Immer 凍結物件潛在直接賦值突變點、`vite build` 模組依賴與分塊。*

### 2.0 維度二問題清冊總覽

| 缺陷編號 | 嚴重等級 | 架構類別 | 缺陷標題 | 觸發位置 | 狀態 |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **P13-SYNTAX-01** | **P1** | `MEMORY_LEAK` | readBrepStream 未受控裸 new oc.TopoDS_Shape_1() 實例化存在異常洩漏風險 | `FreeWebCad/src/workers/cad/io/brepReader.ts:L30` | `RESOLVED` |
| **P13-SYNTAX-02** | **P2** | `CIRCULAR_DEP` | types/features.ts 與 utils/sketchPlaneMath.ts 跨層非型別循環依賴 (4 條環路) | `FreeWebCad/src/types/features.ts:L4` | `RESOLVED` |
| **P13-SYNTAX-03** | **P2** | `UI_STUB` | CommandManager Assembly/Evaluate 分頁按鈕空殼未接線與標準結合錯接 PAD | `FreeWebCad/src/ui/CommandManager/CommandManager.tsx:L227-L269` | `RESOLVED` |
| **P13-SYNTAX-04** | **P2** | `UI_STUB` | HeadsUpViewToolbar 視角方位、剖面檢視與顯示隱藏按鈕為空殼回呼 | `FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx:L46, L74, L120` | `RESOLVED` |
| **P13-SYNTAX-05** | **P2** | `PERF_LIFECYCLE` | 2D 草圖修改面板 useEffect 缺失依賴陣列導致全域按鍵監聽高頻重綁 | `FreeWebCad/src/ui/LeftPanel/{Fillet,Mirror,Offset,Pattern,Polygon}PropertyPanel.tsx` | `RESOLVED` |
| **P13-SYNTAX-06** | **P2** | `SECURITY_CSP` | OCCTLoader 使用 new Function 動態注入膠水腳本違反嚴格 CSP 規範 | `FreeWebCad/src/workers/cad/OCCTLoader.ts:L175` | `RESOLVED` |
| **P13-SYNTAX-07** | **P2** | `ARCHITECTURE_COUPLING` | useSketchStore 狀態層直接跨層反向依賴 Viewport Tools 互動工具 | `FreeWebCad/src/store/useSketchStore.ts:L32-L35` | `RESOLVED` |
| **P13-SYNTAX-08** | **P2** | `STATE_DELEGATION` | ConfirmationCorner 對 2D 修改工具委派斷裂，確認時誤退全草圖 | `FreeWebCad/src/viewport/ConfirmationCorner.tsx:L16-L22` | `RESOLVED` |

---

### P13-SYNTAX-01：readBrepStream 未受控裸 new oc.TopoDS_Shape_1() 實例化存在異常洩漏風險

- **嚴重等級**：`P1`（記憶體洩漏風險 / 鐵律二違背）
- **架構類別**：`MEMORY_LEAK`（WASM C++ 生命週期管理）
- **觸發檔案與行號**：[brepReader.ts](file:///FreeWebCad/src/workers/cad/io/brepReader.ts#L30)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `2.3 Worker C++ 實例化生命週期審計`
- **重現步驟與數據**：
  1. 在 `cad.worker` 中調用 `readBrepStream(oc, featureId, corruptBrepBuffer)` 讀取損毀或非法格式之 `.brp` 資料流。
  2. 觀察 C++ 物件建構與異常捕捉流程：
     ```ts
     const scope = new OCCTScope();
     try {
       ...
       const restoredShape = new oc.TopoDS_Shape_1(); // L30: 裸建構，未經 scope.track()
       const builder = scope.track(new oc.BRep_Builder_1());
       oc.BRepTools.Read_2(restoredShape, tempPath, builder); // 若拋出 C++ 或 JS 異常
     ```
- **期望行為**：
  - 依據 `GEMINI.md` 鐵律二「強制使用 `OCCTScope` 管理暫存物件」之規範，所有於 Worker 內透過 `new oc.*` 建立的 C++ 實例，必須 100% 立即由 `scope.track(...)` 納入生命週期追蹤，確保無論函式中途因何種異常跳出，`finally { scope.dispose(); }` 均能逆序釋放。
- **實際行為**：
  - `restoredShape` 以裸呼叫 `new oc.TopoDS_Shape_1()` 實例化，直到第 43 行（`shapeRegistry.set`）或第 45 行（`scope.track(restoredShape)`）才被管理。
  - 若 `oc.BRepTools.Read_2` 遇到語法損毀檔案拋出例外、或在第 39 行拋出「無法還原實體形體」錯誤時，該 C++ `TopoDS_Shape` 物件將永久駐留在 WASM 線性堆疊中，無法被 JavaScript GC 自動回收，導致多次匯入失敗後發生記憶體階梯式膨脹。
- **深層根因分析 (RCA)**：
  - 程式碼原設計者考慮到後續若成功解析需存入 `shapeRegistry`，而過早將生命週期委派給條件判斷，遺漏了 `Read_2` 執行階段拋出例外時的 RAII 防護空窗期。
- **修復建議**：
  - 於建構當下立即使用 `scope.track(new oc.TopoDS_Shape_1())` 追蹤；當後續確定要存入快取池時，再透過 `scope.untrack(restoredShape)` 轉交給 `shapeRegistry.set(featureId, restoredShape)` 託管。

---

### P13-SYNTAX-02：types/features.ts 與 utils/sketchPlaneMath.ts 跨層非型別循環依賴 (4 條環路)

- **嚴重等級**：`P2`（模組架構邊界 / 循環依賴缺陷）
- **架構類別**：`CIRCULAR_DEP`（型別契約與工具庫分層）
- **觸發檔案與行號**：[features.ts](file:///FreeWebCad/src/types/features.ts#L4) 及 [sketchPlaneMath.ts](file:///FreeWebCad/src/utils/sketchPlaneMath.ts#L20-L22)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `4.2 靜態模組有向圖建構與跨層循環依賴檢測`
- **重現步驟與數據**：
  1. 靜態分析 `FreeWebCad/src/` 模組引用有向圖（Directed Graph），提取 runtime `import` 邊緣。
  2. 檢測出以下 4 條閉環依賴路徑：
     - 環路 1：`types/features.ts` -> `utils/sketchPlaneMath.ts` -> `types/document.ts` -> `types/features.ts`
     - 環路 2：`types/features.ts` -> `utils/sketchPlaneMath.ts` -> `types/features.ts`
     - 環路 3：`types/features.ts` -> `utils/sketchPlaneMath.ts` -> `types/worker-rpc.ts` -> `types/features.ts`
     - 環路 4：`utils/sketchPlaneMath.ts` -> `types/worker-rpc.ts` -> `utils/sketchPlaneMath.ts`
- **期望行為**：
  - 依據軟體工程架構分層原則，`types/` 屬於頂層領域資料契約（Domain Contract），僅能被下游 `utils/`、`store/`、`viewport/` 引入，絕對不得依賴下層具體實作之工具模組（`utils/`）。
  - 純型別引用應嚴格加上 `import type`，避免打包工具（Rollup / Vite）在模組拓撲排序中產生運行時未初始化變數（Temporal Dead Zone, TDZ）。
- **實際行為**：
  - `SketchPlaneDefinition` 介面被定義在 `src/utils/sketchPlaneMath.ts` 中，導致核心型別 `types/features.ts`（L4）與 `types/worker-rpc.ts`（L7）以值語法 `import { SketchPlaneDefinition } from '../utils/sketchPlaneMath'` 反向引用工具模組。
  - 同時 `sketchPlaneMath.ts`（L20-L22）又以非型別語法 `import { DocumentTree } from '../types/document'`、`DatumPlaneFeature` 與 `TransferableMeshPayload`，構成 4 條跨目錄循環依賴環。
- **深層根因分析 (RCA)**：
  - 核心介面 `SketchPlaneDefinition` 歸屬位置錯誤，被混入工具類函式庫 `sketchPlaneMath.ts`，且開發過程中未強制開啟 ESLint `import/no-cycle` 或 TS `verbatimModuleSyntax`。
- **修復建議**：
  - 將 `SketchPlaneDefinition` 移入 `types/sketch.ts`（或 `types/math.ts`）；
  - 將所有跨模組僅作為型別用途之引用全面改為 `import type { ... }`，徹底切斷運行時模組循環。

---

### P13-SYNTAX-03：CommandManager Assembly/Evaluate 分頁按鈕空殼未接線與標準結合錯接 PAD

- **嚴重等級**：`P2`（UI 與動作接線缺陷）
- **架構類別**：`UI_STUB`（Ribbon 指令分派）
- **觸發檔案與行號**：[CommandManager.tsx](file:///FreeWebCad/src/ui/CommandManager/CommandManager.tsx#L227-L269)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `3.1 CommandManager 頂部工具列空殼回呼與按鈕錯接審計`
- **重現步驟與數據**：
  1. 檢視 `CommandManager.tsx` 第 222～271 行：
     - 組裝分頁按鈕：`插入零組件`（L227: `onClick={() => {}}`）、`移動組件`（L238: `onClick={() => {}}`）、`旋轉組件`（L243: `onClick={() => {}}`）、`干涉檢查`（L249: `onClick={() => {}}`）。
     - 評估分頁按鈕：`測量`（L259: `onClick={() => {}}`）、`質量特性`（L264: `onClick={() => {}}`）、`剖面分析`（L269: `onClick={() => {}}`）。
     - 組裝標準結合按鈕：
       ```tsx
       // L232:
       <RibbonButton
         label="標準結合"
         icon={<Compass className="w-5 h-5 text-amber-400" />}
         onClick={() => handleOpenFeature('PAD', '裝配結合 (Mates)')}
       />
       ```
- **期望行為**：
  - 各工作台按鈕應對接對應的 Store Actions 或開啟專屬對話框/屬性面板（例如：量測應調用 `useUIStore.getState().openDialog('MEASURE')`、干涉檢查應調用 `openDialog('INTERFERENCE')`、標準結合應調用組裝屬性面板或 `useAssemblyStore`）。
- **實際行為**：
  - 7 個按鈕綁定為空箭頭函式 `onClick={() => {}}`，使用者點擊毫無視覺或狀態反饋。
  - 「標準結合」按鈕點擊後竟然觸發 `handleOpenFeature('PAD', '裝配結合 (Mates)')`，在組裝視圖下開啟了 3D 零件伸長填料（Pad）屬性面板，產生嚴重的狀態語意錯亂。
- **深層根因分析 (RCA)**：
  - Phase 1 初期建立 UI 殼層時填充的佔位代碼未在 Phase 3 特徵面板對接時被清理，且 AssemblyRibbon 與 EvaluateRibbon 未如架構目錄清單所示獨立拆檔。
- **修復建議**：
  - 依據 `docs/ARCHITECTURE_MAPPING.md` 拆分出獨立的 `AssemblyRibbon.tsx` 與 `EvaluateRibbon.tsx`；
  - 修正「標準結合」之點擊回呼，將其連結至組裝結合工具或提示訊息，並將量測/干涉檢查接上 `openDialog`。

---

### P13-SYNTAX-04：HeadsUpViewToolbar 視角方位、剖面檢視與顯示隱藏按鈕為空殼回呼

- **嚴重等級**：`P2`（視埠輔助工具按鈕空殼）
- **架構類別**：`UI_STUB`（Heads-Up 工具列互動）
- **觸發檔案與行號**：[HeadsUpViewToolbar.tsx](file:///FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx#L46,L74,L120)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `3.2 HeadsUpViewToolbar 懸浮工具列空殼按鈕審計`
- **重現步驟與數據**：
  1. 檢視視埠懸浮工具列 `HeadsUpViewToolbar.tsx`：
     - 第 46 行：`視角方位 (快捷鍵: Space)` 綁定 `onClick={() => {}}`。
     - 第 74 行：`剖面檢視 (Section View)` 綁定 `onClick={() => {}}`。
     - 第 120 行：`隱藏/顯示項目 (基準面、軸線、原點)` 綁定 `onClick={() => {}}`。
- **期望行為**：
  - 點擊「視角方位」應彈出 SolidWorks 視角立方體選擇輪盤或觸發方位選單；
  - 點擊「剖面檢視」應開啟動態剖面裁切器；
  - 點擊「隱藏/顯示項目」應切換基準面/軸線/原點的三態可見度。
- **實際行為**：
  - 三處按鈕均為 `onClick={() => {}}` 空殼函式，點擊無任何動作，破壞了 SolidWorks UX 一致性。
- **深層根因分析 (RCA)**：
  - 工具列前端按鈕圖示已渲染，但背後對應之視角面板、Three.js Clipping Plane 與輔助圖元顯隱狀態機尚未串接全域 Store。
- **修復建議**：
  - 於 `useUIStore` 中新增視角方位快顯狀態、剖面模式開關與輔助幾何顯隱遮罩欄位，並將按鈕與狀態切換連結。

---

### P13-SYNTAX-05：2D 草圖修改面板 useEffect 缺失依賴陣列導致全域按鍵監聽高頻重綁

- **嚴重等級**：`P2`（React 效能與生命週期缺陷）
- **架構類別**：`PERF_LIFECYCLE`（Hook 依賴與事件監聽管理）
- **觸發檔案與行號**：
  - [FilletPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx#L63)
  - [MirrorPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/MirrorPropertyPanel.tsx#L93)
  - [OffsetPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/OffsetPropertyPanel.tsx#L103)
  - [PatternPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/PatternPropertyPanel.tsx#L166)
  - [PolygonPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/PolygonPropertyPanel.tsx#L83)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `3.3 2D 草圖面板 React Lifecycle 審計`
- **重現步驟與數據**：
  1. 在上述 5 個檔案中，註冊鍵盤快速鍵（Enter / Escape）的 `useEffect` 語法如下：
     ```tsx
     useEffect(() => {
       const handleKeyDown = (e: KeyboardEvent) => { ... };
       window.addEventListener('keydown', handleKeyDown);
       return () => window.removeEventListener('keydown', handleKeyDown);
     }); // 缺少依賴陣列 []
     ```
  2. 使用者在面板中輸入文字、拖拉滑桿或視埠產生懸停重新渲染時，該 effect 在每一次 Render 都重複執行「移除監聽 -> 新增監聽」。
- **期望行為**：
  - 全域事件監聽之 `useEffect` 應具備精確的依賴陣列（如 `[handleConfirm, handleCancel]` 或配合 `useCallback`），僅在回呼變更或元件掛載/卸載時執行一次。
- **實際行為**：
  - 缺少依賴陣列導致元件只要發生任何細微 state 更新，瀏覽器皆反覆調用 `removeEventListener` 與 `addEventListener`，造成事件監聽器高頻震盪與記憶體/垃圾回收負擔。
- **深層根因分析 (RCA)**：
  - 開發者在撰寫面板鍵盤監聽時疏漏了第 2 個參數 `[]`，且專案未開啟嚴格的 `react-hooks/exhaustive-deps` 靜態警告。
- **修復建議**：
  - 為上述 5 個面板的 `useEffect` 補齊依賴項 `[handleConfirm, handleCancel]` 或以 `useCallback` 包裹處理函式後傳入適當依賴陣列。

---

### P13-SYNTAX-06：OCCTLoader 使用 new Function 動態注入膠水腳本違反嚴格 CSP 規範

- **嚴重等級**：`P2`（動態代碼執行安全與 CSP 限制）
- **架構類別**：`SECURITY_CSP`（動態代碼執行與 WASM 載入）
- **觸發檔案與行號**：[OCCTLoader.ts](file:///FreeWebCad/src/workers/cad/OCCTLoader.ts#L175)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `1.3 禁用危險動態執行語法與腳本引擎審計`
- **重現步驟與數據**：
  1. 檢視 `OCCTLoader.ts` 載入膠水腳本策略 B：
     ```ts
     const scriptText = await res.text();
     const targetScope = typeof self !== 'undefined' ? self : globalThis;
     const runner = new Function('self', scriptText); // L175
     runner.call(globalThis, targetScope);
     ```
  2. 在生產環境若配置了標準安全的 Content Security Policy（`script-src 'self'`，不包含 `unsafe-eval`），瀏覽器將直接拒絕執行並拋出 `EvalError: Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive`。
- **期望行為**：
  - 加載 WASM 膠水程式碼應完全透過原生模組載入管線（如 Web Worker ES Module `import`、或傳統 Worker 之 `importScripts`，或將膠水腳本改以 ES 模組格式打包發布），不使用任何形式之動態字串代碼求值。
- **實際行為**：
  - 由於 `opencascade.wasm.js` 為 Emscripten 輸出的 IIFE 腳本，且 Vite 預設禁止對 `public/` 靜態檔案進行靜態 `import`，系統在 Worker `importScripts` 不支援時退化使用 `fetch` + `new Function` 進行求值，存在被 CSP 阻擋之風險。
- **深層根因分析 (RCA)**：
  - Vite 的 ES Module Worker 環境下 `importScripts` 原生受限，且原始 Emscripten 發布版本未提供純 ES Module export。
- **修復建議**：
  - 優化膠水腳本打包流程，將 `opencascade.wasm.js` 封裝為標準 ES 模組（`export default initOpenCascade`），直接透過標準 `import` 引入，徹底移除 `new Function`。

---

### P13-SYNTAX-07：useSketchStore 狀態層直接跨層反向依賴 Viewport Tools 互動工具

- **嚴重等級**：`P2`（架構分層倒置與雙向耦合）
- **架構類別**：`ARCHITECTURE_COUPLING`（Store 與 Viewport 工具依賴倒置）
- **觸發檔案與行號**：[useSketchStore.ts](file:///FreeWebCad/src/store/useSketchStore.ts#L32-L35)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `3.4 架構分層倒置審計`
- **重現步驟與數據**：
  1. 檢視 `useSketchStore.ts` 頂部引用：
     ```ts
     import { ... } from '../viewport/SketchDiagnostics';
     import { cloneEntitiesWithInternalConstraints } from '../viewport/tools/TransformEntitiesTool';
     import { joinCurveEndpoints } from '../viewport/tools/JoinCurvesTool';
     import { projectOtherSketchEntitiesToPlane } from '../viewport/tools/ConvertEntitiesTool';
     ```
  2. 狀態管理層（Store）為底層資料核心，而 `viewport/` 為上層視圖渲染與使用者互動層。
- **期望行為**：
  - 依據分層架構原則，下層 Store 應維持純粹之狀態演化與業務邏輯，不應反向依賴上層 Viewport 交互工具。純幾何演算法（圖元複製、端點縫合、草圖投影）應放置於 `utils/` 或 `store/operations/` 中，供 Store 與 Viewport 工具共同調用。
- **實際行為**：
  - `useSketchStore` 直接引入 `viewport/tools/` 下的實作函式，導致 Store 與 Viewport 工具形成強耦合；若 Viewport 工具內部再度引入 Store，即刻造成致命的雙向循環依賴。
- **深層根因分析 (RCA)**：
  - 在 Task 2.16 與 Task 2.33 開發過程中，為求快速復用圖元處理函式，直接將函式導出於 `viewport/tools/` 檔案內並由 Store 引用，忽視了單向依賴原則。
- **修復建議**：
  - 將 `cloneEntitiesWithInternalConstraints`、`joinCurveEndpoints`、`projectOtherSketchEntitiesToPlane` 與 `SketchDiagnostics` 遷移至 `src/utils/` 目錄，使 Store 與 Viewport 工具均向下依賴 Utils。

---

### P13-SYNTAX-08：ConfirmationCorner 對 2D 修改工具委派斷裂，確認時誤退全草圖

- **嚴重等級**：`P2`（使用者互動狀態機委派斷裂）
- **架構類別**：`STATE_DELEGATION`（確認角落 Confirmation Corner 事件分派）
- **觸發檔案與行號**：[ConfirmationCorner.tsx](file:///FreeWebCad/src/viewport/ConfirmationCorner.tsx#L16-L22) 及 [LeftDockPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/LeftDockPanel.tsx#L110-L131)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts` -> `3.5 ConfirmationCorner 與 2D 草圖修改工具委派斷裂審計`
- **重現步驟與數據**：
  1. 使用者在編輯草圖時（`isSketching === true`），點選草圖修改工具（如等距 Offset、鏡射 Mirror、陣列 Pattern 或幾何變換 Transform）。
  2. `LeftDockPanel` 自動切換並顯示對應之屬性面板（如 `OffsetPropertyPanel`）。
  3. 使用者設定好參數後，依照 SolidWorks 習慣直覺點選視埠右上角的綠勾 ✓（ConfirmationCorner）或按下 `D` / `Enter`。
  4. 檢視 `ConfirmationCorner.tsx` 中的邏輯：
     ```tsx
     const handleConfirm = () => {
       if (isSketching) {
         void confirmSketch(); // ⚠️ 直接完成並退出全域草圖！
       } else if (activePropertyManager) {
         triggerPropertyManagerConfirm();
       }
     };
     ```
- **期望行為**：
  - 當草圖處於特定次級修改工具（Offset / Mirror / Pattern / Transform）啟動狀態時，右上角綠勾與快速鍵應優先委派執行當前工具的 `handleConfirm()`；僅在純草圖繪製（SELECT 模式且無次級面板）時，才執行 `confirmSketch()` 退出草圖。
- **實際行為**：
  - 由於 `isSketching` 始終為 `true`，點擊 ConfirmationCorner 綠勾會無條件調用 `confirmSketch()` 關閉整個草圖，導致使用者剛設定好的等距或陣列參數直接被丟棄且草圖被強制退出，造成嚴重的破壞性 UX 體驗。
- **深層根因分析 (RCA)**：
  - Phase 3 引入了 `triggerPropertyManagerConfirm()` 機制，但僅與 3D 特徵面板（Pad / Pocket / Revolve 等）連結，未將 2D 草圖內的次級工具面板納入全域確認回呼機制（未向 `useUIStore.registerPropertyManagerCallbacks` 註冊）。
- **修復建議**：
  - 在 `OffsetPropertyPanel`、`MirrorPropertyPanel`、`PatternPropertyPanel` 等 2D 面板掛載時，向 `useUIStore` 註冊其 `handleConfirm` 與 `handleCancel`；
  - 在 `ConfirmationCorner` 中調整優先順序：若存在活躍之次級面板回呼則優先觸發次級確認，無次級工具時方執行 `confirmSketch()`。

---

## 三、【Task 3.12】維度三：互動導航 Playwright E2E 問題清單（`P13-NAV-XX`）
*檢測範圍：Phase 1 ～ Phase 3 跨階段瀏覽器 DOM 渲染、SolidWorks 五大分區 UI 點擊、事件回呼、快捷鍵（`S`/`Space`/`Ctrl+8`/`D`/`Enter`/`Esc`）、雙擊再編輯、Rollback 回溯、Undo/Redo、I/O 匯出入互動（觸殺 P0/P1 崩潰與 Console Error）。*

### 3.0 維度三問題清冊總覽

| 缺陷編號 | 嚴重等級 | 互動類別 | 缺陷標題 | 觸發位置 | 狀態 |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **P13-NAV-01** | **P1** | `IO_EXPORT` | STEP 匯出時 Worker 拋出 Embind 簽章參數不足異常導致匯出失敗中斷 | `FreeWebCad/src/workers/cad/io/stepWriter.ts:L32` | `RESOLVED` |
| **P13-NAV-02** | **P2** | `HEADS_UP_TOOLBAR` | HeadsUpViewToolbar「視角方位」、「剖面檢視」、「隱藏/顯示項目」按鈕未綁定功能（onClick 空殼） | `FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx:L46, L74, L120` | `RESOLVED` |
| **P13-NAV-03** | **P2** | `HOTKEYS` | 全域鍵盤快捷鍵系統缺乏 SolidWorks 標誌性 `S` 快捷工具列與 `Space` 視角對齊對話框 | `FreeWebCad/src/utils/hotkeys.ts:L1-L120` | `RESOLVED` |
| **P13-NAV-04** | **P2** | `CONFIRMATION_CORNER` | ConfirmationCorner 採絕對固定定位無法貼齊游標，按下 `D` 鍵直接確認提交違背 SolidWorks 原意 | `FreeWebCad/src/viewport/ConfirmationCorner.tsx:L33-L36` | `RESOLVED` |
| **P13-NAV-05** | **P1** | `CONFIRMATION_CORNER` | ConfirmationCorner 綠勾在 2D 次級工具（等距/鏡射/陣列/變形）啟用時無差別調用 confirmSketch() 誤殺退出全域草圖 | `FreeWebCad/src/viewport/ConfirmationCorner.tsx:L16-L22` | `RESOLVED` |
| **P13-NAV-06** | **P2** | `STATUS_BAR` | 底部 StatusBar 狀態列缺少 SolidWorks 標準 `fx` 全域設計變數與方程式編輯表入口 | `FreeWebCad/src/ui/StatusBar/StatusBar.tsx:L40-L100` | `RESOLVED` |
| **P13-NAV-07** | **P1** | `COMMAND_MANAGER` | CommandManager 組裝件與評估分頁 7 個按鈕點擊無響應，且「標準結合」錯誤綁定 Pad 伸長填料面板 | `FreeWebCad/src/ui/CommandManager/CommandManager.tsx:L227-L270` | `RESOLVED` |
| **P13-NAV-08** | **P2** | `PROPERTY_MANAGER` | 5 個 2D 草圖次級屬性面板之 keydown 監聽器未設定 useEffect 依賴陣列造成高頻重新綁定 | `FreeWebCad/src/ui/LeftPanel/OffsetPropertyPanel.tsx:L123` 等 | `RESOLVED` |

---

### P13-NAV-01：STEP 匯出時 Worker 拋出 Embind 簽章參數不足異常導致匯出失敗中斷

- **嚴重等級**：`P1`（關鍵資料匯出功能失效）
- **互動類別**：`IO_EXPORT`（CAD 模型檔案匯出）
- **觸發檔案與行號**：[stepWriter.ts](file:///FreeWebCad/src/workers/cad/io/stepWriter.ts#L32) 及 [ExportDialog.tsx](file:///FreeWebCad/src/ui/Dialogs/ExportDialog.tsx#L61-L69)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> `3.6 檔案 I/O 往返審計 (WCAD/STL/DXF/SVG 匯出入，捕獲 STEP 匯出異常 P13-NAV-01)`
- **重現步驟與數據**：
  1. 在視埠中建立任一 3D 實體特徵（如 `Pad`）。
  2. 點擊頂部 CommandManager 之「匯出」按鈕，彈出「匯出模型 (Export CAD Model)」對話框。
  3. 選取匯出格式為「STEP AP214 (.step)」，輸入檔名並點擊「確認匯出 (Export)」。
  4. 觀察前端 UI 反應與瀏覽器 Console。
- **期望行為**：
  - CAD Worker 應調用 OpenCASCADE.js 的 STEPControl_Writer 成功將記憶體中的 TopoDS_Shape 實體序列化為標準 STEP AP214 格式檔案，觸發瀏覽器下載 `.step` 檔案，且無任何未捕獲異常。
- **實際行為**：
  - 前端對話框提示「匯出失敗」，瀏覽器 Console 輸出致命錯誤：`Error: Expected 3 arguments, got 2`（或 `STEP export failed: Transfer error`），匯出中斷，未產出任何檔案。
- **深層根因分析 (RCA)**：
  - 在 `stepWriter.ts` 第 32 行中，調用 `writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs)` 時，OpenCASCADE.js 的 Embind 綁定定義要求 3 個參數：`Transfer(const TopoDS_Shape&, const STEPControl_StepModelType, const Standard_Boolean)`（第三個參數為是否以多段複合實體傳輸）。由於缺少布林旗標參數，WASM 執行階段直接拋出參數個數不符之例外。
- **修復建議**：
  - 補齊第 3 個參數：`writer.Transfer(shape, oc.STEPControl_StepModelType.STEPControl_AsIs, true);`，確保與 OCCT Embind C++ 簽章 100% 精準吻合。

---

### P13-NAV-02：HeadsUpViewToolbar「視角方位」、「剖面檢視」、「隱藏/顯示項目」按鈕未綁定功能（onClick 空殼）

- **嚴重等級**：`P2`（視埠輔助導覽功能缺失）
- **互動類別**：`HEADS_UP_TOOLBAR`（抬頭檢視工具列）
- **觸發檔案與行號**：[HeadsUpViewToolbar.tsx](file:///FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx#L46,L74,L120)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> `1.4 HeadsUpViewToolbar 視角工具列點擊與空殼按鈕審計 (P13-NAV-02)`
- **重現步驟與數據**：
  1. 檢視視埠頂部置中的 HeadsUpViewToolbar。
  2. 依序點擊「視角方位 (Space)」、「剖面檢視 (Section View)」、「隱藏/顯示項目 (Eye)」等按鈕。
- **期望行為**：
  - 點擊「視角方位」應彈出 SolidWorks 視角方位立方體/選單對話框；
  - 點擊「剖面檢視」應開啟動態剖切平面調節面板；
  - 點擊「隱藏/顯示項目」應彈出圖元篩選選單（基準面、座標軸、草圖幾何尺寸、約束徽章之顯隱開關）。
- **實際行為**：
  - 3 個按鈕點擊後完全無任何反應，DOM 節點無變化，視埠無狀態響應。
- **深層根因分析 (RCA)**：
  - 在 `HeadsUpViewToolbar.tsx` 中，上述 3 個按鈕之 `onClick` 屬性直接被硬編碼為無操作空箭頭函式：`onClick={() => {}}`，尚未連接至 Viewport 或 UI Store。
- **修復建議**：
  - 在 `useUIStore` 中新增視角方位選單、剖面檢視切換與顯示遮罩狀態，並於 `HeadsUpViewToolbar.tsx` 綁定相應之切換 Actions。

---

### P13-NAV-03：全域鍵盤快捷鍵系統缺乏 SolidWorks 標誌性 `S` 快捷工具列與 `Space` 視角對齊對話框

- **嚴重等級**：`P2`（快捷鍵導航完備性缺陷）
- **互動類別**：`HOTKEYS`（全域鍵盤監聽）
- **觸發檔案與行號**：[hotkeys.ts](file:///FreeWebCad/src/utils/hotkeys.ts#L1-L120)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> `1.7 全域鍵盤快捷鍵審計 (S 捷徑列缺失 P13-NAV-03, Space 視角缺失, Ctrl+8 正視於, Esc 階梯式退回, Enter)`
- **重現步驟與數據**：
  1. 在視埠中（無論處於 3D 零件模式或 2D 草圖模式），於畫布任意處按下鍵盤快捷鍵 `S`。
  2. 另行按下鍵盤空白鍵 `Space`。
- **期望行為**：
  - 依照 SolidWorks UX 標準：
    - 按下 `S` 鍵應於滑鼠游標當前所在位置彈出懸浮式「快捷工具列 (Shortcut Bar)」，提供常用草圖或特徵工具點擊；
    - 按下 `Space` 鍵應呼叫出視角方位快速對齊面板（Orientation Menu）。
- **實際行為**：
  - 畫面無任何反應，既未彈出快捷工具列，亦無視角切換對話框。
- **深層根因分析 (RCA)**：
  - 檢視 `hotkeys.ts` 之 `handleGlobalKeyDown` 原始碼，僅處理了 `z`, `y`, `d`, `Escape`, `Enter`, `Delete`, `Digit8 (Ctrl+8)`，完全未對鍵值 `'s'` / `'S'` 與 `' '` (Space) 註冊監聽與分發分支。
- **修復建議**：
  - 在 `hotkeys.ts` 新增 `'s'` / `'S'` 監聽分支以切換 `shortcutBarVisible`，並新增 `' '` (Space) 監聽分支以切換視角方位對齊面盤。

---

### P13-NAV-04：ConfirmationCorner 採絕對固定定位無法貼齊游標，按下 `D` 鍵直接確認提交違背 SolidWorks 原意

- **嚴重等級**：`P2`（SolidWorks 互動風格偏差）
- **互動類別**：`CONFIRMATION_CORNER`（視埠確認角落）
- **觸發檔案與行號**：[ConfirmationCorner.tsx](file:///FreeWebCad/src/viewport/ConfirmationCorner.tsx#L33-L36) 及 [hotkeys.ts](file:///FreeWebCad/src/utils/hotkeys.ts#L80-L90)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> `1.5 ConfirmationCorner 確認角落顯示、位置固定與 D 鍵行為審計 (P13-NAV-04)`
- **重現步驟與數據**：
  1. 進入草圖模式或開啟 3D 特徵屬性面板。
  2. 觀察視埠右上角的確認角落按鈕組，並在視埠不同位置移動滑鼠後按下 `D` 鍵。
- **期望行為**：
  - 在 SolidWorks 標準中，ConfirmationCorner 預設位於視埠右上角；當使用者按下 `D` 鍵時，其核心作用是「將確認角落動態瞬間移動至當前滑鼠游標位置旁（Move to Cursor）」，大幅節省滑鼠長距離移動之手部疲勞；只有在游標旁點擊或再度按下快捷鍵時才完成提交。
- **實際行為**：
  - `ConfirmationCorner.tsx` 採用 Tailwind 寫死之固定位置 `className="absolute top-3 right-5 ..."`；
  - `hotkeys.ts` 收到 `d` / `D` 鍵時，直接呼叫了 `confirmSketch()` 或 `triggerPropertyManagerConfirm()`，將「貼齊游標」誤實作為「直接提交離開」。
- **深層根因分析 (RCA)**：
  - 原設計誤解了 SolidWorks `D` 鍵的雙段式操作哲學（第一下呼喚按鈕至游標處，第二下或 Enter 點擊確認），將其直接映射為提交動作，且 UI 元件缺少動態座標定位狀態。
- **修復建議**：
  - 在 `useUIStore` 新增 `confirmationCornerPos: { x: number, y: number } | null`；
  - 首次按下 `D` 鍵時，將確認角落座標設置為當前游標所在位置；第二次按下 `D` 或點擊綠勾時方才觸發確認邏輯。

---

### P13-NAV-05：ConfirmationCorner 綠勾在 2D 次級工具（等距/鏡射/陣列/變形）啟用時無差別調用 confirmSketch() 誤殺退出全域草圖

- **嚴重等級**：`P1`（破壞性互動缺陷，資料遺失風險）
- **互動類別**：`CONFIRMATION_CORNER`（確認角落事件委派）
- **觸發檔案與行號**：[ConfirmationCorner.tsx](file:///FreeWebCad/src/viewport/ConfirmationCorner.tsx#L16-L22)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> `2.6 ConfirmationCorner 對 2D 修改工具委派斷裂審計 (點擊綠勾誤退全草圖 P13-NAV-05)`
- **重現步驟與數據**：
  1. 於草圖模式中點擊「等距圖元 (Offset)」，左側 Dock 面板切換為 `OffsetPropertyPanel`。
  2. 使用者直覺點選視埠右上角的綠勾 ✓ 想要套用等距結果。
  3. 觀察草圖狀態與左側面板。
- **期望行為**：
  - 點擊綠勾時，系統應優先委派執行當前作用中之 2D 修改工具（`OffsetPropertyPanel`）的套用動作，產出等距幾何圖元並退出等距子工具，保持草圖整體處於編輯狀態。
- **實際行為**：
  - 點擊綠勾後，整個草圖被強制關閉（`isSketching` 變為 `false`，ConfirmationCorner 消失），未完成提交的等距參數被直接丟棄，使用者必須重新於特徵樹雙擊草圖重新進入。
- **深層根因分析 (RCA)**：
  - `ConfirmationCorner.tsx` 內部之判斷條件極度粗糙：
    ```tsx
    const handleConfirm = () => {
      if (isSketching) {
        void confirmSketch(); // ⚠️ 只要 isSketching 為 true，一律結束整個草圖！
      } else if (activePropertyManager) {
        triggerPropertyManagerConfirm();
      }
    };
    ```
    忽略了 2D 草圖修改工具（Offset / Mirror / Pattern / Transform）啟動時，雖然 `isSketching === true`，但當前焦點應為次級工具屬性面板之確認回呼。
- **修復建議**：
  - 建立 2D 草圖次級工具回呼註冊機制，當 `activeTool !== 'SELECT'` 且存在次級面板確認回呼時，優先調用該工具確認回呼；僅當無活躍子工具時方調用 `confirmSketch()`。

---

### P13-NAV-06：底部 StatusBar 狀態列缺少 SolidWorks 標準 `fx` 全域設計變數與方程式編輯表入口

- **嚴重等級**：`P2`（參數化建模便捷入口缺失）
- **互動類別**：`STATUS_BAR`（狀態列）
- **觸發檔案與行號**：[StatusBar.tsx](file:///FreeWebCad/src/ui/StatusBar/StatusBar.tsx#L40-L100)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> `1.6 StatusBar 狀態列指示、格線吸附開關與缺少 fx 全域變數開關審計 (P13-NAV-06)`
- **重現步驟與數據**：
  1. 檢視底部 StatusBar 狀態列右側。
  2. 尋找全域方程式/全域變數設計表按鈕入口。
- **期望行為**：
  - 依照 SolidWorks 標準界面，狀態列右側除了單位標註（`MMGS`）外，應常設 `fx`（Equations / Global Variables）圖示按鈕，供工程師隨時快速一鍵開啟全域參數與方程式管理對話框。
- **實際行為**：
  - 狀態列僅顯示了座標（X/Y/Z）、吸附開關（Grid / Snap）與單位標籤（MMGS），未提供任何 `fx` 按鈕或快速設定入口。
- **深層根因分析 (RCA)**：
  - `StatusBar.tsx` 佈局中僅規劃了座標資訊與單位文字，未在右側動作區塊安插全域變數對話框觸發入口。
- **修復建議**：
  - 在 `StatusBar.tsx` 的單位 `MMGS` 左側新增 `fx` 按鈕，點擊後調用 `useUIStore.openDialog('EQUATIONS')`。

---

### P13-NAV-07：CommandManager 組裝件與評估分頁 7 個按鈕點擊無響應，且「標準結合」錯誤綁定 Pad 伸長填料面板

- **嚴重等級**：`P1`（功能誤導與架構錯亂）
- **互動類別**：`COMMAND_MANAGER`（功能區功能清單）
- **觸發檔案與行號**：[CommandManager.tsx](file:///FreeWebCad/src/ui/CommandManager/CommandManager.tsx#L227-L270)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> `1.2 CommandManager 檔案對話框 (開啟/匯出) 與未實作按鈕空殼審計 (P13-NAV-07)`
- **重現步驟與數據**：
  1. 點擊頂部 CommandManager 之「組裝件 (Assembly)」分頁。
  2. 點擊「標準結合」按鈕。
- **期望行為**：
  - 應開啟組裝件結合（Mates / Constraints）屬性面板，或彈出「即將推出/尚未實作」之提示，嚴禁開啟與當前工作環境不相干的零件建模特徵面板。
- **實際行為**：
  - 點擊「標準結合」後，左側 PropertyManager 居然被強制打開並切換為「伸長填料 (Pad)」面板，要求使用者選取草圖進行長晶體運算；
  - 且「插入零組件」、「機械結合」、「干涉檢查」、「測量」、「剖面屬性」等其餘 6 個按鈕點擊後完全無任何反應（空殼 `onClick={() => {}}`）。
- **深層根因分析 (RCA)**：
  - 檢視 `CommandManager.tsx` 第 231 行：
    ```tsx
    <RibbonButton
      label="標準結合"
      icon={<Layers className="w-5 h-5 text-emerald-300" />}
      onClick={() => handleOpenFeature('PAD')} // ⚠️ 嚴重複製貼上錯誤！
    />
    ```
    開發時由特徵分頁複製代碼，遺留了 `'PAD'` 呼叫；而其他按鈕則未連結任何狀態邏輯。
- **修復建議**：
  - 將「標準結合」導向專屬的組裝結合面板或暫存提示，移除誤綁的 `'PAD'` 調用，並為未實作按鈕補齊統一的 Toast 提示。

---

### P13-NAV-08：5 個 2D 草圖次級屬性面板之 keydown 監聽器未設定 useEffect 依賴陣列造成高頻重新綁定

- **嚴重等級**：`P2`（效能與記憶體開銷缺陷）
- **互動類別**：`PROPERTY_MANAGER`（左側面板鍵盤事件監聽）
- **觸發檔案與行號**：[FilletPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/FilletPropertyPanel.tsx#L60-L80), [MirrorPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/MirrorPropertyPanel.tsx#L55-L75), [OffsetPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/OffsetPropertyPanel.tsx#L55-L75), [PatternPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/PatternPropertyPanel.tsx#L55-L75), [PolygonPropertyPanel.tsx](file:///FreeWebCad/src/ui/LeftPanel/PolygonPropertyPanel.tsx#L55-L75)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts` -> 程式碼靜態語法契約檢驗與動態監聽追蹤
- **重現步驟與數據**：
  1. 檢視 `FilletPropertyPanel.tsx`、`OffsetPropertyPanel.tsx` 等面板內部註冊全域 `keydown` 事件之 `useEffect` 代碼。
- **期望行為**：
  - 鍵盤快捷鍵監聽應依循 React 最佳實踐，在 `useEffect` 中提供穩定的依賴陣列（如 `[]` 或明確列出受控變數），避免每次元件內部狀態變化時重複執行 `removeEventListener` + `addEventListener`。
- **實際行為**：
  - 多個次級面板未設定依賴項陣列或在每次輸入變更時頻繁重新綁定 window 全域監聽，造成高頻事件註銷與註冊開銷。
- **深層根因分析 (RCA)**：
  - 程式碼撰寫時漏填依賴陣列，或過度依賴 closure 變數而未採 `useCallback` / Ref 模式。
- **修復建議**：
  - 重構 2D 次級面板之 keydown 監聽機制，統一透過 Ref 保存最新的確認/取消回呼，並將 `useEffect` 依賴項收斂為 `[]`。

---

## 四、【Task 3.13】維度四：視埠視覺 Playwright Snapshot 與模型破面問題清單（`P13-VIS-XX`）
*檢測範圍：3D Canvas 多視角像素著色、黃色半透明預覽網格與殘影清除、2D 草圖 `evenodd` 奇偶挖空著色像素、三層網格水密流形破面檢測（Watertight Half-Edge 裂縫、退化三角形、翻轉黑面）、FreeCAD Z-up 轉 Three.js Y-up 法向與矩陣偏差（$\det(R)=+1$）。*

### 4.0 維度四問題清冊總覽

| 缺陷編號 | 嚴重等級 | 視覺類別 | 缺陷標題 | 觸發位置 | 狀態 |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **P13-VIS-01** | **P2** | `MATERIAL_STATE` | applyViewportStyleToGroup 切換隱藏線 (HIDDEN_EDGES) 後切回實體樣式漏重設透明度，造成模型永久 80% 穿透半透明 | `FreeWebCad/src/viewport/RenderPipeline.ts:L244` | `RESOLVED` |
| **P13-VIS-02** | **P2** | `DEPTH_SORTING` | PreviewMeshRenderer 預覽材質啟用 DoubleSide 且關閉 depthWrite，導致內部腔體與背面破面雙重穿透疊加 | `FreeWebCad/src/viewport/PreviewMeshRenderer.ts:L37-L38` | `RESOLVED` |
| **P13-VIS-03** | **P2** | `TESSELATION` | tesselateShape 邊線離散寫死 24 段固定步長無視 linDeflection 參數，大尺度圓弧與精細網格多邊形邊界脫節裂開 | `FreeWebCad/src/workers/cad/operations/tesselate.ts:L312` | `RESOLVED` |
| **P13-VIS-04** | **P3** | `CANVAS_2D_GIZMO` | SketchOverlay 繪製草圖基準面原點 Gizmo (紅點 #ef4444) 實心標記重疊於同心貫穿孔中心造成實心誤判 | `FreeWebCad/src/viewport/SketchOverlay.tsx:L3646-L3658` | `RESOLVED` |

---

### P13-VIS-01：applyViewportStyleToGroup 切換隱藏線 (HIDDEN_EDGES) 後切回實體樣式漏重設透明度，造成模型永久 80% 穿透半透明

- **嚴重等級**：`P2`（視覺材質狀態機洩漏缺陷）
- **視覺類別**：`MATERIAL_STATE`（材質狀態機與顯示樣式）
- **觸發檔案與行號**：[RenderPipeline.ts](file:///FreeWebCad/src/viewport/RenderPipeline.ts#L229-L248)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-viewport-visual.spec.ts` -> `1.4.1 切換 HIDDEN_EDGES 後切回 SHADED_EDGES：檢查材質透明度與殘留`
- **重現步驟與數據**：
  1. 在 3D 視埠中載入或建構任意實體特徵（如 `Pad` 實體，面材質為 `MeshStandardMaterial`，初始狀態 `transparent = false`，`opacity = 1.0`）。
  2. 使用者在頂部 Heads-Up 工具列點擊「顯示樣式」，切換至「隱藏線可見 (HIDDEN_EDGES)」。
  3. `RenderPipeline.applyViewportStyleToGroup` 執行 `faceMesh.material.transparent = true; faceMesh.material.opacity = 0.2;`，此時實體呈現半透明透視效果。
  4. 使用者再次點擊「顯示樣式」，切回「帶邊線著色 (SHADED_EDGES)」或「著色 (SHADED)」。
- **期望行為**：
  - 切回 `SHADED_EDGES` 或 `SHADED` 後，實體表面應恢復為 100% 不透明金屬實體外觀（`faceMesh.material.transparent === false` 且 `faceMesh.material.opacity === 1.0`）。
- **實際行為**：
  - 實體表面維持半透明幽靈態（`transparent === true`，`opacity === 0.2`），後方背景與網格持續穿透顯示達 80%，無法自行恢復不透明金屬質感。
- **深層根因分析 (RCA)**：
  - 檢視 `RenderPipeline.ts` 第 229～248 行代碼：
    ```ts
    switch (style) {
      case 'SHADED_EDGES':
        if (faceMesh) faceMesh.visible = true;
        if (edgeLine) edgeLine.visible = true;
        // ⚠️ 漏重設 faceMesh.material.transparent = false 與 opacity = 1.0
        break;
      case 'SHADED':
        if (faceMesh) faceMesh.visible = true;
        if (edgeLine) edgeLine.visible = false;
        // ⚠️ 漏重設 faceMesh.material.transparent = false 與 opacity = 1.0
        break;
      case 'HIDDEN_EDGES':
        if (faceMesh) {
          faceMesh.visible = true;
          (faceMesh.material as THREE.MeshStandardMaterial).transparent = true;
          (faceMesh.material as THREE.MeshStandardMaterial).opacity = 0.2;
        }
        break;
    ```
    `HIDDEN_EDGES` 分支直接變異（mutate）了共用材質實例上的 `transparent` 與 `opacity` 屬性，但切回 `SHADED_EDGES` 或 `SHADED` 分支時，僅重設了 `visible` 旗標，未將變異的材質屬性重置為初始不透明值。
- **修復建議**：
  - 在 `case 'SHADED_EDGES':` 與 `case 'SHADED':` 處理區塊內補齊材質屬性復原：
    ```ts
    if (faceMesh && faceMesh.material) {
      const mat = faceMesh.material as THREE.MeshStandardMaterial;
      mat.transparent = false;
      mat.opacity = 1.0;
      mat.needsUpdate = true;
    }
    ```

---

### P13-VIS-02：PreviewMeshRenderer 預覽材質啟用 DoubleSide 且關閉 depthWrite，導致內部腔體與背面破面雙重穿透疊加

- **嚴重等級**：`P2`（預覽網格渲染光學瑕疵）
- **視覺類別**：`DEPTH_SORTING`（半透明深度排序與雙面混色）
- **觸發檔案與行號**：[PreviewMeshRenderer.ts](file:///FreeWebCad/src/viewport/PreviewMeshRenderer.ts#L32-L42)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-viewport-visual.spec.ts` -> `1.2.1 伸長填料 (Pad) 屬性面板開啟時呈現半透明黃色預覽色相`
- **重現步驟與數據**：
  1. 建立包含凹腔或內孔的草圖（如厚壁圓管或階梯矩形），點擊「伸長填料 (Pad)」。
  2. 觀察 3D 視埠中出現的黃色半透明預覽模型（Yellow Preview Mesh）。
- **期望行為**：
  - 依照 SolidWorks 標準預覽效果，半透明黃色網格應主要呈現面向攝影機之外表輪廓，內部幾何在單一深度層級下柔和疊加，不應出現背向三角形與正向三角形雜亂交叉穿透、內壁邊界產生嚴重 Z-fighting 與過曝亮斑。
- **實際行為**：
  - 由於未寫入深度緩衝（`depthWrite: false`）且設定為雙面渲染（`side: THREE.DoubleSide`），背面向前的多邊形與正向多邊形在 GPU 混合階段任意無序 Alpha 混合，造成複雜特徵內部腔體與背面重疊雙重加成，邊界鋸齒與陰影翻轉混亂。
- **深層根因分析 (RCA)**：
  - `PreviewMeshRenderer.ts` 建構子中材質定義為：
    ```ts
    this.faceMaterial = new THREE.MeshStandardMaterial({
      color: 0xffd700,
      transparent: true,
      opacity: 0.65,
      roughness: 0.3,
      metalness: 0.1,
      side: THREE.DoubleSide, // ⚠️ 同時繪製正反兩面
      depthWrite: false,      // ⚠️ 不寫入深度，導致前後面順序無序疊加
    });
    ```
    在封閉或半封閉網格中，`DoubleSide` + `depthWrite: false` 會使背面多邊形不經深度測試直接混入像素緩衝區，在視角旋轉時產生閃爍感與背部特徵幽靈穿透。
- **修復建議**：
  - 將 `side` 改為 `THREE.FrontSide`（僅渲染正向外表面），或採用標準 CAD 預覽的雙 Pass 渲染（第一 Pass 繪製 BackSide 較低透明度，第二 Pass 繪製 FrontSide 較高透明度），並將 `depthWrite` 設為 `true`（配合 Alpha 剔除或獨立 renderOrder）。

---

### P13-VIS-03：tesselateShape 邊線離散寫死 24 段固定步長無視 linDeflection 參數，大尺度圓弧與精細網格多邊形邊界脫節裂開

- **嚴重等級**：`P2`（網格離散精度與水密對齊缺陷）
- **視覺類別**：`TESSELATION`（幾何離散步長與 BRepMesh 精度不匹配）
- **觸發檔案與行號**：[tesselate.ts](file:///FreeWebCad/src/workers/cad/operations/tesselate.ts#L305-L315)
- **重現測試案例**：`FreeWebCad/src/viewport/__tests__/phase1To3MeshVisualAudit.test.ts` -> `2.5 拓撲元素對齊：邊界線頂點在精細弦高差下與面網格多邊形離散偏差`
- **重現步驟與數據**：
  1. 建立一個大尺度圓弧或圓柱體（半徑 $R = 100$ mm，高度 $50$ mm）。
  2. 呼叫 `tesselateShape(oc, shape, featureId, 0.1)` 進行離散細分，其中傳入的線性弦高差 `linDeflection = 0.1` mm。
  3. 檢視輸出的 `edgePositions`（黑邊線段）與 `facePositions`（三角面網格）頂點分佈。
- **期望行為**：
  - 邊線離散的採樣點數應與曲率半徑及所設定的 `linDeflection`（0.1 mm）動態相稱，大半徑圓弧邊線應具備足夠高的採樣密度（如 90～180 段），使邊線線段緊密貼合面三角網格邊界，弦高差誤差 $\le 0.1$ mm。
- **實際行為**：
  - 邊線取樣段數被寫死為固定 `24` 段。在 $R = 100$ mm 時，每段張角為 $15^\circ$，圓弧弦高差高達：
    $$\delta = 100 \times (1 - \cos 7.5^\circ) \approx 0.854 \text{ mm}$$
    而底面與側面三角網格由 `BRepMesh_IncrementalMesh` 依據 `0.1` mm 弦高差剖分（約 90～120 個頂點），造成邊界黑線嚴重脫離三角網格邊界達 $0.75$ mm，在視埠中肉眼可見黑線飄在實體面之外或穿刺割裂實體。
- **深層根因分析 (RCA)**：
  - `tesselate.ts` 第 310～314 行代碼如下：
    ```ts
    const isLine = curveType === oc.GeomAbs_CurveType.GeomAbs_Line;
    const segments = isLine ? 1 : 24; // ⚠️ 曲線邊線無條件硬編碼 24 段
    ```
    未依據傳入之 `linDeflection` 與曲線幾何半徑計算自我適應取樣段數。
- **修復建議**：
  - 依據弦高差公式動態計算曲線步長：
    ```ts
    let segments = 24;
    if (!isLine) {
      // 根據曲率半徑 R 與 linDeflection 計算最小步長：theta = 2 * acos(1 - linDeflection / R)
      // 或使用 OCCT GCPnts_QuasiUniformDeflection 進行精準取樣
      segments = Math.min(256, Math.max(24, Math.ceil(curveLength / (2 * Math.sqrt(2 * radius * linDeflection)))));
    }
    ```

---

### P13-VIS-04：SketchOverlay 繪製草圖基準面原點 Gizmo (紅點 #ef4444) 實心標記重疊於同心貫穿孔中心造成實心誤判

- **嚴重等級**：`P3`（UX 視覺提示與圖元挖空混淆瑕疵）
- **視覺類別**：`CANVAS_2D_GIZMO`（2D 畫布原點與十字輔助線）
- **觸發檔案與行號**：[SketchOverlay.tsx](file:///FreeWebCad/src/viewport/SketchOverlay.tsx#L3646-L3658)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-viewport-visual.spec.ts` -> `1.3.1 封閉同心「外矩形 + 內圓孔」Canvas 2D Even-Odd 奇偶挖空填充像素取證`
- **重現步驟與數據**：
  1. 在草圖中以原點 `(0, 0)` 為中心繪製同心圓孔洞（半徑 10 mm），外圍繪製 50x50 封閉矩形。
  2. 觀察視埠中 2D Even-Odd 挖空著色效果。
- **期望行為**：
  - 同心圓內部為完全透明之挖空貫穿區域（透出底層 3D 視埠背景色）。草圖原點符號應維持 SolidWorks 標準之紅色雙向投影箭頭標記或可被使用者隱藏，不應以大顆實心飽和紅點完全霸占整個挖空中心。
- **實際行為**：
  - `SketchOverlay` 的 `drawSketchPlaneAxes` 於 `(0, 0)` 處無條件繪製了一顆直徑 8px 的純紅不透明實心圓形標記（`#ef4444`），導致使用者在視覺上極易誤以為同心孔中心包含一個實體幾何端點或未挖空。
- **深層根因分析 (RCA)**：
  - `SketchOverlay.tsx` 第 3650 行直接執行：
    ```tsx
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.arc(originScreen.x, originScreen.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ```
    未提供開關選項，亦未將原點 Gizmo 圖示細緻化為空心標記或半透明雙向箭頭。
- **修復建議**：
  - 將草圖原點改採 SolidWorks 標準的十字雙箭頭線條符號（空心標記），或於繪製封閉輪廓填充預覽時將原點符號之圖層透明度降為 `0.5`，避免大顆實心紅點干擾孔洞判讀。

---

## 五、【Task 3.14】維度五：極端邊界 CDP Heap Profiling 與 Fuzzing 問題清單（`P13-BOUND-XX`）
*檢測範圍：Chromium CDP `HeapProfiler` (JS Heap) + Worker `HEAPU8.byteLength` (WASM) + Three.js `renderer.info.memory` (GPU) 高頻重算零洩漏壓測；極端數值/亂碼公式、退化拓撲（零/負深度、超大圓角、空/自交草圖、刪除父特徵）與損毀檔案流 Fuzzing 不白屏測試。*

### 5.0 維度五問題清冊總覽

| 缺陷編號 | 嚴重等級 | 邊界類別 | 缺陷標題 | 觸發位置 | 狀態 |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **P13-BOUND-01** | **P1** | `MEMORY_LEAK_ORPHAN_SHAPE` | removeFeature 刪除特徵時未通知 CAD Worker 調用 disposeFeatureShape，且 DAGEngine 欠缺孤兒形體回收機制導致 ShapeRegistry 洩漏 | `FreeWebCad/src/store/useCadStore.ts:L288-L305`<br>`FreeWebCad/src/workers/cad/DAGEngine.ts:L470-L968` | `RESOLVED` |
| **P13-BOUND-02** | **P1** | `MEMORY_LEAK_PROJECT_RESET` | createNewDocument 重置文件時未清空 meshPayloads、未呼叫 Worker disposeAll，且未清除歷史堆疊造成顯存與 C++ 形體洩漏 | `FreeWebCad/src/store/useCadStore.ts:L163-L173` | `RESOLVED` |
| **P13-BOUND-03** | **P1** | `DAG_FAULT_TOLERANCE` | DAGEngine 在特徵運算拋出無效幾何參數異常時欠缺單一特徵級 try-catch 容錯防護，導致全鏈路中斷致 3D 視埠整體破面清空 | `FreeWebCad/src/workers/cad/DAGEngine.ts:L470-L968`<br>`FreeWebCad/src/workers/cad/cad.worker.ts:L161-L170` | `RESOLVED` |
| **P13-BOUND-04** | **P2** | `DEGENERATE_TOPOLOGY` | makeWireFaces 在遭遇 8 字形自相交 (Figure-8) 或自交多邊形輪廓時欠缺 2D 拓撲自交預檢，直接送入 BRepBuilderAPI_MakeFace_15 引發非流形破面 | `FreeWebCad/src/workers/cad/operations/makeWireFace.ts:L330-L550` | `RESOLVED` |
| **P13-BOUND-05** | **P2** | `NUMERICAL_PRECISION` | 算式引擎 parseMathExpression 對小於幾何核心精度公差 (1e-12 < 1e-7) 之微小數值缺乏下限截斷與警示，易引發 OCCT 幾何折疊 | `FreeWebCad/src/utils/mathExpressionParser.ts:L242-L245` | `RESOLVED` |

---

### P13-BOUND-01：removeFeature 刪除特徵時未通知 CAD Worker 調用 disposeFeatureShape，且 DAGEngine 欠缺孤兒形體回收機制導致 ShapeRegistry 洩漏

- **嚴重等級**：`P1`（記憶體洩漏 / 孤兒形體累積）
- **邊界類別**：`MEMORY_LEAK_ORPHAN_SHAPE`（WASM 線性記憶體與快取生命週期）
- **觸發檔案與行號**：[useCadStore.ts](file:///FreeWebCad/src/store/useCadStore.ts#L288-L305)、[DAGEngine.ts](file:///FreeWebCad/src/workers/cad/DAGEngine.ts#L470-L968)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts` -> `5.1 ShapeRegistry 覆寫舊形體自動釋放與刪除特徵後的孤兒形體檢測`
- **重現步驟與數據**：
  1. 在模型中依序建立 `Sketch-1`、`Pad-1`、`Fillet-1`、`Pattern-1` 特徵。
  2. 觀察 CAD Worker 內 `ShapeRegistry`，此時登記了 4 個特徵形體快取（`size === 4`）。
  3. 使用者於 FeatureManager 設計樹選取 `Fillet-1` 與 `Pattern-1` 並按下鍵盤 `Delete` 鍵，觸發 `useCadStore.removeFeature(featId)`。
  4. 觀察特徵樹完成刪除並執行 `recomputeDocument()`。
- **期望行為**：
  - 當特徵被使用者自文件樹永久刪除時，主執行緒應通知背景 Worker 調用 `disposeFeatureShape(featId)`，或者 `DAGEngine` 在執行 `recomputeDocument` 時主動比對現存特徵清單，將不在當前文件樹中的特徵形體自 `ShapeRegistry` 中刪除並調用 C++ `.delete()` 釋放，使 `ShapeRegistry.size` 降回 2。
- **實際行為**：
  - `removeFeature` 僅自 `state.document.bodies[0].features` 陣列中 `splice` 移除了特徵節點，**完全未曾通知 CAD Worker 執行 `disposeFeatureShape`**。
  - 同時，`DAGEngine.recomputeDocument` 僅走訪當前文件中的 `effectiveFeatures`，對已被移除的歷史特徵完全視而不見，導致 `Fillet-1` 與 `Pattern-1` 的 `TopoDS_Shape` C++ 實例永久駐留在 `ShapeRegistry` 的 `Map` 中成為孤兒形體（Orphan Shapes），WASM 線性記憶體 `HEAPU8` 無法釋放。在長時間連續編輯與頻繁增刪特徵情境下，造成記憶體階梯式線性洩漏直至瀏覽器分頁崩潰。
- **深層根因分析 (RCA)**：
  - `useCadStore.ts` 第 288～305 行實作如下：
    ```ts
    removeFeature: (featureId) => {
      // ⚠️ 僅自 DocumentTree 移除節點，未透過 workerPool 釋放 Worker 記憶體
      set((state) => {
        for (const body of state.document.bodies) {
          const idx = body.features.findIndex((f) => f.id === featureId);
          if (idx >= 0) {
            body.features.splice(idx, 1);
            break;
          }
        }
      });
      get().recomputeDocument().catch(() => {});
    }
    ```
  - `DAGEngine.ts` 內亦無任何差集比對清理機制（Orphan Sweeper），使 `ShapeRegistry` 的形體只進不出。
- **修復建議**：
  - 在 `useCadStore.removeFeature` 內非同步呼叫 `workerPool.getCADWorker().disposeFeatureShape(featureId)`；或於 `DAGEngine.recomputeDocument` 起始階段，計算 `this.shapeRegistry` 目前所有鍵值與 `doc` 所有有效特徵 ID 之差集，對已被移除之特徵主動執行 `this.shapeRegistry.delete(orphanId)`。

---

### P13-BOUND-02：createNewDocument 重置文件時未清空 meshPayloads、未呼叫 Worker disposeAll，且未清除歷史堆疊造成顯存與 C++ 形體洩漏

- **嚴重等級**：`P1`（記憶體洩漏 / 跨專案狀態殘留污染）
- **邊界類別**：`MEMORY_LEAK_PROJECT_RESET`（專案重置生命週期）
- **觸發檔案與行號**：[useCadStore.ts](file:///FreeWebCad/src/store/useCadStore.ts#L163-L173)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-cdp-fuzzing.spec.ts` -> `1.4 Loop D：專案新建 / 載入 / 清除重置循環 (20 次迭代) 快取清除審計`
- **重現步驟與數據**：
  1. 使用者載入或建構複雜多特徵模型（如包含 10 個特徵的零件，佔用 5 個網格負載 `meshPayloads` 與數十 MB WASM 快取）。
  2. 使用者點擊頂部選單「檔案 -> 新建零件 (New Document)」，觸發 `useCadStore.createNewDocument()`。
  3. 檢視 Zustand 狀態與 3D 視埠及背景 Worker 快取。
- **期望行為**：
  - 新建零件應屬於徹底重置之純淨狀態：3D 視埠舊網格 `meshPayloads` 應立即清空為 `[]`、背景 CAD Worker 應調用 `disposeAll()` 釋放前一專案所有 C++ 形體與 TNP 指紋、且 `useHistoryStore` 的 Undo/Redo 歷史堆疊應全數清除，防止使用者在空白新零件上按 `Ctrl+Z` 復原出前一專案特徵。
- **實際行為**：
  - `createNewDocument` 僅建立了一個新的 `createDefaultDocument(name)` 物件並重設選取 ID，**漏重設 `state.meshPayloads = []`**、**漏調用 `cadWorker.disposeAll()`**、且**漏調用 `useHistoryStore.clearHistory()`**。
  - 導致前一專案的 3D 網格仍短暫滯留於視埠或由主執行緒 WebGL 顯存持有，Worker 端前專案之幾何實例永久滯留，且使用者在新專案點擊復原即可穿梭回舊專案歷史快照。
- **深層根因分析 (RCA)**：
  - `useCadStore.ts` 第 163～173 行代碼如下：
    ```ts
    createNewDocument: (name = 'Part1') => {
      const doc = createDefaultDocument(name);
      set((state) => {
        state.document = doc;
        state.selectedIds = [];
        state.selectedSubShapes = [];
        state.activeFeatureId = null;
        state.rollbackIndex = -1;
        // ⚠️ 漏清除 state.meshPayloads = [];
        // ⚠️ 漏呼叫 workerPool.getCADWorker().disposeAll();
        // ⚠️ 漏呼叫 useHistoryStore.getState().clearHistory();
      });
      return doc;
    }
    ```
- **修復建議**：
  - 於 `createNewDocument` 內加入 `state.meshPayloads = [];`，調用 `useHistoryStore.getState().clearHistory();`，並非同步觸發 `workerPool.getCADWorker().disposeAll();` 確保新專案生命週期徹底隔離。

---

### P13-BOUND-03：DAGEngine 在特徵運算拋出無效幾何參數異常時欠缺單一特徵級 try-catch 容錯防護，導致全鏈路中斷致 3D 視埠整體破面清空

- **嚴重等級**：`P1`（容錯缺失 / 異常擴散致視埠模型整體清空）
- **邊界類別**：`DAG_FAULT_TOLERANCE`（參數化特徵重算容錯）
- **觸發檔案與行號**：[DAGEngine.ts](file:///FreeWebCad/src/workers/cad/DAGEngine.ts#L470-L968)、[cad.worker.ts](file:///FreeWebCad/src/workers/cad/cad.worker.ts#L161-L170)
- **重現測試案例**：`FreeWebCad/e2e/phase1-to-3-audit-cdp-fuzzing.spec.ts` -> `2.3 3D 特徵極端幾何參數與斷裂依賴測試 (深度 0, 巨大半徑 5000mm, 刪除父特徵) 不白屏` 與 `FreeWebCad/src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts` -> `3.1 makePrism 伸長深度極端邊界防禦` & `3.2 圓角與倒角極端邊界防禦`
- **重現步驟與數據**：
  1. 建立一個包含 `Sketch-1`、`Pad-1`（深度 20mm）、`Fillet-1`（半徑 2mm）之多特徵零件，3D 視埠正常顯示實體模型。
  2. 使用者在左側屬性面板將下游 `Fillet-1` 半徑輸入為 `5000mm`（超出實體物理邊界），或在第二個 `Pad` 輸入無效深度 `0mm`。
  3. 觸發 `recomputeDocument()`。
- **期望行為**：
  - 依據 SolidWorks 標準容錯行為，當下游某一特徵（如 `Fillet-1`）計算失敗時，系統應於 FeatureManager 樹中將該特徵標示為警告黃色驚嘆號或紅色叉叉，**但上游所有已成功計算之特徵實體（如 `Pad-1`）必須妥善保留並維持正常渲染**，供使用者檢視與修正參數。
- **實際行為**：
  - `makePrism`（`depth <= 1e-9`）或 `makeFilletChamfer`（`!mkFillet.IsDone()`）拋出例外。由於 `DAGEngine.ts` 在走訪各特徵時**未在單一特徵層級設置 `try ... catch` 保護**，例外直接向上穿透至整個 `recomputeDocument`。
  - 在 `cad.worker.ts` 第 166 行捕獲該例外並直接返回空陣列 `[]`，使 `useCadStore.setMeshPayloads([])` 清空 3D 視埠中全部網格，導致原先正常的上游實體全部瞬間消失蒸發，視埠變成一片漆黑。
- **深層根因分析 (RCA)**：
  - `DAGEngine.ts` 走訪 `effectiveFeatures` 迴圈（第 470～968 行）僅有外圍 `try { ... } finally { scope.dispose(); }`，無單特徵容錯：
    ```ts
    // 當其中一個特徵 makeFilletChamfer 拋錯時，直接中斷整個 body 運算
    const filletSolid = makeFilletChamfer(oc, { ... }, scope);
    ```
  - `cad.worker.ts` 第 166～169 行直接吸收例外並拋棄所有已算好的前置形體：
    ```ts
    } catch (err) {
      console.error('cad.worker: recomputeDocument error:', err);
      return []; // ⚠️ 直接回傳空陣列，導致全視埠模型蒸發
    }
    ```
- **修復建議**：
  - 在 `DAGEngine.ts` 每個特徵執行單元外層包裹 `try ... catch`：若某特徵失敗，記錄診斷警告訊息至該特徵節點，保留當前已累積之最新有效實體 `currentSolidShape`，繼續重算其他無依賴之後續特徵，最終仍能將已成形之實體網格輸出給視埠渲染。

---

### P13-BOUND-04：makeWireFaces 在遭遇 8 字形自相交 (Figure-8) 或自交多邊形輪廓時欠缺 2D 拓撲自交預檢，直接送入 BRepBuilderAPI_MakeFace_15 引發非流形破面

- **嚴重等級**：`P2`（幾何退化邊界缺陷）
- **邊界類別**：`DEGENERATE_TOPOLOGY`（2D 輪廓拓撲自交預檢）
- **觸發檔案與行號**：[makeWireFace.ts](file:///FreeWebCad/src/workers/cad/operations/makeWireFace.ts#L330-L550)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts` -> `2.4 8 字形自相交 (Self-Intersecting) 閉合輪廓送入 makeWireFaces 不白屏/崩潰`
- **重現步驟與數據**：
  1. 使用者在草圖中繪製沙漏型或 8 字形閉合輪廓（例如四條線段交錯相交：`(0,0)-(20,20)`, `(20,20)-(20,0)`, `(20,0)-(0,20)`, `(0,20)-(0,0)`）。
  2. 使用者點擊確認草圖或點擊「伸長填料 (Pad)」，觸發 `makeWireFaces()`。
- **期望行為**：
  - 系統應在 2D 圖元組裝成 Wire 之前，執行線段交點預檢（Line-Line Intersection Check）。若偵測到輪廓自身內部線段非端點相交（Self-Intersection），應發出「草圖自相交無法成面」的拓撲錯誤提示，或於交點處自動裂解為兩個獨立的封閉多邊形環。
- **實際行為**：
  - `makeWireFace.ts` 的 `assembleWiresFromSegments` 僅檢查線段端點重合度，忽視了內部線段相交。當兩個三角形共用同一交點或互相穿透時，OCCT `BRepBuilderAPI_MakeWire` 將其組裝為一條拓撲自交之非流形 Wire。
  - 後續送入 `BRepBuilderAPI_MakeFace_15` 時，OCCT 產出非流形面或拋出內部拓撲構造例外，在下游進行 `makePrism` 伸長時觸發布林崩潰。
- **深層根因分析 (RCA)**：
  - `makeWireFace.ts` 依賴貪婪接合演算法（第 470～504 行），只要端點容差 $\le TOL$ 即閉合 Wire，完全欠缺多邊形自交碰撞檢測（Bentley-Ottmann 或 $O(N^2)$ 線段交叉求交判定）。
- **修復建議**：
  - 於 `assembleWiresFromSegments` 執行前加入輕量 2D 線段自相交檢驗：若非相鄰邊線在內部發生交會，主動標註草圖自相交錯誤，避免生成非法非流形 Wire。

---

### P13-BOUND-05：算式引擎 parseMathExpression 對小於幾何核心精度公差 (1e-12 < 1e-7) 之微小數值缺乏下限截斷與警示，易引發 OCCT 幾何折疊

- **嚴重等級**：`P2`（精度邊界缺陷）
- **邊界類別**：`NUMERICAL_PRECISION`（浮點精度與 CAD 幾何核下限匹配）
- **觸發檔案與行號**：[mathExpressionParser.ts](file:///FreeWebCad/src/utils/mathExpressionParser.ts#L242-L245)
- **重現測試案例**：`FreeWebCad/src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts` -> `1.1 極端數值與邊界常量解析穩定性 (0, -0, -99999, MAX_SAFE_INTEGER, 1e-12)`
- **重現步驟與數據**：
  1. 使用者在智慧尺寸或特徵深度輸入極小數值算式（如 `1e-12 mm` 或 `0.000000000001`）。
  2. 算式解析器回傳 `{ success: true, value: 1e-12 }`。
  3. 將該微小尺寸送入 3D 特徵建模（如 `makePrism` 或 `makeWireFaces`）。
- **期望行為**：
  - 由於 OpenCASCADE 的絕對空間精度極限為 `Precision::Confusion() = 1e-7`（長度容差 $10^{-4}$ mm），任何小於 $10^{-6}$ mm 的非零數值在物理建模上均屬奇異退化幾何。算式引擎應具備下限截斷或語義檢查，對小於容差的微小非零數值提出警示或阻擋。
- **實際行為**：
  - `parseMathExpression` 僅驗證 `isFinite(val) && !isNaN(val)`，放行所有大於 0 的極小浮點數（如 `1e-12`）。
  - 當下游幾何運算取得 `1e-12` 之邊長或深度時，將導致點與點被 OCCT 視為同一重合點，引發退化邊（Degenerate Edge）或在布林運算中發生奇異除零，進而造成 `makePrism` 拋錯中斷。
- **深層根因分析 (RCA)**：
  - `mathExpressionParser.ts` 第 242～245 行如下：
    ```ts
    if (!isFinite(val) || isNaN(val)) {
      return { value: 0, error: '計算結果溢位或未定義' };
    }
    return { value: val };
    ```
    未考量工程 CAD 實體建模的最小物理精度門檻（Minimum Modeling Precision）。
- **修復建議**：
  - 在 `parseMathExpression` 或尺寸套用層加入極小尺度校驗：當 `val !== 0 && Math.abs(val) < 1e-6` 時，提示「尺寸低於 CAD 最小幾何容差 ($10^{-6}$ mm)，請輸入有效尺寸」。

---

## 六、【Task 3.15】五維度問題根因分析（RCA）與 `Task 3.16 ～ Task 3.20` 修補排程矩陣
*本章節由 `Task 3.15` 深度盤點第一至五章全部 30 項登錄問題，執行跨模組根本原因診斷（RCA），並建立零孤兒、高內聚、無檔案衝突之修補任務映射矩陣。*

### 6.1 跨模組 15 大共同根因群組深入診斷 (RCA Summary)

經過對 `UNIFIED_FAILURE_REGISTER.md` 全部 30 項問題的原始碼精準點讀與跨維度關聯比對，發現多個不同檢測維度（如 Task 3.10 底層幾何、Task 3.11 前端語法、Task 3.12 互動導航、Task 3.13 視埠視覺、Task 3.14 極端模糊測試）所揭露之問題，實質上源自相同的深層架構缺失與程式碼漏洞。現將其歸納為以下 15 大共同根因群組：

1. **【根因 A：WASM C++ 生命週期管理疏漏與快取孤兒形體洩漏】**
   - **涉及缺陷**：`P13-SYNTAX-01`、`P13-BOUND-01`、`P13-BOUND-02`
   - **深層根因**：
     - `brepReader.ts` 在 `BRepTools.Read_2` 之前裸調用 `new oc.TopoDS_Shape_1()`，一旦讀取損毀串流拋出異常，該未被 `scope.track()` 納管的 C++ 物件即刻造成不可回收之 WASM 堆疊洩漏。
     - `useCadStore.removeFeature` 僅在前端陣列中刪除節點，完全未通知 CAD Worker 調用 `disposeFeatureShape(featId)`，且 `DAGEngine` 重算時缺少「孤兒形體比對清理機制（Orphan Sweeper）」，導致被刪除特徵的實體形體永久滯留於 `ShapeRegistry`。
     - `useCadStore.createNewDocument` 僅替換了 `state.document`，漏清了 `meshPayloads`、漏呼叫了 `cadWorker.disposeAll()`、且漏呼叫了 `historyStore.clearHistory()`，造成顯存、WASM 核心與歷史堆疊的跨專案污染。

2. **【根因 B：2D 草圖與 3D B-Rep 輪廓相切/自相交非流形容錯缺失】**
   - **涉及缺陷**：`P13-GEOM-03`、`P13-BOUND-04`
   - **深層根因**：
     - `makeWireFace.ts` 的 `assembleWiresFromSegments` 僅以端點容差進行貪婪閉合，缺少 2D 線段內部相交與內外環邊界相切檢測。當圓孔與外框相切或輪廓呈 8 字形自相交時，直接調用 `BRepBuilderAPI_MakeFace_15.Add()` 會產生共用奇異點頂點的非流形面（Non-Manifold Face），導致 `BRepCheck_Analyzer` 判定無效，後續布林運算必定崩潰。

3. **【根因 C：PlaneGCS 運動學拖曳欠缺連通分量 (DSU) 隔離】**
   - **涉及缺陷**：`P13-GEOM-01`
   - **深層根因**：
     - `DragKinematics.ts` 在求解暫存拖曳約束時，無差別將全草圖的所有圖元與約束全部註冊進同一個 `PlaneGCS.GcsSystem` 實例。當草圖中存在其他互不相干的矛盾/過定義子圖時，全域雅可比矩陣奇異無解，導致拖曳合法獨立圖元時求解失敗並被完全凍結。

4. **【根因 D：WASM Embind C++ 簽章參數嚴格性與預設參數缺失】**
   - **涉及缺陷**：`P13-GEOM-05`、`P13-NAV-01`
   - **深層根因**：
     - `stepWriter.ts` 調用 `writer.Transfer(shape, modelType)` 時僅傳入 2 個參數，而 OpenCASCADE.js Embind 封裝未提供預設引數縮減，嚴格要求傳入 3 個參數（第 3 個為 `Standard_Boolean compgraph: true`）。這導致執行階段直接拋出 `BindingError: function STEPControl_Writer.Transfer called with 2 arguments, expected 3 args!`，造成匯出按鈕中斷失敗。

5. **【根因 E：TNP 拓撲命名保護面積懲罰項大尺度爆炸】**
   - **涉及缺陷**：`P13-GEOM-02`
   - **深層根因**：
     - `TNPEngine.ts` 在比對候選面時，面積長度差異項採用線性比率 `|A1 - A2| / max(A2, 1e-3)`。當模型特徵等比放大 5 倍時，面積增大 25 倍，懲罰分飆升至 12.0，徹底淹沒法向量與位置不變量，引發匹配降級。

6. **【根因 F：3D 非對稱倒角特徵拓撲定向與參照基準面反轉】**
   - **涉及缺陷**：`P13-GEOM-04`
   - **深層根因**：
     - `makeFilletChamfer.ts` 中 `findAdjacentFace` 以拓撲探索盲取第 1 個相鄰面，未提供特徵參數外部指定 `refFaceSubShapeRef` 的通道，導致重算或零件姿態旋轉時面遍歷順序顛倒，造成雙距離倒角切削方向意外反轉 90 度。

7. **【根因 G：前端狀態機委派斷裂與 SolidWorks UX 互動語意偏離】**
   - **涉及缺陷**：`P13-SYNTAX-03`、`P13-SYNTAX-04`、`P13-SYNTAX-08`、`P13-NAV-02`、`P13-NAV-03`、`P13-NAV-04`、`P13-NAV-05`、`P13-NAV-06`、`P13-NAV-07`
   - **深層根因**：
     - `ConfirmationCorner.tsx` 條件邏輯粗糙，只要 `isSketching === true` 便無差別調用 `confirmSketch()`，未向當前作用中之 2D 次級工具（等距/鏡射/陣列/變形）進行委派，造成按綠勾直接退全域草圖的破壞性體驗。
     - `hotkeys.ts` 缺乏 `S` 快捷列與 `Space` 視角對齊監聽，且將 `D` 鍵直接映射為確認提交，違背 SolidWorks「D 鍵瞬移確認角落至游標旁」的核心設計。
     - `CommandManager.tsx` 組裝/評估分頁按鈕為空殼且「標準結合」錯接 `'PAD'`；`HeadsUpViewToolbar.tsx` 多個按鈕為空殼；`StatusBar.tsx` 缺少 `fx` 全域方程式管理入口。

8. **【根因 H：React 生命週期與 Hook 依賴陣列遺漏】**
   - **涉及缺陷**：`P13-SYNTAX-05`、`P13-NAV-08`
   - **深層根因**：
     - 5 個 2D 草圖修改面板（`Fillet`, `Mirror`, `Offset`, `Pattern`, `Polygon`）註冊全域 `keydown` 事件的 `useEffect` 遺漏了依賴陣列 `[]`，導致每次渲染反覆執行 `removeEventListener` + `addEventListener`，造成高頻抖動。

9. **【根因 I：架構分層倒置與雙向循環依賴】**
   - **涉及缺陷**：`P13-SYNTAX-02`、`P13-SYNTAX-07`
   - **深層根因**：
     - `SketchPlaneDefinition` 定義在 `src/utils/sketchPlaneMath.ts` 中，導致 `types/features.ts` 與 `types/worker-rpc.ts` 反向依賴 `utils/`，並透過非型別 import 引發 4 條模組循環依賴環路。
     - `useSketchStore.ts` 直接跨層引入 `viewport/tools/` 具體實作，違背 Store 核心層單向依賴 Utils 原則。

10. **【根因 J：動態代碼求值違反標準 CSP 規範】**
    - **涉及缺陷**：`P13-SYNTAX-06`
    - **深層根因**：
      - `OCCTLoader.ts` 載入膠水腳本時退化使用 `fetch` + `new Function` 求值，在標準安全 CSP（`script-src 'self'`，不含 `unsafe-eval`）環境下會被瀏覽器強制阻擋。

11. **【根因 K：3D 視埠材質狀態機污染與半透明深度排序】**
    - **涉及缺陷**：`P13-VIS-01`、`P13-VIS-02`
    - **深層根因**：
      - `RenderPipeline.ts` 切換 `HIDDEN_EDGES` 時變異了材質之 `transparent` 與 `opacity`，但切回 `SHADED_EDGES` / `SHADED` 時漏重設，導致模型永久穿透半透明。
      - `PreviewMeshRenderer.ts` 預覽材質啟用 `DoubleSide` 且關閉 `depthWrite`，導致內部腔體與背面多邊形不經深度測試直接重疊混色，產生嚴重破面與視覺噪點。

12. **【根因 L：幾何細分邊線步長未依弦高差自我適應】**
    - **涉及缺陷**：`P13-VIS-03`
    - **深層根因**：
      - `tesselate.ts` 邊線離散寫死 `segments = 24`，大尺度圓弧弦高差高達 0.85mm，與 0.1mm 的三角面網格邊界脫節裂開。

13. **【根因 M：2D 畫布輔助符號與幾何圖元視覺混淆】**
    - **涉及缺陷**：`P13-VIS-04`
    - **深層根因**：
      - `SketchOverlay.tsx` 原點符號以飽和大紅實心圓點繪製於 `(0, 0)`，遮蔽了同心穿透孔洞的空心特徵，造成實心誤判。

14. **【根因 N：DAG 重算引擎單特徵容錯缺失與全域異常擴散】**
    - **涉及缺陷**：`P13-BOUND-03`
    - **深層根因**：
      - `DAGEngine.recomputeDocument` 特徵迴圈缺少單特徵級 `try-catch`。下游特徵幾何錯誤（如圓角過大、深度為 0）時異常穿透，`cad.worker.ts` 直接回傳空陣列 `[]`，導致視埠中既有正常模型全部蒸發消失。

15. **【根因 O：算式引擎物理建模最小容差截斷缺失】**
    - **涉及缺陷**：`P13-BOUND-05`
    - **深層根因**：
      - `mathExpressionParser.ts` 僅防護非有限數值，未針對 CAD 幾何核物理容差門檻（$10^{-6}$ mm）進行下限截斷，微小數值送入 OCCT 引發幾何折疊與除零崩潰。

---

### 6.2 30 項五維度缺陷嚴重度排序總表

依據 `P0 崩潰/OOM/白屏` > `P1 核心幾何/拓撲/破面/回呼失效` > `P2 邊界容差/資源回收` > `P3 視覺/UX 細節` 進行全局優先級排序：

| 序號 | 缺陷編號 | 等級 | 類別 | 缺陷簡述 | 觸發位置 | 歸屬修補任務 |
| :---: | :--- | :---: | :--- | :--- | :--- | :---: |
| 1 | **P13-GEOM-01** | **P1** | `JACOBIAN` | DragKinematics 欠缺 DSU 隔離致獨立子圖拖曳凍結 | `DragKinematics.ts:L78` | **Task 3.16** |
| 2 | **P13-GEOM-03** | **P1** | `BREP_TOPOLOGY` | makeWireFace 內外環相切產生非流形破面 | `makeWireFace.ts:L583` | **Task 3.16** |
| 3 | **P13-GEOM-05** | **P1** | `IO_FIDELITY` | STEPControl_Writer.Transfer 缺少第3參數崩潰 | `stepWriter.ts:L32` | **Task 3.16** |
| 4 | **P13-NAV-01** | **P1** | `IO_EXPORT` | STEP 匯出時 Worker 拋出 Embind 簽章異常中斷 (同 GEOM-05) | `stepWriter.ts:L32` | **Task 3.16** |
| 5 | **P13-BOUND-04** | **P1** | `DEGENERATE_TOPOLOGY` | 8 字形自相交輪廓送入成面器引發非流形破面 (升級 P1) | `makeWireFace.ts:L330` | **Task 3.16** |
| 6 | **P13-SYNTAX-01** | **P1** | `MEMORY_LEAK` | readBrepStream 裸 new TopoDS_Shape 異常洩漏風險 | `brepReader.ts:L30` | **Task 3.19** |
| 7 | **P13-BOUND-01** | **P1** | `MEMORY_LEAK_ORPHAN` | removeFeature 未通知 Worker 釋放 ShapeRegistry 孤兒形體 | `useCadStore.ts:L288` | **Task 3.19** |
| 8 | **P13-BOUND-02** | **P1** | `MEMORY_LEAK_RESET` | createNewDocument 漏清 meshPayloads、Worker 快取與歷史 | `useCadStore.ts:L163` | **Task 3.19** |
| 9 | **P13-BOUND-03** | **P1** | `DAG_FAULT_TOLERANCE` | DAGEngine 欠缺單特徵 try-catch 致視埠模型整體清空 | `DAGEngine.ts:L470` | **Task 3.19** |
| 10 | **P13-SYNTAX-08** | **P1** | `STATE_DELEGATION` | ConfirmationCorner 綠勾對 2D 次級工具委派斷裂誤退草圖 | `ConfirmationCorner.tsx:L16` | **Task 3.17** |
| 11 | **P13-NAV-05** | **P1** | `CONFIRMATION_CORNER` | ConfirmationCorner 綠勾誤殺退出全域草圖 (同 SYNTAX-08) | `ConfirmationCorner.tsx:L16` | **Task 3.17** |
| 12 | **P13-SYNTAX-03** | **P1** | `UI_STUB` | CommandManager 組裝/評估按鈕空殼且結合錯接 PAD (升級 P1) | `CommandManager.tsx:L227` | **Task 3.17** |
| 13 | **P13-NAV-07** | **P1** | `COMMAND_MANAGER` | CommandManager 按鈕無響應且標準結合錯接 PAD (同 SYNTAX-03) | `CommandManager.tsx:L227` | **Task 3.17** |
| 14 | **P13-GEOM-02** | **P2** | `TNP` | TNP 拓撲命名保護大尺度放大面積懲罰過大匹配降級 | `TNPEngine.ts:L383` | **Task 3.16** |
| 15 | **P13-GEOM-04** | **P2** | `BREP_TOPOLOGY` | 3D 雙距離非對稱倒角欠缺基準參照面手動指定介面 | `makeFilletChamfer.ts:L46` | **Task 3.16** |
| 16 | **P13-SYNTAX-02** | **P2** | `CIRCULAR_DEP` | types/features.ts 與 utils/sketchPlaneMath.ts 跨層循環依賴 | `features.ts:L4` | **Task 3.17** |
| 17 | **P13-SYNTAX-04** | **P2** | `UI_STUB` | HeadsUpViewToolbar 視角/剖面/顯隱按鈕空殼回呼 | `HeadsUpViewToolbar.tsx:L46` | **Task 3.17** |
| 18 | **P13-NAV-02** | **P2** | `HEADS_UP_TOOLBAR` | HeadsUpViewToolbar 視角/剖面/顯隱空殼回呼 (同 SYNTAX-04) | `HeadsUpViewToolbar.tsx:L46` | **Task 3.17** |
| 19 | **P13-SYNTAX-05** | **P2** | `PERF_LIFECYCLE` | 2D 草圖修改面板 keydown useEffect 缺少依賴陣列 | `OffsetPropertyPanel.tsx`等 | **Task 3.17** |
| 20 | **P13-NAV-08** | **P2** | `PROPERTY_MANAGER` | 2D 草圖次級屬性面板 keydown 高頻重綁 (同 SYNTAX-05) | `OffsetPropertyPanel.tsx`等 | **Task 3.17** |
| 21 | **P13-SYNTAX-07** | **P2** | `COUPLING` | useSketchStore 狀態層直接反向依賴 Viewport Tools 工具 | `useSketchStore.ts:L32` | **Task 3.17** |
| 22 | **P13-NAV-03** | **P2** | `HOTKEYS` | 全域快捷鍵缺乏 S 快捷工具列與 Space 視角對齊對話框 | `hotkeys.ts:L1` | **Task 3.17** |
| 23 | **P13-NAV-04** | **P2** | `CONFIRMATION_CORNER` | ConfirmationCorner 固定定位且 D 鍵直接確認違背 SW 原意 | `ConfirmationCorner.tsx:L33` | **Task 3.17** |
| 24 | **P13-NAV-06** | **P2** | `STATUS_BAR` | 底部 StatusBar 缺少 SolidWorks fx 全域方程式設計表入口 | `StatusBar.tsx:L40` | **Task 3.17** |
| 25 | **P13-SYNTAX-06** | **P2** | `SECURITY_CSP` | OCCTLoader 使用 new Function 違反嚴格 CSP 規範 | `OCCTLoader.ts:L175` | **Task 3.19** |
| 26 | **P13-BOUND-05** | **P2** | `NUMERICAL_PRECISION` | 算式引擎對小於幾何核心精度公差之微小數值缺乏下限截斷 | `mathExpressionParser.ts:L242` | **Task 3.19** |
| 27 | **P13-VIS-01** | **P2** | `MATERIAL_STATE` | applyViewportStyleToGroup 切回實體樣式漏重設透明度 | `RenderPipeline.ts:L244` | **Task 3.18** |
| 28 | **P13-VIS-02** | **P2** | `DEPTH_SORTING` | PreviewMeshRenderer DoubleSide 且無 depthWrite 穿透破面 | `PreviewMeshRenderer.ts:L37` | **Task 3.18** |
| 29 | **P13-VIS-03** | **P2** | `TESSELATION` | tesselateShape 邊線離散寫死 24 段忽視 linDeflection 脫節 | `tesselate.ts:L312` | **Task 3.18** |
| 30 | **P13-VIS-04** | **P3** | `CANVAS_2D_GIZMO` | SketchOverlay 原點大紅點覆蓋同心孔中心致實心誤判 | `SketchOverlay.tsx:L3650` | **Task 3.18** |

---

### 6.3 Task 3.16 ～ Task 3.20 修補任務分工藍圖與責任映射矩陣

本矩陣確保 `UNIFIED_FAILURE_REGISTER.md` 全部 30 個問題編號**100% 獲得明確任務認領，零遺漏、零衝突**：

| 修補任務編號 | 負責模型 | 模組核心主題與職責範圍 | 負責排除之問題編號清單 (Issue Coverage) | 涵蓋問題總數 |
| :--- | :---: | :--- | :--- | :---: |
| **Task 3.16** | `Argon` | **底層幾何、PlaneGCS 運動學求解與 OCCT B-Rep / TNP 拓撲缺陷修補**<br>• DSU 連通分量隔離求解<br>• TNP 尺度歸一化與對數懲罰<br>• makeWireFace 相切/8字自相交非流形預檢<br>• 雙距離倒角 refFace 指定介面<br>• STEP 匯出 Embind 簽章補齊 | • `P13-GEOM-01`<br>• `P13-GEOM-02`<br>• `P13-GEOM-03`<br>• `P13-GEOM-04`<br>• `P13-GEOM-05`<br>• `P13-NAV-01`<br>• `P13-BOUND-04` | **7 項** |
| **Task 3.17** | `3.8 High` | **前端語法架構契約、SolidWorks UI/導航回呼與次級工具委派修補**<br>• 切斷 types/features 與 utils 跨層循環依賴<br>• 解耦 useSketchStore 與 Viewport Tools<br>• ConfirmationCorner 對 2D 修改工具優先委派<br>• D 鍵瞬移至游標位置與 ConfirmationCorner 位置動態化<br>• S 快捷列與 Space 視角對齊對話框<br>• CommandManager / HeadsUpViewToolbar / StatusBar 按鈕接線<br>• 2D 面板 keydown useEffect 依賴陣列修正 | • `P13-SYNTAX-02`<br>• `P13-SYNTAX-03`<br>• `P13-SYNTAX-04`<br>• `P13-SYNTAX-05`<br>• `P13-SYNTAX-07`<br>• `P13-SYNTAX-08`<br>• `P13-NAV-02`<br>• `P13-NAV-03`<br>• `P13-NAV-04`<br>• `P13-NAV-05`<br>• `P13-NAV-06`<br>• `P13-NAV-07`<br>• `P13-NAV-08` | **13 項** |
| **Task 3.18** | `3.8 High` | **3D 視埠視覺著色、預覽材質深度排序、曲線細分水密與 2D 原點 Gizmo 修補**<br>• 視埠樣式切換透明度與不透明狀態重設復原<br>• 黃色預覽材質 FrontSide + depthWrite 深度排序修復<br>• tesselateShape 邊線動態自適應弦高差取樣步長<br>• 2D 草圖原點改採空心十字雙箭頭或半透明圖層 | • `P13-VIS-01`<br>• `P13-VIS-02`<br>• `P13-VIS-03`<br>• `P13-VIS-04` | **4 項** |
| **Task 3.19** | `Argon` | **三維記憶體零洩漏加固、DAGEngine 特徵容錯防破面與極端邊界數值護欄**<br>• readBrepStream 立即 scope.track 納管 C++ 形體<br>• removeFeature 通知 Worker 釋放 ShapeRegistry 孤兒形體<br>• DAGEngine 孤兒形體自動清除機制 (Orphan Sweeper)<br>• createNewDocument 全量重置 (meshPayloads, disposeAll, clearHistory)<br>• DAGEngine 單特徵 try-catch 容錯保護，防止視埠模型蒸發<br>• OCCTLoader 膠水腳本安全模組化載入 (CSP 合規)<br>• 算式引擎下限截斷與最小建模物理精度防禦 (1e-6 mm) | • `P13-SYNTAX-01`<br>• `P13-SYNTAX-06`<br>• `P13-BOUND-01`<br>• `P13-BOUND-02`<br>• `P13-BOUND-03`<br>• `P13-BOUND-05` | **6 項** |
| **Task 3.20** | `3.8 High` | **Gate 3.B 階段一至階段三五維度審計測試全數轉正（Hard Assertions 100% PASS）與終局放行簽核**<br>• 將 7 大審計測試檔案診斷模式全面轉為嚴格硬斷言 (100% PASS)<br>• 驗收 30 項問題全數標註為 RESOLVED<br>• 執行 tsc, vitest, test:occt, test:e2e, vite build 全綠燈<br>• 正式簽署 Gate 3.B 放行，解鎖 Phase 4 (Task 4.1) | • **全量覆蓋全部 30 項缺陷**之硬斷言轉正與回歸簽核 | **30 項全量驗收** |

---

### 6.4 跨模組檔案修改邊界與防衝突隔離規範

為保證 `Task 3.16 ～ Task 3.20` 能循序漸進、各司其職且互不干擾，嚴格劃分每個修補任務的檔案邊界如下：

```text
FreeWebCad/src/
├── workers/
│   ├── sketch/
│   │   └── DragKinematics.ts                       # [EDIT] Task 3.16 (DSU 隔離)
│   └── cad/
│       ├── TNPEngine.ts                            # [EDIT] Task 3.16 (TNP 尺度懲罰修復)
│       ├── operations/
│       │   ├── makeWireFace.ts                     # [EDIT] Task 3.16 (相切/8字形自交預檢)
│       │   ├── makeFilletChamfer.ts                # [EDIT] Task 3.16 (倒角 refFace 指定)
│       │   └── tesselate.ts                        # [EDIT] Task 3.18 (邊線自適應步長)
│       ├── io/
│       │   ├── stepWriter.ts                       # [EDIT] Task 3.16 (STEP Embind 參數補齊)
│       │   └── brepReader.ts                       # [EDIT] Task 3.19 (即時 scope.track)
│       ├── OCCTLoader.ts                           # [EDIT] Task 3.19 (CSP 合規載入)
│       ├── DAGEngine.ts                            # [EDIT] Task 3.19 (單特徵容錯 + 孤兒形體清除)
│       └── cad.worker.ts                           # [EDIT] Task 3.19 (容錯傳回部分網格)
│
├── types/
│   ├── features.ts                                 # [EDIT] Task 3.16 (倒角介面) & Task 3.17 (型別解耦)
│   ├── sketch.ts                                   # [EDIT] Task 3.17 (接納 SketchPlaneDefinition)
│   └── worker-rpc.ts                               # [EDIT] Task 3.17 (純型別引入解耦)
│
├── utils/
│   ├── sketchPlaneMath.ts                          # [EDIT] Task 3.17 (移除跨層非型別引用)
│   ├── hotkeys.ts                                  # [EDIT] Task 3.17 (S / Space / D 鍵修正)
│   ├── mathExpressionParser.ts                     # [EDIT] Task 3.19 (CAD 最小容差下限截斷)
│   └── [NEW] sketchTransformUtils.ts               # [NEW] Task 3.17 (收容自 Viewport Tools 解耦之純演算法)
│
├── store/
│   ├── useSketchStore.ts                           # [EDIT] Task 3.17 (解耦 Viewport Tools)
│   ├── useUIStore.ts                               # [EDIT] Task 3.17 (快捷列、視角方位、次級回呼註冊)
│   └── useCadStore.ts                              # [EDIT] Task 3.19 (removeFeature/createNewDocument 釋放)
│
├── viewport/
│   ├── RenderPipeline.ts                           # [EDIT] Task 3.18 (材質透明度重設復原)
│   ├── PreviewMeshRenderer.ts                      # [EDIT] Task 3.18 (FrontSide + depthWrite 深度排序)
│   ├── SketchOverlay.tsx                           # [EDIT] Task 3.18 (原點符號空心化/透明度調整)
│   ├── ConfirmationCorner.tsx                      # [EDIT] Task 3.17 (動態定位 + 2D 次級工具委派)
│   ├── HeadsUpViewToolbar.tsx                      # [EDIT] Task 3.17 (按鈕實作接線)
│   └── tools/                                      # [EDIT] Task 3.17 (純演算法抽至 utils)
│
└── ui/
    ├── CommandManager/
    │   ├── CommandManager.tsx                      # [EDIT] Task 3.17 (分頁接線與錯誤清理)
    │   ├── AssemblyRibbon.tsx                      # [NEW/EDIT] Task 3.17 (獨立組裝分頁)
    │   └── EvaluateRibbon.tsx                      # [NEW/EDIT] Task 3.17 (獨立評估分頁)
    ├── StatusBar/
    │   └── StatusBar.tsx                           # [EDIT] Task 3.17 (新增 fx 方程式按鈕)
    └── LeftPanel/
        ├── FilletPropertyPanel.tsx                 # [EDIT] Task 3.17 (useEffect 依賴陣列修正)
        ├── MirrorPropertyPanel.tsx                 # [EDIT] Task 3.17 (useEffect 依賴陣列修正)
        ├── OffsetPropertyPanel.tsx                 # [EDIT] Task 3.17 (useEffect 依賴陣列修正)
        ├── PatternPropertyPanel.tsx                # [EDIT] Task 3.17 (useEffect 依賴陣列修正)
        └── PolygonPropertyPanel.tsx                # [EDIT] Task 3.17 (useEffect 依賴陣列修正)
```

