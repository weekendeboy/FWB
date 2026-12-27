/**
 * Headless Geometry Transaction Pipeline — 唯讀拓撲與持久參照檢視器
 * File: FreeWebCad/src/workers/cad/headless/modelInspector.ts
 *
 * 重用 buildSubShapeIndex、createTopoSubShapeRef 與 extractBRepEvidence，
 * 於單一 OCCTScope 內產生純 JSON 往返無失真之模型摘要，絕不釋放傳入 shape。
 */

import type {
  BRepEvidenceReport,
  HeadlessModelInspectionOptions,
  HeadlessTopoSubShapeSummary,
} from '../../../types/headless';
import type { Vector3D } from '../../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';
import { createTopoSubShapeRef } from '../TNPEngine';
import { buildSubShapeIndex } from '../operations/tesselate';
import { extractBRepEvidence } from './brepEvidence';

export interface SolidTopologyInspection {
  evidence?: BRepEvidenceReport;
  faceCount: number;
  edgeCount: number;
  faces: HeadlessTopoSubShapeSummary[];
  edges: HeadlessTopoSubShapeSummary[];
  truncatedFaces: boolean;
  truncatedEdges: boolean;
}

function sanitizeFiniteNumber(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Object.is(value, -0) ? 0 : value;
}

function sanitizeVector3(vec: Vector3D): Vector3D {
  return {
    x: sanitizeFiniteNumber(vec.x),
    y: sanitizeFiniteNumber(vec.y),
    z: sanitizeFiniteNumber(vec.z),
  };
}

function normalizeLimit(limit: number | undefined, total: number): number {
  if (limit === undefined) return total;
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(total, Math.floor(limit));
}

/**
 * 擷取單一實體之純 JSON 面/邊拓撲摘要與持久參照 ID（標準格式 `${sourceFeatureId}:${subType}:${localIndex}`）。
 * 絕不呼叫傳入 `shape.delete()`；所有暫存 OCCT 物件均由本地 OCCTScope 在 finally 釋放。
 */
export function inspectSolidTopology(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  sourceFeatureId: string,
  options?: HeadlessModelInspectionOptions
): SolidTopologyInspection {
  if (!shape || shape.IsNull()) {
    const includeEvidence = options?.includeEvidence !== false;
    return {
      ...(includeEvidence ? { evidence: extractBRepEvidence(oc, shape) } : {}),
      faceCount: 0,
      edgeCount: 0,
      faces: [],
      edges: [],
      truncatedFaces: false,
      truncatedEdges: false,
    };
  }

  const scope = new OCCTScope();
  try {
    const subIndex = buildSubShapeIndex(oc, shape, scope);
    const faceCount = subIndex.faceCount;
    const edgeCount = subIndex.edgeCount;

    const faceLimit = normalizeLimit(options?.maxFaces, faceCount);
    const edgeLimit = normalizeLimit(options?.maxEdges, edgeCount);

    const faces: HeadlessTopoSubShapeSummary[] = [];
    for (let i = 0; i < faceLimit; i += 1) {
      const ref = createTopoSubShapeRef(
        oc,
        shape,
        'FACE',
        i,
        sourceFeatureId,
        `${sourceFeatureId}:FACE`,
        scope,
        { status: 'MATCHED' }
      );
      const fp = ref.fingerprint;
      const summary: HeadlessTopoSubShapeSummary = {
        localIndex: i,
        persistentId: ref.persistentId,
        subType: 'FACE',
        areaOrLength: sanitizeFiniteNumber(fp.areaOrLength),
        centroid: sanitizeVector3(fp.centroid),
      };
      if (fp.surfaceType !== undefined) {
        summary.surfaceType = fp.surfaceType;
      }
      if (fp.normalOrDirection !== undefined) {
        summary.normalOrDirection = sanitizeVector3(fp.normalOrDirection);
      }
      faces.push(summary);
    }

    const edges: HeadlessTopoSubShapeSummary[] = [];
    for (let i = 0; i < edgeLimit; i += 1) {
      const ref = createTopoSubShapeRef(
        oc,
        shape,
        'EDGE',
        i,
        sourceFeatureId,
        `${sourceFeatureId}:EDGE`,
        scope,
        { status: 'MATCHED' }
      );
      const fp = ref.fingerprint;
      const summary: HeadlessTopoSubShapeSummary = {
        localIndex: i,
        persistentId: ref.persistentId,
        subType: 'EDGE',
        areaOrLength: sanitizeFiniteNumber(fp.areaOrLength),
        centroid: sanitizeVector3(fp.centroid),
      };
      if (fp.curveType !== undefined) {
        summary.curveType = fp.curveType;
      }
      if (fp.normalOrDirection !== undefined) {
        summary.normalOrDirection = sanitizeVector3(fp.normalOrDirection);
      }
      edges.push(summary);
    }

    const includeEvidence = options?.includeEvidence !== false;
    const evidence = includeEvidence ? extractBRepEvidence(oc, shape) : undefined;

    return {
      ...(evidence ? { evidence } : {}),
      faceCount,
      edgeCount,
      faces,
      edges,
      truncatedFaces: faceLimit < faceCount,
      truncatedEdges: edgeLimit < edgeCount,
    };
  } finally {
    scope.dispose();
  }
}
