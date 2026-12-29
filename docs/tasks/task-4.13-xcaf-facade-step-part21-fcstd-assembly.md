# Task 4.13｜守衛式 C++ XCAF Facade、STEP AP214/AP242 組合件雙向交換與 `.FCStd` 組合件匯入

- **狀態**：`[x]` 已完成並通過 Gate 4.C
- **基線**：`baseline-occt-8.0.2` (`occt-8.0.2-bce8225`, `BUILD_AF=OFF` 預設維持不變)
- **核心交付**：
  - 於 `tools/occt-custom-build/FwcKernelFacade.hpp` 加入 `#if __has_include(<STEPCAFControl_Reader.hxx>)` 守衛式 `FwcXcafFacade`（延遲 dirty-flag `UpdateAssemblies()`、`det(R)=+1` 校驗、AP214/AP242 schema），於 `.github/workflows/build-occt-wasm.yml` 新增預設 `false` 的 `build_af` 手動參數，並透過 `render-yaml.mjs --sync/--check` 保持嚴格同步。
  - 新增純 TS ISO-10303-21 單趟索引解析與高速合成器 `FreeWebCad/src/io/step/stepPart21Assembly.ts`（支援複雜實體 `#id=(...)` 解析、`OVER_RIDING_STYLED_ITEM` 色彩覆寫、`det(R)=+1` 剛體檢查與 Y-up ↔ Z-up `Rx(±90°)` 轉換，1,000 元件批次合成 `< 100 ms`）。
  - 新增 Worker 調度器 `FreeWebCad/src/workers/cad/assembly/stepAssemblyExchange.ts` 並掛載 `exportAssemblyStep` / `importAssemblyStep` RPC（`worker-rpc.ts` / `cad.worker.ts`）。
  - 新增 `FreeWebCad/src/io/fcstd/FCStdAssemblyImporter.ts`（支援 `Assembly::AssemblyObject`、`App::Part`、`App::Link`、`ElementCount` 陣列、`ColoredElements`、`GroundedJoint`、`Assembly::JointObject` 映射與 Z-up → Y-up 轉換）。
- **驗證**：`src/io/__tests__/fcstdAssemblyAndParametric.test.ts` **4/4 PASS**、`src/workers/cad/assembly/__tests__/stepAssemblyExchange.occt.test.ts`（實核 OCCT 8.0.2）**2/2 PASS (221 ms)**（5 組彩色 AP214/AP242 往返誤差 `< 1e-3 mm`、色彩無損、1,000 元件 `< 1s`）。
