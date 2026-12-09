/**
 * OpenCASCADE 3D 螺旋曲線幾何運算引擎 (Helix Curve Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeHelix.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）與鐵律三（Worker 隔離）：
 * 1. 路徑 A（等螺距圓柱螺旋解析曲線）：
 *    透過 Geom_CylindricalSurface_1 + Geom2d_Line_3 + BRepBuilderAPI_MakeEdge_31 + BRepLib.BuildCurve3d
 *    生成精確解析 3D 螺旋邊線並封裝為單一連續 TopoDS_Wire。
 * 2. 路徑 B（錐度螺旋／變螺距／變徑螺旋）：
 *    透過高密度取樣點 + GeomAPI_PointsToBSpline_2 (C2 連續) + BRepBuilderAPI_MakeEdge_24 生成平滑 3D 螺旋線框。
 * 3. 輔助軸脊線生成 (`buildHelixAxisWire`)：
 *    依據螺旋起點與總高（含上下延伸餘裕）建構直線 TopoDS_Wire，供 makeSweep SetMode_5 防扭轉螺紋掃掠。
 * 4. 所有暫存 C++ 實例 100% 納入 OCCTScope 管理釋放。
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Wire,
  TopoDS_Edge,
} from '../../../types/occ';
import type {
  HelixCurveFeature,
  VariablePitchRegion,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import {
  SketchPlaneDefinition,
  normalizeVec,
  crossVec,
  dotVec,
  addVec,
  subVec,
  scaleVec,
  rotateVecByQuaternion,
} from '../../../utils/sketchPlaneMath';
import { chooseOrthogonalVector, getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { OCCTScope } from '../OCCTScope';
import { resolveSubShapeRef } from '../TNPEngine';
import {
  extractPlaneFromSolidFace,
  extractEdgeAxisFromSolid,
  extractAxisFromSubShapeRef,
} from '../dagReferenceResolver';
import { buildSubShapeIndex, getSubShape } from './tesselate';

export interface HelixEvalContext {
  oc: OpenCascadeInstance;
  currentSolid?: TopoDS_Shape;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
  resolveShapeByFeatureId: (featureId: string) => TopoDS_Shape | undefined;
}

export interface ResolvedHelixParams {
  radius: number;
  pitch: number;
  height: number;
  revolutions: number;
  startAngleDeg: number;
  handedness: 'RIGHT_HAND' | 'LEFT_HAND';
  taperAngleDeg: number;
  taperOutward: boolean;
  isVariablePitch: boolean;
  variablePitchRegions: VariablePitchRegion[];
  isReversed: boolean;
}

export interface HelixFrame {
  origin: Vector3D;
  xDir: Vector3D;
  yDir: Vector3D;
  zDir: Vector3D;
}

export interface MakeHelixResult {
  wire: TopoDS_Wire;
  frame: HelixFrame;
  params: ResolvedHelixParams;
  samplePoints: Vector3D[];
  repairedBasePlaneOrFaceRef?: TopoSubShapeRef;
}

/**
 * 依據 definitionMode 推導並校驗螺旋參數 (確保 height === pitch * revolutions)
 */
