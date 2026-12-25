/**
 * 3D 實體特徵參照幾何解析器 (Reference Geometry Resolver)
 * File: FreeWebCad/src/workers/cad/dagReferenceResolver.ts
 *
 * 職責：
 * 1. extractPlaneFromSolidFace: 從 3D 實體平面萃取草圖基準面 (支援反向與偏置)。
 * 2. extractEdgeAxisFromSolid: 從實體邊線 (直線或圓/弧) 萃取旋轉軸心。
 * 3. extractAxisFromSubShapeRef: 從子圖元參照 (FACE 圓柱面 / EDGE) 萃取中心軸。
 * 4. resolveDirectionFromRef: 線性陣列 (LINEAR_PATTERN) 空間向量方向解析器。
 * 5. resolveCircularPatternAxis: 環狀陣列 (CIRCULAR_PATTERN) 旋轉軸心解析器。
 */

import { Vector3D } from '../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  gp_Ax1,
} from '../../types/occ';
import {
  FeatureNode,
  CircularPatternFeature,
  SketchFeature,
  DatumLineFeature,
  CoordinateSystemFeature,
} from '../../types/features';
import {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../types/worker-rpc';
import { SketchLineEntity } from '../../types/sketch';
import {
  SketchPlaneDefinition,
  applySketchPlaneAttachment,
  normalizeVec,
  subVec,
  project2Dto3D,
  rotateVecByQuaternion,
} from '../../utils/sketchPlaneMath';
import { TopoSubShapeRef } from '../../types/tnp';
import { OCCTScope } from './OCCTScope';
import {
  resolveSubShapeRefDetailed,
  type ResolveSubShapeDiagnostics,
  type ResolveSubShapeOptions,
  type ResolveSubShapeResult,
} from './TNPEngine';
import {
  buildSubShapeIndex,
  getSubShape,
} from './operations/tesselate';
import {
  resolveRevolutionAxis,
  RevolutionAxis,
} from './operations/makeRevol';

export type { RevolutionAxis };

function formatTnpCandidateList(diag: ResolveSubShapeDiagnostics): string {
  if (diag.candidates.length === 0) return '';
  const items = diag.candidates.slice(0, 5).map((c) => {
    const cx = Math.round(c.centroid.x * 100) / 100;
    const cy = Math.round(c.centroid.y * 100) / 100;
    const cz = Math.round(c.centroid.z * 100) / 100;
    return `#${c.index}(score=${c.score.toFixed(3)}, c=(${cx},${cy},${cz}))`;
  });
  const suffix = diag.candidates.length > 5 ? ` ...共${diag.candidates.length}項` : '';
  return ` 候選: [${items.join(', ')}${suffix}]`;
}

function buildClassifiedTnpError(
  contextLabel: string,
  ref: TopoSubShapeRef,
  diag: ResolveSubShapeDiagnostics
): Error {
  const candText = formatTnpCandidateList(diag);
  const legacyTag = diag.status === 'DELETED' || diag.status === 'MISSING' ? ' (DANGLING)' : '';
  return new Error(
    `[TNP:${diag.status}]${legacyTag} ${contextLabel} (${ref.persistentId}) 解析失敗：${diag.reason}${candText}`
  );
}

/**
 * 以嚴格四分狀態解析子圖元參照；遇 AMBIGUOUS / DELETED / MISSING 立即拋出分類錯誤，
 * 避免上游特徵錯配並保留無關實體健康狀態。
 */
export function resolveSubShapeRefOrThrow(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  contextLabel: string,
  scope: OCCTScope,
  options?: ResolveSubShapeOptions
): ResolveSubShapeResult {
  const detailed = resolveSubShapeRefDetailed(oc, solid, ref, scope, undefined, options);
  if (detailed.status !== 'MATCHED' || !detailed.result || detailed.result.resolvedShape.IsNull()) {
    throw buildClassifiedTnpError(contextLabel, ref, detailed);
  }
  return detailed.result;
}

/**
 * 解析子圖元參照並展開為索引陣列（支援 CHAIN 分裂多段展開）
 */
export function resolveSubShapeIndices(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  contextLabel: string,
  scope: OCCTScope,
  options?: ResolveSubShapeOptions
): number[] {
  const result = resolveSubShapeRefOrThrow(oc, solid, ref, contextLabel, scope, options);
  if (result.resolvedIndices && result.resolvedIndices.length > 0) {
    return [...result.resolvedIndices];
  }
  return [result.resolvedIndex];
}

export function getEnumNumericValue(
  enumObj: Record<string, unknown> | undefined,
  key: string
): number | undefined {
  if (!enumObj) return undefined;
  const entry = enumObj[key];
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object' && entry !== null && 'value' in entry) {
    const val = (entry as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

/**
 * 從 3D 實體表面萃取草圖基準面
 */
export function extractPlaneFromSolidFace(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  faceIndexOrRef: number | TopoSubShapeRef,
  offsetOrScope?: number | OCCTScope,
  isReversedOrScope?: boolean | OCCTScope,
  maybeScope?: OCCTScope
): SketchPlaneDefinition | null {
  if (!solid || solid.IsNull()) return null;

  let offset = 0;
  let isReversed = false;
  let scope: OCCTScope;
  let ownsScope = false;

  if (offsetOrScope && typeof (offsetOrScope as OCCTScope).track === 'function') {
    scope = offsetOrScope as OCCTScope;
  } else {
    offset = typeof offsetOrScope === 'number' ? offsetOrScope : 0;
    if (isReversedOrScope && typeof (isReversedOrScope as OCCTScope).track === 'function') {
      scope = isReversedOrScope as OCCTScope;
    } else {
      isReversed = Boolean(isReversedOrScope);
      if (maybeScope) {
        scope = maybeScope;
      } else {
        scope = new OCCTScope();
        ownsScope = true;
      }
    }
  }

  try {
    let faceIndex: number;
    if (typeof faceIndexOrRef === 'number') {
      faceIndex = faceIndexOrRef;
    } else {
      const matched = resolveSubShapeRefOrThrow(
        oc,
        solid,
        faceIndexOrRef,
        '表面基準面參照',
        scope
      );
      faceIndex = matched.resolvedIndex;
    }

    const subIndex = buildSubShapeIndex(oc, solid, scope);
    if (faceIndex < 0 || faceIndex >= subIndex.faceCount) return null;

    const faceShape = getSubShape(oc, subIndex, 'FACE', faceIndex);
    const topoFace = scope.track(oc.TopoDS.Face_1(faceShape));
    const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(topoFace, true));
    const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
    const planeVal = getEnumNumericValue(surfEnum, 'GeomAbs_Plane');
    const surfTypeVal = typeof surfAdaptor.GetType === 'function' ? surfAdaptor.GetType()?.value : undefined;

    if (planeVal !== undefined && surfTypeVal !== planeVal) {
      return null; // 非平坦面，拒絕產生平面
    }

    const pln = scope.track(surfAdaptor.Plane());
    const pos = scope.track(pln.Position());
    const loc = scope.track(pos.Location());
    const dir = scope.track(pos.Direction());
    const xDir = scope.track(pos.XDirection());
    const yDir = scope.track(pos.YDirection());

    const isFaceReversed =
      typeof topoFace.Orientation_1 === 'function' &&
      topoFace.Orientation_1() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const normalSign = isFaceReversed ? -1 : 1;

    const basePlane: SketchPlaneDefinition = {
      id: `plane-face-${faceIndex}`,
      name: `Face ${faceIndex}`,
      origin: { x: loc.X(), y: loc.Y(), z: loc.Z() },
      normal: { x: dir.X() * normalSign, y: dir.Y() * normalSign, z: dir.Z() * normalSign },
      xDir: { x: xDir.X(), y: xDir.Y(), z: xDir.Z() },
      yDir: { x: yDir.X(), y: yDir.Y(), z: yDir.Z() },
    };

    if (offset !== 0 || isReversed) {
      return applySketchPlaneAttachment(basePlane, offset, isReversed);
    }
    return basePlane;
  } finally {
    if (ownsScope) {
      scope.dispose();
    }
  }
}

/**
 * 從 3D 實體邊線萃取旋轉軸
 * 僅支援直線 (LINE) 或圓弧/圓 (CIRCLE)
 */
export function extractEdgeAxisFromSolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  edgeRef: TopoSubShapeRef | number,
  scope: OCCTScope
): RevolutionAxis | null {
  if (!solid || solid.IsNull()) return null;
  const subIndex = buildSubShapeIndex(oc, solid, scope);
  let localIndex: number;
  if (typeof edgeRef === 'number') {
    localIndex = edgeRef;
  } else {
    const matched = resolveSubShapeRefOrThrow(
      oc,
      solid,
      edgeRef,
      '邊線軸心參照',
      scope
    );
    localIndex = matched.resolvedIndex;
  }
  if (localIndex < 0 || localIndex >= subIndex.edgeCount) return null;

  const edgeShape = getSubShape(oc, subIndex, 'EDGE', localIndex);
  const topoEdge = scope.track(oc.TopoDS.Edge_1(edgeShape));
  const curveAdaptor = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
  const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;
  const circleVal = getEnumNumericValue(curveEnum, 'GeomAbs_Circle');
  const lineVal = getEnumNumericValue(curveEnum, 'GeomAbs_Line');
  const curveTypeVal = typeof curveAdaptor.GetType === 'function' ? curveAdaptor.GetType()?.value : undefined;

  if (circleVal !== undefined && curveTypeVal === circleVal && typeof curveAdaptor.Circle === 'function') {
    const circ = scope.track(curveAdaptor.Circle());
    const ax = scope.track(circ.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      origin: { x: loc.X(), y: loc.Y(), z: loc.Z() },
      direction: { x: dir.X(), y: dir.Y(), z: dir.Z() },
    };
  }

  if (lineVal !== undefined && curveTypeVal === lineVal) {
    const u1 = curveAdaptor.FirstParameter();
    const u2 = curveAdaptor.LastParameter();
    const p1 = scope.track(curveAdaptor.Value(u1));
    const p2 = scope.track(curveAdaptor.Value(u2));
    const rawDir: Vector3D = {
      x: p2.X() - p1.X(),
      y: p2.Y() - p1.Y(),
      z: p2.Z() - p1.Z(),
    };
    return {
      origin: { x: p1.X(), y: p1.Y(), z: p1.Z() },
      direction: normalizeVec(rawDir),
    };
  }

  return null;
}

/**
 * 從子圖元參照 (FACE / EDGE) 萃取中心旋轉軸
 */
export function extractAxisFromSubShapeRef(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  subShapeRef: TopoSubShapeRef,
  scope: OCCTScope
): RevolutionAxis | null {
  if (!solid || solid.IsNull() || !subShapeRef) return null;
  const subIndex = buildSubShapeIndex(oc, solid, scope);

  if (subShapeRef.subType === 'FACE') {
    const matchedFace = resolveSubShapeRefOrThrow(
      oc,
      solid,
      subShapeRef,
      '表面軸心參照',
      scope
    );
    const faceIndex = matchedFace.resolvedIndex;
    if (faceIndex < 0 || faceIndex >= subIndex.faceCount) return null;
    const faceShape = getSubShape(oc, subIndex, 'FACE', faceIndex);
    const topoFace = scope.track(oc.TopoDS.Face_1(faceShape));
    const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(topoFace, true));
    const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
    const cylVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cylinder');
    const coneVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cone');
    const surfTypeVal = typeof surfAdaptor.GetType === 'function' ? surfAdaptor.GetType()?.value : undefined;

    if (cylVal !== undefined && surfTypeVal === cylVal && typeof surfAdaptor.Cylinder === 'function') {
      const cyl = scope.track(surfAdaptor.Cylinder());
      const ax = scope.track(cyl.Axis());
      const loc = scope.track(ax.Location());
      const dir = scope.track(ax.Direction());
      return {
        origin: { x: loc.X(), y: loc.Y(), z: loc.Z() },
        direction: { x: dir.X(), y: dir.Y(), z: dir.Z() },
      };
    }

    const coneAdaptor = surfAdaptor as unknown as {
      Cone?: () => { Axis?: () => gp_Ax1; delete: () => void };
    };
    if (coneVal !== undefined && surfTypeVal === coneVal && typeof coneAdaptor.Cone === 'function') {
      const cone = scope.track(coneAdaptor.Cone());
      if (typeof cone.Axis === 'function') {
        const ax = scope.track(cone.Axis());
        const loc = scope.track(ax.Location());
        const dir = scope.track(ax.Direction());
        return {
          origin: { x: loc.X(), y: loc.Y(), z: loc.Z() },
          direction: { x: dir.X(), y: dir.Y(), z: dir.Z() },
        };
      }
    }
    return null;
  } else if (subShapeRef.subType === 'EDGE') {
    return extractEdgeAxisFromSolid(oc, solid, subShapeRef, scope);
  }
  return null;
}

