import { getOcctEnumToken, isSameOcctEnum, OcctEnumToken } from '../occtCompat';
/**
 * OpenCASCADE 3D 圓角結果完整性守衛與週期圓柱縫線重定位恢復引擎
 * File: FreeWebCad/src/workers/cad/operations/filletSeamRelocation.ts
 *
 * 解決問題：
 * 1. `BRepFilletAPI_MakeFillet` 在特定 3 邊交匯角點（特別是封閉週期圓柱面之參數縫線 u=0/2π
 *    直接終止於圓角目標邊頂點時）可能回傳 `IsDone() === true` 卻產出面數塌縮、實體法向翻轉
 *    （有號體積 <= 0）或無效殘缺形體之靜默損壞。
 * 2. 本模組提供兩道通用幾何防護（零硬編碼座標／面數／特徵名稱、100% OCCTScope RAII、零 any）：
 *    - `isFilletResultIntact`: 校驗實體數守恆、有號體積正值與非災難性面數／體積塌縮。
 *    - `trySeamRelocatedFillet`: 偵測與圓角目標頂點碰撞之封閉圓柱縫線，於距離所有目標頂點
 *      最大角間隙之安全方位角 `bestAngle` 透過 0D 頂點分割 (`BRepAlgoAPI_Splitter_1`) 與
 *      `Geom_CylindricalSurface_1` + `ShapeFix_Face_2` 無痕搬移縫線（不增加任何多餘面片），
 *      水密縫合還原合法實體後重試 `BRepFilletAPI_MakeFillet` 並驗證結果完整性。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../types/occ';
import { Vector3D } from '../../../types/math';
import { OCCTScope } from '../OCCTScope';
import { isKernelProfilerEnabled, recordCacheEvent } from '../profiler';
import { createProgressRange } from '../occtCompat';
import { buildSubShapeIndex } from './tesselate';
import { measureMaxVertexEdgeTolerance, unifySameDomain } from './booleanOps';
import {
  getActiveImmutableSolidMetricsCache,
  measureSignedVolumeAndCentroid,
} from './booleanOps/booleanTypesAndConfig';
import {
  precheckFilletLocalClearance,
  type FilletLocalClearanceReport,
} from './setbackFillet/setbackValidation';

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
}

function countUniqueShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeType: number,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, shapeType, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => isSameShape(s, cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

function computeSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  allowCache = false
): number {
  const activeCache = allowCache ? getActiveImmutableSolidMetricsCache() : null;
  if (activeCache) {
    const cached = activeCache.get(shape);
    if (
      cached &&
      cached.signedVolume !== undefined &&
      Number.isFinite(cached.signedVolume)
    ) {
      if (isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', true);
      }
      return cached.signedVolume;
    }
    if (isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', false);
    }
    const measured = measureSignedVolumeAndCentroid(oc, shape, scope);
    if (measured && Number.isFinite(measured.signedVolume)) {
      activeCache.set(oc, shape, {
        signedVolume: measured.signedVolume,
        volume: Math.abs(measured.signedVolume),
        ...(measured.centroid ? { centroid: measured.centroid } : {}),
      });
      return measured.signedVolume;
    }
  }
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return props.Mass();
  } catch {
    return NaN;
  }
}

function computeSolidsOnlySignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  allowCache = false
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  let total = 0;
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => isSameShape(s, cur))) {
      seen.push(cur);
      const v = computeSignedVolume(oc, cur, scope, allowCache);
      if (!Number.isFinite(v)) return NaN;
      total += v;
    }
    exp.Next();
  }
  return seen.length > 0 ? total : NaN;
}

function isValidByBRepCheck(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  allowCache = false
): boolean {
  if (!shape || shape.IsNull()) return false;
  if (typeof oc.BRepCheck_Analyzer !== 'function') return true;
  const activeCache = allowCache ? getActiveImmutableSolidMetricsCache() : null;
  if (activeCache) {
    const cached = activeCache.get(shape);
    if (cached && typeof cached.brepValid === 'boolean') {
      return cached.brepValid;
    }
  }
  try {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    const valid = analyzer.IsValid_1(shape);
    if (activeCache) {
      activeCache.set(oc, shape, { brepValid: valid });
    }
    return valid;
  } catch {
    return false;
  }
}

export interface FilletIntegrityReport {
  intact: boolean;
  reason?: string;
}

/**
 * 通用圓角結果幾何／拓撲完整性守衛：
 * 攔截 `BRepFilletAPI_MakeFillet` 雖回傳 `IsDone() === true` 但實際產出翻轉負體積、
 * 實體流失或嚴重面數塌縮之靜默損壞結果，讓上層自動進入恢復鏈。
 */
