/**
 * Headless Geometry Transaction Pipeline — 驗證後安全匯出（STEP / Binary STL）
 * File: FreeWebCad/src/workers/cad/headless/exportVerified.ts
 *
 * 嚴格隔離鐵律：
 * - 絕不呼叫會讀取 UI 全域 shapeRegistry 的 exportStepFromDoc / exportStlFromDoc。
 * - 一律先執行 extractBRepEvidence + evaluateEvidenceGate；未通過時絕不呼叫底層 writer。
 * - 直接呼叫 exportStepFromShapes(oc, [shape]) 與 exportValidatedStlFromShapes(oc, [...], linearDeflection)。
 */

import type { DocumentTree } from '../../../types/document';
import type { BRepEvidenceReport, HeadlessErrorCode } from '../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import {
  writeGlbFromMeshEntries,
  writeObjFromMeshEntries,
} from '../../../io/mesh/meshExportWriters';
import { WCADWriter } from '../../../io/wcad/WCADWriter';
import { exportStepFromShapes } from '../io/stepWriter';
import {
  StlExportValidationError,
  exportValidatedStlFromShapes,
  verifyAndTesselateShapeForStl,
} from '../io/stlWriter';
import {
  evaluateEvidenceGate,
  extractBRepEvidence,
  type EvidenceGateRules,
} from './brepEvidence';

export const DEFAULT_EXPORT_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

export interface HeadlessExportFailure {
  ok: false;
  errorCode: HeadlessErrorCode;
  message: string;
  evidence?: BRepEvidenceReport;
}

export type HeadlessStepExportResult =
  | {
      ok: true;
      data: Uint8Array;
      evidence: BRepEvidenceReport;
    }
  | HeadlessExportFailure;

export type HeadlessStlExportResult =
  | {
      ok: true;
      data: ArrayBuffer;
      evidence: BRepEvidenceReport;
    }
  | HeadlessExportFailure;

export type HeadlessObjExportResult =
  | {
      ok: true;
      data: Uint8Array;
      text: string;
      vertexCount: number;
      triangleCount: number;
      evidence: BRepEvidenceReport;
    }
  | HeadlessExportFailure;

export type HeadlessGlbExportResult =
  | {
      ok: true;
      data: ArrayBuffer;
      vertexCount: number;
      triangleCount: number;
      evidence: BRepEvidenceReport;
    }
  | HeadlessExportFailure;

export interface ExportVerifiedWCADOptions {
  includeMeshCache?: boolean;
  application?: string;
  rules?: EvidenceGateRules;
}

export type HeadlessWcadExportResult =
  | {
      ok: true;
      data: Uint8Array;
      evidence: BRepEvidenceReport;
    }
  | HeadlessExportFailure;

function isShapeMissing(shape: TopoDS_Shape | null | undefined): shape is null | undefined {
  return !shape || (typeof shape.IsNull === 'function' && shape.IsNull());
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

/**
 * 針對單一 B-Rep shape 先通過 B-Rep Evidence Gate，再以隔離模式匯出標準 STEP AP214 位元組。
 */
export function exportVerifiedSTEP(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  rules?: EvidenceGateRules
): HeadlessStepExportResult {
  if (isShapeMissing(shape)) {
    return {
      ok: false,
      errorCode: 'BASE_SOLID_MISSING',
      message: 'Cannot export STEP: no valid solid shape is available.',
    };
  }

  const evidence = extractBRepEvidence(oc, shape);
  const gate = evaluateEvidenceGate(evidence, rules ?? DEFAULT_EXPORT_EVIDENCE_GATE_RULES);
  if (!gate.passed) {
    return {
      ok: false,
      errorCode: 'EVIDENCE_GATE_FAILED',
      message: `STEP export blocked by evidence gate: ${gate.failedChecks.join(', ')}`,
      evidence,
    };
  }

  try {
    const data = exportStepFromShapes(oc, [shape]);
    if (data.byteLength === 0) {
      return {
        ok: false,
        errorCode: 'KERNEL_EXECUTION_FAILED',
        message: 'STEP export produced empty output.',
        evidence,
      };
    }
    return { ok: true, data, evidence };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'KERNEL_EXECUTION_FAILED',
      message: `STEP export failed: ${formatErrorMessage(err)}`,
      evidence,
    };
  }
}