/**
 * 線性陣列向量方向解析器
 */
export function resolveDirectionFromRef(
  oc: OpenCascadeInstance,
  ref: string | TopoSubShapeRef | undefined,
  defaultDir: Vector3D,
  allFeatures: FeatureNode[],
  sketchPlanes: Map<string, SketchPlaneDefinition>,
  resolveSolid: (sourceFeatureId: string | undefined) => TopoDS_Shape | null,
  scope: OCCTScope,
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>,
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>
): Vector3D {
  if (!ref) {
    return normalizeVec(defaultDir);
  }

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    if (trimmed === 'axis-x') return { x: 1, y: 0, z: 0 };
    if (trimmed === 'axis-y') return { x: 0, y: 1, z: 0 };
    if (trimmed === 'axis-z') return { x: 0, y: 0, z: 1 };

    // 獨立基準軸 (DatumLine)
    const evalLine = evaluatedDatumLines?.get(trimmed);
    if (evalLine) {
      return normalizeVec(evalLine.direction);
    }
    const datumLineFeat = allFeatures.find(
      (f): f is DatumLineFeature => f.type === 'DATUM_LINE' && f.id === trimmed
    );
    if (datumLineFeat && !datumLineFeat.isSuppressed) {
      return normalizeVec(datumLineFeat.direction);
    }

    // 局部座標系軸向 (${csId}:X | :Y | :Z)
    const csMatch = trimmed.match(/^(.+):(X|Y|Z)$/i);
    if (csMatch) {
      const csId = csMatch[1];
      const axisKey = csMatch[2].toUpperCase();
      const evalCs = evaluatedCoordSystems?.get(csId);
      if (evalCs) {
        const dir =
          axisKey === 'X' ? evalCs.xDir : axisKey === 'Y' ? evalCs.yDir : evalCs.zDir;
        return normalizeVec(dir);
      }
      const csFeat = allFeatures.find(
        (f): f is CoordinateSystemFeature => f.type === 'COORDINATE_SYSTEM' && f.id === csId
      );
      if (csFeat && !csFeat.isSuppressed) {
        const baseAxis =
          axisKey === 'X'
            ? { x: 1, y: 0, z: 0 }
            : axisKey === 'Y'
            ? { x: 0, y: 1, z: 0 }
            : { x: 0, y: 0, z: 1 };
        const dir =
          axisKey === 'X' && csFeat.xDir
            ? csFeat.xDir
            : axisKey === 'Y' && csFeat.yDir
            ? csFeat.yDir
            : axisKey === 'Z' && csFeat.zDir
            ? csFeat.zDir
            : rotateVecByQuaternion(baseAxis, csFeat.placement.rotation);
        return normalizeVec(dir);
      }
    }

    const match = trimmed.match(/^(?:([^:]+):(?:SketchEntity:)?)?([^:]+)$/);
    if (match) {
      const sketchId = match[1];
      const lineId = match[2];
      for (const feat of allFeatures) {
        if (feat.type === 'SKETCH' && (!sketchId || feat.id === sketchId)) {
          const sk = feat as SketchFeature;
          if (sk.entities && lineId in sk.entities) {
            const ent = sk.entities[lineId];
            if (ent.type === 'LINE') {
              const line = ent as SketchLineEntity;
              const plane = sketchPlanes.get(sk.id) ?? sk.plane;
              const p1 = project2Dto3D(line.start, plane);
              const p2 = project2Dto3D(line.end, plane);
              return normalizeVec(subVec(p2, p1));
            }
          }
        }
      }
    }
    return normalizeVec(defaultDir);
  }

  const solid = resolveSolid(ref.sourceFeatureId);
  if (solid && !solid.IsNull()) {
    const axis = extractAxisFromSubShapeRef(oc, solid, ref, scope);
    if (axis) {
      return normalizeVec(axis.direction);
    }
    throw new Error(
      `[TNP:MISSING] 線性陣列方向參照 (${ref.persistentId}) 無法解析出有效方向軸線，請重新選取方向邊線或平面。`
    );
  }

  return normalizeVec(defaultDir);
}