export function resolveHelixParameters(helix: HelixCurveFeature): ResolvedHelixParams {
  const radius = Number(helix.radius);
  if (!Number.isFinite(radius) || radius <= 1e-4) {
    throw new Error(`螺旋曲線「${helix.name}」的起始半徑必須大於 0.0001 mm。`);
  }

  let pitch = Number(helix.pitch);
  let height = Number(helix.height);
  let revolutions = Number(helix.revolutions);

  if (helix.isVariablePitch && helix.variablePitchRegions && helix.variablePitchRegions.length >= 2) {
    const sorted = [...helix.variablePitchRegions].sort((a, b) => a.revolution - b.revolution);
    for (const reg of sorted) {
      if (!Number.isFinite(reg.revolution) || reg.revolution < 0) {
        throw new Error(`螺旋曲線「${helix.name}」變螺距圈數不可為負數。`);
      }
      if (!Number.isFinite(reg.pitch) || reg.pitch <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」變螺距區段之螺距必須大於 0。`);
      }
      if (!Number.isFinite(reg.radius) || reg.radius <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」變螺距區段之半徑必須大於 0。`);
      }
    }
    const maxRev = sorted[sorted.length - 1].revolution;
    if (maxRev <= 1e-4) {
      throw new Error(`螺旋曲線「${helix.name}」變螺距總圈數必須大於 0。`);
    }
    revolutions = maxRev;
    let totalH = 0;
    for (let i = 0; i + 1 < sorted.length; i++) {
      const dRev = sorted[i + 1].revolution - sorted[i].revolution;
      totalH += 0.5 * (sorted[i].pitch + sorted[i + 1].pitch) * dRev;
    }
    height = totalH;
    pitch = totalH / revolutions;

    return {
      radius: sorted[0].radius,
      pitch,
      height,
      revolutions,
      startAngleDeg: Number.isFinite(helix.startAngleDeg) ? helix.startAngleDeg : 0,
      handedness: helix.handedness ?? 'RIGHT_HAND',
      taperAngleDeg: Number.isFinite(helix.taperAngleDeg) ? (helix.taperAngleDeg ?? 0) : 0,
      taperOutward: helix.taperOutward !== false,
      isVariablePitch: true,
      variablePitchRegions: sorted,
      isReversed: Boolean(helix.isReversed),
    };
  }

  switch (helix.definitionMode) {
    case 'PITCH_AND_REVOLUTIONS': {
      if (!Number.isFinite(pitch) || pitch <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」的螺距必須大於 0.0001 mm。`);
      }
      if (!Number.isFinite(revolutions) || revolutions <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」的圈數必須大於 0.0001。`);
      }
      height = pitch * revolutions;
      break;
    }
    case 'HEIGHT_AND_REVOLUTIONS': {
      if (!Number.isFinite(height) || height <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」的總高度必須大於 0.0001 mm。`);
      }
      if (!Number.isFinite(revolutions) || revolutions <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」的圈數必須大於 0.0001。`);
      }
      pitch = height / revolutions;
      break;
    }
    case 'HEIGHT_AND_PITCH': {
      if (!Number.isFinite(height) || height <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」的總高度必須大於 0.0001 mm。`);
      }
      if (!Number.isFinite(pitch) || pitch <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」的螺距必須大於 0.0001 mm。`);
      }
      revolutions = height / pitch;
      break;
    }
    default: {
      if (!Number.isFinite(pitch) || pitch <= 1e-4 || !Number.isFinite(revolutions) || revolutions <= 1e-4) {
        throw new Error(`螺旋曲線「${helix.name}」缺少合法的螺距或圈數設定。`);
      }
      height = pitch * revolutions;
      break;
    }
  }

  const taperAngleDeg = Number.isFinite(helix.taperAngleDeg) ? (helix.taperAngleDeg ?? 0) : 0;
  if (Math.abs(taperAngleDeg) >= 89.9) {
    throw new Error(`螺旋曲線「${helix.name}」錐度角必須小於 89.9°。`);
  }

  return {
    radius,
    pitch,
    height,
    revolutions,
    startAngleDeg: Number.isFinite(helix.startAngleDeg) ? helix.startAngleDeg : 0,
    handedness: helix.handedness ?? 'RIGHT_HAND',
    taperAngleDeg,
    taperOutward: helix.taperOutward !== false,
    isVariablePitch: false,
    variablePitchRegions: [],
    isReversed: Boolean(helix.isReversed),
  };
}

