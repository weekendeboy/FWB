# Task 4.2: 方案 A 共享幾何 `AssemblyRenderer`、`PartShapeCache` 與組裝 UI

- **階段**：Phase 4A（最小可行組合與基礎結合）
- **權威設計**：`docs/reports/phase4-assembly-architecture-research.md` §1.2, §5.1
- **範圍與交付**：
  1. `FreeWebCad/src/types/occ.ts` 補齊 `TopoDS_Shape.Located`/`Moved` 選擇性簽章。
  2. `FreeWebCad/src/workers/cad/assembly/PartShapeCache.ts`：OCCT 7.6.2 `TopoDS_TShape` 共享原型快取、`TopLoc_Location` 零拷貝定位、`extractPartEntityCatalog`（平面/圓柱/圓錐/球/直線/圓弧/頂點，含相鄰端面資訊）、標準原型幾何產生器（`box`/`cylinder`/`plateWithHole`），全部暫存經 `OCCTScope` RAII 釋放。
  3. `worker-rpc.ts` / `cad.worker.ts` / `workerPool.ts` 新增組裝原型註冊與釋放 RPC。
  4. `FreeWebCad/src/viewport/AssemblyRenderer.ts`：方案 A 共享 `BufferGeometry` + `MeshBVH` (`indirect: true`)、Material Pool、兩階段 World AABB → BVH 拾取、單實例單面/邊高亮與引用計數 `.dispose()`。
  5. `CADViewport.tsx`、`useViewportPointerInteraction.ts`、`viewportPointerUpHandler.ts` 接入組合模式渲染、拾取與待結合選取。
  6. `InsertComponentDialog.tsx`、`AssemblyManagerTree.tsx`（含 `(f)`/`(-)`/`(+)`/`(?)`）、`LeftDockPanel.tsx`、`AssemblyRibbon.tsx`、`OpenFileDialog.tsx` / `ExportDialog.tsx` `.wcasm` 支援。
- **驗收**：`partShapeCache.occt.test.ts` 與 `assemblyRenderer.test.ts` 100% PASS。
