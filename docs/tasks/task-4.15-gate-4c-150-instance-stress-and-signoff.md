# Task 4.15｜Gate 4.C — 150 實例壓測、全量閘門與 Phase 4 總驗收簽核

- **狀態**：`[x]` 100% 通過簽核（2026-12-29）
- **OCCT 基線**：`baseline-occt-8.0.2`（`occt-8.0.2-bce8225`、`V8_0_2`、Emscripten `6.0.1`、純 `exnref`、`24.05 MiB` raw / `7.31 MiB` gzip）
- **150 實例（50 獨立零件）壓測結果**：
  - 純 TS 求解／陣列／BOM／爆炸（`src/utils/__tests__/phase4cPerf150.test.ts`）：**PASS** — 靜態中位數 `5.15 ms`、Soft-Target 拖曳 `0.72 ms`、BOM `0.48 ms`、非破壞性爆炸 `0.96 ms`（殘差 `< 1e-9`）。
  - 實核 OCCT 8.0.2（`src/workers/cad/assembly/__tests__/phase4cStress150.occt.test.ts`）：**PASS (428 ms)** — `entryCount=50`、`totalRefCount=150`、`usedZeroCopyLocation=true`、`R1=100.00 MiB`、`R2=100.00 MiB`（≤ `160 MiB` 上限且零增長）。
  - 實機 WebGL Playwright（`e2e/assembly-phase4c-gate4c.spec.ts` Test 4）：**PASS (7.0s)** — `150` 實例 / `50` 獨立原型 / 零 Console 與 WebGL 錯誤。
- **五大品質閘門全量實測**：
  - `tsc --noEmit`：**0 錯誤**
  - 全庫 `vitest run --pool=forks --no-file-parallelism`：**124/124 檔、989/989 tests PASS（78.68s）**（含 `phase1To3SyntaxArchitectureAudit.test.ts` **15/15 PASS**）
  - 全量實核 OCCT 8.0.2 `vitest.occt.config.ts`：**114/114 檔、567/567 tests PASS（452.20s）**
  - Playwright E2E `gate4a` + `gate4b` + `gate4c`：**11/11 PASS（34.1s）**
  - `vite build`：**0 錯誤（2,460 模組，12.74s）**（零 WASM `assembly.worker` **45.62 kB**、`interferenceSandbox.worker` **121.17 kB**）
  - `render-yaml.mjs --check`：**OK**