function resolveAxisPose(
  ref: string | TopoSubShapeRef,
  ctx: HelixEvalContext,
  scope: OCCTScope
): { origin: Vector3D; direction: Vector3D } {
  if (typeof ref === 'string') {
    if (ref === 'axis-x') return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } };
    if (ref === 'axis-y') return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };
    if (ref === 'axis-z') return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } };

    const dl = ctx.evaluatedDatumLines?.get(ref);
    if (dl) {
      return { origin: dl.origin, direction: normalizeVec(dl.direction) };
    }

    const parts = ref.split(':');
    if (parts.length === 2 && ctx.evaluatedCoordSystems?.has(parts[0])) {
      const cs = ctx.evaluatedCoordSystems.get(parts[0])!;
      const axisKey = parts[1].toUpperCase();
      if (axisKey === 'X') return { origin: cs.placement.position, direction: cs.xDir };
      if (axisKey === 'Y') return { origin: cs.placement.position, direction: cs.yDir };
      if (axisKey === 'Z') return { origin: cs.placement.position, direction: cs.zDir };
    }

    throw new Error(`找不到螺旋中心軸參考「${ref}」。`);
  }

  const targetSolid =
    (ref.sourceFeatureId ? ctx.resolveShapeByFeatureId(ref.sourceFeatureId) : undefined) ??
    ctx.currentSolid;
  if (!targetSolid || targetSolid.IsNull()) {
    throw new Error(`找不到螺旋中心軸參考「${ref.persistentId}」對應之 3D 實體。`);
  }

  const resolved = resolveSubShapeRef(ctx.oc, targetSolid, ref, scope);
  const idx = resolved ? resolved.resolvedIndex : ref.localIndex;

  if (ref.subType === 'FACE') {
    const ax = extractAxisFromSubShapeRef(ctx.oc, targetSolid, resolved ? resolved.updatedRef : ref, scope);
    if (ax) return { origin: ax.origin, direction: normalizeVec(ax.direction) };
  } else if (ref.subType === 'EDGE') {
    const ax = extractEdgeAxisFromSolid(ctx.oc, targetSolid, idx, scope);
    if (ax) return { origin: ax.origin, direction: normalizeVec(ax.direction) };
  }

  throw new Error(`無法從參考「${ref.persistentId}」解析出有效的螺旋中心軸。`);
}

/**
 * 解析螺旋曲線之局部右手座標系 (Origin, X_ax, Y_ax, Z_ax)
 */
export function resolveHelixFrame(
  helix: HelixCurveFeature,
  ctx: HelixEvalContext,
  scope: OCCTScope
): { frame: HelixFrame; repairedBasePlaneOrFaceRef?: TopoSubShapeRef } {
  let basePlane: SketchPlaneDefinition | null = null;
  let repairedRef: TopoSubShapeRef | undefined;

  const ref = helix.basePlaneOrFaceRef;
  if (typeof ref === 'string') {
    basePlane = ctx.evaluatedDatumPlanes.get(ref) ?? null;
    if (!basePlane) {
      const defaults = getDefaultDatumPlanes();
      const def = defaults.find((d) => d.id === ref);
      if (def) {
        const rot = def.placement.rotation;
        basePlane = {
          id: def.id,
          name: def.name,
          origin: { ...def.placement.position },
          normal: normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)),
          xDir: normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)),
          yDir: normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)),
        };
      }
    }
    if (!basePlane) {
      throw new Error(`找不到螺旋起點基準面「${ref}」。`);
    }
  } else if (ref && typeof ref === 'object') {
    const targetSolid =
      (ref.sourceFeatureId ? ctx.resolveShapeByFeatureId(ref.sourceFeatureId) : undefined) ??
      ctx.currentSolid;
    if (!targetSolid || targetSolid.IsNull()) {
      throw new Error(`找不到螺旋起點面「${ref.persistentId}」對應之 3D 實體。`);
    }

    const resolved = resolveSubShapeRef(ctx.oc, targetSolid, ref, scope);
    let faceIdx = ref.localIndex;
    if (resolved) {
      faceIdx = resolved.resolvedIndex;
      if (resolved.resolvedIndex !== ref.localIndex) {
        repairedRef = resolved.updatedRef;
      }
    } else {
      const subIdx = buildSubShapeIndex(ctx.oc, targetSolid, scope);
      if (faceIdx < 0 || faceIdx >= subIdx.faceCount) {
        throw new Error(`無法解析螺旋起點面參照「${ref.persistentId}」。`);
      }
      // ensure subIdx face exists
      getSubShape(ctx.oc, subIdx, 'FACE', faceIdx);
    }

    basePlane = extractPlaneFromSolidFace(ctx.oc, targetSolid, faceIdx, 0, false, scope);
    if (!basePlane) {
      throw new Error(`無法從參考面「${ref.persistentId}」萃取平坦螺旋基準面。`);
    }
  } else {
    throw new Error(`螺旋曲線「${helix.name}」缺少起點基準面或實體面參考。`);
  }

  let origin = { ...basePlane.origin };
  let xDir = normalizeVec(basePlane.xDir);
  let zDir = normalizeVec(basePlane.normal);

  if (helix.axisRef) {
    const axisPose = resolveAxisPose(helix.axisRef, ctx, scope);
    let axDir = normalizeVec(axisPose.direction);
    if (dotVec(axDir, zDir) < 0) {
      axDir = scaleVec(axDir, -1);
    }
    zDir = axDir;

    // 將軸原點投影至起點平面上作為圓心
    const diff = subVec(origin, axisPose.origin);
    const t = dotVec(diff, zDir);
    origin = addVec(axisPose.origin, scaleVec(zDir, t));

    // 重新正交化 xDir
    const xProj = subVec(xDir, scaleVec(zDir, dotVec(xDir, zDir)));
    const xLen = Math.hypot(xProj.x, xProj.y, xProj.z);
    if (xLen > 1e-6) {
      xDir = scaleVec(xProj, 1 / xLen);
    } else {
      xDir = normalizeVec(chooseOrthogonalVector(zDir));
    }
  }

  if (helix.centerOffset) {
    const u = helix.centerOffset.u || 0;
    const v = helix.centerOffset.v || 0;
    const baseY = normalizeVec(crossVec(zDir, xDir));
    origin = addVec(origin, addVec(scaleVec(xDir, u), scaleVec(baseY, v)));
  }

  if (helix.isReversed) {
    zDir = scaleVec(zDir, -1);
  }

  // 右手系 Y = Z x X
  const yDir = normalizeVec(crossVec(zDir, xDir));

  return {
    frame: { origin, xDir, yDir, zDir },
    repairedBasePlaneOrFaceRef: repairedRef,
  };
}

