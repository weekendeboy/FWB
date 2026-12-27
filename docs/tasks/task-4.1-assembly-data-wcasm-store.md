# Task 4.1: 組合件資料契約、自包含 `.wcasm` ZIP、三色 DFS 環保護與 `useAssemblyStore`

- **階段**：Phase 4A（最小可行組合與基礎結合）
- **權威設計**：`docs/reports/phase4-assembly-architecture-research.md` §1.1
- **範圍與交付**：
  1. 擴充 `FreeWebCad/src/types/assembly.ts`（相容既有型別）：新增 8 大標準結合（含 `TANGENT`）、`InstanceLoadState`、`InstanceDofStatus`、`MateAlignment`、`MateSolveStatus`、`AssemblyDatumEntity`、`AssemblyPartPrototype`、`AssemblySubAssemblyNode`、`AssemblyDocument`、DOF 報告與 Solver IPC 契約。
  2. `FreeWebCad/src/types/io.ts` 新增 `'WCASM'`。
  3. `FreeWebCad/src/utils/assemblyMath.ts`：純 TS `Float64` 右手 Y-up 剛體變換工具（四元數正規化、矩陣轉換、正交基底、包圍盒變換、位姿誤差）。
  4. `FreeWebCad/src/io/wcasm/sha256.ts`、`assemblyDagGuard.ts`、`WCASMWriter.ts`、`WCASMReader.ts`：基於 `fflate` 之內容尋址自包含 ZIP（`manifest.json` / `assembly.json` / `subassemblies/*.json` / `parts/<sha256>.wcad` / `cache/<sha256>.mesh.bin` + `.entities.json` / `.brep.bin`）與標準三色 DFS 循環參照阻斷。
  5. 擴充 `FreeWebCad/src/store/useAssemblyStore.ts`：支援原型快取、實例固定/浮動/抑制/顯隱/著色、批次矩陣更新、結合管理與求解結果狀態。
- **驗收**：`src/io/__tests__/wcasm.test.ts` 與 `src/store/__tests__/useAssemblyStore.test.ts` 100% PASS（20 實例共用 5 零件僅 5 份 `.wcad`、位姿往返誤差 `< 1e-6 mm`、2/3 層環 100% 攔截）。
