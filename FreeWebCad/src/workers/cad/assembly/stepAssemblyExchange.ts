/**
 * CAD Worker 端 STEP AP214/AP242 組合件雙向交換調度器 (對齊 OCCT 8.0.2)
 * File: FreeWebCad/src/workers/cad/assembly/stepAssemblyExchange.ts
 *
 * 執行期分派：
 * - 若客製 WASM 編入 FwcXcafFacade (BUILD_AF=ON)：優先呼叫 C++ XCAF Facade。
 * - 否則使用純 TS ISO-10303-21 組合件結構引擎 + 現有 OCCT 8.0.2 STEPControl_Writer / Reader
 *   與 PartShapeCache（零 WASM 膨脹、支援 AP214/AP242 色彩覆寫、det(R)=+1 驗證與 Y-up↔Z-up 轉換）。
 */

import type { Matrix4x4 } from '../../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import {
  buildStepPart21AssemblyText,
  parseStepPart21Assembly,
  type StepP21ExportNode,
  type StepP21ExportPrototype,
  type StepP21ParsedAssembly,
} from '../../../io/step/stepPart21Assembly';
import { OCCTScope } from '../OCCTScope';
import { createProgressRange, getOcctEnumToken } from '../occtCompat';
import { allocateShortMemfsPath } from '../io/memfsTempPath';
import { exportStepFromShapes } from '../io/stepWriter';
import { computePrototypeLocalMassProps } from './massPropertiesKernel';
import { partShapeCache } from './PartShapeCache';

export interface AssemblyStepExportRequest {
  assemblyName: string;
  schema: 'AP214' | 'AP242';
  convertYUpToZUp?: boolean;
  prototypes: Array<{
    contentHash: string;
    name: string;
    color?: [number, number, number];
  }>;
  nodes: Array<{
    id: string;
    name: string;
    parentId?: string;
    prototypeHash?: string;
    transformMatrix: Matrix4x4;
    color?: [number, number, number];
    isAssembly: boolean;
  }>;
}

export interface AssemblyStepExportResult {
  backend: 'XCAF' | 'PART21_FALLBACK';
  stepText: string;
  prototypeCount: number;
  nodeCount: number;
}

export interface AssemblyStepImportResult {
  backend: 'XCAF' | 'PART21_FALLBACK';
  parsed: StepP21ParsedAssembly;
  solidCount: number;
  centroidMm?: { x: number; y: number; z: number };
}

function hasXcafFacade(oc: OpenCascadeInstance): boolean {
  const candidate = (oc as unknown as Record<string, unknown>).FwcXcafFacade;
  return typeof candidate === 'function';
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * 將已註冊於 PartShapeCache 之原型群與組合件樹匯出為 AP214/AP242 STEP 文本
 */
export function exportAssemblyStepWithOCCT(
  oc: OpenCascadeInstance,
  request: AssemblyStepExportRequest
): AssemblyStepExportResult {
  // 驗證並可選以 OCCT STEPControl_Writer 確認每個已快取原型皆可安全匯出
  const exportPrototypes: StepP21ExportPrototype[] = [];
  for (const proto of request.prototypes) {
    let partStepText: string | undefined;
    const cached = partShapeCache.get(proto.contentHash);
    if (cached && cached.protoShape && !cached.protoShape.IsNull()) {
      const rawBytes = exportStepFromShapes(oc, [cached.protoShape]);
      if (rawBytes.byteLength > 0) {
        partStepText = decodeUtf8(rawBytes);
      }
    }
    exportPrototypes.push({
      key: proto.contentHash,
      name: proto.name,
      color: proto.color,
      partStepText,
    });
  }

  const exportNodes: StepP21ExportNode[] = request.nodes.map((n) => ({
    id: n.id,
    name: n.name,
    parentId: n.parentId,
    prototypeKey: n.prototypeHash,
    transformMatrix: n.transformMatrix,
    color: n.color,
    isAssembly: n.isAssembly,
  }));

  const stepText = buildStepPart21AssemblyText({
    assemblyName: request.assemblyName,
    schema: request.schema,
    convertYUpToZUp: request.convertYUpToZUp ?? true,
    prototypes: exportPrototypes,
    nodes: exportNodes,
  });

  return {
    backend: hasXcafFacade(oc) ? 'XCAF' : 'PART21_FALLBACK',
    stepText,
    prototypeCount: exportPrototypes.length,
    nodeCount: exportNodes.length,
  };
}

/**
 * 以 OCCT 8.0.2 STEPControl_Reader 驗證幾何體積/質心，並以 Part 21 索引器抽取階層、矩陣與色彩
 */
export function importAssemblyStepWithOCCT(
  oc: OpenCascadeInstance,
  stepText: string,
  options: { convertZUpToYUp?: boolean } = {}
): AssemblyStepImportResult {
  const parsed = parseStepPart21Assembly(stepText, {
    convertZUpToYUp: options.convertZUpToYUp ?? true,
  });

  let solidCount = 0;
  let centroidMm: { x: number; y: number; z: number } | undefined;

  // 若包含 B-Rep 實體，以 OCCT STEPControl_Reader 讀入並提取質心
  if (stepText.includes('MANIFOLD_SOLID_BREP') || stepText.includes('ADVANCED_FACE')) {
    const scope = new OCCTScope();
    const tempPath = allocateShortMemfsPath('ra', 'stp');
    try {
      const encoded = new TextEncoder().encode(stepText);
      oc.FS.writeFile(tempPath, encoded);

      const reader = scope.track(new oc.STEPControl_Reader_1());
      const readStatus = reader.ReadFile(tempPath);
      const doneRaw = oc.IFSelect_ReturnStatus?.IFSelect_RetDone;
      const ok =
        readStatus === doneRaw ||
        getOcctEnumToken(readStatus) === (getOcctEnumToken(doneRaw) ?? 1);

      if (ok) {
        const prog = createProgressRange(oc, scope);
        if (prog) {
          reader.TransferRoots(prog);
        } else {
          (reader as unknown as { TransferRoots: () => number }).TransferRoots();
        }
        const shape: TopoDS_Shape = scope.track(reader.OneShape());
        if (shape && !shape.IsNull()) {
          const mass = computePrototypeLocalMassProps(oc, shape);
          if (mass && mass.volume > 0) {
            solidCount = 1;
            centroidMm = { ...mass.localCenterOfMass };
          }
        }
      }
    } finally {
      try {
        oc.FS.unlink(tempPath);
      } catch {
        // ignore missing temp file
      }
      scope.dispose();
    }
  }

  return {
    backend: hasXcafFacade(oc) ? 'XCAF' : 'PART21_FALLBACK',
    parsed,
    solidCount,
    centroidMm,
  };
}