/**
 * 建構螺旋中心軸輔助直線線框 (供 makeSweep SetMode_5 防扭轉螺紋掃掠)
 * 回傳 untracked TopoDS_Wire，由呼叫端 OCCTScope 管理。
 */
export function buildHelixAxisWire(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  direction: Vector3D,
  height: number,
  _scope: OCCTScope,
  margin = 0.1
): TopoDS_Wire {
  const dir = normalizeVec(direction);
  const p1Coords = addVec(origin, scaleVec(dir, -margin));
  const p2Coords = addVec(origin, scaleVec(dir, height + margin));

  const internalScope = new OCCTScope();
  try {
    const p1 = internalScope.track(new oc.gp_Pnt_3(p1Coords.x, p1Coords.y, p1Coords.z));
    const p2 = internalScope.track(new oc.gp_Pnt_3(p2Coords.x, p2Coords.y, p2Coords.z));
    const mkEdge = internalScope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    if (!mkEdge.IsDone()) {
      throw new Error('buildHelixAxisWire: 無法建立螺旋中心軸邊線。');
    }
    const edge = internalScope.track(mkEdge.Edge());
    const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkWire.Add_1(edge);
    if (!mkWire.IsDone()) {
      throw new Error('buildHelixAxisWire: 無法建立螺旋中心軸線框。');
    }
    const wire = mkWire.Wire();
    return wire;
  } finally {
    internalScope.dispose();
  }
}

/**
 * 對 TopoDS_Wire 取樣離散 3D 折線點座標（供視埠與預覽渲染使用）
 */
export function sampleHelixWirePoints(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  minSamples: number,
  scope: OCCTScope
): Vector3D[] {
  const points: Vector3D[] = [];
  const edgeExp = scope.track(
    new oc.TopExp_Explorer_2(
      wire,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  const edges: TopoDS_Edge[] = [];
  while (edgeExp.More()) {
    const cur = scope.track(edgeExp.Current());
    edges.push(scope.track(oc.TopoDS.Edge_1(cur)));
    edgeExp.Next();
  }

  if (edges.length === 0) return points;
  const stepsPerEdge = Math.max(24, Math.ceil(minSamples / edges.length));

  for (let eIdx = 0; eIdx < edges.length; eIdx++) {
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edges[eIdx]));
    const uMin = adaptor.FirstParameter();
    const uMax = adaptor.LastParameter();
    const startStep = eIdx === 0 ? 0 : 1;
    for (let i = startStep; i <= stepsPerEdge; i++) {
      const u = uMin + ((uMax - uMin) * i) / stepsPerEdge;
      const pnt = scope.track(adaptor.Value(u));
      points.push({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() });
    }
  }

  return points;
}

