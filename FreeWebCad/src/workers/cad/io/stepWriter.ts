/**
 * CAD Worker 端 STEP 檔案輸出器
 * File: FreeWebCad/src/workers/cad/io/stepWriter.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 第 4.8 節規範：
 * 利用 STEPControl_Writer_1 將 B-Rep 實體輸出為標準 STEP AP214 實體檔案。
 * 遵守 OCCTScope RAII 與 MEMFS 虛擬檔案及時 unlink 鐵律。
 */

import { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { DocumentTree } from '../../../types/document';
import { OCCTScope } from '../OCCTScope';
import { createProgressRange } from '../occtCompat';
import { shapeRegistry } from '../ShapeRegistry';
import { allocateShortMemfsPath } from './memfsTempPath';
import { isKernelProfilerEnabled, profileProcedure } from '../profiler';

function extractReturnCode(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function isStepRetDone(oc: OpenCascadeInstance, status: unknown): boolean {
  const doneRaw = oc.IFSelect_ReturnStatus?.IFSelect_RetDone;
  if (doneRaw === undefined && status === undefined) {
    return true;
  }
  if (status === doneRaw) return true;
  const statusVal = extractReturnCode(status);
  const doneVal = extractReturnCode(doneRaw) ?? 1;
  return statusVal === doneVal;
}

export function exportStepFromShapes(
  oc: OpenCascadeInstance,
  shapes: TopoDS_Shape[]
): Uint8Array {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'exportStepFromShapes',
      'STEP_EXPORT',
      'stepWriter',
      () => exportStepFromShapesImpl(oc, shapes),
      {
        inputShapes: shapes,
        params: { shapeCount: shapes.length },
      }
    );
  }
  return exportStepFromShapesImpl(oc, shapes);
}

function exportStepFromShapesImpl(
  oc: OpenCascadeInstance,
  shapes: TopoDS_Shape[]
): Uint8Array {
  if (shapes.length === 0) {
    return new Uint8Array(0);
  }

  const scope = new OCCTScope();
  const tempPath = allocateShortMemfsPath('w', 'stp');

  try {
    const writer = scope.track(new oc.STEPControl_Writer_1());
    const modelType = oc.STEPControl_StepModelType?.STEPControl_AsIs ?? 0;
    let transferredCount = 0;

    for (const shape of shapes) {
      if (shape && (typeof shape.IsNull !== 'function' || !shape.IsNull())) {
        let transferShape = shape;
        if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
          const copyOp = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
          const copied = scope.track(copyOp.Shape());
          if (copied && (typeof copied.IsNull !== 'function' || !copied.IsNull())) {
            transferShape = copied;
          }
        }
        const transProg = createProgressRange(oc, scope);
        const transferStatus = transProg
          ? writer.Transfer(transferShape, modelType, true, transProg)
          : writer.Transfer(transferShape, modelType, true);
        if (!isStepRetDone(oc, transferStatus)) {
          throw new Error(
            `STEPControl_Writer.Transfer failed with status=${String(extractReturnCode(transferStatus) ?? transferStatus)}`
          );
        }
        transferredCount++;
      }
    }

    if (transferredCount === 0) {
      return new Uint8Array(0);
    }

    const writeStatus = writer.Write(tempPath);
    if (!isStepRetDone(oc, writeStatus)) {
      throw new Error(
        `STEPControl_Writer.Write failed for ${tempPath} with status=${String(extractReturnCode(writeStatus) ?? writeStatus)}`
      );
    }
    const stepBytes = oc.FS.readFile(tempPath);
    if (!stepBytes || stepBytes.byteLength === 0) {
      throw new Error(`STEPControl_Writer produced empty STEP output for ${tempPath}`);
    }
    return new Uint8Array(stepBytes);
  } finally {
    try {
      oc.FS.unlink(tempPath);
    } catch {
      // 確保暫存檔移除
    }
    scope.dispose();
  }
}

export function exportStepFromDoc(
  oc: OpenCascadeInstance,
  doc: DocumentTree
): Uint8Array {
  const shapesToExport: TopoDS_Shape[] = [];

  for (const body of doc.bodies) {
    if (body.tipFeatureId) {
      const tipShape = shapeRegistry.get(body.tipFeatureId);
      if (tipShape && (typeof tipShape.IsNull !== 'function' || !tipShape.IsNull())) {
        shapesToExport.push(tipShape);
        continue;
      }
    }

    // 若 tipFeature 未快取，依序尋找該 body 內最後一個可用的特徵形體
    for (let i = body.features.length - 1; i >= 0; i--) {
      const feat = body.features[i];
      const shape = shapeRegistry.get(feat.id);
      if (shape && (typeof shape.IsNull !== 'function' || !shape.IsNull())) {
        shapesToExport.push(shape);
        break;
      }
    }
  }

  return exportStepFromShapes(oc, shapesToExport);
}