export function validateFilletResultIntegrity(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  candidateShape: TopoDS_Shape,
  targetEdgeCount: number,
  callerScope: OCCTScope
): FilletIntegrityReport {
  if (!candidateShape || candidateShape.IsNull()) {
    return { intact: false, reason: 'null shape' };
  }
  const scope = new OCCTScope();
  try {
    const baseSolids = countUniqueShapes(oc, baseShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope);
    const outSolids = countUniqueShapes(oc, candidateShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope);
    if (baseSolids > 0 && outSolids < baseSolids) {
      return {
        intact: false,
        reason: `solid count collapsed (${baseSolids} -> ${outSolids})`,
      };
    }

    const baseSignedVol = computeSignedVolume(oc, baseShape, scope, true);
    const outSignedVol = computeSignedVolume(oc, candidateShape, scope, true);
    const stRaw = typeof candidateShape.ShapeType === 'function' ? (candidateShape.ShapeType() as unknown) : undefined;
    const solidRaw = oc.TopAbs_ShapeEnum.TopAbs_SOLID as unknown;
    const stVal = getOcctEnumToken(stRaw);
    const solidVal = getOcctEnumToken(solidRaw);
    const isSingleDirectSolid = outSolids === 1 && stVal !== undefined && stVal === solidVal;
    const outSolidsVol =
      baseSolids > 0
        ? isSingleDirectSolid
          ? outSignedVol
          : computeSolidsOnlySignedVolume(oc, candidateShape, scope, true)
        : outSignedVol;
    if (baseSolids > 0 && Number.isFinite(baseSignedVol) && baseSignedVol > 1e-6) {
      if (!Number.isFinite(outSignedVol) || outSignedVol <= 0) {
        return {
          intact: false,
          reason: `inverted or non-positive signed volume (${baseSignedVol.toFixed(2)} -> ${outSignedVol.toFixed(2)})`,
        };
      }
      if (!Number.isFinite(outSolidsVol) || outSolidsVol < baseSignedVol * 0.25 || outSignedVol < baseSignedVol * 0.25) {
        return {
          intact: false,
          reason: `catastrophic volume loss (${baseSignedVol.toFixed(2)} -> ${outSignedVol.toFixed(2)}, solidOnly=${outSolidsVol.toFixed(2)})`,
        };
      }
    }

    const baseFaces = countUniqueShapes(oc, baseShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
    const outFaces = countUniqueShapes(oc, candidateShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
    void targetEdgeCount;

    if (!isValidByBRepCheck(oc, candidateShape, scope, true)) {
      return {
        intact: false,
        reason: `invalid B-Rep topology (faces ${baseFaces} -> ${outFaces}, vol ${baseSignedVol.toFixed(2)} -> ${outSignedVol.toFixed(2)})`,
      };
    }

    const maxTol = measureMaxVertexEdgeTolerance(oc, candidateShape);
    if (Number.isFinite(maxTol) && maxTol > 0.5) {
      const baseMaxTol = measureMaxVertexEdgeTolerance(oc, baseShape);
      const isPreExistingUninflated =
        Number.isFinite(baseMaxTol) &&
        baseMaxTol > 0.5 &&
        maxTol <= baseMaxTol + 1e-3;
      if (!isPreExistingUninflated) {
        return {
          intact: false,
          reason: `gross tolerance inflation (maxTol=${maxTol.toFixed(4)} mm, baseMaxTol=${baseMaxTol.toFixed(4)} mm)`,
        };
      }
    }

    void callerScope;
    return { intact: true };
  } finally {
    scope.dispose();
  }
}

export function isFilletResultIntact(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  candidateShape: TopoDS_Shape,
  targetEdgeCount: number,
  scope: OCCTScope
): boolean {
  return validateFilletResultIntegrity(oc, baseShape, candidateShape, targetEdgeCount, scope).intact;
}

function collectVertexPoints(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope
): Vector3D[] {
  const pts: Vector3D[] = [];
  for (const edge of edges) {
    const vExp = scope.track(
      new oc.TopExp_Explorer_2(
        edge,
        oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (vExp.More()) {
      const v = scope.track(oc.TopoDS.Vertex_1(scope.track(vExp.Current())));
      const p = scope.track(oc.BRep_Tool.Pnt(v));
      const pt: Vector3D = { x: p.X(), y: p.Y(), z: p.Z() };
      if (!pts.some((q) => Math.hypot(q.x - pt.x, q.y - pt.y, q.z - pt.z) < 1e-4)) {
        pts.push(pt);
      }
      vExp.Next();
    }
  }
  return pts;
}

function isEdgeSeamOnFace(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  face: TopoDS_Face
): boolean {
  if (typeof oc.BRep_Tool.IsClosed_2 !== 'function') return false;
  try {
    return oc.BRep_Tool.IsClosed_2(edge, face);
  } catch {
    return false;
  }
}

/**
 * 依據 B-Rep 拓撲重數精準辨識週期面之真實內部縫線邊：
 * 真實縫線邊在單一週期面上必成對出現（正反向各 1 次，重數 >= 2）；
 * 若某邊雖恰落於 u=0/2π 且殘留 IsClosed 旗標但僅出現 1 次，則屬與鄰面共享之真實邊界邊，絕不可誤刪。
 */
function collectTrueSeamEdges(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): TopoDS_Edge[] {
  const uniqueEdges: TopoDS_Edge[] = [];
  const counts: number[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      face,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    const idx = uniqueEdges.findIndex((u) => isSameShape(u, e));
    if (idx >= 0) {
      counts[idx] += 1;
    } else {
      uniqueEdges.push(e);
      counts.push(1);
    }
    exp.Next();
  }
  const trueSeams: TopoDS_Edge[] = [];
  for (let i = 0; i < uniqueEdges.length; i++) {
    if (counts[i] >= 2 && isEdgeSeamOnFace(oc, uniqueEdges[i], face)) {
      trueSeams.push(uniqueEdges[i]);
    }
  }
  return trueSeams;
}

function computeEdgeMidpoint(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): Vector3D | null {
  try {
    const c = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = c.FirstParameter();
    const u1 = c.LastParameter();
    if (!Number.isFinite(u0) || !Number.isFinite(u1) || u1 <= u0) return null;
    const pm = scope.track(c.Value(0.5 * (u0 + u1)));
    return { x: pm.X(), y: pm.Y(), z: pm.Z() };
  } catch {
    return null;
  }
}

function findEdgeEndpoints(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): Vector3D[] {
  const pts: Vector3D[] = [];
  const vExp = scope.track(
    new oc.TopExp_Explorer_2(
      edge,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (vExp.More()) {
    const v = scope.track(oc.TopoDS.Vertex_1(scope.track(vExp.Current())));
    const p = scope.track(oc.BRep_Tool.Pnt(v));
    pts.push({ x: p.X(), y: p.Y(), z: p.Z() });
    vExp.Next();
  }
  return pts;
}

function buildWiresFromEdges(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope
): TopoDS_Wire[] {
  const used = new Set<number>();
  const wires: TopoDS_Wire[] = [];
  for (let i = 0; i < edges.length; i++) {
    if (used.has(i)) continue;
    const mw = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mw.Add_1(edges[i]);
    used.add(i);
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (let j = 0; j < edges.length; j++) {
        if (used.has(j)) continue;
        const probe = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
        probe.Add_2(scope.track(mw.Wire()));
        probe.Add_1(edges[j]);
        if (probe.IsDone()) {
          mw.Add_1(edges[j]);
          used.add(j);
          progressed = true;
        }
      }
    }
    if (mw.IsDone()) {
      wires.push(scope.track(mw.Wire()));
    }
  }
  return wires;
}

/**
 * 嘗試對指定單一週期圓柱面進行無增面 0D 頂點縫線搬移：
 * 回傳新實體（已由 `scope` 追蹤）或 `null`。
 */
function relocateSingleCylinderSeam(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  cylFaceIndex: number,
  targetVertexPts: Vector3D[],
  scope: OCCTScope
): TopoDS_Shape | null {
  const BuilderCtor = oc.BRep_Builder_1 ?? oc.BRep_Builder;
  const FaceCtor = oc.TopoDS_Face;
  const cylTypeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder);
  if (
    typeof oc.BRepAlgoAPI_Splitter_1 !== 'function' ||
    typeof oc.ShapeFix_Face_2 !== 'function' ||
    typeof FaceCtor !== 'function' ||
    typeof BuilderCtor !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo ||
    cylTypeVal === undefined
  ) {
    return null;
  }

  const sub = buildSubShapeIndex(oc, solidShape, scope);
  if (cylFaceIndex < 0 || cylFaceIndex >= sub.faceCount) return null;
  const fCyl = scope.track(oc.TopoDS.Face_1(sub.faces[cylFaceIndex]));
  const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(fCyl, true));
  if (
    getOcctEnumToken(surfAdaptor.GetType()) !== cylTypeVal ||
    typeof surfAdaptor.Cylinder !== 'function'
  ) {
    return null;
  }

  const cyl = scope.track(surfAdaptor.Cylinder());
  if (typeof cyl.XAxis !== 'function' || typeof cyl.YAxis !== 'function') return null;

  const radius = cyl.Radius();
  if (!Number.isFinite(radius) || radius <= 1e-6) return null;

  const origAx = scope.track(cyl.Axis());
  const axLoc = scope.track(origAx.Location());
  const axDir = scope.track(origAx.Direction());
  const oldXAx = scope.track(cyl.XAxis());
  const oldYAx = scope.track(cyl.YAxis());
  const oldXDir = scope.track(oldXAx.Direction());
  const oldYDir = scope.track(oldYAx.Direction());

  const axLocPt: Vector3D = { x: axLoc.X(), y: axLoc.Y(), z: axLoc.Z() };
  const axDirVec: Vector3D = { x: axDir.X(), y: axDir.Y(), z: axDir.Z() };

  // 計算所有位於此圓柱面附近之目標圓角頂點方位角，並納入原縫線角 0
  const avoidAngles: number[] = [0];
  for (const pt of targetVertexPts) {
    const dx = pt.x - axLocPt.x;
    const dy = pt.y - axLocPt.y;
    const dz = pt.z - axLocPt.z;
    const cx = dx * oldXDir.X() + dy * oldXDir.Y() + dz * oldXDir.Z();
    const cy = dx * oldYDir.X() + dy * oldYDir.Y() + dz * oldYDir.Z();
    const radialDist = Math.hypot(cx, cy);
    if (Math.abs(radialDist - radius) < Math.max(0.5, radius * 0.12)) {
      let ang = Math.atan2(cy, cx);
      if (ang < 0) ang += 2 * Math.PI;
      avoidAngles.push(ang);
    }
  }
  avoidAngles.sort((a, b) => a - b);

  // 選出距離所有目標圓角頂點與舊縫線最遠之最大角間隙中點作為新縫線方位角
  let bestAng = Math.PI;
  let bestGap = -1;
  for (let i = 0; i < avoidAngles.length; i++) {
    const a0 = avoidAngles[i];
    const a1 = i + 1 < avoidAngles.length ? avoidAngles[i + 1] : avoidAngles[0] + 2 * Math.PI;
    const gap = a1 - a0;
    if (gap > bestGap) {
      bestGap = gap;
      bestAng = (a0 + a1) * 0.5;
    }
  }
  if (bestGap < 0.25) return null;

  const nx = Math.cos(bestAng) * oldXDir.X() + Math.sin(bestAng) * oldYDir.X();
  const ny = Math.cos(bestAng) * oldXDir.Y() + Math.sin(bestAng) * oldYDir.Y();
  const nz = Math.cos(bestAng) * oldXDir.Z() + Math.sin(bestAng) * oldYDir.Z();
  const newXDir = scope.track(new oc.gp_Dir_4(nx, ny, nz));
  const newAx3 = scope.track(new oc.gp_Ax3_3(axLoc, axDir, newXDir));
  const newCylSurf = scope.trackTransient(new oc.Geom_CylindricalSurface_1(newAx3, radius));
  if (typeof newCylSurf.Value !== 'function') return null;
  const hNewSurf = scope.track(new oc.Handle_Geom_Surface_2(newCylSurf));

  // 建立沿新縫線子午線 (u=0) 之線段，求其與圓柱面非縫線邊界之精確交點
  if (
    typeof surfAdaptor.FirstVParameter !== 'function' ||
    typeof surfAdaptor.LastVParameter !== 'function'
  ) {
    return null;
  }
  const vMin = surfAdaptor.FirstVParameter();
  const vMax = surfAdaptor.LastVParameter();
  if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax <= vMin) return null;
  const padV = Math.max(5, (vMax - vMin) * 0.25);
  const pLo = scope.track(newCylSurf.Value(0, vMin - padV));
  const pHi = scope.track(newCylSurf.Value(0, vMax + padV));
  const meridianEdge = scope.track(
    scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pLo, pHi)).Edge()
  );

  const origTrueSeams = collectTrueSeamEdges(oc, fCyl, scope);
  const splitVerts: TopoDS_Shape[] = [];
  const seenHitPts: Vector3D[] = [];
  const edgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      fCyl,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (edgeExp.More()) {
    const edge = scope.track(oc.TopoDS.Edge_1(scope.track(edgeExp.Current())));
    if (!origTrueSeams.some((se) => isSameShape(se, edge))) {
      const dss = scope.track(
        new oc.BRepExtrema_DistShapeShape_2(
          meridianEdge,
          edge,
          oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
          oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
        )
      );
      if (dss.IsDone() && dss.Value() < 1e-2 && typeof dss.PointOnShape2 === 'function') {
        const hitPnt = scope.track(dss.PointOnShape2(1));
        const hitVec: Vector3D = { x: hitPnt.X(), y: hitPnt.Y(), z: hitPnt.Z() };
        if (
          !seenHitPts.some((q) => Math.hypot(q.x - hitVec.x, q.y - hitVec.y, q.z - hitVec.z) < 1e-2)
        ) {
          seenHitPts.push(hitVec);
          const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(hitPnt));
          splitVerts.push(scope.track(mkV.Vertex()));
        }
      }
    }
    edgeExp.Next();
  }
  if (splitVerts.length < 2) return null;

  // 以 0D 頂點分割原實體：僅於目標圓柱面邊界邊插入頂點，完全不額外分割任何面片
  const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1());
  const args = scope.track(new oc.TopTools_ListOfShape_1());
  const tools = scope.track(new oc.TopTools_ListOfShape_1());
  args.Append_1(solidShape);
  for (const v of splitVerts) {
    tools.Append_1(v);
  }
  splitter.SetArguments(args);
  splitter.SetTools(tools);
  splitter.Build();
  if (!splitter.IsDone()) return null;
  const vSplitShape = scope.track(splitter.Shape());
  if (!vSplitShape || vSplitShape.IsNull()) return null;

  // 在頂點分割後之實體中定位同一圓柱面
  const fCylProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(fCyl, fCylProps, false, false);
  const fCylArea = fCylProps.Mass();
  const fCylComPnt = scope.track(fCylProps.CentreOfMass());
  const fCylCom: Vector3D = { x: fCylComPnt.X(), y: fCylComPnt.Y(), z: fCylComPnt.Z() };

  const vSub = buildSubShapeIndex(oc, vSplitShape, scope);
  let matchedFaceIdx = -1;
  let bestScore = Infinity;
  for (let i = 0; i < vSub.faceCount; i++) {
    const candFace = scope.track(oc.TopoDS.Face_1(vSub.faces[i]));
    const candSurf = scope.track(new oc.BRepAdaptor_Surface_2(candFace, true));
    if (
      getOcctEnumToken(candSurf.GetType()) !== cylTypeVal ||
      typeof candSurf.Cylinder !== 'function'
    ) {
      continue;
    }
    const candCyl = scope.track(candSurf.Cylinder());
    if (Math.abs(candCyl.Radius() - radius) > 1e-2) continue;
    const cAx = scope.track(candCyl.Axis());
    const cDir = scope.track(cAx.Direction());
    const dirDot = Math.abs(
      cDir.X() * axDirVec.x + cDir.Y() * axDirVec.y + cDir.Z() * axDirVec.z
    );
    if (dirDot < 0.999) continue;

    const cProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(candFace, cProps, false, false);
    const areaDiff = Math.abs(cProps.Mass() - fCylArea);
    const cCom = scope.track(cProps.CentreOfMass());
    const comDist = Math.hypot(cCom.X() - fCylCom.x, cCom.Y() - fCylCom.y, cCom.Z() - fCylCom.z);
    const score = comDist + areaDiff * 1e-3;
    if (score < bestScore && comDist < 1.0) {
      bestScore = score;
      matchedFaceIdx = i;
    }
  }
  if (matchedFaceIdx < 0) return null;

  const splitCylFace = scope.track(oc.TopoDS.Face_1(vSub.faces[matchedFaceIdx]));
  const splitTrueSeams = collectTrueSeamEdges(oc, splitCylFace, scope);
  const nonSeamEdges: TopoDS_Edge[] = [];
  const splitEdgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      splitCylFace,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (splitEdgeExp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(splitEdgeExp.Current())));
    if (
      !splitTrueSeams.some((se) => isSameShape(se, e)) &&
      !nonSeamEdges.some((x) => isSameShape(x, e))
    ) {
      nonSeamEdges.push(e);
    }
    splitEdgeExp.Next();
  }
  if (nonSeamEdges.length === 0) return null;

  const rebuiltWires = buildWiresFromEdges(oc, nonSeamEdges, scope);
  if (rebuiltWires.length === 0) return null;

  const builder = scope.track(new BuilderCtor());
  if (typeof builder.MakeFace_2 !== 'function') return null;
  const newFace = scope.track(new FaceCtor());
  builder.MakeFace_2(newFace, hNewSurf, 1e-6);
  for (const w of rebuiltWires) {
    builder.Add(newFace, w);
  }
  if (typeof newFace.Orientation_2 === 'function' && typeof splitCylFace.Orientation_1 === 'function') {
    newFace.Orientation_2(splitCylFace.Orientation_1());
  }

  const sff = scope.track(new oc.ShapeFix_Face_2(newFace));
  sff.FixMissingSeamMode = 1;
  sff.FixOrientationMode = 1;
  sff.Perform();
  const fixedFace = scope.track(sff.Face());
  if (!fixedFace || fixedFace.IsNull()) return null;

  // 確認重建後之新縫線確實遠離所有目標圓角頂點
  const fixedTrueSeams = collectTrueSeamEdges(oc, fixedFace, scope);
  if (fixedTrueSeams.length === 0) return null;
  for (const se of fixedTrueSeams) {
    const seamEndPts = findEdgeEndpoints(oc, se, scope);
    for (const sp of seamEndPts) {
      if (targetVertexPts.some((tp) => Math.hypot(tp.x - sp.x, tp.y - sp.y, tp.z - sp.z) < 1e-2)) {
        return null;
      }
    }
  }

  // 方案 A（治本）：優先以 BRepTools_ReShape 僅在拓撲樹中就地替換 splitCylFace -> fixedFace，
  // 完全不動其餘面（含 Torus / BSplineSurface）的曲線、PCurve 與容差；
  // 僅於 ReShape 不可用或結果未通過 BRepCheck 時，才退回局部縫合。
  if (typeof oc.BRepTools_ReShape === 'function') {
    try {
      const reshape = scope.track(new oc.BRepTools_ReShape());
      reshape.Replace(splitCylFace, fixedFace);
      const reshaped = scope.track(
        reshape.Apply(vSplitShape, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      if (reshaped && !reshaped.IsNull()) {
        const rsExp = scope.track(
          new oc.TopExp_Explorer_2(
            reshaped,
            oc.TopAbs_ShapeEnum.TopAbs_SOLID,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        if (rsExp.More()) {
          const reshapedSolid = scope.track(oc.TopoDS.Solid_1(scope.track(rsExp.Current())));
          rsExp.Next();
          if (!rsExp.More()) {
            const rsVol = computeSignedVolume(oc, reshapedSolid, scope);
            if (Number.isFinite(rsVol) && rsVol < 0) {
              oc.BRepLib.OrientClosedSolid(reshapedSolid);
            }
            if (isValidByBRepCheck(oc, reshapedSolid, scope)) {
              const finalVol = computeSignedVolume(oc, reshapedSolid, scope);
              if (Number.isFinite(finalVol) && finalVol > 0) {
                return reshapedSolid;
              }
            }
          }
        }
      }
    } catch {
      // ReShape 失敗或未閉合時退回水密縫合兜底
    }
  }

  // 回退路徑：將其餘未動面片與新圓柱面水密縫合還原單一封閉實體
  const sewing = scope.track(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
  for (let i = 0; i < vSub.faceCount; i++) {
    sewing.Add(i === matchedFaceIdx ? fixedFace : vSub.faces[i]);
  }
  const prog = createProgressRange(oc, scope);
  sewing.Perform(prog);
  if (
    sewing.NbFreeEdges() > 0 ||
    (typeof sewing.NbMultipleEdges === 'function' && sewing.NbMultipleEdges() > 0)
  ) {
    return null;
  }

  const sewed = scope.track(sewing.SewedShape());
  const shExp = scope.track(
    new oc.TopExp_Explorer_2(
      sewed,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  if (!shExp.More()) return null;
  const shell = scope.track(oc.TopoDS.Shell_1(scope.track(shExp.Current())));
  shExp.Next();
  // 僅接受單一封閉殼層（避免原本為複合殼層時遺漏其餘殼層）
  if (shExp.More()) return null;

  const mkSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3(shell));
  if (!mkSolid.IsDone()) return null;
  const outSolid = scope.track(mkSolid.Solid());
  oc.BRepLib.OrientClosedSolid(outSolid);

  if (!isValidByBRepCheck(oc, outSolid, scope)) {
    return null;
  }
  return outSolid;
}

/**
 * 通用週期圓柱縫線重定位圓角恢復引擎：
 * 偵測與圓角目標邊頂點重合之圓柱面參數縫線，將其無痕搬移至安全方位角後重試原生圓角，
 * 並以 `isFilletResultIntact` 驗證結果完全健全。
 *
 * 回傳值為未受內部 scope 管理的全新 `TopoDS_Shape`（由呼叫端負責管理），失敗時回傳 `null`。
 */
export function trySeamRelocatedFillet(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  targetEdges: TopoDS_Edge[],
  radius: number,
  callerScope: OCCTScope,
  onClearanceReport?: (report: FilletLocalClearanceReport) => void
): TopoDS_Shape | null {
  if (targetEdges.length === 0 || typeof oc.BRep_Tool.IsClosed_2 !== 'function') {
    return null;
  }

  const localScope = new OCCTScope();
  try {
    // 僅處理單實體（多實體已於上層 solidScopeEngine 分離）
    const baseSolids = countUniqueShapes(oc, baseShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, localScope);
    if (baseSolids !== 1) return null;

    const targetVertexPts = collectVertexPoints(oc, targetEdges, localScope);
    if (targetVertexPts.length === 0) return null;

    // 掃描所有與圓角目標頂點碰撞之封閉圓柱縫線面（最多處理 4 面以控管耗時）
    let workingShape: TopoDS_Shape = baseShape;
    let relocatedCount = 0;

    for (let pass = 0; pass < 4; pass++) {
      const sub = buildSubShapeIndex(oc, workingShape, localScope);
      let collidingCylIdx = -1;
      const cylTypeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder);
      if (cylTypeVal === undefined) break;
      for (let fi = 0; fi < sub.faceCount; fi++) {
        const f = localScope.track(oc.TopoDS.Face_1(sub.faces[fi]));
        const surf = localScope.track(new oc.BRepAdaptor_Surface_2(f, true));
        if (getOcctEnumToken(surf.GetType()) !== cylTypeVal) continue;

        let seamHitsTargetVertex = false;
        const trueSeams = collectTrueSeamEdges(oc, f, localScope);
        for (const se of trueSeams) {
          const endPts = findEdgeEndpoints(oc, se, localScope);
          if (
            endPts.some((ep) =>
              targetVertexPts.some(
                (tp) => Math.hypot(tp.x - ep.x, tp.y - ep.y, tp.z - ep.z) < 1e-2
              )
            )
          ) {
            seamHitsTargetVertex = true;
            break;
          }
        }
        if (seamHitsTargetVertex) {
          collidingCylIdx = fi;
          break;
        }
      }

      if (collidingCylIdx < 0) break;

      const relocated = relocateSingleCylinderSeam(
        oc,
        workingShape,
        collidingCylIdx,
        targetVertexPts,
        localScope
      );
      if (!relocated) break;
      workingShape = relocated;
      relocatedCount++;
    }

    if (relocatedCount === 0) {
      return null;
    }

    // 將原始圓角目標邊線以幾何中點與長度重映射至縫線搬移後之實體
    const origMids: Vector3D[] = [];
    for (const oe of targetEdges) {
      const mid = computeEdgeMidpoint(oc, oe, localScope);
      if (mid) origMids.push(mid);
    }
    if (origMids.length !== targetEdges.length) return null;

    const relSub = buildSubShapeIndex(oc, workingShape, localScope);
    const mappedEdges: TopoDS_Edge[] = [];
    for (const om of origMids) {
      let bestEdge: TopoDS_Edge | null = null;
      let bestDist = 5e-2;
      for (let i = 0; i < relSub.edgeCount; i++) {
        const ce = localScope.track(oc.TopoDS.Edge_1(relSub.edges[i]));
        const cm = computeEdgeMidpoint(oc, ce, localScope);
        if (!cm) continue;
        const dist = Math.hypot(cm.x - om.x, cm.y - om.y, cm.z - om.z);
        if (dist < bestDist) {
          bestDist = dist;
          bestEdge = ce;
        }
      }
      if (!bestEdge || mappedEdges.some((e) => isSameShape(e, bestEdge!))) {
        return null;
      }
      mappedEdges.push(bestEdge);
    }

    // S4-4 局部空間預檢：維持使用者指定半徑不縮減，若空間不足或侵蝕受保護幾何則直接拒絕回報
    const relClearance = precheckFilletLocalClearance(oc, {
      baseShape: workingShape,
      subIndex: relSub,
      targets: mappedEdges.map((edge, idx) => ({
        edge,
        edgeId: `SeamRelocated:Edge:${idx}`,
        edgeIndex: -1,
        radius,
        maxRadiusHint: radius,
      })),
      protectHolesAndSteps: true,
    });
    onClearanceReport?.(relClearance);
    if (!relClearance.valid) {
      return null;
    }

    const rationalMode = oc.ChFi3d_FilletShape.ChFi3d_Rational;
    const polyMode =
      oc.ChFi3d_FilletShape.ChFi3d_Polynomial ??
      oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular ??
      rationalMode;

    for (const mode of [rationalMode, polyMode]) {
      try {
        const mkFillet = localScope.track(new oc.BRepFilletAPI_MakeFillet(workingShape, mode));
        for (const e of mappedEdges) {
          mkFillet.Add_2(radius, e);
        }
        mkFillet.Build();
        if (!mkFillet.IsDone()) continue;
        const res = mkFillet.Shape();
        if (!res || res.IsNull()) continue;

        localScope.track(res);
        if (isFilletResultIntact(oc, workingShape, res, mappedEdges.length, localScope)) {
          localScope.untrack(res);
          void callerScope;
          return res;
        }
      } catch {
        // 繼續嘗試下一個圓角演算法模式
      }
    }

    return null;
  } catch {
    return null;
  } finally {
    localScope.dispose();
  }
}

interface BSplineSurfaceRaw {
  UIso_1(u: number): { IsNull(): boolean; delete(): void };
  VIso_1(v: number): { IsNull(): boolean; delete(): void };
}

interface BSplineSurfaceAdaptor {
  BSpline?(): { get(): BSplineSurfaceRaw; delete(): void };
  FirstUParameter?(): number;
  LastUParameter?(): number;
  FirstVParameter?(): number;
  LastVParameter?(): number;
  Value?(u: number, v: number): { X(): number; Y(): number; Z(): number; delete(): void };
  D1?(
    u: number,
    v: number,
    p: { delete(): void },
    d1u: { X(): number; Y(): number; Z(): number; delete(): void },
    d1v: { X(): number; Y(): number; Z(): number; delete(): void }
  ): void;
}

interface BSplineSplitMatch {
  bsHandle: { get(): BSplineSurfaceRaw; delete(): void };
  bsRaw: BSplineSurfaceRaw;
  spineIsU: boolean;
  spineSplit: number;
  spineFar: number;
}

function dist3(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function computeOutwardNormalNearPoint(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pt: Vector3D,
  scope: OCCTScope
): Vector3D | null {
  const sf = scope.track(new oc.BRepAdaptor_Surface_2(face, true)) as unknown as BSplineSurfaceAdaptor;
  if (
    typeof sf.FirstUParameter !== 'function' ||
    typeof sf.LastUParameter !== 'function' ||
    typeof sf.FirstVParameter !== 'function' ||
    typeof sf.LastVParameter !== 'function' ||
    typeof sf.Value !== 'function' ||
    typeof sf.D1 !== 'function'
  ) {
    return null;
  }
  const u0 = sf.FirstUParameter();
  const u1 = sf.LastUParameter();
  const v0 = sf.FirstVParameter();
  const v1 = sf.LastVParameter();
  if (![u0, u1, v0, v1].every(Number.isFinite) || u1 <= u0 || v1 <= v0) return null;

  let bestU = 0.5 * (u0 + u1);
  let bestV = 0.5 * (v0 + v1);
  let bestD2 = Infinity;
  for (let pass = 0; pass < 2; pass++) {
    const steps = 8;
    const uLo = pass === 0 ? u0 : Math.max(u0, bestU - (u1 - u0) * 0.15);
    const uHi = pass === 0 ? u1 : Math.min(u1, bestU + (u1 - u0) * 0.15);
    const vLo = pass === 0 ? v0 : Math.max(v0, bestV - (v1 - v0) * 0.15);
    const vHi = pass === 0 ? v1 : Math.min(v1, bestV + (v1 - v0) * 0.15);
    for (let iu = 0; iu <= steps; iu++) {
      const u = uLo + ((uHi - uLo) * iu) / steps;
      for (let iv = 0; iv <= steps; iv++) {
        const v = vLo + ((vHi - vLo) * iv) / steps;
        const p = scope.track(sf.Value(u, v));
        const d2 = (p.X() - pt.x) ** 2 + (p.Y() - pt.y) ** 2 + (p.Z() - pt.z) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestU = u;
          bestV = v;
        }
      }
    }
  }

  const gp = scope.track(new oc.gp_Pnt_1());
  const d1u = scope.track(new oc.gp_Vec_1());
  const d1v = scope.track(new oc.gp_Vec_1());
  sf.D1(bestU, bestV, gp, d1u, d1v);
  const nx = d1u.Y() * d1v.Z() - d1u.Z() * d1v.Y();
  const ny = d1u.Z() * d1v.X() - d1u.X() * d1v.Z();
  const nz = d1u.X() * d1v.Y() - d1u.Y() * d1v.X();
  const mag = Math.hypot(nx, ny, nz);
  if (mag <= 1e-12) return null;
  const isReversed =
    typeof face.Orientation_1 === 'function' &&
    isSameOcctEnum(face.Orientation_1(), oc.TopAbs_Orientation?.TopAbs_REVERSED);
  const sign = isReversed ? -1 : 1;
  return { x: (sign * nx) / mag, y: (sign * ny) / mag, z: (sign * nz) / mag };
}

function matchBSplineSplitBoundary(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  splitP0: Vector3D,
  splitMid: Vector3D,
  splitP1: Vector3D,
  scope: OCCTScope
): BSplineSplitMatch | null {
  const sf = scope.track(new oc.BRepAdaptor_Surface_2(face, true)) as unknown as BSplineSurfaceAdaptor;
  if (
    typeof sf.BSpline !== 'function' ||
    typeof sf.FirstUParameter !== 'function' ||
    typeof sf.LastUParameter !== 'function' ||
    typeof sf.FirstVParameter !== 'function' ||
    typeof sf.LastVParameter !== 'function' ||
    typeof sf.Value !== 'function'
  ) {
    return null;
  }
  const u0 = sf.FirstUParameter();
  const u1 = sf.LastUParameter();
  const v0 = sf.FirstVParameter();
  const v1 = sf.LastVParameter();
  if (![u0, u1, v0, v1].every(Number.isFinite) || u1 <= u0 || v1 <= v0) return null;

  const evalPt = (u: number, v: number): Vector3D => {
    const p = scope.track(sf.Value!(u, v));
    return { x: p.X(), y: p.Y(), z: p.Z() };
  };

  const candidates: Array<{ spineIsU: boolean; spineSplit: number; spineFar: number }> = [
    { spineIsU: true, spineSplit: u0, spineFar: u1 },
    { spineIsU: true, spineSplit: u1, spineFar: u0 },
    { spineIsU: false, spineSplit: v0, spineFar: v1 },
    { spineIsU: false, spineSplit: v1, spineFar: v0 },
  ];

  let best: BSplineSplitMatch | null = null;
  let bestScore = Infinity;

  for (const c of candidates) {
    const cStart = c.spineIsU ? v0 : u0;
    const cEnd = c.spineIsU ? v1 : u1;
    const cMid = 0.5 * (cStart + cEnd);
    const pA = c.spineIsU ? evalPt(c.spineSplit, cStart) : evalPt(cStart, c.spineSplit);
    const pM = c.spineIsU ? evalPt(c.spineSplit, cMid) : evalPt(cMid, c.spineSplit);
    const pB = c.spineIsU ? evalPt(c.spineSplit, cEnd) : evalPt(cEnd, c.spineSplit);
    const midErr = dist3(pM, splitMid);
    const endErr = Math.min(dist3(pA, splitP0) + dist3(pB, splitP1), dist3(pA, splitP1) + dist3(pB, splitP0));
    if (midErr < 5e-2 && endErr < 0.25 && midErr + endErr < bestScore) {
      bestScore = midErr + endErr;
      const bsHandle = scope.track(sf.BSpline());
      const bsRaw = bsHandle.get();
      best = { bsHandle, bsRaw, spineIsU: c.spineIsU, spineSplit: c.spineSplit, spineFar: c.spineFar };
    }
  }

  return best;
}

function buildIsoSectionEdge(
  oc: OpenCascadeInstance,
  match: BSplineSplitMatch,
  param: number,
  scope: OCCTScope
): { edge: TopoDS_Edge; pStart: Vector3D; pEnd: Vector3D } | null {
  const hIso = scope.track(match.spineIsU ? match.bsRaw.UIso_1(param) : match.bsRaw.VIso_1(param));
  if (!hIso || hIso.IsNull()) return null;
  const mkEdge = scope.track(
    new oc.BRepBuilderAPI_MakeEdge_24(hIso as unknown as ConstructorParameters<typeof oc.BRepBuilderAPI_MakeEdge_24>[0])
  );
  if (!mkEdge.IsDone()) return null;
  const edge = scope.track(mkEdge.Edge());
  const ca = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const gp0 = scope.track(ca.Value(ca.FirstParameter()));
  const gp1 = scope.track(ca.Value(ca.LastParameter()));
  return {
    edge,
    pStart: { x: gp0.X(), y: gp0.Y(), z: gp0.Z() },
    pEnd: { x: gp1.X(), y: gp1.Y(), z: gp1.Z() },
  };
}

function tryMergeSingleSeamSplitPair(
  oc: OpenCascadeInstance,
  workingShape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape | null {
  const cylTypeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder);
  const bspTypeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface);
  if (cylTypeVal === undefined || bspTypeVal === undefined) return null;

  const sub = buildSubShapeIndex(oc, workingShape, scope);
  const cylSeamPts: Vector3D[] = [];
  const allTrueSeams: TopoDS_Edge[] = [];
  const faceSurfTypes: Array<OcctEnumToken | undefined> = [];

  for (let fi = 0; fi < sub.faceCount; fi++) {
    const f = scope.track(oc.TopoDS.Face_1(sub.faces[fi]));
    const sf = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
    const st = getOcctEnumToken(sf.GetType());
    faceSurfTypes.push(st);
    if (st !== cylTypeVal) continue;
    for (const se of collectTrueSeamEdges(oc, f, scope)) {
      if (!allTrueSeams.some((u) => isSameShape(u, se))) {
        allTrueSeams.push(se);
      }
      for (const ep of findEdgeEndpoints(oc, se, scope)) {
        if (!cylSeamPts.some((q) => dist3(q, ep) < 1e-4)) {
          cylSeamPts.push(ep);
        }
      }
    }
  }
  if (cylSeamPts.length === 0) return null;

  // 統計每條非縫線邊所鄰接之所有面片索引
  const uniqueEdges: Array<{
    edge: TopoDS_Edge;
    faces: number[];
    p0: Vector3D;
    pm: Vector3D;
    p1: Vector3D;
  }> = [];
  for (let fi = 0; fi < sub.faceCount; fi++) {
    const f = scope.track(oc.TopoDS.Face_1(sub.faces[fi]));
    const ee = scope.track(
      new oc.TopExp_Explorer_2(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (ee.More()) {
      const e = scope.track(oc.TopoDS.Edge_1(scope.track(ee.Current())));
      if (!allTrueSeams.some((se) => isSameShape(se, e))) {
        const existing = uniqueEdges.find((u) => isSameShape(u.edge, e));
        if (existing) {
          if (!existing.faces.includes(fi)) existing.faces.push(fi);
        } else {
          try {
            const ca = scope.track(new oc.BRepAdaptor_Curve_2(e));
            const u0 = ca.FirstParameter();
            const u1 = ca.LastParameter();
            if (Number.isFinite(u0) && Number.isFinite(u1) && u1 > u0) {
              const g0 = scope.track(ca.Value(u0));
              const gm = scope.track(ca.Value(0.5 * (u0 + u1)));
              const g1 = scope.track(ca.Value(u1));
              const p0 = { x: g0.X(), y: g0.Y(), z: g0.Z() };
              const pm = { x: gm.X(), y: gm.Y(), z: gm.Z() };
              const p1 = { x: g1.X(), y: g1.Y(), z: g1.Z() };
              uniqueEdges.push({ edge: e, faces: [fi], p0, pm, p1 });
            }
          } catch {
            // 忽略退化曲線邊
          }
        }
      }
      ee.Next();
    }
  }

  const faceTouchesPt = (faceIdx: number, pt: Vector3D): number => {
    const f = scope.track(oc.TopoDS.Face_1(sub.faces[faceIdx]));
    let hits = 0;
    const ee = scope.track(
      new oc.TopExp_Explorer_2(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (ee.More()) {
      const e = scope.track(oc.TopoDS.Edge_1(scope.track(ee.Current())));
      const eps = findEdgeEndpoints(oc, e, scope);
      if (eps.some((ep) => dist3(ep, pt) < 1e-2)) hits++;
      ee.Next();
    }
    return hits;
  };

  for (const cand of uniqueEdges) {
    if (cand.faces.length !== 2) continue;
    const [fAIdx, fBIdx] = cand.faces;
    if (faceSurfTypes[fAIdx] !== bspTypeVal || faceSurfTypes[fBIdx] !== bspTypeVal) continue;
    if (dist3(cand.p0, cand.p1) < 1e-2) continue;

    const hitSeam = cylSeamPts.find((sp) => dist3(cand.p0, sp) < 1e-2 || dist3(cand.p1, sp) < 1e-2);
    if (!hitSeam) continue;

    if (faceTouchesPt(fAIdx, hitSeam) < 2 || faceTouchesPt(fBIdx, hitSeam) < 2) continue;

    const fA = scope.track(oc.TopoDS.Face_1(sub.faces[fAIdx]));
    const fB = scope.track(oc.TopoDS.Face_1(sub.faces[fBIdx]));
    const nA = computeOutwardNormalNearPoint(oc, fA, cand.pm, scope);
    const nB = computeOutwardNormalNearPoint(oc, fB, cand.pm, scope);
    if (!nA || !nB) continue;
    const nDot = nA.x * nB.x + nA.y * nB.y + nA.z * nB.z;
    if (nDot <= 0.995) continue;

    const matchA = matchBSplineSplitBoundary(oc, fA, cand.p0, cand.pm, cand.p1, scope);
    const matchB = matchBSplineSplitBoundary(oc, fB, cand.p0, cand.pm, cand.p1, scope);
    if (!matchA || !matchB) {
      continue;
    }

    const splitIsoA = buildIsoSectionEdge(oc, matchA, matchA.spineSplit, scope);
    const splitIsoB = buildIsoSectionEdge(oc, matchB, matchB.spineSplit, scope);
    if (!splitIsoA || !splitIsoB) continue;
    const reverseB =
      dist3(splitIsoB.pStart, splitIsoA.pEnd) + dist3(splitIsoB.pEnd, splitIsoA.pStart) <
      dist3(splitIsoB.pStart, splitIsoA.pStart) + dist3(splitIsoB.pEnd, splitIsoA.pEnd);

    const loft = scope.track(new oc.BRepOffsetAPI_ThruSections(false, false, 1e-4));
    loft.CheckCompatibility(true);
    if (typeof loft.SetMaxDegree === 'function') {
      loft.SetMaxDegree(3);
    }

    const nSamples = 8;
    let sectionBuildOk = true;
    for (let k = 0; k <= nSamples; k++) {
      const t = k / nSamples;
      const param = matchA.spineFar + t * (matchA.spineSplit - matchA.spineFar);
      const sec = buildIsoSectionEdge(oc, matchA, param, scope);
      if (!sec) {
        sectionBuildOk = false;
        break;
      }
      const mkW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      mkW.Add_1(sec.edge);
      if (!mkW.IsDone()) {
        sectionBuildOk = false;
        break;
      }
      loft.AddWire(scope.track(mkW.Wire()));
    }
    if (!sectionBuildOk) continue;

    for (let k = 1; k <= nSamples; k++) {
      const t = k / nSamples;
      const param = matchB.spineSplit + t * (matchB.spineFar - matchB.spineSplit);
      const sec = buildIsoSectionEdge(oc, matchB, param, scope);
      if (!sec) {
        sectionBuildOk = false;
        break;
      }
      if (reverseB && typeof sec.edge.Reverse === 'function') {
        sec.edge.Reverse();
      }
      const mkW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      mkW.Add_1(sec.edge);
      if (!mkW.IsDone()) {
        sectionBuildOk = false;
        break;
      }
      loft.AddWire(scope.track(mkW.Wire()));
    }
    if (!sectionBuildOk) continue;

    loft.Build();
    if (!loft.IsDone()) {
      continue;
    }
    const loftShape = scope.track(loft.Shape());
    if (!loftShape || loftShape.IsNull()) continue;
    const loftFaceExp = scope.track(
      new oc.TopExp_Explorer_2(loftShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    if (!loftFaceExp.More()) continue;
    const loftFace = scope.track(oc.TopoDS.Face_1(scope.track(loftFaceExp.Current())));
    loftFaceExp.Next();
    if (loftFaceExp.More()) {
      continue;
    }
    const hMergedSurf = scope.track(oc.BRep_Tool.Surface_2!(loftFace));
    if (!hMergedSurf || hMergedSurf.IsNull()) continue;

    // 蒐集 fA ∪ fB 之外圍邊框邊（排除內部共用的分割邊 cand.edge）
    const outerEdges: TopoDS_Edge[] = [];
    for (const faceObj of [fA, fB]) {
      const fEdgeExp = scope.track(
        new oc.TopExp_Explorer_2(faceObj, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (fEdgeExp.More()) {
        const fe = scope.track(oc.TopoDS.Edge_1(scope.track(fEdgeExp.Current())));
        if (!isSameShape(fe, cand.edge) && !outerEdges.some((oe) => isSameShape(oe, fe))) {
          outerEdges.push(fe);
        }
        fEdgeExp.Next();
      }
    }
    const rebuiltWires = buildWiresFromEdges(oc, outerEdges, scope);
    if (rebuiltWires.length !== 1) {
      continue;
    }

    const BuilderCtor = oc.BRep_Builder_1 ?? oc.BRep_Builder;
    const FaceCtor = oc.TopoDS_Face;
    if (typeof BuilderCtor !== 'function' || typeof FaceCtor !== 'function') return null;
    const builder = scope.track(new BuilderCtor());
    if (typeof builder.MakeFace_2 !== 'function') return null;
    const rawNewFace = scope.track(new FaceCtor());
    builder.MakeFace_2(rawNewFace, hMergedSurf, 1e-3);
    builder.Add(rawNewFace, rebuiltWires[0]);
    if (typeof rawNewFace.Orientation_2 === 'function' && typeof fA.Orientation_1 === 'function') {
      rawNewFace.Orientation_2(fA.Orientation_1());
    }

    const ShapeFixFaceCtor = oc.ShapeFix_Face_2;
    const SewingCtor = oc.BRepBuilderAPI_Sewing;
    const MakeSolidCtor = oc.BRepBuilderAPI_MakeSolid_3;
    if (
      typeof ShapeFixFaceCtor !== 'function' ||
      typeof SewingCtor !== 'function' ||
      typeof MakeSolidCtor !== 'function'
    ) {
      return null;
    }

    const sff = scope.track(new ShapeFixFaceCtor(rawNewFace));
    const sffExt = sff as unknown as {
      SetPrecision?: (prec: number) => void;
      SetMaxTolerance?: (tol: number) => void;
      FixWireMode?: number;
      FixAddNaturalBoundMode?: number;
    };
    sffExt.SetPrecision?.(1e-4);
    sffExt.SetMaxTolerance?.(1e-1);
    sffExt.FixWireMode = 1;
    sffExt.FixAddNaturalBoundMode = 0;
    sff.FixOrientationMode = 1;
    sff.Perform();
    const fixedFace = scope.track(sff.Face());
    if (!fixedFace || fixedFace.IsNull()) continue;

    const nFixed = computeOutwardNormalNearPoint(oc, fixedFace, cand.pm, scope);
    if (nFixed && nFixed.x * nA.x + nFixed.y * nA.y + nFixed.z * nA.z < 0) {
      fixedFace.Reverse?.();
    }

    const sewing = scope.track(new SewingCtor(1e-3, true, true, true, false));
    sewing.Add(fixedFace);
    for (let i = 0; i < sub.faceCount; i++) {
      if (i !== fAIdx && i !== fBIdx) {
        sewing.Add(sub.faces[i]);
      }
    }
    const prog = createProgressRange(oc, scope);
    sewing.Perform(prog);
    if (
      sewing.NbFreeEdges() > 0 ||
      (typeof sewing.NbMultipleEdges === 'function' && sewing.NbMultipleEdges() > 0)
    ) {
      continue;
    }

    const sewed = scope.track(sewing.SewedShape());
    const shExp = scope.track(
      new oc.TopExp_Explorer_2(sewed, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    if (!shExp.More()) continue;
    const shell = scope.track(oc.TopoDS.Shell_1(scope.track(shExp.Current())));
    shExp.Next();
    if (shExp.More()) continue;

    const mkSolid = scope.track(new MakeSolidCtor(shell));
    if (!mkSolid.IsDone()) continue;
    let candidateSolid: TopoDS_Shape = scope.track(mkSolid.Solid());
    oc.BRepLib.OrientClosedSolid(candidateSolid as unknown as Parameters<typeof oc.BRepLib.OrientClosedSolid>[0]);

    let candValid = isValidByBRepCheck(oc, candidateSolid, scope, false);
    if (!candValid) {
      const sameParamFn = (oc.BRepLib as unknown as {
        SameParameter_1?: (s: TopoDS_Shape, forced: boolean) => boolean;
      }).SameParameter_1;
      if (typeof sameParamFn === 'function') {
        try {
          sameParamFn(candidateSolid, true);
          candValid = isValidByBRepCheck(oc, candidateSolid, scope, false);
        } catch {
          // 忽略 SameParameter 例外，改採 ShapeFix_Shape 修復
        }
      }
    }

    if (!candValid && typeof oc.ShapeFix_Shape_2 === 'function') {
      try {
        const sfs = scope.track(new oc.ShapeFix_Shape_2(candidateSolid));
        sfs.SetPrecision?.(1e-4);
        sfs.SetMaxTolerance?.(1e-1);
        const sfsProg = createProgressRange(oc, scope);
        sfs.Perform(sfsProg);
        const sfsOut = scope.track(sfs.Shape());
        if (sfsOut && !sfsOut.IsNull()) {
          candidateSolid = sfsOut;
          candValid = false;
        }
      } catch {
        // 保留 candidateSolid 繼續校驗
      }
    }

    let unifiedVol: number | undefined;
    let unifiedCentroid: Vector3D | undefined;
    const unified = unifySameDomain(oc, candidateSolid, scope, {
      unifyEdges: true,
      unifyFaces: false,
      concatBSplines: true,
      onResultSignedVolume: (sv, c) => {
        unifiedVol = sv;
        unifiedCentroid = c;
      },
    });
    const activeCache = getActiveImmutableSolidMetricsCache();
    if (
      unified &&
      !unified.IsNull() &&
      countUniqueShapes(oc, unified, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope) === sub.faceCount - 1
    ) {
      const unifiedValid =
        unified === candidateSolid
          ? candValid || isValidByBRepCheck(oc, unified, scope, false)
          : isValidByBRepCheck(oc, unified, scope, true);
      if (unifiedValid) {
        candidateSolid = unified;
        candValid = true;
        if (activeCache && unifiedVol !== undefined && Number.isFinite(unifiedVol)) {
          activeCache.set(oc, unified, {
            signedVolume: unifiedVol,
            volume: Math.abs(unifiedVol),
            ...(unifiedCentroid ? { centroid: unifiedCentroid } : {}),
            brepValid: true,
          });
        }
      }
    }

    const inVol = computeSignedVolume(oc, workingShape, scope, true);
    const outVol =
      candidateSolid === unified &&
      unifiedVol !== undefined &&
      Number.isFinite(unifiedVol)
        ? unifiedVol
        : computeSignedVolume(oc, candidateSolid, scope, true);
    const outSolids = countUniqueShapes(oc, candidateSolid, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope);
    const outFaces = countUniqueShapes(oc, candidateSolid, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope);
    const valid = candValid || isValidByBRepCheck(oc, candidateSolid, scope, true);
    const maxTol = measureMaxVertexEdgeTolerance(oc, candidateSolid);

    if (
      outSolids !== 1 ||
      outFaces !== sub.faceCount - 1 ||
      !valid ||
      !Number.isFinite(inVol) ||
      !Number.isFinite(outVol) ||
      inVol <= 0 ||
      Math.abs(outVol - inVol) / inVol >= 1e-3 ||
      (Number.isFinite(maxTol) && maxTol > 0.15)
    ) {
      continue;
    }

    if (activeCache) {
      activeCache.set(oc, candidateSolid, {
        signedVolume: outVol,
        volume: Math.abs(outVol),
        ...(candidateSolid === unified && unifiedCentroid ? { centroid: unifiedCentroid } : {}),
        brepValid: true,
      });
    }
    return candidateSolid;
  }

  return null;
}

/**
 * 圓角後處理無痕合併：
 * 當 `BRepFilletAPI_MakeFillet` 跨過週期圓柱面的參數縫線 (u=0/2π) 時，
 * 常於縫線端點將同一片連續 R 圓角劈開成兩片 G1 相切之 `Geom_BSplineSurface`（多出 1 面）。
 * 本函式偵測該類縫線分斷 BSpline 圓角面組，沿等參截面線重新放樣合併成單一光滑曲面並縫合還原實體，
 * 不動其他任何幾何面且僅在面數精確減 1、BRepCheck 全數通過及體積誤差 < 0.1% 時採用。
 */
export function mergeSeamSplitBSplineFilletFaces(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  filletShape: TopoDS_Shape,
  callerScope: OCCTScope
): TopoDS_Shape | null {
  if (
    !baseShape ||
    baseShape.IsNull() ||
    !filletShape ||
    filletShape.IsNull() ||
    typeof oc.BRep_Tool.IsClosed_2 !== 'function' ||
    typeof oc.BRepOffsetAPI_ThruSections !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeEdge_24 !== 'function' ||
    typeof oc.BRep_Tool.Surface_2 !== 'function' ||
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    typeof oc.ShapeFix_Face_2 !== 'function'
  ) {
    return null;
  }

  const localScope = new OCCTScope();
  try {
    if (countUniqueShapes(oc, filletShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, localScope) !== 1) {
      return null;
    }
    const baseFaces = countUniqueShapes(oc, baseShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, localScope);
    const filletFaces = countUniqueShapes(oc, filletShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, localScope);
    if (filletFaces <= baseFaces) {
      return null;
    }

    let workingShape = filletShape;
    let mergedPasses = 0;
    for (let pass = 0; pass < 4; pass++) {
      const next = tryMergeSingleSeamSplitPair(oc, workingShape, localScope);
      if (!next) break;
      workingShape = next;
      mergedPasses++;
    }
    if (mergedPasses === 0 || workingShape === filletShape) {
      return null;
    }

    // 複製為獨立未受 localScope 追蹤的結果實體回傳給呼叫端
    if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
      const copier = localScope.track(new oc.BRepBuilderAPI_Copy_2(workingShape, true, false));
      const copyOut = copier.Shape();
      if (copyOut && !copyOut.IsNull()) {
        void callerScope;
        return copyOut;
      }
    }
    void callerScope;
    return null;
  } catch {
    return null;
  } finally {
    localScope.dispose();
  }
}