function buildAnalyticalCylindricalHelixWire(
  oc: OpenCascadeInstance,
  frame: HelixFrame,
  params: ResolvedHelixParams,
  internalScope: OCCTScope
): TopoDS_Wire {
  const originPnt = internalScope.track(
    new oc.gp_Pnt_3(frame.origin.x, frame.origin.y, frame.origin.z)
  );
  const zDir = internalScope.track(new oc.gp_Dir_4(frame.zDir.x, frame.zDir.y, frame.zDir.z));
  const xDir = internalScope.track(new oc.gp_Dir_4(frame.xDir.x, frame.xDir.y, frame.xDir.z));
  const ax3 = internalScope.track(new oc.gp_Ax3_3(originPnt, zDir, xDir));

  // 使用 trackTransient 登記裸指標：Handle_Geom_Surface_2 / Handle_Geom2d_Curve_2 會接管其所有權，避免 double-free 同時滿足靜態審計
  const cyl = internalScope.trackTransient(new oc.Geom_CylindricalSurface_1(ax3, params.radius));
  const hSurf = internalScope.track(new oc.Handle_Geom_Surface_2(cyl));

  const startRad = (params.startAngleDeg * Math.PI) / 180;
  const handSign = params.handedness === 'LEFT_HAND' ? -1 : 1;

  const p2d = internalScope.track(new oc.gp_Pnt2d_3(startRad, 0));
  const d2d = internalScope.track(new oc.gp_Dir2d_4(handSign * 2 * Math.PI, params.pitch));
  const line2d = internalScope.trackTransient(new oc.Geom2d_Line_3(p2d, d2d));
  const hLine2d = internalScope.track(new oc.Handle_Geom2d_Curve_2(line2d));

  const segLen = Math.hypot(2 * Math.PI, params.pitch) * params.revolutions;
  const mkEdge = internalScope.track(new oc.BRepBuilderAPI_MakeEdge_31(hLine2d, hSurf, 0, segLen));
  if (!mkEdge.IsDone()) {
    throw new Error('建立解析圓柱螺旋邊線失敗。');
  }
  const edge = internalScope.track(mkEdge.Edge());

  // 務必呼叫 BuildCurve3d 生成 3D 曲線表達
  oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 0);

  const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(edge);
  if (!mkWire.IsDone()) {
    throw new Error('建立解析圓柱螺旋線框失敗。');
  }
  return mkWire.Wire();
}

function evaluateVariablePitchAtRev(
  regions: VariablePitchRegion[],
  rev: number
): { pitch: number; radius: number } {
  if (rev <= regions[0].revolution) {
    return { pitch: regions[0].pitch, radius: regions[0].radius };
  }
  const last = regions[regions.length - 1];
  if (rev >= last.revolution) {
    return { pitch: last.pitch, radius: last.radius };
  }
  for (let i = 0; i + 1 < regions.length; i++) {
    const a = regions[i];
    const b = regions[i + 1];
    if (rev >= a.revolution && rev <= b.revolution) {
      const span = Math.max(1e-9, b.revolution - a.revolution);
      const t = (rev - a.revolution) / span;
      return {
        pitch: a.pitch + t * (b.pitch - a.pitch),
        radius: a.radius + t * (b.radius - a.radius),
      };
    }
  }
  return { pitch: last.pitch, radius: last.radius };
}

