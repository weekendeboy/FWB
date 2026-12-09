# Task 3.32：STEP/WCAD 匯入閉環、多本體重算、DAG 特徵失敗顯式回報與成面安全防護

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.31 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.32：STEP/WCAD 匯入閉環、多本體重算、DAG 特徵失敗顯式回報與成面安全防護（解決 N-01, N-06, N-09, N-10, N-11, P0-07, P1-05錯誤報錯, P2-07, P2-08）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：STEP 外部匯入特徵持久化與防網格清空、WCAD 網格快取讀寫閉環、多 Body 完整重算、DAG 特徵級錯誤顯式標記（含拔模失敗禁止靜默吞錯），以及 `makeWireFace.ts` 相交圓預檢與凹孔內縮防護。
   - **零 C++ 盲搜**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**；OCCT API 簽章以 `docs/ARCHITECTURE_MAPPING.md` 第 4 節為準。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts`
   - `FreeWebCad/src/types/worker-rpc.ts`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/ui/Dialogs/OpenFileDialog.tsx`
   - `FreeWebCad/src/ui/Dialogs/ExportDialog.tsx`
   - `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/src/workers/cad/operations/makePrism.ts`
   - `FreeWebCad/src/workers/cad/operations/makeWireFace.ts`

---

#### 【核心問題與技術目標】

1. **【N-01 STEP 匯入實體遭 `setDocument()` 清空與無法後續參數化編輯修復】**：
   - **現狀根因**：
     - `OpenFileDialog.tsx:136-163` 先呼叫 `loadStepStream(featId, buffer)` 與 `addMeshPayload(payload)` 放入 Store，緊接著建立一個 `sketchId: ''` 的偽裝 `PAD` 並呼叫 `setDocument(newDoc)`。
     - `useCadStore.ts:130-143` 的 `setDocument` 會立刻將 `state.meshPayloads = []` 並呼叫 `recomputeDocument()`。
     - `DAGEngine.ts:991-997` 遇到 `PAD` 且 `sketchId === ''` 時直接 `shapeRegistry.get('')` 失敗並 `continue`，導致匯入完成的 STEP 模型在視埠中瞬間被清空消失！
   - **修補方案**：
     - 方案首選：於 `types/features.ts` 定義明確的 **`ImportedSolidFeature`**（`type: 'IMPORTED_SOLID'`，並於 `isSolidFeature` 回傳 `true`；或相容舊 `sketchId === ''` 之 `PAD`），並在 `OpenFileDialog.tsx` 改寫流程為「先 `loadStepStream(featId, buffer)` 將 `TopoDS_Shape` 存入 Worker `shapeRegistry` ➔ 建立含 `IMPORTED_SOLID` 特徵的 `newDoc` ➔ 呼叫 `setDocument(newDoc)`」。
     - 在 `DAGEngine.ts` 新增 `IMPORTED_SOLID` 分支（並相容處理 `PAD` 且 `sketchId === ''`）：從 `this.shapeRegistry.get(feat.id)` 取出已載入的外部 B-Rep 作為 `currentSolidShape`、`currentSolidFeatureId` 與指紋基準，確保之後無論執行 `recomputeDocument()`、在 STEP 模型表面開草圖除料、倒圓角、或開啟回溯棒，STEP 實體都 100% 穩固存在於視埠與 DAG 鏈中！

2. **【N-09 & N-10 WCAD 網格快取閉環與多 Body 文件完整重算】**：
   - **修補方案**：
     - `ExportDialog.tsx:86` 匯出 `.wcad` 時，傳入現有網格：`WCADWriter.serialize(document, useCadStore.getState().meshPayloads)`；`OpenFileDialog.tsx:164-168` 匯入 `.wcad` 時，先將 `wcadPkg.meshes`（若有）寫入 Store 實現瞬間顯示（隨後再由背景重算或按需同步形體）。
     - 在 `DAGEngine.ts` 檢查文件若包含多個未抑制的 `PartBody`（如透過 `.FCStd` 匯入的多零件檔案），在計算完 `activeBody` 後確保其餘非當前 `Body` 若無快取或上游髒化也同步完成更新與網格產出，使視埠顯示與 STEP/STL 匯出結果 100% 一致（`N-10`）。

