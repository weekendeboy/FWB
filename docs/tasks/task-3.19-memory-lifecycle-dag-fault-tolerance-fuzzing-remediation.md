# Task 3.19：三維記憶體零洩漏加固、DAGEngine 特徵容錯防破面與極端邊界數值護欄

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.16, Task 3.17, Task 3.18 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.19：三維記憶體零洩漏加固、DAGEngine 特徵容錯防破面與極端邊界數值護欄（解決 P13-SYNTAX-01, P13-SYNTAX-06, P13-BOUND-01, P13-BOUND-02, P13-BOUND-03, P13-BOUND-05 共 6 項問題）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & 鐵律二）】
1. **本任務性質**：WASM C++ 生命週期加固、三維記憶體洩漏消除、DAG 重算引擎單特徵容錯與極端輸入 Fuzzing 護欄任務。
   - **零 C++ 盲搜**：遵守 GEMINI.md 鐵律一，嚴禁對 `FreeCAD-main/` 或 `refs/` 執行全局搜尋！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（鐵律二：OCCT WASM 零幻覺與記憶體零洩漏規範）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.3、4.8、5.1、5.2、5.3 節）
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（第二章、第五章及第六章 Task 3.19 映射清單）
   - `FreeWebCad/src/workers/cad/io/brepReader.ts`
   - `FreeWebCad/src/workers/cad/OCCTLoader.ts`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/src/workers/cad/cad.worker.ts`
   - `FreeWebCad/src/utils/mathExpressionParser.ts`

---

#### 【核心修補目標與具體修改方案】

本任務專責解決以下 6 項記憶體生命週期、CSP 安全、重算容錯與極端精度護欄缺陷：

1. **【P13-SYNTAX-01：readBrepStream 裸實例化即時 scope.track RAII 納管】**
   - **問題**：`brepReader.ts:L30` 裸呼叫 `new oc.TopoDS_Shape_1()`，當 `Read_2` 遇到損毀串流拋錯時，該形體未被 `scope` 追蹤，造成不可回收之 WASM 堆疊洩漏。
   - **修補方案**：
     - 建構當下立即使用 `scope.track(new oc.TopoDS_Shape_1())` 納入生命週期追蹤。
     - 若成功解析且需要存入快取池時，調用 `scope.untrack(restoredShape)` 轉交給 `shapeRegistry.set(featureId, restoredShape)` 託管；若中途拋出任何異常，`finally { scope.dispose(); }` 均能 100% 安全逆序釋放。

2. **【P13-BOUND-01：removeFeature 刪除特徵形體釋放與 DAGEngine 孤兒形體自動清除】**
   - **問題**：`useCadStore.removeFeature` 未通知 Worker 釋放形體，且 `DAGEngine` 重算時忽略已被刪除的特徵，導致 `ShapeRegistry` 殘留孤兒形體（Orphan Shapes）引發長跑線性洩漏。
   - **修補方案**：
     - 在 `useCadStore.removeFeature` 內部非同步調用 `workerPool.getCADWorker().disposeFeatureShape(featureId)`。
     - 在 `DAGEngine.recomputeDocument` 起始階段新增「孤兒清除器（Orphan Sweeper）」：計算 `this.shapeRegistry` 目前登記的所有 Key 與當前文件樹有效特徵 ID 之差集，對差集中的特徵 ID 主動執行 `this.shapeRegistry.delete(orphanId)`（調用 C++ `.delete()` 釋放實例），杜絕形體只進不出。

3. **【P13-BOUND-02：createNewDocument 全量專案重置與顯存/WASM/歷史快取清空】**
   - **問題**：`createNewDocument` 漏清 `meshPayloads`、漏呼叫 `cadWorker.disposeAll()`、漏清 `historyStore.clearHistory()`，造成顯存與 C++ 實例滯留及跨專案 Undo 穿梭。
   - **修補方案**：
     - 於 `createNewDocument` 內加入 `state.meshPayloads = []`。
     - 非同步觸發 `workerPool.getCADWorker().disposeAll()` 清空背景 Worker 的 `ShapeRegistry` 與 `TNPEngine` 快取。
     - 調用 `useHistoryStore.getState().clearHistory()` 清空 Undo/Redo 快照堆疊，保證新零件生命週期完全隔離。

4. **【P13-BOUND-03：DAGEngine 單特徵容錯防護與模型破面防清空】**
   - **問題**：特徵幾何參數無效（如深度 0、圓角過大）時異常向上穿透，`cad.worker.ts` 直接回傳空陣列 `[]`，導致視埠中既有正常模型全部蒸發消失。
   - **修補方案**：
     - 在 `DAGEngine.recomputeDocument` 走訪 `effectiveFeatures` 的每個單一特徵處理單元外層包裹獨立的 `try ... catch`：
       ```ts
       try {
         // 單特徵建構
       } catch (err) {
         // 標註特徵錯誤警告至元數據，保留當前已有之 currentSolidShape
         console.warn(`Feature ${feat.id} computation failed:`, err);
       }
       ```
     - 在 `cad.worker.ts` 中，即使特徵鏈下游某特徵失敗，依然將當前最新成形的實體形體細分為 `meshPayloads` 回傳，保證視埠維持渲染上游有效模型，防止模型瞬間清空黑屏。

5. **【P13-SYNTAX-06：OCCTLoader 模組化載入消除 new Function 符合嚴格 CSP】**
   - **問題**：`OCCTLoader.ts:L175` 採用 `new Function('self', scriptText)` 求值，在標準安全 CSP（`script-src 'self'`）環境下遭瀏覽器阻擋。
   - **修補方案**：
     - 重構膠水腳本加載機制：優先採用原生 Worker ES Module 載入管線或標準 `importScripts`；或透過安全的 Blob URL 動態 Worker 載入，徹底移除 `new Function` 動態字串求值。

6. **【P13-BOUND-05：算式引擎 parseMathExpression 最小建模容差下限截斷】**
   - **問題**：算式引擎放行微小非零數值（如 `1e-12`），遠小於 OCCT 空間精度極限（$10^{-7}$ mm），送入幾何核引發奇異退化與除零崩潰。
   - **修補方案**：
     - 在 `mathExpressionParser.ts` 中加入 CAD 物理建模最小精度門檻檢驗：若非零且 $|val| < 10^{-6}$ mm，主動截斷或回傳語義錯誤提示：「尺寸小於 CAD 最小幾何容差 ($10^{-6}$ mm)，請輸入有效尺寸」，防禦退化幾何輸入。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/src/
├── store/
│   └── useCadStore.ts                              # [EDIT] removeFeature 與 createNewDocument 釋放
├── utils/
│   └── mathExpressionParser.ts                     # [EDIT] 最小物理精度下限截斷
└── workers/
    └── cad/
        ├── io/
        │   └── brepReader.ts                       # [EDIT] 即時 scope.track 管理
        ├── OCCTLoader.ts                           # [EDIT] 移除 new Function 符合 CSP
        ├── DAGEngine.ts                            # [EDIT] 單特徵容錯 + 孤兒形體清理
        └── cad.worker.ts                           # [EDIT] 部分形體網格負載回傳
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. 執行 `npx tsc --noEmit`，確保 TypeScript 零型別錯誤。
2. 執行 `npm test -- phase1To3ExtremeFuzzingAudit.test.ts`，驗證記憶體快取與邊界容錯測試全數 PASS。
3. 執行 `npm run test:e2e -- e2e/phase1-to-3-audit-cdp-fuzzing.spec.ts`，驗證重置專案零洩漏與極端參數不白屏測試全數 PASS。
```
