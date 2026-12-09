# Task 3.75: TNP 運算演變歷史優先尋回層與 `DANGLING` 嚴格懸掛中止防護（階段四 P2）

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.74（`buildSubShapeIndex` $O(N)$ 加速與 `fillHistory` 開關分離）
**執行模型建議**：`Argon`（涉及 `TNPEngine.ts`、`DAGEngine.ts`、`dagFeatureExecutor.ts`、`dagReferenceResolver.ts` 與各特徵 TNP 錯誤隔離）

---

## 一、背景與目標（對應計畫書階段四 P2 與確認決策 2、決策 B）

目前系統雖已在 [TNPEngine.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/TNPEngine.ts) 實作幾何指紋評分與信心門檻（超過 `MAX_TNP_MATCH_SCORE` 時標記 `status = 'DANGLING'` 並回傳 `null`），但存在兩大結構性缺口：
1. **缺少運算演變歷史（`Generated` / `Modified` / `IsDeleted`）第一優先尋回層**：僅依賴幾何質心／法向／面積指紋進行跨步驟比對。當上游進行對稱陣列、大距離平移或拓撲分割導致面／邊質心與尺寸大幅變動時，純指紋匹配容易失準或誤判為遺失。
2. **下游呼叫端仍靜默退回舊 `localIndex`（違反確認決策 2）**：盤點發現 [dagFeatureExecutor.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/dagFeatureExecutor.ts)（`FILLET` `L1246`、`CHAMFER` `L1319`、`THICK_SOLID` `L1350`）、[dagReferenceResolver.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/dagReferenceResolver.ts)（`extractPlaneFromSolidFace` `L108` 等）、[makeFilletChamfer.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts)（`CHAMFER refFaceSubShapeRef` `L811–L823`）、[makeThickSolid.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeThickSolid.ts)（`L1225–L1227`）與 [makeDraft.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeDraft.ts)（`L1062`）在 `findMatchingSubShape` / `resolveSubShapeRef` 回傳 `null`（`DANGLING`）時，仍寫著 `match ? match.resolvedIndex : ref.localIndex`，導致上游刪除邊／面後下游圓角或拔模**靜默套用到不相干的舊編號圖元**！

本任務依據**確認決策 2**與**決策 B**建立「**歷史映射優先 ＋ 幾何指紋兜底 ＋ 嚴格懸掛中止**」三層架構。

---

## 二、具體技術規格

### 1. 第一層：OCCT 運算演變歷史映射表（單次重算暫存生命週期）
- 在 [TNPEngine.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/TNPEngine.ts) 定義輕量純 JS 資料結構 `TopoEvolutionRecord` 與 `FeatureEvolutionMap`（僅儲存整數 `localIndex` 映射：`modified: Map<number, number[]>`、`generated: Map<number, number[]>`、`deleted: Set<number>`，**不持有任何 C++ 指標**）：
  - 在單次 `DAGEngine.recomputeDocument` 執行期間（`fillHistory = true`），於支援 `Modified` / `Generated` / `IsDeleted` 之核心建構器（`BRepAlgoAPI_Fuse/Cut/Common`、`BRepPrimAPI_MakePrism/MakeRevol`、`BRepFilletAPI_MakeFillet/MakeChamfer`、`BRepOffsetAPI_MakeThickSolid`）運算完成當下，利用當次 `OCCTScope` 內之前後 `SubShapeIndex` 提取輸入子圖元索引到輸出子圖元索引的演變關係：
    - 若輸入子圖元被標記 `IsDeleted(s) === true` 且無 `Modified`／`Generated` 產物，記錄於 `deleted`（可視情況直接判定失效或交由後續精確檢核）。
    - 若存在單一明確 `Modified(s)` 或唯一對應 `Generated(s)` 輸出子圖元（且表面／曲線類型相容），記錄對應關係。
  - **生命週期清理鐵律**：演變映射表僅存於當次 `recomputeDocument` 的執行上下文中，重算結束（`finally`）立即清空釋放，絕不跨重算常駐、不序列化進 `DocumentTree`、不持有任何 C++ `TopoDS_Shape`。
- **三層解析順序（決策 B）**：
  1. **歷史演變映射**：若參照來源特徵（`sourceFeatureId`）至當前特徵之間存在連續可追蹤之演變鏈且唯一命中（非 `deleted`），直接定位目標子圖元並更新指紋。
  2. **幾何指紋比對**：若跨多步不可追蹤操作或歷史未命中（例如匯入檔或無歷史操作），交由既有 `resolveSubShapeRef` 幾何不變量加權評分搜尋（`score <= MAX_TNP_MATCH_SCORE`）。
  3. **嚴格懸掛中止（`DANGLING`）**：若兩層皆未命中，標記 `ref.status = 'DANGLING'` 並回傳 `null`（嚴禁靜默退回 `ref.localIndex`）。

### 2. 第二層：全面移除 `DANGLING` 靜默舊索引 Fallback（確認決策 2）
- 新增統一嚴格解析輔助函式 `requireResolvedSubShape(oc, solid, ref, featureLabel, scope, evolutionCtx?)`：
  - 當 `ref` 經 TNP 解析結果為 `null`（`status === 'DANGLING'`）時，**不再回退 `ref.localIndex`**，而是立即拋出帶有明確診斷資訊的錯誤（例如：`參照懸掛 (DANGLING)：特徵 "${featureLabel}" 所需的${ref.subType === 'FACE' ? '面' : '邊'}參照 (${ref.persistentId}) 已因上游幾何變更而遺失，請編輯該特徵並重新選取目標圖元。`）。