/**
 * 環狀陣列旋轉中心軸解析器
 */
export function resolveCircularPatternAxis(
  oc: OpenCascadeInstance,
  cp: CircularPatternFeature,
  allFeatures: FeatureNode[],
  sketchPlanes: Map<string, SketchPlaneDefinition>,
  resolveSolid: (sourceFeatureId: string | undefined) => TopoDS_Shape | null,
  baseShape: TopoDS_Shape | undefined,
  scope: OCCTScope,
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>,
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>
): RevolutionAxis {
  if (cp.axisSubShapeRef) {
    const solid = resolveSolid(cp.axisSubShapeRef.sourceFeatureId) ?? baseShape;
    if (solid && !solid.IsNull()) {
      const axis = extractAxisFromSubShapeRef(oc, solid, cp.axisSubShapeRef, scope);
      if (axis) return axis;
      throw new Error(
        `[TNP:MISSING] 環狀陣列旋轉軸參照 (${cp.axisSubShapeRef.persistentId}) 無法解析出有效旋轉軸，請重新選取旋轉軸。`
      );
    }
  }

  if (cp.axisRef) {
    const trimmed = cp.axisRef.trim();
    if (trimmed === 'axis-x') return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } };
    if (trimmed === 'axis-y') return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };
    if (trimmed === 'axis-z') return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } };

    return resolveRevolutionAxis(
      oc,
      cp.axisRef,
      undefined,
      undefined,
      baseShape,
      scope,
      allFeatures,
      sketchPlanes,
      evaluatedDatumLines,
      evaluatedCoordSystems
    );
  }

  return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };
}