/**
 * 針對單一 B-Rep shape 先通過 B-Rep Evidence Gate，再以隔離模式匯出雙重驗證 Binary STL。
 */
export function exportVerifiedSTL(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  featureId: string,
  linearDeflection: number = 0.1,
  rules?: EvidenceGateRules
): HeadlessStlExportResult {
  if (isShapeMissing(shape)) {
    return {
      ok: false,
      errorCode: 'BASE_SOLID_MISSING',
      message: 'Cannot export STL: no valid solid shape is available.',
    };
  }

  if (!Number.isFinite(linearDeflection) || linearDeflection <= 0) {
    return {
      ok: false,
      errorCode: 'PRECHECK_FAILED',
      message: `Invalid linearDeflection (${String(linearDeflection)}): must be a finite positive number.`,
    };
  }

  const evidence = extractBRepEvidence(oc, shape);
  const gate = evaluateEvidenceGate(evidence, rules ?? DEFAULT_EXPORT_EVIDENCE_GATE_RULES);
  if (!gate.passed) {
    return {
      ok: false,
      errorCode: 'EVIDENCE_GATE_FAILED',
      message: `STL export blocked by evidence gate: ${gate.failedChecks.join(', ')}`,
      evidence,
    };
  }

  try {
    const data = exportValidatedStlFromShapes(
      oc,
      [{ featureId, solidKey: featureId, shape }],
      linearDeflection
    );
    return { ok: true, data, evidence };
  } catch (err) {
    if (err instanceof StlExportValidationError) {
      return {
        ok: false,
        errorCode: 'EVIDENCE_GATE_FAILED',
        message: err.message,
        evidence,
      };
    }
    return {
      ok: false,
      errorCode: 'KERNEL_EXECUTION_FAILED',
      message: `STL export failed: ${formatErrorMessage(err)}`,
      evidence,
    };
  }
}

/**
 * 針對單一 B-Rep shape 先通過 B-Rep Evidence Gate，再匯出 Wavefront OBJ。
 */
export function exportVerifiedOBJ(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  featureId: string,
  linearDeflection: number = 0.1,
  partName?: string,
  rules?: EvidenceGateRules
): HeadlessObjExportResult {
  if (isShapeMissing(shape)) {
    return {
      ok: false,
      errorCode: 'BASE_SOLID_MISSING',
      message: 'Cannot export OBJ: no valid solid shape is available.',
    };
  }

  if (!Number.isFinite(linearDeflection) || linearDeflection <= 0) {
    return {
      ok: false,
      errorCode: 'PRECHECK_FAILED',
      message: `Invalid linearDeflection (${String(linearDeflection)}): must be a finite positive number.`,
    };
  }

  const evidence = extractBRepEvidence(oc, shape);
  const gate = evaluateEvidenceGate(evidence, rules ?? DEFAULT_EXPORT_EVIDENCE_GATE_RULES);
  if (!gate.passed) {
    return {
      ok: false,
      errorCode: 'EVIDENCE_GATE_FAILED',
      message: `OBJ export blocked by evidence gate: ${gate.failedChecks.join(', ')}`,
      evidence,
    };
  }

  try {
    const payload = verifyAndTesselateShapeForStl(
      oc,
      { featureId, solidKey: featureId, shape },
      linearDeflection
    );
    const out = writeObjFromMeshEntries([
      {
        name: partName ?? featureId,
        mesh: payload,
      },
    ]);
    return {
      ok: true,
      data: out.bytes,
      text: out.text,
      vertexCount: out.vertexCount,
      triangleCount: out.triangleCount,
      evidence,
    };
  } catch (err) {
    if (err instanceof StlExportValidationError) {
      return {
        ok: false,
        errorCode: 'EVIDENCE_GATE_FAILED',
        message: err.message,
        evidence,
      };
    }
    return {
      ok: false,
      errorCode: 'EXPORT_FAILED',
      message: `OBJ export failed: ${formatErrorMessage(err)}`,
      evidence,
    };
  }
}