- 盤點並替換所有靜默 fallback 點（保留「無指紋舊版 `.FCStd` / 手寫單元測試純整數索引」之明確區分：僅當 `ref` 完全缺乏 `fingerprint` 且無 `persistentFingerprint` 的純索引測試夾具時依既定契約處理；只要帶有幾何指紋且 `DANGLING` 一律嚴格報錯中止）：
  - [dagFeatureExecutor.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/dagFeatureExecutor.ts)：`FILLET`（含 `targetEdges` 與 `variableSpecs`）、`CHAMFER`、`THICK_SOLID`、`DRAFT`、`SKETCH` `supportFaceRef`、`DATUM_PLANE`、`PAD`/`POCKET` `targetSurfaceRef`。
  - [dagReferenceResolver.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/dagReferenceResolver.ts)：`extractPlaneFromSolidFace`、`extractEdgeAxisFromSolid`、`extractAxisFromSubShapeRef`。
  - [makeFilletChamfer.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts)、[makeThickSolid.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeThickSolid.ts)、[makeDraft.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeDraft.ts)、[makeDatum.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeDatum.ts)。

### 3. 健康實體保留與 UI 診斷體驗閉環
- 確認 [DAGEngine.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/DAGEngine.ts) 單特徵 `catch (featErr)` 邊界行為：
  - 當特徵因 `DANGLING` 拋錯時，寫入 `featureStatuses[feat.id] = 'FAILED'` 與 `featureErrors[feat.id]`，**嚴格不覆寫 `currentSolid` 與 `lastSolidId`**。
  - 若該特徵有更下游的特徵依賴該失敗特徵產生的面/邊（或依賴其實體），下游亦應清楚標示錯誤而非對錯誤實體亂切；視埠持續顯示最後一個健康特徵實體。
- 確認前端 [useCadStore.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/store/useCadStore.ts) 與 [FeatureManagerTree.tsx](file:///d:/AI%20test/FWC/FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx) 顯示明確遺失訊息；當使用者進入編輯該失敗特徵並重新選取有效邊／面確認後，錯誤清除且特徵恢復 `'SUCCESS'`。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `FreeWebCad/src/workers/cad/TNPEngine.ts` | 修改 | 新增 `FeatureEvolutionMap` 歷史演變映射擷取與三層尋回邏輯＋`requireResolvedSubShape` 嚴格懸掛守衛 |
| `FreeWebCad/src/workers/cad/DAGEngine.ts` | 修改 | 管理單次重算週期演變歷史生命週期（重算結束立即釋放），強化 `FAILED` 健康實體保留語意 |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 收集運算演變記錄並移除 `FILLET`/`CHAMFER`/`THICK_SOLID` 等靜默舊索引 fallback |
| `FreeWebCad/src/workers/cad/dagReferenceResolver.ts` | 修改 | 移除對含指紋懸掛參照的靜默舊索引 fallback |
| `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts` | 修改 | 倒角參照面與圓角／倒角邊線全面採用嚴格懸掛守衛 |
| `FreeWebCad/src/workers/cad/operations/makeThickSolid.ts` | 修改 | 移除 `openingFaces` 對懸掛指紋的靜默舊索引 fallback |
| `FreeWebCad/src/workers/cad/operations/makeDraft.ts` | 修改 | 移除 `targetFaces` 對懸掛指紋的靜默舊索引 fallback |
| `FreeWebCad/src/workers/__tests__/tnpEvolutionAndDanglingGuard.occt.test.ts` | 新增 | 對稱／大位移修改 TNP 歷史尋回測試＋刪除參照面／邊時嚴格 `FAILED` 且保留上游健康實體＋重選恢復測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`tsc --noEmit`**：零型別錯誤。
2. **`vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過（含 `FeatureManagerTree` / `useCadStore` 錯誤呈現與重選恢復邏輯）。
3. **`vitest -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：
   - 新增 `tnpEvolutionAndDanglingGuard.occt.test.ts` 通過：
     - 驗證上游草圖尺寸大幅平移／對稱複製後，演變歷史層成功追蹤下游圓角邊／草圖附著面（TNP 準確率提升）；
     - 驗證上游刪除被圓角／倒角／抽殼／附著草圖參照的邊或面時，該下游特徵狀態確切為 `'FAILED'`、帶有 `DANGLING` 診斷訊息、**絕不誤切鄰近無關圖元**，且 `tipFeatureId` 與視埠網格完整保留上游最後一個健康實體；
     - 驗證替換為有效新參照並重算後，特徵立即恢復 `'SUCCESS'`。
   - 既有 `makeTransformAndTNP.occt.test.ts`、`tnpConfidenceAndCircleEdge.occt.test.ts`、`sketchEditDownstreamRecompute.occt.test.ts` 與所有考題無頭測試全數通過。
4. **`vite build`**：正式打包零錯誤。
5. **記憶體與隔離檢查**：演變歷史不滯留任何 C++ 指標，WASM 記憶體零洩漏、零 C++ 目錄污染。
