/**
 * 2D 草圖圖元正規化、尖點修復、開放輪廓擷取與 OCCT B-Spline 建構
 * File: FreeWebCad/src/workers/cad/operations/wireEdge/sketchLoopBuilder2D.ts
 */

/**
 * 4. 所有暫存 C++ 物件無條件登記於傳入之 internalScope，確保無任何記憶體洩漏
 */

import type {
  OpenCascadeInstance,
  TopoDS_Wire,
  TopoDS_Edge,
  TColStd_Array1OfReal,
  TColStd_Array1OfInteger,
} from '../../../../types/occ';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
  Point2D,
} from '../../../../types/sketch';
import { SketchPlaneDefinition } from '../../../../utils/sketchPlaneMath';
import {
  project2DPointTo3D,
} from '../../../../utils/datumPlanes';
import { arcStartPoint, arcEndPoint } from '../../../../utils/sketchGeometry';
import { OCCTScope } from '../../OCCTScope';

export interface ClassifiedLoop {
  wire: TopoDS_Wire;
  polygon: Point2D[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  signedArea: number;
  testPoint: Point2D;
  depth: number;
}

export interface Segment2D {
  sourceEntityId: string;
  start: Point2D;
  end: Point2D;
  edge: TopoDS_Edge;
  samples: Point2D[];
}

export interface OpenProfileEndpoint {
  entityId: string;
  point: Point2D;
}

export interface NormalizedSketchEntities {
  lines: SketchLineEntity[];
  arcs: SketchArcEntity[];
  circles: SketchCircleEntity[];
  ellipses: SketchEllipseEntity[];
  arcOfEllipses: SketchArcOfEllipseEntity[];
  hyperbolas: SketchHyperbolaEntity[];
  arcOfHyperbolas: SketchArcOfHyperbolaEntity[];
  parabolas: SketchParabolaEntity[];
  arcOfParabolas: SketchArcOfParabolaEntity[];
  bsplines: SketchBSplineEntity[];
}

/**
 * 展開所有圖元（包含 RECT 與 SLOT 分解為基本直線與圓弧）並過濾建構線
 */
export function normalizeSketchEntities(
  entities: SketchEntity[] | Record<string, SketchEntity>
): NormalizedSketchEntities {
  const entityList: SketchEntity[] = Array.isArray(entities)
    ? entities
    : Object.values(entities);

  const lines: SketchLineEntity[] = [];
  const arcs: SketchArcEntity[] = [];
  const circles: SketchCircleEntity[] = [];
  const ellipses: SketchEllipseEntity[] = [];
  const arcOfEllipses: SketchArcOfEllipseEntity[] = [];
  const hyperbolas: SketchHyperbolaEntity[] = [];
  const arcOfHyperbolas: SketchArcOfHyperbolaEntity[] = [];
  const parabolas: SketchParabolaEntity[] = [];
  const arcOfParabolas: SketchArcOfParabolaEntity[] = [];
  const bsplines: SketchBSplineEntity[] = [];

  for (const ent of entityList) {
    if (ent.isConstruction) continue;

    switch (ent.type) {
      case 'LINE':
        lines.push(ent);
        break;

      case 'ARC':
        arcs.push(ent);
        break;

      case 'CIRCLE':
        circles.push(ent);
        break;

      case 'ELLIPSE':
        ellipses.push(ent);
        break;

      case 'ARC_OF_ELLIPSE':
        arcOfEllipses.push(ent);
        break;

      case 'HYPERBOLA':
        hyperbolas.push(ent);
        break;

      case 'ARC_OF_HYPERBOLA':
        arcOfHyperbolas.push(ent);
        break;

      case 'PARABOLA':
        parabolas.push(ent);
        break;

      case 'ARC_OF_PARABOLA':
        arcOfParabolas.push(ent);
        break;

      case 'BSPLINE':
        bsplines.push(ent);
        break;

      case 'SLOT': {
        const slot = ent as SketchSlotEntity;
        const c1 = slot.center1;
        const c2 = slot.center2;
        const r = slot.radius;
        const dx = c2.x - c1.x;
        const dy = c2.y - c1.y;
        const len = Math.hypot(dx, dy);

        if (len > 1e-4 && r > 1e-4) {
          const ang = Math.atan2(dy, dx);
          const pA: Point2D = { x: c1.x - r * Math.sin(ang), y: c1.y + r * Math.cos(ang) };
          const pB: Point2D = { x: c2.x - r * Math.sin(ang), y: c2.y + r * Math.cos(ang) };
          const pC: Point2D = { x: c2.x + r * Math.sin(ang), y: c2.y - r * Math.cos(ang) };
          const pD: Point2D = { x: c1.x + r * Math.sin(ang), y: c1.y - r * Math.cos(ang) };

          // 2 條平行直線段
          lines.push(
            { id: `${slot.id}-l1`, type: 'LINE', start: pA, end: pB, isConstruction: false },
            { id: `${slot.id}-l2`, type: 'LINE', start: pC, end: pD, isConstruction: false }
          );

          // 2 個半圓弧 (a1 繞 c2 向外逆時針由 pC 掃向 pB；a2 繞 c1 向外逆時針由 pA 掃向 pD)
          arcs.push(
            {
              id: `${slot.id}-a1`,
              type: 'ARC',
              center: c2,
              radius: r,
              startAngle: ang - Math.PI / 2,
              endAngle: ang + Math.PI / 2,
              isConstruction: false,
            },
            {
              id: `${slot.id}-a2`,
              type: 'ARC',
              center: c1,
              radius: r,
              startAngle: ang + Math.PI / 2,
              endAngle: ang + (Math.PI * 3) / 2,
              isConstruction: false,
            }
          );
        }
        break;
      }

      default:
        break;
    }
  }

  healTangentCuspJunctions(lines, arcs);

  return {
    lines,
    arcs,
    circles,
    ellipses,
    arcOfEllipses,
    hyperbolas,
    arcOfHyperbolas,
    parabolas,
    arcOfParabolas,
    bsplines,
  };
}

/**
 * 針對封閉線框中「直線與圓弧相切反折形成 0° 尖點 (Hairpin Cusp)」的極端接點進行亞微米退讓癒合，
 * 避免微米級越界交叉或 BRepOffsetAPI_DraftAngle 拔模時沿切線錐面產生非流形自交。
 * （平滑 G1 圓角過渡其方向向量同向 `dot > 0`，不會觸發本退讓。）
 */
export function healTangentCuspJunctions(
  lines: SketchLineEntity[],
  arcs: SketchArcEntity[]
): void {
  const CONN_TOL = 1e-3;
  const TANGENT_RAD_TOL = 5e-4;
  const FOOT_WINDOW = 0.05;
  const RETRACT_ARC_LEN = 5e-4;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const ldx = line.end.x - line.start.x;
    const ldy = line.end.y - line.start.y;
    const lLen = Math.hypot(ldx, ldy);
    if (lLen <= 0.1) continue;

    const ux = ldx / lLen;
    const uy = ldy / lLen;

    for (let ai = 0; ai < arcs.length; ai++) {
      const arc = arcs[ai];
      if (arc.radius <= 0.1) continue;

      let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
      if (sweep <= 0) sweep += Math.PI * 2;
      if (sweep <= 1e-4) continue;

      // 投影圓心至直線求確切理論切點 foot
      const tProj = (arc.center.x - line.start.x) * ux + (arc.center.y - line.start.y) * uy;
      const footX = line.start.x + tProj * ux;
      const footY = line.start.y + tProj * uy;
      const distCenterToLine = Math.hypot(footX - arc.center.x, footY - arc.center.y);
      if (Math.abs(distCenterToLine - arc.radius) >= TANGENT_RAD_TOL) continue;

      const arcPts: [Point2D, Point2D] = [arcStartPoint(arc), arcEndPoint(arc)];
      const linePts: [Point2D, Point2D] = [line.start, line.end];

      let matched = false;
      for (let lIdx = 0 as 0 | 1; lIdx <= 1 && !matched; lIdx = (lIdx + 1) as 0 | 1) {
        const lEnd = linePts[lIdx];
        const lOther = linePts[lIdx === 0 ? 1 : 0];
        if (Math.hypot(lEnd.x - footX, lEnd.y - footY) >= FOOT_WINDOW) continue;

        const inDx = footX - lOther.x;
        const inDy = footY - lOther.y;
        const inLen = Math.hypot(inDx, inDy);
        if (inLen <= 1e-4) continue;
        const vLineInX = inDx / inLen;
        const vLineInY = inDy / inLen;

        for (let aIdx = 0 as 0 | 1; aIdx <= 1; aIdx = (aIdx + 1) as 0 | 1) {
          const aEnd = arcPts[aIdx];
          if (Math.hypot(lEnd.x - aEnd.x, lEnd.y - aEnd.y) > CONN_TOL) continue;

          // 圓弧在該端點遠離交點之切線方向 (start 端為 +CCW，end 端為 -CCW)
          const angFoot = Math.atan2(footY - arc.center.y, footX - arc.center.x);
          const tArcOutX = aIdx === 0 ? -Math.sin(angFoot) : Math.sin(angFoot);
          const tArcOutY = aIdx === 0 ? Math.cos(angFoot) : -Math.cos(angFoot);

          // 僅當線段來向與圓弧去向反折近 0° 尖點 (dot < -0.998) 時才進行亞微米退讓
          const dotDir = vLineInX * tArcOutX + vLineInY * tArcOutY;
          if (dotDir > -0.998) continue;

          // 若端點已位於安全非退化側 (> 4e-4 mm)，則完全不動
          const projAlongArc = (lEnd.x - footX) * tArcOutX + (lEnd.y - footY) * tArcOutY;
          if (projAlongArc >= 4e-4) {
            matched = true;
            break;
          }

          const dTheta = Math.min(sweep * 0.25, RETRACT_ARC_LEN / arc.radius);
          const newAng = aIdx === 0 ? angFoot + dTheta : angFoot - dTheta;
          const healedPt: Point2D = {
            x: arc.center.x + arc.radius * Math.cos(newAng),
            y: arc.center.y + arc.radius * Math.sin(newAng),
          };

          const curLine = lines[li];
          lines[li] =
            lIdx === 0
              ? { ...curLine, start: healedPt }
              : { ...curLine, end: healedPt };
          arcs[ai] =
            aIdx === 0
              ? { ...arc, startAngle: newAng }
              : { ...arc, endAngle: newAng };
          matched = true;
          break;
        }
      }
    }
  }
}

