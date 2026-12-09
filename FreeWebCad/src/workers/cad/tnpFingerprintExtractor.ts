/**
 * TNP 子圖元幾何指紋提取與類型相容性檢查
 * File: FreeWebCad/src/workers/cad/tnpFingerprintExtractor.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
} from '../../types/occ';
import {
  TopoFingerprint,
  TopoSubShapeRef,
  TopoShapeType,
  SurfaceType,
  CurveType,
} from '../../types/tnp';
import { Vector3D } from '../../types/math';
import { OCCTScope } from './OCCTScope';
import { buildSubShapeIndex, getSubShape, SubShapeKind } from './operations/tesselate';

export type TNPResolutionStatus = 'MATCHED' | 'DANGLING';

export function getEnumVal(enumObj: Record<string, unknown> | undefined, key: string): number | undefined {
  if (!enumObj) return undefined;
  const entry = enumObj[key];
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object' && entry !== null && 'value' in entry) {
    const val = (entry as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

export function toSubShapeKind(subType: TopoShapeType): SubShapeKind {
  if (subType === 'FACE') return 'FACE';
  if (subType === 'EDGE') return 'EDGE';
  return 'VERTEX';
}

/**
 * 檢查兩表面類型是否相容 (相容 'BSPLINE' 與 'BSPLINE_SURFACE')
 */
export function areSurfaceTypesCompatible(target?: SurfaceType, candidate?: SurfaceType): boolean {
  if (!target || !candidate) return true;
  if (target === candidate) return true;
  if (
    (target === 'BSPLINE' || target === 'BSPLINE_SURFACE') &&
    (candidate === 'BSPLINE' || candidate === 'BSPLINE_SURFACE')
  ) {
    return true;
  }
  return false;
}

/**
 * 檢查兩曲線類型是否相容
 * (3D 網格細分無法區分幾何圓弧與圓形/橢圓形 NURBS B-Spline，因此允許圓錐/NURBS 互通，
 *  同時嚴格維持直線 LINE 與封閉圓錐曲線隔離，以保留既有錯配攔截機制。)
 */
export function areCurveTypesCompatible(target?: CurveType, candidate?: CurveType): boolean {
  if (!target || !candidate) return true;
  if (target === candidate) return true;
  const analyticConics = new Set<CurveType>(['CIRCLE', 'ELLIPSE', 'HYPERBOLA', 'PARABOLA']);
  if (
    (target === 'BSPLINE' || target === 'OTHER') &&
    (analyticConics.has(candidate) || candidate === 'BSPLINE' || candidate === 'OTHER')
  ) {
    return true;
  }
  if (
    (candidate === 'BSPLINE' || candidate === 'OTHER') &&
    (analyticConics.has(target) || target === 'BSPLINE' || target === 'OTHER')
  ) {
    return true;
  }
  return false;
}

/**
 * 取得參照中的幾何指紋 (相容 ref.fingerprint 與 ref.persistentFingerprint)
 */
export function getFingerprintFromRef(ref: TopoSubShapeRef): TopoFingerprint | undefined {
  return (
    ref.fingerprint ||
    (ref as { persistentFingerprint?: TopoFingerprint }).persistentFingerprint
  );
}

/**
 * 為單一子圖元 (FACE, EDGE, VERTEX) 提取空間幾何特徵指紋
 */
