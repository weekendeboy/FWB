# Task 4.12｜組件陣列、非破壞性爆炸視圖＋軌跡線、三視圖 BOM 與 `asm.captureInspectionViews`

- **狀態**：`[x]` 已完成並通過 Gate 4.C
- **基線**：`baseline-occt-8.0.2` (`occt-8.0.2-bce8225`)
- **核心交付**：
  - 新增 `FreeWebCad/src/utils/componentPatterns.ts` 與 `ComponentPatternPropertyManager.tsx`（線性 / 圓周 / 特徵驅動陣列與跳過索引；從屬實例設 `isDrivenPatternInstance: true` 排除於 6-DOF 求解器變數）。
  - 新增 `FreeWebCad/src/utils/explodedView.ts`、`ExplodeTrailRenderer.ts`（`LineDashedMaterial` + `.dispose()`）、`ExplodedViewPropertyManager.tsx`，並於 `AssemblyRenderer.ts` 與 `CADViewport.tsx` 實作非破壞性渲染矩陣覆寫（絕不改寫 Store 名義矩陣）。
  - 新增 `FreeWebCad/src/utils/assemblyBom.ts` 與 `AssemblyBomModal.tsx`（`TOP_LEVEL` / `PARTS_ONLY` / `INDENTED`，自動排除抑制件與參考包絡件，支援 UTF-8 BOM CSV / JSON 匯出），掛載於 `AssemblyRibbon.tsx` / `PropertyManager.tsx` / `App.tsx`。
  - 新增 `FreeWebCad/src/utils/viewportCaptureRegistry.ts` 並擴充 `headlessAssemblyBridge.ts`（`asm.captureInspectionViews` 多視角 PNG Base64 輸出與完整 Phase 4C Headless API）。
- **定向測試**：`src/utils/__tests__/patternsExplodeBom.test.ts` **4/4 PASS**、`src/ui/__tests__/shortcutPaletteAndBomUi.test.tsx` **2/2 PASS**。