function buildBSplineHelixWire(
  oc: OpenCascadeInstance,
  frame: HelixFrame,
  params: ResolvedHelixParams,
  internalScope: OCCTScope
): TopoDS_Wire {
  const nSamples = Math.max(36, Math.ceil(params.revolutions * 48));
  const startRad = (params.startAngleDeg * Math.PI) / 180;
  const handSign = params.handedness === 'LEFT_HAND' ? -1 : 1;
  const taperSign = params.taperOutward ? 1 : -1;
  const tanTaper = Math.tan((params.taperAngleDeg * Math.PI) / 180);

  const ptsArray = internalScope.track(new oc.TColgp_Array1OfPnt_2(1, nSamples + 1));

  let accumZ = 0;
  let prevRev = 0;
  let prevPitch = params.isVariablePitch
    ? params.variablePitchRegions[0].pitch
    : params.pitch;

  for (let i = 0; i <= nSamples; i++) {
    const rev = (params.revolutions * i) / nSamples;
    let r = params.radius;

    if (params.isVariablePitch && params.variablePitchRegions.length >= 2) {
      const vp = evaluateVariablePitchAtRev(params.variablePitchRegions, rev);
      if (i > 0) {
        const dRev = rev - prevRev;
        accumZ += 0.5 * (prevPitch + vp.pitch) * dRev;
      }
      prevRev = rev;
      prevPitch = vp.pitch;
      r = vp.radius;
    } else {
      accumZ = rev * params.pitch;
    }

    if (Math.abs(params.taperAngleDeg) >= 1e-6) {
      r = r + taperSign * accumZ * tanTaper;
    }

    if (r <= 1e-4) {
      throw new Error(
        '螺旋曲線向內錐縮導致半徑小於或等於 0，請減小錐度角或降低高度。'
      );
    }

    const theta = startRad + handSign * 2 * Math.PI * rev;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    const px =
      frame.origin.x +
      r * (cosT * frame.xDir.x + sinT * frame.yDir.x) +
      accumZ * frame.zDir.x;
    const py =
      frame.origin.y +
      r * (cosT * frame.xDir.y + sinT * frame.yDir.y) +
      accumZ * frame.zDir.y;
    const pz =
      frame.origin.z +
      r * (cosT * frame.xDir.z + sinT * frame.yDir.z) +
      accumZ * frame.zDir.z;

    const pnt = internalScope.track(new oc.gp_Pnt_3(px, py, pz));
    ptsArray.SetValue(i + 1, pnt);
  }

  const bsp = internalScope.track(
    new oc.GeomAPI_PointsToBSpline_2(ptsArray, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, 1e-3)
  );
  if (!bsp.IsDone()) {
    throw new Error('GeomAPI_PointsToBSpline_2 無法擬合變螺距／錐度螺旋 B-Spline 曲線。');
  }
  const hBSpline = internalScope.track(bsp.Curve());
  const hCurve = internalScope.track(new oc.Handle_Geom_Curve_2(hBSpline.get()));
  const mkEdge = internalScope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
  if (!mkEdge.IsDone()) {
    throw new Error('建立 B-Spline 螺旋邊線失敗。');
  }
  const edge = internalScope.track(mkEdge.Edge());

  const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(edge);
  if (!mkWire.IsDone()) {
    throw new Error('建立 B-Spline 螺旋線框失敗。');
  }
  return mkWire.Wire();
}

/**
 * 建構 3D 螺旋曲線 TopoDS_Wire（回傳 untracked wire，由呼叫者 / ShapeRegistry 管理）
 */
export function makeHelix(
  helix: HelixCurveFeature,
  ctx: HelixEvalContext,
  scope: OCCTScope
): MakeHelixResult {
  const params = resolveHelixParameters(helix);
  const { frame, repairedBasePlaneOrFaceRef } = resolveHelixFrame(helix, ctx, scope);

  const internalScope = new OCCTScope();
  let wire: TopoDS_Wire;
  try {
    const useBSpline =
      params.isVariablePitch || Math.abs(params.taperAngleDeg) >= 1e-6;

    wire = useBSpline
      ? buildBSplineHelixWire(ctx.oc, frame, params, internalScope)
      : buildAnalyticalCylindricalHelixWire(ctx.oc, frame, params, internalScope);

    if (!wire || wire.IsNull()) {
      throw new Error(`螺旋曲線「${helix.name}」產出空線框。`);
    }

    const minSamples = Math.max(64, Math.ceil(params.revolutions * 64));
    const samplePoints = sampleHelixWirePoints(ctx.oc, wire, minSamples, internalScope);

    return {
      wire,
      frame,
      params,
      samplePoints,
      repairedBasePlaneOrFaceRef,
    };
  } finally {
    internalScope.dispose();
  }
}