/**
 * 提取草圖中所有度數為 1 的未閉合端點資訊 (含原始圖元 ID 與 2D 座標)
 */
export function extractOpenProfileDetails(
  entities: SketchEntity[] | Record<string, SketchEntity>
): OpenProfileEndpoint[] {
  const {
    lines,
    arcs,
    arcOfEllipses,
    arcOfHyperbolas,
    arcOfParabolas,
    bsplines,
  } = normalizeSketchEntities(entities);
  const TOL = 1e-3;

  interface EndpointNode {
    point: Point2D;
    degree: number;
    entityId: string;
  }
  const nodes: EndpointNode[] = [];

  const addPoint = (p: Point2D, entityId: string) => {
    for (const node of nodes) {
      if (Math.hypot(node.point.x - p.x, node.point.y - p.y) <= TOL) {
        node.degree++;
        return;
      }
    }
    nodes.push({ point: { ...p }, degree: 1, entityId });
  };

  for (const line of lines) {
    addPoint(line.start, line.id);
    addPoint(line.end, line.id);
  }
  for (const arc of arcs) {
    addPoint(arcStartPoint(arc), arc.id);
    addPoint(arcEndPoint(arc), arc.id);
  }
  for (const elArc of arcOfEllipses) {
    const cosR = Math.cos(elArc.rotation);
    const sinR = Math.sin(elArc.rotation);
    const p1x =
      elArc.center.x +
      elArc.majorRadius * Math.cos(elArc.startAngle) * cosR -
      elArc.minorRadius * Math.sin(elArc.startAngle) * sinR;
    const p1y =
      elArc.center.y +
      elArc.majorRadius * Math.cos(elArc.startAngle) * sinR +
      elArc.minorRadius * Math.sin(elArc.startAngle) * cosR;
    const p2x =
      elArc.center.x +
      elArc.majorRadius * Math.cos(elArc.endAngle) * cosR -
      elArc.minorRadius * Math.sin(elArc.endAngle) * sinR;
    const p2y =
      elArc.center.y +
      elArc.majorRadius * Math.cos(elArc.endAngle) * sinR +
      elArc.minorRadius * Math.sin(elArc.endAngle) * cosR;
    addPoint({ x: p1x, y: p1y }, elArc.id);
    addPoint({ x: p2x, y: p2y }, elArc.id);
  }
  for (const hypArc of arcOfHyperbolas) {
    const cosR = Math.cos(hypArc.rotation);
    const sinR = Math.sin(hypArc.rotation);
    const p1x =
      hypArc.center.x +
      hypArc.majorRadius * Math.cosh(hypArc.startParam) * cosR -
      hypArc.minorRadius * Math.sinh(hypArc.startParam) * sinR;
    const p1y =
      hypArc.center.y +
      hypArc.majorRadius * Math.cosh(hypArc.startParam) * sinR +
      hypArc.minorRadius * Math.sinh(hypArc.startParam) * cosR;
    const p2x =
      hypArc.center.x +
      hypArc.majorRadius * Math.cosh(hypArc.endParam) * cosR -
      hypArc.minorRadius * Math.sinh(hypArc.endParam) * sinR;
    const p2y =
      hypArc.center.y +
      hypArc.majorRadius * Math.cosh(hypArc.endParam) * sinR +
      hypArc.minorRadius * Math.sinh(hypArc.endParam) * cosR;
    addPoint({ x: p1x, y: p1y }, hypArc.id);
    addPoint({ x: p2x, y: p2y }, hypArc.id);
  }
  for (const parArc of arcOfParabolas) {
    const cosR = Math.cos(parArc.rotation);
    const sinR = Math.sin(parArc.rotation);
    const lx1 = (parArc.startParam * parArc.startParam) / (4 * Math.max(1e-6, parArc.focalLength));
    const ly1 = parArc.startParam;
    const p1x = parArc.vertex.x + lx1 * cosR - ly1 * sinR;
    const p1y = parArc.vertex.y + lx1 * sinR + ly1 * cosR;
    const lx2 = (parArc.endParam * parArc.endParam) / (4 * Math.max(1e-6, parArc.focalLength));
    const ly2 = parArc.endParam;
    const p2x = parArc.vertex.x + lx2 * cosR - ly2 * sinR;
    const p2y = parArc.vertex.y + lx2 * sinR + ly2 * cosR;
    addPoint({ x: p1x, y: p1y }, parArc.id);
    addPoint({ x: p2x, y: p2y }, parArc.id);
  }
  for (const bsp of bsplines) {
    if (bsp.periodic) continue;
    const n = bsp.poles.length;
    if (n < 2) continue;
    const p0 = bsp.poles[0];
    const pLast = bsp.poles[n - 1];
    const closeTol = n >= 3 ? Math.max(TOL, 0.1) : TOL;
    if (Math.hypot(pLast.x - p0.x, pLast.y - p0.y) <= closeTol) {
      continue;
    }
    addPoint(p0, bsp.id);
    addPoint(pLast, bsp.id);
  }

  return nodes
    .filter((n) => n.degree === 1)
    .map((n) => ({ entityId: n.entityId, point: n.point }));
}