3. **【N-06 & N-11 DAG 特徵級錯誤顯式狀態回報與拔模 (`Draft`) 靜默吞錯清除】**：
   - **現狀根因**：
     - `DAGEngine.ts:1423-1434` 在單一特徵失敗時僅 `console.warn` 並沿用上游舊 `currentSolidShape`，UI 特徵樹沒有任何失敗標示，使用者會誤以為新建的特徵已成功。
     - `makePrism.ts:146-215` 若 `BRepOffsetAPI_DraftAngle_2` 在 `.Add()` 或 `.Build()` 失敗，目前僅 `console.warn` 並靜默回傳無拔模角直柱體（`N-11`）。
   - **修補方案**：
     - 在 `types/worker-rpc.ts` 的 `DAGRecomputeMetadata` 新增 `featureErrors?: Record<string, string>` 與 `featureStatuses?: Record<string, 'SUCCESS' | 'FAILED' | 'SUPPRESSED' | 'ROLLED_BACK'>`。
     - 在 `makePrism.ts`：當 `draftAngle` 非零（`Math.abs(draftAngle) > 1e-4`）時，若無法成功加入側面或 `mkDraft.Build()` / `mkDraft.IsDone()` / `resultSolid.IsNull()` 失敗，**直接拋出明確錯誤訊息**（嚴禁靜默退回無拔模實體）。
     - 在 `DAGEngine.ts`：`catch (featErr)` 時將 `{ [feat.id]: message }` 寫入 `featureErrors` 並標記 `FAILED` 寫入 `lastRecomputeMetadata`；同時保留上游 `currentSolidShape` 防止視埠白屏。
     - 在 `useCadStore.ts` 同步儲存 `featureErrors: Record<string, string>`，並在 `FeatureManagerTree.tsx` 對錯誤特徵節點渲染紅色警示標誌 (`AlertTriangle`) 與具體錯誤原因文字提示，於 `StatusBar` 同步回報。

4. **【P0-07, P2-07, P2-08 `makeWireFace.ts` 相交圓預檢與凹孔相切安全內縮】**：
   - **現狀根因**：
     - `makeWireFace.ts:418-463, 538-568`：所有 `CIRCLE` 圖元未加入自相交預檢（僅檢查 `segments`），導致相交雙圓或圓與邊線交叉直接送入 OCCT 觸發 non-manifold 崩潰。
     - `makeWireFace.ts:703-725`：當內孔與外框相切時，向 `hole.testPoint` 微幅等比縮放；若內孔為凹多邊形（`testPoint` 偏於一側），等比縮放可能使另一側頂點反而向外穿出外框。
   - **修補方案**：
     - 在 `makeWireFaces` 的預檢階段將 `circles` 納入幾何交點檢查：**圓與圓相交**（$|d - |r_1 - r_2||$ 與 $d < r_1 + r_2$）及 **圓與線段/圓弧非端點相交** 均主動偵測並拋出清晰中文/英文拓撲交錯錯誤（`P0-07`）。
     - 對 `P2-07` 內孔相切微縮邏輯：若縮放後計算之新頂點仍超出外框邊界（對凹孔或非對稱孔不適用等比縮放），改用對每個內孔頂點計算區域內縮偏移（向多邊形內部法向移動 `2e-4 mm`）並檢驗全部頂點嚴格位於 `outer.polygon` 內；同時審查全庫所有 `makeWireFace(` 單數版呼叫點，確保多外框輪廓無一遺漏（`P2-08`）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 ImportedSolidFeature 聯合型別與 isSolidFeature 支援
│   └── worker-rpc.ts                                       # [EDIT] DAGRecomputeMetadata 新增 featureErrors / featureStatuses
├── store/
│   └── useCadStore.ts                                      # [EDIT] 儲存與同步 featureErrors，提供明確失敗特徵回饋
├── ui/
│   ├── Dialogs/
│   │   ├── OpenFileDialog.tsx                              # [EDIT] STEP 匯入改用 IMPORTED_SOLID 並修正先設檔後寫網格/WCAD 快取回填
│   │   └── ExportDialog.tsx                                # [EDIT] WCAD 匯出傳入 meshPayloads 快取
│   └── LeftPanel/
│       └── FeatureManagerTree.tsx                          # [EDIT] 顯示 DAG 失敗特徵紅色警示標誌與錯誤原因 Tooltip
└── workers/
    ├── cad/
    │   ├── DAGEngine.ts                                    # [EDIT] IMPORTED_SOLID 分支、多 Body 重算與 featureErrors 回報
    │   └── operations/
    │       ├── makePrism.ts                                # [EDIT] DraftAngle 失敗顯式拋錯，嚴禁靜默吞錯退回直壁
    │       └── makeWireFace.ts                             # [EDIT] 相交圓自交/交叉預檢與凹孔相切安全內縮保護
    └── __tests__/
        └── stepImportDagErrorsAndWireFace.occt.test.ts     # [NEW] 真實 OCCT WASM 測試：STEP 匯入重算不消失、失敗特徵錯誤標記、Draft 失敗拋錯、相交雙圓預檢攔截
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `OpenFileDialog` STEP/WCAD 串流與 `FeatureManagerTree` 錯誤標示測試）。
- [ ] `npm run test:occt -- src/workers/__tests__/stepImportDagErrorsAndWireFace.occt.test.ts` 真實 OCCT WASM 測試全數通過。
- [ ] `npm run build` 正式打包零錯誤。
```