/**
 * 針對單一 B-Rep shape 先通過 B-Rep Evidence Gate，再匯出 glTF 2.0 二進位 GLB。
 */
export function exportVerifiedGLB(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  featureId: string,
  linearDeflection: number = 0.1,
  partName?: string,
  rules?: EvidenceGateRules
): HeadlessGlbExportResult {
  if (isShapeMissing(shape)) {
    return {
      ok: false,
      errorCode: 'BASE_SOLID_MISSING',
      message: 'Cannot export GLB: no valid solid shape is available.',
    };
  }

  if (!Number.isFinite(linearDeflection) || linearDeflection <= 0) {
    return {
      ok: false,
      errorCode: 'PRECHECK_FAILED',
      message: `Invalid linearDeflection (${String(linearDeflection)}): must be a finite positive number.`,
    };
  }

  const evidence = extractBRepEvidence(oc, shape);
  const gate = evaluateEvidenceGate(evidence, rules ?? DEFAULT_EXPORT_EVIDENCE_GATE_RULES);
  if (!gate.passed) {
    return {
      ok: false,
      errorCode: 'EVIDENCE_GATE_FAILED',
      message: `GLB export blocked by evidence gate: ${gate.failedChecks.join(', ')}`,
      evidence,
    };
  }

  try {
    const payload = verifyAndTesselateShapeForStl(
      oc,
      { featureId, solidKey: featureId, shape },
      linearDeflection
    );
    const out = writeGlbFromMeshEntries([
      {
        name: partName ?? featureId,
        mesh: payload,
      },
    ]);
    return {
      ok: true,
      data: out.buffer,
      vertexCount: out.vertexCount,
      triangleCount: out.triangleCount,
      evidence,
    };
  } catch (err) {
    if (err instanceof StlExportValidationError) {
      return {
        ok: false,
        errorCode: 'EVIDENCE_GATE_FAILED',
        message: err.message,
        evidence,
      };
    }
    return {
      ok: false,
      errorCode: 'EXPORT_FAILED',
      message: `GLB export failed: ${formatErrorMessage(err)}`,
      evidence,
    };
  }
}

/**
 * 針對 tipShape 先通過 B-Rep Evidence Gate，再透過 WCADWriter.serialize 匯出無網格快取之原生 .wcad 參數化專案檔。
 */
export function exportVerifiedWCAD(
  oc: OpenCascadeInstance,
  doc: DocumentTree,
  tipShape: TopoDS_Shape | null | undefined,
  options?: ExportVerifiedWCADOptions
): HeadlessWcadExportResult {
  if (isShapeMissing(tipShape)) {
    return {
      ok: false,
      errorCode: 'BASE_SOLID_MISSING',
      message: 'Cannot export WCAD: no valid solid shape is available.',
    };
  }

  const evidence = extractBRepEvidence(oc, tipShape);
  const gate = evaluateEvidenceGate(evidence, options?.rules ?? DEFAULT_EXPORT_EVIDENCE_GATE_RULES);
  if (!gate.passed) {
    return {
      ok: false,
      errorCode: 'EVIDENCE_GATE_FAILED',
      message: `WCAD export blocked by evidence gate: ${gate.failedChecks.join(', ')}`,
      evidence,
    };
  }

  try {
    const data = WCADWriter.serialize(
      doc,
      [],
      { application: options?.application ?? 'FreeWebCad-Headless' },
      { includeMeshCache: false }
    );
    if (data.byteLength === 0) {
      return {
        ok: false,
        errorCode: 'KERNEL_EXECUTION_FAILED',
        message: 'WCAD export produced empty output.',
        evidence,
      };
    }
    return { ok: true, data, evidence };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'KERNEL_EXECUTION_FAILED',
      message: `WCAD export failed: ${formatErrorMessage(err)}`,
      evidence,
    };
  }
}