/**
 * 結構化輔助函式：提取成面失敗或未閉合草圖中問題圖元的 ID 陣列
 */
export function extractOpenProfileEntityIds(
  entities: SketchEntity[] | Record<string, SketchEntity>
): string[] {
  const details = extractOpenProfileDetails(entities);
  return Array.from(new Set(details.map((d) => d.entityId)));
}

/**
 * 依據 B-Spline 圖元在空間中建立拓撲邊 TopoDS_Edge 並萃取離散取樣點
 */
export function buildOCCTBSpline(
  oc: OpenCascadeInstance,
  bspline: SketchBSplineEntity,
  plane: SketchPlaneDefinition,
  scope: OCCTScope
): {
  edge: TopoDS_Edge;
  samples: Point2D[];
  start: Point2D;
  end: Point2D;
  isClosed: boolean;
} {
  const n = bspline.poles.length;
  const nearClosedNonPeriodic =
    !bspline.periodic &&
    n >= 3 &&
    Math.hypot(
      bspline.poles[n - 1].x - bspline.poles[0].x,
      bspline.poles[n - 1].y - bspline.poles[0].y
    ) <= 0.1;
  const ocPoles = scope.track(new oc.TColgp_Array1OfPnt_2(1, n));
  for (let i = 0; i < n; i++) {
    const polePt = nearClosedNonPeriodic && i === n - 1 ? bspline.poles[0] : bspline.poles[i];
    const p3d = project2DPointTo3D(polePt, plane);
    const pnt = scope.track(new oc.gp_Pnt_3(p3d.x, p3d.y, p3d.z));
    ocPoles.SetValue(i + 1, pnt);
  }

  const degree = Math.max(1, Math.min(bspline.degree, n - 1));

  let ocKnots: TColStd_Array1OfReal;
  let ocMults: TColStd_Array1OfInteger;

  if (bspline.knots && bspline.mults && bspline.knots.length > 0) {
    const kLen = bspline.knots.length;
    ocKnots = scope.track(new oc.TColStd_Array1OfReal_2(1, kLen));
    for (let i = 0; i < kLen; i++) {
      ocKnots.SetValue(i + 1, bspline.knots[i]);
    }
    const mLen = bspline.mults.length;
    ocMults = scope.track(new oc.TColStd_Array1OfInteger_2(1, mLen));
    for (let i = 0; i < mLen; i++) {
      ocMults.SetValue(i + 1, bspline.mults[i]);
    }
  } else if (bspline.periodic) {
    const kLen = n + 1;
    ocKnots = scope.track(new oc.TColStd_Array1OfReal_2(1, kLen));
    ocMults = scope.track(new oc.TColStd_Array1OfInteger_2(1, kLen));
    for (let i = 0; i < kLen; i++) {
      ocKnots.SetValue(i + 1, i);
      ocMults.SetValue(i + 1, 1);
    }
  } else {
    const kLen = n - degree + 1;
    ocKnots = scope.track(new oc.TColStd_Array1OfReal_2(1, kLen));
    ocMults = scope.track(new oc.TColStd_Array1OfInteger_2(1, kLen));
    for (let i = 0; i < kLen; i++) {
      ocKnots.SetValue(i + 1, kLen > 1 ? i / (kLen - 1) : 0);
      ocMults.SetValue(i + 1, i === 0 || i === kLen - 1 ? degree + 1 : 1);
    }
  }

  let bsplineCurve: unknown;
  if (bspline.weights && bspline.weights.length === n) {
    const ocWeights = scope.track(new oc.TColStd_Array1OfReal_2(1, n));
    for (let i = 0; i < n; i++) {
      ocWeights.SetValue(i + 1, bspline.weights[i]);
    }
    bsplineCurve = scope.trackTransient(
      new oc.Geom_BSplineCurve_2(
        ocPoles,
        ocWeights,
        ocKnots,
        ocMults,
        degree,
        bspline.periodic,
        false
      )
    );
  } else {
    bsplineCurve = scope.trackTransient(
      new oc.Geom_BSplineCurve_1(
        ocPoles,
        ocKnots,
        ocMults,
        degree,
        bspline.periodic
      )
    );
  }

  const hCurve = scope.track(new oc.Handle_Geom_Curve_2(bsplineCurve));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
  if (!mkEdge.IsDone()) {
    throw new Error(`buildOCCTBSpline: Failed to make edge for BSpline entity [${bspline.id}]`);
  }
  const edge = scope.track(mkEdge.Edge());

  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const uMin = adaptor.FirstParameter();
  const uMax = adaptor.LastParameter();
  const numSamples = Math.max(16, n * 8);
  const samples: Point2D[] = [];
  for (let s = 0; s <= numSamples; s++) {
    const u = uMin + (s / numSamples) * (uMax - uMin);
    const gp = adaptor.Value(u);
    const dx = gp.X() - plane.origin.x;
    const dy = gp.Y() - plane.origin.y;
    const dz = gp.Z() - plane.origin.z;
    const p2d: Point2D = {
      x: dx * plane.xDir.x + dy * plane.xDir.y + dz * plane.xDir.z,
      y: dx * plane.yDir.x + dy * plane.yDir.y + dz * plane.yDir.z,
    };
    samples.push(p2d);
    gp.delete();
  }

  const start = samples[0];
  const end = samples[samples.length - 1];
  const isClosed =
    bspline.periodic ||
    nearClosedNonPeriodic ||
    Math.hypot(end.x - start.x, end.y - start.y) <= 1e-3;

  return { edge, samples, start, end, isClosed };
}

/**
 * 建立所有幾何圖元的 3D 拓撲邊與獨立封閉環
 */