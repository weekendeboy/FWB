# Task 3.64: 302-1 塑膠瓶瓶身全 UI 與幾何核心技術債清零修復
# File: docs/tasks/task-3.64-exam-302-1-ui-and-kernel-remediation.md

- **所屬階段**：Phase 3 後續品質加固（接續 Task 3.63 之後）
- **任務類型**：UI 狀態回饋／放樣預設截面順序修復 ＋ 幾何核心圓角／薄殼／多輪廓文字布林聯集加速與強健度補強
- **依賴前置**：Task 3.63（`docs/tasks/task-3.63-exam-308-2-loft-coplanar-and-arc-snap-remediation.md`）

---

## 一、任務目標

徹底清除在繪製與驗證 `15200-1060302 1/2 (302-1 塑膠瓶瓶身)` 時浮現之 **4 項技術債**，使 E2E 全 UI 測試無需臨時殼厚補償或超長文字逾時即可穩定通過雙重 STEP 驗收：

1. **DEBT-302-1-01（`LoftPropertyManager` 預設截面順序錯亂修復）**：
   - **問題現象**：模型樹存在多個草圖（如 `草圖1`、`草圖2`、`草圖3`）時，開啟 `LoftPropertyManager` 預設帶入的截面為倒序且跳號（`草圖3` → `草圖1`），導致測試需逐一點擊「移除截面」再重選。
   - **根因修復**：於 `FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx` 修正新建放樣時的預設截面選取邏輯，改為依特徵樹建立順序挑選連續截面（或依序帶入最近兩個/全部草圖且保持正向建立順序）。

2. **DEBT-302-1-02（`StatusBar` 未反映 `useCadStore.isRecomputing` 狀態）**：
   - **問題現象**：CAD Worker 執行長時間布林或文字伸長運算期間，`useCadStore.isRecomputing` 為 `true`，但 `StatusBar.tsx` 未訂閱該狀態而持續顯示「`建模就緒`」。
   - **根因修復**：於 `FreeWebCad/src/ui/StatusBar/StatusBar.tsx` 訂閱 `useCadStore((s) => s.isRecomputing)`，重算期間顯示「`幾何運算中...`」提示與脈衝指示，完成後恢復「`建模就緒`」。

3. **DEBT-302-1-03（`makeFilletChamfer.ts` 與 `makeThickSolid.ts` 在標準順序／複合邊界上之強健度補強）**：
   - **問題現象**：在瓶頸旋轉與瓶底凹槽後執行 `R5` 圓角時，`BRepFilletAPI_MakeFillet` 偶發拋出 `___cxa_is_pointer_type is not defined`；於標準順序執行 `2.00 mm` 薄殼時，`MakeThickSolidByJoin` 對凹槽底面偏移易失效，迫使測試改為先薄殼再切凹槽並以 `2.06 mm` 補償體積。
   - **根因修復**：
     - 於 `makeFilletChamfer.ts` 強化 `BRepFilletAPI_MakeFillet` 的單邊／分批安全嘗試與退化邊防護，避免未捕捉 C++ 例外穿透至 WASM RTTI。
     - 於 `makeThickSolid.ts` 強化 `tryMakeThickSolidWithSanityCheck` 容差與標準幾何順序下之穩健度。

4. **DEBT-302-1-04（`makePrism.ts` 多輪廓文字伸長聯集效能優化）**：
   - **問題現象**：18 字元弧形向量文字（20+ 封閉輪廓）執行 `伸長填料 (合併結果)` 時，`BRepAlgoAPI_Fuse` 逐一與 77+ 面主體布林聯集耗時高達 `180s–360s`。
   - **根因修復**：於 `FreeWebCad/src/workers/cad/operations/makePrism.ts`（及 `booleanOps.ts`）針對多輪廓 `Extrude` 在 `fuse` 之前先將所有獨立文字柱體聚合為 `TopoDS_Compound` 再執行單次 `fuseShapes`，減少重複拓撲求交次數並嚴格由 `OCCTScope` 管理生命週期。

---

## 二、修改與新增檔案邊界

- `docs/tasks/task-3.64-exam-302-1-ui-and-kernel-remediation.md` [NEW]
- `FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx` [EDIT]
- `FreeWebCad/src/ui/StatusBar/StatusBar.tsx` [EDIT]
- `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts` [EDIT]
- `FreeWebCad/src/workers/cad/operations/makeThickSolid.ts` [EDIT]
- `FreeWebCad/src/workers/cad/operations/makePrism.ts` [EDIT]
- `FreeWebCad/src/workers/__tests__/task364BottleKernelAndTextFuse.occt.test.ts` [NEW]
- `FreeWebCad/e2e/exam-302-1-bottle.spec.ts` [EDIT]

---

## 三、驗收標準與 Self-Check Gate

1. `tsc --noEmit` 零型別錯誤。
2. `vitest.occt.config.ts` 執行 `task364BottleKernelAndTextFuse.occt.test.ts` 與 `exam-302-1-headless.occt.test.ts` 全數通過。
3. Playwright 全 UI E2E `e2e/exam-302-1-bottle.spec.ts` 全數通過雙重 STEP 驗收閘門。
4. `vite build` 正式打包零錯誤。
