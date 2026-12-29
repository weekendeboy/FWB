/**
 * 2D 草圖圖元轉分段線環與內外孔分類建構器
 * File: FreeWebCad/src/workers/cad/operations/wireEdge/sketchWireSegments2D.ts
 */

/**
 * 4. 所有暫存 C++ 物件無條件登記於傳入之 internalScope，確保無任何記憶體洩漏
 */

import type {
  OpenCascadeInstance,
  TopoDS_Edge,
} from '../../../../types/occ';
import {
  SketchCircleEntity,
  Point2D,
} from '../../../../types/sketch';
import { SketchPlaneDefinition, project2Dto3D } from '../../../../utils/sketchPlaneMath';
import {
  computeConicAxes3D,
} from '../../../../utils/datumPlanes';
import { arcStartPoint, arcEndPoint } from '../../../../utils/sketchGeometry';
import { OCCTScope } from '../../OCCTScope';
import {
  computePolygonSignedArea,
  computePolygonBBox,
  getInteriorTestPoint,
} from '../wireFaceNesting';
import {
  type ClassifiedLoop,
  type Segment2D,
  buildOCCTBSpline,
} from './sketchLoopBuilder2D';
import type { NormalizedSketchEntities } from './sketchLoopBuilder2D';

const VERTEX_SNAP_TOL = 1e-3;

/**
 * 將相鄰距離 <= 1e-3 mm 的直線端點對齊至唯一正規 2D 座標（優先吸附至解析曲線端點錨點），
 * 使 OCCT BRepBuilderAPI_MakeEdge_3 建立之相鄰拓撲邊在 3D 空間中完全共點（gap === 0），
 * 根治 PlaneGCS 求解次微米殘差（1e-7 < gap <= 1e-3 mm）觸發 BRepCheck_Analyzer 非流形錯誤。
 */
