/**
 * CAD Worker 端 BRep (.brp) 串流還原器
 * File: FreeWebCad/src/workers/cad/io/brepReader.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 第 4.8 節與第 5 節規範：
 * 透過 Emscripten MEMFS 虛擬檔案系統寫入 .brp，呼叫 BRepTools.Read_2 還原 TopoDS_Shape，
 * 透過 tesselateShape 細分並打包 TransferableMeshPayload 回傳。
 * 100% 透過 OCCTScope 與 finally unlink 杜絕記憶體洩漏與虛擬磁區殘留。
 */

import { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { TransferableMeshPayload } from '../../../types/worker-rpc';
import { OCCTScope } from '../OCCTScope';
import { shapeRegistry } from '../ShapeRegistry';
import { ensureCompoundConstructors } from '../operations/makeTransform';
import {
  cloneShapeWithoutTriangulation,
  shapeHasCachedTriangulation,
  tesselateShape,
} from '../operations/tesselate';
import { allocateShortMemfsPath } from './memfsTempPath';

export function readBrepStream(
  oc: OpenCascadeInstance,
  featureId: string,
  brepBuffer: ArrayBuffer | Uint8Array,
  cacheInRegistry: boolean = true
): TransferableMeshPayload {
  const scope = new OCCTScope();
  const tempPath = allocateShortMemfsPath('b', 'brp');

  try {
    ensureCompoundConstructors(oc);
    const uint8 = brepBuffer instanceof Uint8Array ? brepBuffer : new Uint8Array(brepBuffer);
    oc.FS.writeFile(tempPath, uint8);

    const ShapeCtor = oc.TopoDS_Shape ?? oc.TopoDS_Shape_1;
    const BuilderCtor = oc.BRep_Builder ?? oc.BRep_Builder_1;
    if (typeof ShapeCtor !== 'function' || typeof BuilderCtor !== 'function') {
      throw new Error(`OCCT BRep reader constructors unavailable (feature: ${featureId})`);
    }

    // 建構當下立即使用 scope.track() 納入生命週期追蹤，消除異常洩漏空窗期 (P13-SYNTAX-01)
    const rawRestored = scope.track(new ShapeCtor());
    const builder = scope.track(new BuilderCtor());
    const prog =
      typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
        ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
        : undefined;

    const readOk = prog
      ? oc.BRepTools.Read_2(rawRestored, tempPath, builder, prog)
      : oc.BRepTools.Read_2(rawRestored, tempPath, builder);

    if (readOk === false || !rawRestored || (typeof rawRestored.IsNull === 'function' && rawRestored.IsNull())) {
      throw new Error(`無法從 .brp 二進位串流還原實體形體 (feature: ${featureId})`);
    }

    // 嚴格遵守 Exact Mesh-Free B-Rep 不變量：匯入形體若帶有預存三角網格，立即淨化後再註冊
    let exactShape: TopoDS_Shape = rawRestored;
    if (shapeHasCachedTriangulation(oc, rawRestored, scope)) {
      const cleaned = cloneShapeWithoutTriangulation(oc, rawRestored, scope);
      if (cleaned && !cleaned.IsNull()) {
        exactShape = cleaned;
      }
    }

    if (cacheInRegistry) {
      // 成功解析且需存入快取池時，解除 scope 追蹤並交由 shapeRegistry 託管
      scope.untrack(exactShape);
      shapeRegistry.set(featureId, exactShape);
    }

    // 執行細分並輸出零拷貝網格緩衝（tesselateShape 內部自動建立短命 Render Clone）
    return tesselateShape(oc, exactShape, featureId);
  } finally {
    try {
      oc.FS.unlink(tempPath);
    } catch {
      // 確保虛擬檔案被移除，忽略非關鍵例外
    }
    scope.dispose();
  }
}
