# Task 4.11｜多層子組裝（Rigid/Flexible）、Lightweight 自動升級與跨零件三級 TNP

- **狀態**：`[x]` 已完成並通過 Gate 4.C
- **基線**：`baseline-occt-8.0.2` (`occt-8.0.2-bce8225`, pure `exnref`)
- **核心交付**：
  - 擴充 `FreeWebCad/src/types/assembly.ts` 與 `FreeWebCad/src/store/useAssemblyStore.ts`（`parentSubAssemblyId`、`isDrivenPatternInstance`、`isReferenceEnvelope`、`configurationId`、TNP Tier 欄位與 `rebindMateContext`）。
  - 新增 `FreeWebCad/src/utils/subAssemblyHierarchy.ts`：`instancePath`、`M_world = Π M_local`、2/3 層 DAG 循環攔截（複用三色 DFS），以及 `projectSubAssembliesForSolver`（`RIGID` 合成虛擬 `LOCK` 交由 RCR 折疊；`FLEXIBLE` 暴露內部機構聯動）。
  - 新增 `FreeWebCad/src/utils/crossPartTnpRepair.ts`：三級跨零件 TNP（Tier 1 精確 ID、Tier 2 幾何指紋加權相似度 `> 0.90` 黃色提醒、Tier 3 保留 `cachedLocalDatum` 凍結 `(?)` 絕不刪 Mate 或零件飛散）與一鍵重綁。
  - 更新 `assemblyController.ts`（`loadFromWCASM(..., { lightweight: true })`、`ensureInstancesResolved` 於干涉／STEP 匯出自動升級）、`AssemblyManagerTree.tsx`（`Rigid`/`Flex` 切換、`LW` 標記、`⚠` / `(?) 重綁` 按鈕）與 `MatePropertyManager.tsx`（重綁模式提示列）。
- **定向測試**：`src/utils/__tests__/subAssemblyAndTnp.test.ts` **4/4 PASS**。