function snapLineEndpointsToCanonical2D(
  lines: ReadonlyArray<{ start: Point2D; end: Point2D }>,
  curveAnchors: ReadonlyArray<Point2D>,
  tol: number = VERTEX_SNAP_TOL
): Array<{ start: Point2D; end: Point2D }> {
  const nLines = lines.length;
  if (nLines === 0) return [];

  const totalPts = nLines * 2;
  const pts: Point2D[] = new Array(totalPts);
  for (let i = 0; i < nLines; i++) {
    pts[i * 2] = lines[i].start;
    pts[i * 2 + 1] = lines[i].end;
  }

  // Union-Find 群聚所有距離 <= tol 之不同線段端點
  const parent = new Int32Array(totalPts);
  for (let i = 0; i < totalPts; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let curr = x;
    while (parent[curr] !== r) {
      const next = parent[curr];
      parent[curr] = r;
      curr = next;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let a = 0; a < totalPts; a++) {
    const pa = pts[a];
    const lineA = a >> 1;
    for (let b = a + 1; b < totalPts; b++) {
      if ((b >> 1) === lineA) continue; // 不將同一線段兩端合併
      const pb = pts[b];
      if (Math.hypot(pa.x - pb.x, pa.y - pb.y) <= tol) {
        union(a, b);
      }
    }
  }

  const clusters = new Map<number, number[]>();
  for (let i = 0; i < totalPts; i++) {
    const root = find(i);
    const group = clusters.get(root);
    if (group) group.push(i);
    else clusters.set(root, [i]);
  }

  const resolvedPts: Point2D[] = new Array(totalPts);
  for (const members of clusters.values()) {
    // 計算群組中心與最大離散距離
    let sumX = 0;
    let sumY = 0;
    let hasExactOrigin = false;
    for (const idx of members) {
      sumX += pts[idx].x;
      sumY += pts[idx].y;
      if (Math.hypot(pts[idx].x, pts[idx].y) <= 1e-9) {
        hasExactOrigin = true;
      }
    }
    const cx = sumX / members.length;
    const cy = sumY / members.length;

    // 1. 優先對齊最近的解析曲線端點錨點（不扭曲圓弧／圓錐／B-Spline 解析幾何）
    let bestAnchor: Point2D | null = null;
    let bestAnchorDist = tol;
    for (const anc of curveAnchors) {
      const d = Math.hypot(anc.x - cx, anc.y - cy);
      if (d <= bestAnchorDist) {
        bestAnchorDist = d;
        bestAnchor = anc;
      }
    }

    let canonical: Point2D;
    if (bestAnchor) {
      canonical = { x: bestAnchor.x, y: bestAnchor.y };
    } else if (members.length === 1) {
      canonical = { ...pts[members[0]] };
    } else {
      // 檢查群組內是否本就完全重合（gap === 0），若已重合則零改動保留原值
      const first = pts[members[0]];
      let maxDiff = 0;
      for (let k = 1; k < members.length; k++) {
        const p = pts[members[k]];
        const d = Math.hypot(p.x - first.x, p.y - first.y);
        if (d > maxDiff) maxDiff = d;
      }
      if (maxDiff === 0) {
        canonical = { ...first };
      } else if (hasExactOrigin && Math.hypot(cx, cy) <= tol) {
        canonical = { x: 0, y: 0 };
      } else {
        canonical = { x: cx, y: cy };
      }
    }

    for (const idx of members) {
      resolvedPts[idx] = canonical;
    }
  }

  const snapped: Array<{ start: Point2D; end: Point2D }> = new Array(nLines);
  for (let i = 0; i < nLines; i++) {
    const s = resolvedPts[i * 2];
    const e = resolvedPts[i * 2 + 1];
    if (Math.hypot(e.x - s.x, e.y - s.y) > 1e-4) {
      snapped[i] = { start: s, end: e };
    } else {
      snapped[i] = { start: { ...lines[i].start }, end: { ...lines[i].end } };
    }
  }
  return snapped;
}

export function buildEdgeSegmentsAndLoops(
  oc: OpenCascadeInstance,
  normalized: NormalizedSketchEntities,
  plane: SketchPlaneDefinition,
  scope: OCCTScope
): {
  closedLoops: ClassifiedLoop[];
  segments: Segment2D[];
  validCircles: SketchCircleEntity[];
} {
  const {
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
  } = normalized;

  const closedLoops: ClassifiedLoop[] = [];
  const segments: Segment2D[] = [];
  const validCircles = circles.filter((c) => c.radius > 1e-4);

  // 1. 處理所有圓形 (Circle - 獨立封閉環)
  for (const circ of validCircles) {
    const center3D = project2Dto3D(circ.center, plane);
    const pCenter = scope.track(new oc.gp_Pnt_3(center3D.x, center3D.y, center3D.z));
    const nDir = scope.track(new oc.gp_Dir_4(plane.normal.x, plane.normal.y, plane.normal.z));
    const xDir = scope.track(new oc.gp_Dir_4(plane.xDir.x, plane.xDir.y, plane.xDir.z));
    const ax2 = scope.track(new oc.gp_Ax2_2(pCenter, nDir, xDir));
    const gpCirc = scope.track(new oc.gp_Circ_2(ax2, circ.radius));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(gpCirc));

    if (!mkEdge.IsDone()) continue;
    const edge = scope.track(mkEdge.Edge());

    const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkWire.Add_1(edge);
    if (!mkWire.IsDone()) continue;
    const wire = scope.track(mkWire.Wire());

    const poly: Point2D[] = [];
    const numSamples = 32;
    for (let i = 0; i < numSamples; i++) {
      const theta = (i / numSamples) * Math.PI * 2;
      poly.push({
        x: circ.center.x + circ.radius * Math.cos(theta),
        y: circ.center.y + circ.radius * Math.sin(theta),
      });
    }

    const bbox = {
      minX: circ.center.x - circ.radius,
      minY: circ.center.y - circ.radius,
      maxX: circ.center.x + circ.radius,
      maxY: circ.center.y + circ.radius,
    };

    closedLoops.push({
      wire,
      polygon: poly,
      bbox,
      signedArea: Math.PI * circ.radius * circ.radius,
      testPoint: { ...circ.center },
      depth: 0,
    });
  }

  // 2. 處理所有橢圓形 (Ellipse - 獨立封閉環)
  for (const el of ellipses) {
    if (el.majorRadius <= 1e-4 || el.minorRadius <= 1e-4) continue;
    const axes = computeConicAxes3D(el.center, el.rotation, plane);
    const pCenter = scope.track(
      new oc.gp_Pnt_3(axes.center3D.x, axes.center3D.y, axes.center3D.z)
    );
    const nDir = scope.track(
      new oc.gp_Dir_4(axes.normalDir3D.x, axes.normalDir3D.y, axes.normalDir3D.z)
    );
    const xDir = scope.track(
      new oc.gp_Dir_4(axes.majorDir3D.x, axes.majorDir3D.y, axes.majorDir3D.z)
    );
    const ax2 = scope.track(new oc.gp_Ax2_2(pCenter, nDir, xDir));
    const elips = scope.track(new oc.gp_Elips_2(ax2, el.majorRadius, el.minorRadius));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_12(elips));
    if (!mkEdge.IsDone()) continue;
    const edge = scope.track(mkEdge.Edge());

    const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkWire.Add_1(edge);
    if (!mkWire.IsDone()) continue;
    const wire = scope.track(mkWire.Wire());

    const poly: Point2D[] = [];
    const numSamples = 48;
    const cosR = Math.cos(el.rotation);
    const sinR = Math.sin(el.rotation);
    for (let s = 0; s < numSamples; s++) {
      const theta = (s / numSamples) * Math.PI * 2;
      const lx = el.majorRadius * Math.cos(theta);
      const ly = el.minorRadius * Math.sin(theta);
      poly.push({
        x: el.center.x + lx * cosR - ly * sinR,
        y: el.center.y + lx * sinR + ly * cosR,
      });
    }

    const bbox = computePolygonBBox(poly);
    closedLoops.push({
      wire,
      polygon: poly,
      bbox,
      signedArea: Math.PI * el.majorRadius * el.minorRadius,
      testPoint: { ...el.center },
      depth: 0,
    });
  }

  // 3. 處理 B-Spline 曲線 (若為週期性或封閉環則成閉合線框，否則加入線段組裝池)
  for (const bsp of bsplines) {
    if (!bsp.poles || bsp.poles.length < 2) continue;
    const built = buildOCCTBSpline(oc, bsp, plane, scope);
    if (built.isClosed) {
      const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      mkWire.Add_1(built.edge);
      if (!mkWire.IsDone()) continue;
      const wire = scope.track(mkWire.Wire());
      const poly = built.samples;
      const bbox = computePolygonBBox(poly);
      const signedArea = computePolygonSignedArea(poly);
      const testPoint = getInteriorTestPoint(poly, bbox);
      closedLoops.push({
        wire,
        polygon: poly,
        bbox,
        signedArea,
        testPoint,
        depth: 0,
      });
    } else {
      segments.push({
        sourceEntityId: bsp.id,
        start: built.start,
        end: built.end,
        edge: built.edge,
        samples: built.samples,
      });
    }
  }

  // 4. 轉換所有圓弧為 OCCT 邊線（先建立所有解析曲線，以提供直線端點精確錨點）
  for (const arc of arcs) {
    let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    if (sweep <= 1e-4 || arc.radius <= 1e-4) continue;

    const startPt = arcStartPoint(arc);
    const endPt = arcEndPoint(arc);

    let arcEdge: TopoDS_Edge | null = null;
    if (
      typeof oc.BRepBuilderAPI_MakeEdge_9 === 'function' &&
      typeof oc.gp_Ax2_2 === 'function' &&
      typeof oc.gp_Circ_2 === 'function'
    ) {
      const center3D = project2Dto3D(arc.center, plane);
      const cxN = plane.normal.y * plane.xDir.z - plane.normal.z * plane.xDir.y;
      const cyN = plane.normal.z * plane.xDir.x - plane.normal.x * plane.xDir.z;
      const czN = plane.normal.x * plane.xDir.y - plane.normal.y * plane.xDir.x;
      const axisSign =
        cxN * plane.yDir.x + cyN * plane.yDir.y + czN * plane.yDir.z < 0 ? -1 : 1;

      const pCenter = scope.track(new oc.gp_Pnt_3(center3D.x, center3D.y, center3D.z));
      const nDir = scope.track(
        new oc.gp_Dir_4(
          plane.normal.x * axisSign,
          plane.normal.y * axisSign,
          plane.normal.z * axisSign
        )
      );
      const cosStart = Math.cos(arc.startAngle);
      const sinStart = Math.sin(arc.startAngle);
      const xArcX = cosStart * plane.xDir.x + sinStart * plane.yDir.x;
      const xArcY = cosStart * plane.xDir.y + sinStart * plane.yDir.y;
      const xArcZ = cosStart * plane.xDir.z + sinStart * plane.yDir.z;
      const xDir = scope.track(new oc.gp_Dir_4(xArcX, xArcY, xArcZ));
      const ax2 = scope.track(new oc.gp_Ax2_2(pCenter, nDir, xDir));
      const gpCirc = scope.track(new oc.gp_Circ_2(ax2, arc.radius));
      const mkEdgeExact = scope.track(new oc.BRepBuilderAPI_MakeEdge_9(gpCirc, 0, sweep));
      if (mkEdgeExact.IsDone()) {
        arcEdge = scope.track(mkEdgeExact.Edge());
      }
    }

    if (!arcEdge) {
      const midAngle = arc.startAngle + sweep * 0.5;
      const midPt: Point2D = {
        x: arc.center.x + arc.radius * Math.cos(midAngle),
        y: arc.center.y + arc.radius * Math.sin(midAngle),
      };

      const p1_3d = project2Dto3D(startPt, plane);
      const p2_3d = project2Dto3D(midPt, plane);
      const p3_3d = project2Dto3D(endPt, plane);

      const p1 = scope.track(new oc.gp_Pnt_3(p1_3d.x, p1_3d.y, p1_3d.z));
      const p2 = scope.track(new oc.gp_Pnt_3(p2_3d.x, p2_3d.y, p2_3d.z));
      const p3 = scope.track(new oc.gp_Pnt_3(p3_3d.x, p3_3d.y, p3_3d.z));

      const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(p1, p2, p3));
      if (!mkArc.IsDone()) continue;

      const trimmedCurve = scope.track(mkArc.Value());
      const curveHandle = scope.track(new oc.Handle_Geom_Curve_2(trimmedCurve.get()));
      const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(curveHandle));
      if (!mkEdge.IsDone()) continue;
      arcEdge = scope.track(mkEdge.Edge());
    }

    const arcSamples: Point2D[] = [];
    const numArcPts = 16;
    for (let k = 0; k <= numArcPts; k++) {
      const a = arc.startAngle + (sweep * k) / numArcPts;
      arcSamples.push({
        x: arc.center.x + arc.radius * Math.cos(a),
        y: arc.center.y + arc.radius * Math.sin(a),
      });
    }

    segments.push({
      sourceEntityId: arc.id,
      start: startPt,
      end: endPt,
      edge: arcEdge,
      samples: arcSamples,
    });
  }

  // 6. 轉換所有橢圓弧 (Arc of Ellipse) 為 OCCT 邊線
  for (const elArc of arcOfEllipses) {
    if (elArc.majorRadius <= 1e-4 || elArc.minorRadius <= 1e-4) continue;
    let sweep = (elArc.endAngle - elArc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    if (sweep <= 1e-4) continue;

    const axes = computeConicAxes3D(elArc.center, elArc.rotation, plane);
    const pCenter = scope.track(
      new oc.gp_Pnt_3(axes.center3D.x, axes.center3D.y, axes.center3D.z)
    );
    const nDir = scope.track(
      new oc.gp_Dir_4(axes.normalDir3D.x, axes.normalDir3D.y, axes.normalDir3D.z)
    );
    const xDir = scope.track(
      new oc.gp_Dir_4(axes.majorDir3D.x, axes.majorDir3D.y, axes.majorDir3D.z)
    );
    const ax2 = scope.track(new oc.gp_Ax2_2(pCenter, nDir, xDir));
    const elips = scope.track(new oc.gp_Elips_2(ax2, elArc.majorRadius, elArc.minorRadius));
    const arcMaker = scope.track(
      new oc.GC_MakeArcOfEllipse_1(elips, elArc.startAngle, elArc.startAngle + sweep, true)
    );
    if (!arcMaker.IsDone()) continue;
    const trimmed = scope.track(arcMaker.Value());
    const curveHandle = scope.track(new oc.Handle_Geom_Curve_2(trimmed.get()));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(curveHandle));
    if (!mkEdge.IsDone()) continue;
    const edge = scope.track(mkEdge.Edge());

    const cosR = Math.cos(elArc.rotation);
    const sinR = Math.sin(elArc.rotation);
    const numSamples = 24;
    const samples: Point2D[] = [];
    for (let s = 0; s <= numSamples; s++) {
      const theta = elArc.startAngle + (s / numSamples) * sweep;
      const lx = elArc.majorRadius * Math.cos(theta);
      const ly = elArc.minorRadius * Math.sin(theta);
      samples.push({
        x: elArc.center.x + lx * cosR - ly * sinR,
        y: elArc.center.y + lx * sinR + ly * cosR,
      });
    }
    segments.push({
      sourceEntityId: elArc.id,
      start: samples[0],
      end: samples[samples.length - 1],
      edge,
      samples,
    });
  }

  // 7. 轉換所有雙曲弧 (Arc of Hyperbola & Hyperbola) 為 OCCT 邊線
  for (const hyp of [...arcOfHyperbolas, ...hyperbolas]) {
    if (hyp.majorRadius <= 1e-4 || hyp.minorRadius <= 1e-4) continue;
    const startParam = 'startParam' in hyp ? hyp.startParam : -2;
    const endParam = 'endParam' in hyp ? hyp.endParam : 2;
    if (Math.abs(endParam - startParam) <= 1e-4) continue;

    const axes = computeConicAxes3D(hyp.center, hyp.rotation, plane);
    const pCenter = scope.track(
      new oc.gp_Pnt_3(axes.center3D.x, axes.center3D.y, axes.center3D.z)
    );
    const nDir = scope.track(
      new oc.gp_Dir_4(axes.normalDir3D.x, axes.normalDir3D.y, axes.normalDir3D.z)
    );
    const xDir = scope.track(
      new oc.gp_Dir_4(axes.majorDir3D.x, axes.majorDir3D.y, axes.majorDir3D.z)
    );
    const ax2 = scope.track(new oc.gp_Ax2_2(pCenter, nDir, xDir));
    const hypr = scope.track(new oc.gp_Hypr_2(ax2, hyp.majorRadius, hyp.minorRadius));
    const arcMaker = scope.track(
      new oc.GC_MakeArcOfHyperbola_1(hypr, startParam, endParam, true)
    );
    if (!arcMaker.IsDone()) continue;
    const trimmed = scope.track(arcMaker.Value());
    const curveHandle = scope.track(new oc.Handle_Geom_Curve_2(trimmed.get()));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(curveHandle));
    if (!mkEdge.IsDone()) continue;
    const edge = scope.track(mkEdge.Edge());

    const cosR = Math.cos(hyp.rotation);
    const sinR = Math.sin(hyp.rotation);
    const numSamples = 24;
    const samples: Point2D[] = [];
    for (let s = 0; s <= numSamples; s++) {
      const u = startParam + (s / numSamples) * (endParam - startParam);
      const lx = hyp.majorRadius * Math.cosh(u);
      const ly = hyp.minorRadius * Math.sinh(u);
      samples.push({
        x: hyp.center.x + lx * cosR - ly * sinR,
        y: hyp.center.y + lx * sinR + ly * cosR,
      });
    }
    segments.push({
      sourceEntityId: hyp.id,
      start: samples[0],
      end: samples[samples.length - 1],
      edge,
      samples,
    });
  }

  // 8. 轉換所有拋物弧 (Arc of Parabola & Parabola) 為 OCCT 邊線
  for (const par of [...arcOfParabolas, ...parabolas]) {
    if (par.focalLength <= 1e-4) continue;
    const startParam = 'startParam' in par ? par.startParam : -5 * par.focalLength;
    const endParam = 'endParam' in par ? par.endParam : 5 * par.focalLength;
    if (Math.abs(endParam - startParam) <= 1e-4) continue;

    const axes = computeConicAxes3D(par.vertex, par.rotation, plane);
    const pVertex = scope.track(
      new oc.gp_Pnt_3(axes.center3D.x, axes.center3D.y, axes.center3D.z)
    );
    const nDir = scope.track(
      new oc.gp_Dir_4(axes.normalDir3D.x, axes.normalDir3D.y, axes.normalDir3D.z)
    );
    const xDir = scope.track(
      new oc.gp_Dir_4(axes.majorDir3D.x, axes.majorDir3D.y, axes.majorDir3D.z)
    );
    const ax2 = scope.track(new oc.gp_Ax2_2(pVertex, nDir, xDir));
    const parab = scope.track(new oc.gp_Parab_2(ax2, par.focalLength));
    const arcMaker = scope.track(
      new oc.GC_MakeArcOfParabola_1(parab, startParam, endParam, true)
    );
    if (!arcMaker.IsDone()) continue;
    const trimmed = scope.track(arcMaker.Value());
    const curveHandle = scope.track(new oc.Handle_Geom_Curve_2(trimmed.get()));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(curveHandle));
    if (!mkEdge.IsDone()) continue;
    const edge = scope.track(mkEdge.Edge());

    const cosR = Math.cos(par.rotation);
    const sinR = Math.sin(par.rotation);
    const numSamples = 24;
    const samples: Point2D[] = [];
    for (let s = 0; s <= numSamples; s++) {
      const u = startParam + (s / numSamples) * (endParam - startParam);
      const lx = (u * u) / (4 * par.focalLength);
      const ly = u;
      samples.push({
        x: par.vertex.x + lx * cosR - ly * sinR,
        y: par.vertex.y + lx * sinR + ly * cosR,
      });
    }
    segments.push({
      sourceEntityId: par.id,
      start: samples[0],
      end: samples[samples.length - 1],
      edge,
      samples,
    });
  }

  // 8. 轉換所有直線為 OCCT 邊線（先對 <= 1e-3 mm 之端點微隙執行共點正規化與曲線錨點對齊）
  const curveAnchors: Point2D[] = [];
  for (const seg of segments) {
    curveAnchors.push(seg.start, seg.end);
  }
  const validLines = lines.filter(
    (line) => Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y) > 1e-4
  );
  const snappedLineEndpoints = snapLineEndpointsToCanonical2D(
    validLines,
    curveAnchors,
    VERTEX_SNAP_TOL
  );
  for (let i = 0; i < validLines.length; i++) {
    const line = validLines[i];
    const startPt = snappedLineEndpoints[i].start;
    const endPt = snappedLineEndpoints[i].end;
    const dist = Math.hypot(endPt.x - startPt.x, endPt.y - startPt.y);
    if (dist <= 1e-4) continue;

    const p1_3d = project2Dto3D(startPt, plane);
    const p2_3d = project2Dto3D(endPt, plane);
    const p1 = scope.track(new oc.gp_Pnt_3(p1_3d.x, p1_3d.y, p1_3d.z));
    const p2 = scope.track(new oc.gp_Pnt_3(p2_3d.x, p2_3d.y, p2_3d.z));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    if (!mkEdge.IsDone()) continue;

    segments.push({
      sourceEntityId: line.id,
      start: { ...startPt },
      end: { ...endPt },
      edge: scope.track(mkEdge.Edge()),
      samples: [{ ...startPt }, { ...endPt }],
    });
  }

  return { closedLoops, segments, validCircles };
}
