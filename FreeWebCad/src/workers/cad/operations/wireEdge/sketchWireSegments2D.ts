/**
 * 2D 草圖圖元轉分段線環與內外孔分類建構器
 * File: FreeWebCad/src/workers/cad/operations/wireEdge/sketchWireSegments2D.ts
 */

/**
 * 4. 所有暫存 C++ 物件無條件登記於傳入之 internalScope，確保無任何記憶體洩漏
 */

import type {
  OpenCascadeInstance,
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

  // 4. 轉換所有直線為 OCCT 邊線
  for (const line of lines) {
    const dist = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
    if (dist <= 1e-4) continue;

    const p1_3d = project2Dto3D(line.start, plane);
    const p2_3d = project2Dto3D(line.end, plane);
    const p1 = scope.track(new oc.gp_Pnt_3(p1_3d.x, p1_3d.y, p1_3d.z));
    const p2 = scope.track(new oc.gp_Pnt_3(p2_3d.x, p2_3d.y, p2_3d.z));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    if (!mkEdge.IsDone()) continue;

    segments.push({
      sourceEntityId: line.id,
      start: { ...line.start },
      end: { ...line.end },
      edge: scope.track(mkEdge.Edge()),
      samples: [{ ...line.start }, { ...line.end }],
    });
  }

  // 5. 轉換所有圓弧為 OCCT 邊線
  for (const arc of arcs) {
    let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    if (sweep <= 1e-4 || arc.radius <= 1e-4) continue;

    const startPt = arcStartPoint(arc);
    const endPt = arcEndPoint(arc);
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
      edge: scope.track(mkEdge.Edge()),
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

  return { closedLoops, segments, validCircles };
}
