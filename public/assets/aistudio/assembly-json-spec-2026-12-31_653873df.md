# 組合 JSON 合約規格（2026-12-31）

## 現況（已讀 master 原始碼確認）
- Part JSON：`FreeWebCad/src/types/headless.ts` 已有 AICommandEnvelope（schemaVersion 1.0、baseRevision、PREVIEW/COMMIT、bodyId）、9 個 part 操作、SemanticTopoSelector（PERSISTENT_ID / LOCAL_INDEX / GEOMETRY_QUERY）、evidence、batch、rollback。
- Assembly JS API：`FreeWebCad/src/utils/headlessAssemblyBridge.ts` 的 `window.fwcHeadless.asm` 已有 createAssembly、insertComponent（primitive/document/existing）、queryEntities、addMate（dryRun）、getDofReport、removeMate、checkInterference、getBom、exportStepAssembly、getStateSnapshot 等。
- 缺口：assembly 操作不在 JSON 合約內，外部 AI 無法用一份 JSON 完成「建零件→插入組裝→查詢面→下 mate→驗證」；insertComponent 的 document 來源也無法引用剛用 part JSON 建好的零件。

## 目標
外部 AI 只靠 JSON（抽屜貼上或批次 API）完成組合圖，且與 part JSON 共用 envelope / revision / preview-commit / 結構化錯誤。

## 新增操作（operation.type）
1. `ASM_CREATE` { name? } → assemblyId
2. `ASM_INSERT` { name?, fixed?, initialTransform?, source: {kind:'PRIMITIVE', spec} | {kind:'PART_JSON', operations:[part ops...]} | {kind:'EXISTING', contentHash} } → instanceId、contentHash、boundingBox。PART_JSON 在隔離文件執行 part 操作後作為零件原型插入，不污染目前零件文件。
3. `ASM_QUERY_ENTITIES` { instanceId, kind?, normalHint?, extremeBy?, surfaceType?, radiusRange? } → entities[]（含可直接用於 mate 的 target 與幾何指紋：kind、areaOrLength、worldOrigin、worldDirection、radius）
4. `ASM_ADD_MATE` { mateType, targetA, targetB, alignment?, value?, lockRotation? }，target 可為 query 回傳的 target，或語意選擇器 {instanceId, selector: GEOMETRY_QUERY...} 由系統解析；解析不到/多義回結構化錯誤（TOPO_REF_MISSING/AMBIGUOUS + candidates）。→ mateId、DOF report、兩零件新 placement。
5. `ASM_REMOVE_MATE` { mateId }、`ASM_FIX` { instanceId, fixed }
6. `ASM_SNAPSHOT` {} → instances、mates、DOF、BOM 摘要（唯讀，不進 revision）
7. `ASM_CHECK_INTERFERENCE` { scope? }（唯讀）

## 合約要求
- 共用 AICommandEnvelope；PREVIEW 不改變狀態（addMate 用 dryRun 或交易回滾），COMMIT 才進 revision；baseRevision 不符回結構化錯誤。
- 批次 atomic：任一步失敗整批回滾，failedStepIndex 明確；步驟間可用 `$ref` 引用前步回傳的 instanceId / entity target（例如 {"$ref":"step1.instanceId"}、{"$ref":"step2.entities[0].target"}），讓一份 JSON 自包含。
- 錯誤一律 {code, message, issues?, details?}，不丟例外字串。
- 抽屜 UI 能貼上並執行含 ASM_* 的批次，結果區顯示每步回傳（instanceId、mateId、DOF）。
- 附範例 JSON（docs 或抽屜內建範例）：底板+墊塊重合結合完整範例，可直接貼上執行。
- 回歸測試：批次建兩零件+重合 mate 成功且 DOF 正確；PREVIEW 不改變 mateCount；錯誤 selector 回結構化錯誤且整批回滾；$ref 解析。

## 驗收（麻糬外部複測）
貼上範例 JSON 一次完成：2 零件插入、query 面、重合 mate 建立、DOF 下降、snapshot 顯示結合；再測 PREVIEW 不落地、錯誤 JSON 結構化回報。