export function computeSubShapeFingerprint(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  subType: TopoShapeType,
  scope: OCCTScope
): TopoFingerprint {
  if (!shape || shape.IsNull()) {
    throw new Error('computeSubShapeFingerprint: shape is null or undefined.');
  }

  if (subType === 'FACE') {
    const topoFace: TopoDS_Face = oc.TopoDS.Face_1(shape);
    const props = scope.track(new oc.GProp_GProps_1());

    // 依據 Task 3.5 規範：強制傳入 4 個參數 (shape, props, false, false)
    oc.BRepGProp.SurfaceProperties_1(topoFace, props, false, false);
    const area = props.Mass();
    const com = scope.track(props.CentreOfMass());
    const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

    let surfaceType: SurfaceType | undefined = undefined;
    let normalOrDirection: Vector3D | undefined = undefined;

    try {
      const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(topoFace, true));
      const typeVal = surfAdaptor.GetType()?.value;
      const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;

      if (surfEnum) {
        const planeVal = getEnumVal(surfEnum, 'GeomAbs_Plane');
        const cylVal = getEnumVal(surfEnum, 'GeomAbs_Cylinder');
        const coneVal = getEnumVal(surfEnum, 'GeomAbs_Cone');
        const sphereVal = getEnumVal(surfEnum, 'GeomAbs_Sphere');
        const torusVal = getEnumVal(surfEnum, 'GeomAbs_Torus');
        const bezierVal = getEnumVal(surfEnum, 'GeomAbs_BezierSurface');
        const bsplineVal = getEnumVal(surfEnum, 'GeomAbs_BSplineSurface');
        const revVal = getEnumVal(surfEnum, 'GeomAbs_SurfaceOfRevolution');
        const extVal = getEnumVal(surfEnum, 'GeomAbs_SurfaceOfExtrusion');

        if (planeVal !== undefined && typeVal === planeVal) {
          surfaceType = 'PLANE';
          const pln = scope.track(surfAdaptor.Plane());
          const pos = scope.track(pln.Position());
          const dir = scope.track(pos.Direction());
          let nx = dir.X();
          let ny = dir.Y();
          let nz = dir.Z();

          // 左手系 gp_Ax3 (!pos.Direct()) 時 UV 參變法向為 X×Y = -Direction，必須先翻轉再乘 TopAbs_REVERSED，否則將與網格真實外法向相反 (180° / score=3.0)
          if (typeof pos.Direct === 'function' && !pos.Direct()) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
          }

          // 檢查表面法向方向性 (Reversed 需取反)
          const ori =
            typeof topoFace.Orientation_1 === 'function'
              ? topoFace.Orientation_1()
              : topoFace.Orientation();
          const revEnumVal = getEnumVal(
            oc.TopAbs_Orientation as unknown as Record<string, unknown> | undefined,
            'TopAbs_REVERSED'
          );
          const oriVal =
            typeof ori === 'object' && ori !== null && 'value' in ori
              ? (ori as { value: number }).value
              : Number(ori);
          const isReversed = revEnumVal !== undefined ? oriVal === revEnumVal : oriVal === 1;
          if (isReversed) {
            nx = -nx;
            ny = -ny;
            nz = -nz;
          }
          normalOrDirection = { x: nx, y: ny, z: nz };
        } else if (cylVal !== undefined && typeVal === cylVal) {
          surfaceType = 'CYLINDER';
        } else if (coneVal !== undefined && typeVal === coneVal) {
          surfaceType = 'CONE';
        } else if (sphereVal !== undefined && typeVal === sphereVal) {
          surfaceType = 'SPHERE';
        } else if (torusVal !== undefined && typeVal === torusVal) {
          surfaceType = 'TORUS';
        } else if (
          (bsplineVal !== undefined && typeVal === bsplineVal) ||
          (bezierVal !== undefined && typeVal === bezierVal)
        ) {
          surfaceType = 'BSPLINE_SURFACE';
        } else if (revVal !== undefined && typeVal === revVal) {
          surfaceType = 'REVOLUTION';
        } else if (extVal !== undefined && typeVal === extVal) {
          surfaceType = 'EXTRUSION';
        } else {
          surfaceType = 'OTHER';
        }
      }
    } catch {
      surfaceType = undefined;
    }

    const adjacentSubShapeHashes: string[] = [];
    try {
      const edgeExp = scope.track(
        new oc.TopExp_Explorer_2(
          topoFace,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (edgeExp.More()) {
        const eShape = scope.track(edgeExp.Current());
        const tEdge = scope.track(oc.TopoDS.Edge_1(eShape));
        const eProps = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.LinearProperties(tEdge, eProps, false, false);
        const eLen = eProps.Mass();
        adjacentSubShapeHashes.push(`E:${eLen.toFixed(2)}`);
        edgeExp.Next();
      }
    } catch {
      // fallback if edge extraction fails
    }

    return {
      surfaceType,
      areaOrLength: area,
      centroid,
      normalOrDirection,
      adjacentSubShapeHashes,
    };
  } else if (subType === 'EDGE') {
    const topoEdge: TopoDS_Edge = oc.TopoDS.Edge_1(shape);
    const props = scope.track(new oc.GProp_GProps_1());

    // 依據 Task 3.5 規範：強制傳入 4 個參數 (shape, props, false, false)
    oc.BRepGProp.LinearProperties(topoEdge, props, false, false);
    const length = props.Mass();
    const com = scope.track(props.CentreOfMass());
    const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

    let curveType: CurveType | undefined = undefined;
    let normalOrDirection: Vector3D | undefined = undefined;
    let curvatureExtrema: Vector3D | undefined = undefined;

    try {
      const curveAdaptor = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
      const typeVal = curveAdaptor.GetType()?.value;
      const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;

      if (curveEnum) {
        const lineVal = getEnumVal(curveEnum, 'GeomAbs_Line');
        const circleVal = getEnumVal(curveEnum, 'GeomAbs_Circle');
        const ellipseVal = getEnumVal(curveEnum, 'GeomAbs_Ellipse');
        const hyperbolaVal = getEnumVal(curveEnum, 'GeomAbs_Hyperbola');
        const parabolaVal = getEnumVal(curveEnum, 'GeomAbs_Parabola');
        const bezierVal = getEnumVal(curveEnum, 'GeomAbs_BezierCurve');
        const bsplineVal = getEnumVal(curveEnum, 'GeomAbs_BSplineCurve');

        if (lineVal !== undefined && typeVal === lineVal) {
          curveType = 'LINE';
        } else if (circleVal !== undefined && typeVal === circleVal) {
          curveType = 'CIRCLE';
        } else if (ellipseVal !== undefined && typeVal === ellipseVal) {
          curveType = 'ELLIPSE';
        } else if (hyperbolaVal !== undefined && typeVal === hyperbolaVal) {
          curveType = 'HYPERBOLA';
        } else if (parabolaVal !== undefined && typeVal === parabolaVal) {
          curveType = 'PARABOLA';
        } else if (
          (bsplineVal !== undefined && typeVal === bsplineVal) ||
          (bezierVal !== undefined && typeVal === bezierVal)
        ) {
          curveType = 'BSPLINE';
        } else {
          curveType = 'OTHER';
        }
      }

      curvatureExtrema = undefined;
      const u1 = curveAdaptor.FirstParameter();
      const u2 = curveAdaptor.LastParameter();
      const p1 = scope.track(curveAdaptor.Value(u1));
      const p2 = scope.track(curveAdaptor.Value(u2));

      if (Number.isFinite(u1) && Number.isFinite(u2) && u2 > u1) {
        const uMid = (u1 + u2) * 0.5;
        const pMid = scope.track(curveAdaptor.Value(uMid));
        curvatureExtrema = { x: pMid.X(), y: pMid.Y(), z: pMid.Z() };
      }

      const dx = p2.X() - p1.X();
      const dy = p2.Y() - p1.Y();
      const dz = p2.Z() - p1.Z();
      const chordLen = Math.hypot(dx, dy, dz);
      if (chordLen > 1e-6) {
        normalOrDirection = { x: dx / chordLen, y: dy / chordLen, z: dz / chordLen };
      } else if (Number.isFinite(u1) && Number.isFinite(u2) && Math.abs(u2 - u1) > 1e-9) {
        // 封閉圓弧/圓邊 (p1 ≈ p2)：改以三等分點法向 (圓心軸向) 作為特徵方向；共線時退回中點切線
        const du = u2 - u1;
        const q1 = scope.track(curveAdaptor.Value(u1 + du / 3));
        const q2 = scope.track(curveAdaptor.Value(u1 + (2 * du) / 3));
        const ax = q1.X() - p1.X();
        const ay = q1.Y() - p1.Y();
        const az = q1.Z() - p1.Z();
        const bx = q2.X() - p1.X();
        const by = q2.Y() - p1.Y();
        const bz = q2.Z() - p1.Z();
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-9) {
          normalOrDirection = { x: nx / nLen, y: ny / nLen, z: nz / nLen };
        } else {
          const uMid = u1 + du * 0.5;
          const eps = Math.max(1e-5, Math.abs(du) * 1e-3);
          const pm1 = scope.track(curveAdaptor.Value(uMid - eps));
          const pm2 = scope.track(curveAdaptor.Value(uMid + eps));
          const tx = pm2.X() - pm1.X();
          const ty = pm2.Y() - pm1.Y();
          const tz = pm2.Z() - pm1.Z();
          const tLen = Math.hypot(tx, ty, tz);
          if (tLen > 1e-9) {
            normalOrDirection = { x: tx / tLen, y: ty / tLen, z: tz / tLen };
          }
        }
      }
    } catch {
      curveType = undefined;
    }

    const adjacentSubShapeHashes: string[] = [];
    try {
      const vertExp = scope.track(
        new oc.TopExp_Explorer_2(
          topoEdge,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (vertExp.More()) {
        const vShape = scope.track(vertExp.Current());
        const tVert = scope.track(oc.TopoDS.Vertex_1(vShape));
        const pnt = scope.track(oc.BRep_Tool.Pnt(tVert));
        adjacentSubShapeHashes.push(
          `V:${pnt.X().toFixed(2)},${pnt.Y().toFixed(2)},${pnt.Z().toFixed(2)}`
        );
        vertExp.Next();
      }
    } catch {
      // fallback
    }

    return {
      curveType,
      areaOrLength: length,
      centroid,
      normalOrDirection,
      adjacentSubShapeHashes,
      curvatureExtrema,
    };
  } else {
    // VERTEX
    const topoVertex: TopoDS_Vertex = oc.TopoDS.Vertex_1(shape);
    const pnt = scope.track(oc.BRep_Tool.Pnt(topoVertex));
    const centroid: Vector3D = { x: pnt.X(), y: pnt.Y(), z: pnt.Z() };

    return {
      areaOrLength: 0,
      centroid,
      adjacentSubShapeHashes: [],
    };
  }
}

/**
 * 建立一個完整的 TopoSubShapeRef (含幾何指紋)
 */
export function createTopoSubShapeRef(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  subType: TopoShapeType,
  localIndex: number,
  sourceFeatureId: string,
  persistentIdPrefix: string,
  scope: OCCTScope
): TopoSubShapeRef {
  const subIndex = buildSubShapeIndex(oc, solidShape, scope);
  const shape = getSubShape(oc, subIndex, toSubShapeKind(subType), localIndex);
  const fingerprint = computeSubShapeFingerprint(oc, shape, subType, scope);

  const ref: TopoSubShapeRef = {
    persistentId: `${persistentIdPrefix}:${localIndex}`,
    sourceFeatureId,
    subType,
    localIndex,
    fingerprint,
  };
  (ref as { persistentFingerprint?: TopoFingerprint; status?: TNPResolutionStatus }).persistentFingerprint = fingerprint;
  (ref as { status?: TNPResolutionStatus }).status = 'MATCHED';

  return ref;
}
