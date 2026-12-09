/**
 * 共用草圖輪廓解析引擎 3D OCCT 橋接層 (ContourResolver + selectedContours)
 * File: FreeWebCad/src/workers/cad/operations/contourResolver.ts
 *
 * 職責：
 * 1. Re-export 純 2D resolveSketchContours2D（實作位於 utils/contourResolver2D.ts，零重複邏輯）。
 * 2. buildRegionFace：將單一 ContourRegion 精確轉為 3D OCCT TopoDS_Wire / TopoDS_Face，
 *    含微小間隙癒合、ShapeAnalysis_Wire / ShapeFix_Wire 檢修與 BRepCheck_Analyzer 驗證。
 * 3. resolveContours：依 selectedContourIds / selectedContours 篩選區域並產出驗證通過的 TopoDS_Face。
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）與鐵律三（零 any、Worker 隔離）。
 */

import type {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../types/occ';
import {
  type ContourRegion,
  type ContourResolveDiagnostics,
  type ContourResolveOptions,
  type ContourSegmentRef,
  type GeometryTolerance,
  type Point2D,
  type SketchBSplineEntity,
  type SketchEntity,
  type SketchSlotEntity,
} from '../../../types/sketch';
import { evaluateBSpline, splitBSplineAtParam } from '../../../utils/bsplineMath';
import {
  TWO_PI,
  dist2D,
  evaluateEllipsePoint,
  mergeTolerances,
  resolveSketchContours2D,
  toEntityArray,
} from '../../../utils/contourResolver2D';
import { computeConicAxes3D } from '../../../utils/datumPlanes';
import { project2Dto3D, type SketchPlaneDefinition } from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import { buildOCCTBSpline } from './wireEdgeBuilder';
import {
  computePolygonSignedArea,
  isPointInPolygon,
} from './wireFaceNesting';

export { resolveSketchContours2D };

export interface ResolvedContourFace {
  region: ContourRegion;
  face: TopoDS_Face;
  outerWire: TopoDS_Wire;
  innerWires: TopoDS_Wire[];
  isValid: boolean;
}

export interface ContourResolveResult {
  /** 草圖解析出的所有合法封閉 Region（未經 selectedContours 過濾） */
  regions: ContourRegion[];
  /** 實際被選中並建構為 OCCT Face 的 Region 清單 */
  selectedRegions: ContourRegion[];
  /** 每個被選中 Region 對應的 OCCT Wire/Face 建構結果 */
  resolvedFaces: ResolvedContourFace[];
  /** 快捷存取：所有合法 TopoDS_Face 陣列（均已登記於呼叫端傳入之 scope） */
  faces: TopoDS_Face[];
  /** 拓撲切分、懸掛邊剝離與修復診斷資訊 */
  diagnostics: ContourResolveDiagnostics;
}


function getSlotSubPrimitive(
  slot: SketchSlotEntity,
  partIndex: number
):
  | { kind: 'LINE'; start: Point2D; end: Point2D }
  | { kind: 'ARC'; center: Point2D; radius: number; startAngle: number; sweep: number } {
  const dx = slot.center2.x - slot.center1.x;
  const dy = slot.center2.y - slot.center1.y;
  const ang = Math.atan2(dy, dx);
  const r = slot.radius;
  const pA: Point2D = { x: slot.center1.x - r * Math.sin(ang), y: slot.center1.y + r * Math.cos(ang) };
  const pB: Point2D = { x: slot.center2.x - r * Math.sin(ang), y: slot.center2.y + r * Math.cos(ang) };
  const pC: Point2D = { x: slot.center2.x + r * Math.sin(ang), y: slot.center2.y - r * Math.cos(ang) };
  const pD: Point2D = { x: slot.center1.x + r * Math.sin(ang), y: slot.center1.y - r * Math.cos(ang) };

  switch (partIndex) {
    case 0:
      return { kind: 'LINE', start: pA, end: pB };
    case 1:
      return { kind: 'ARC', center: slot.center2, radius: r, startAngle: ang - Math.PI / 2, sweep: Math.PI };
    case 2:
      return { kind: 'LINE', start: pC, end: pD };
    default:
      return { kind: 'ARC', center: slot.center1, radius: r, startAngle: ang + Math.PI / 2, sweep: Math.PI };
  }
}

function getSegmentTraversalEndpoints(
  seg: ContourSegmentRef,
  entityMap: Map<string, SketchEntity>
): { start: Point2D; end: Point2D; isFullClosed: boolean } {
  const ent = entityMap.get(seg.sourceEntityId);
  if (!ent) {
    throw new Error(`buildRegionFace: Source entity [${seg.sourceEntityId}] not found.`);
  }

  const p0 = seg.reversed ? seg.paramEnd : seg.paramStart;
  const p1 = seg.reversed ? seg.paramStart : seg.paramEnd;

  switch (ent.type) {
    case 'LINE':
      return {
        start: {
          x: ent.start.x + p0 * (ent.end.x - ent.start.x),
          y: ent.start.y + p0 * (ent.end.y - ent.start.y),
        },
        end: {
          x: ent.start.x + p1 * (ent.end.x - ent.start.x),
          y: ent.start.y + p1 * (ent.end.y - ent.start.y),
        },
        isFullClosed: false,
      };
    case 'CIRCLE': {
      const span = Math.abs(seg.paramEnd - seg.paramStart);
      if (span >= TWO_PI - 1e-5) {
        const pt = {
          x: ent.center.x + ent.radius * Math.cos(seg.paramStart),
          y: ent.center.y + ent.radius * Math.sin(seg.paramStart),
        };
        return { start: pt, end: pt, isFullClosed: true };
      }
      return {
        start: {
          x: ent.center.x + ent.radius * Math.cos(p0),
          y: ent.center.y + ent.radius * Math.sin(p0),
        },
        end: {
          x: ent.center.x + ent.radius * Math.cos(p1),
          y: ent.center.y + ent.radius * Math.sin(p1),
        },
        isFullClosed: false,
      };
    }
    case 'ARC':
      return {
        start: {
          x: ent.center.x + ent.radius * Math.cos(p0),
          y: ent.center.y + ent.radius * Math.sin(p0),
        },
        end: {
          x: ent.center.x + ent.radius * Math.cos(p1),
          y: ent.center.y + ent.radius * Math.sin(p1),
        },
        isFullClosed: false,
      };
    case 'ELLIPSE': {
      const span = Math.abs(seg.paramEnd - seg.paramStart);
      if (span >= TWO_PI - 1e-5) {
        const pt = evaluateEllipsePoint(ent.center, ent.majorRadius, ent.minorRadius, ent.rotation, seg.paramStart);
        return { start: pt, end: pt, isFullClosed: true };
      }
      return {
        start: evaluateEllipsePoint(ent.center, ent.majorRadius, ent.minorRadius, ent.rotation, p0),
        end: evaluateEllipsePoint(ent.center, ent.majorRadius, ent.minorRadius, ent.rotation, p1),
        isFullClosed: false,
      };
    }
    case 'ARC_OF_ELLIPSE':
      return {
        start: evaluateEllipsePoint(ent.center, ent.majorRadius, ent.minorRadius, ent.rotation, p0),
        end: evaluateEllipsePoint(ent.center, ent.majorRadius, ent.minorRadius, ent.rotation, p1),
        isFullClosed: false,
      };
    case 'BSPLINE': {
      const sPt = evaluateBSpline(ent, p0);
      const ePt = evaluateBSpline(ent, p1);
      const fullClosed =
        Math.abs(seg.paramEnd - seg.paramStart) >= 1 - 1e-5 &&
        (ent.periodic || dist2D(sPt, ePt) <= 1e-3);
      return { start: sPt, end: ePt, isFullClosed: fullClosed };
    }
    case 'SLOT': {
      const partIdx = Math.min(3, Math.max(0, Math.floor((seg.paramStart + seg.paramEnd) * 0.5)));
      const sub = getSlotSubPrimitive(ent, partIdx);
      const frac0 = p0 - partIdx;
      const frac1 = p1 - partIdx;
      if (sub.kind === 'LINE') {
        return {
          start: {
            x: sub.start.x + frac0 * (sub.end.x - sub.start.x),
            y: sub.start.y + frac0 * (sub.end.y - sub.start.y),
          },
          end: {
            x: sub.start.x + frac1 * (sub.end.x - sub.start.x),
            y: sub.start.y + frac1 * (sub.end.y - sub.start.y),
          },
          isFullClosed: false,
        };
      }
      const a0 = sub.startAngle + frac0 * sub.sweep;
      const a1 = sub.startAngle + frac1 * sub.sweep;
      return {
        start: {
          x: sub.center.x + sub.radius * Math.cos(a0),
          y: sub.center.y + sub.radius * Math.sin(a0),
        },
        end: {
          x: sub.center.x + sub.radius * Math.cos(a1),
          y: sub.center.y + sub.radius * Math.sin(a1),
        },
        isFullClosed: false,
      };
    }
    default:
      throw new Error(`buildRegionFace: Unsupported entity type [${ent.type}].`);
  }
}

function buildEdgeForSegment(
  oc: OpenCascadeInstance,
  seg: ContourSegmentRef,
  entityMap: Map<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  snappedStart?: Point2D,
  snappedEnd?: Point2D
): TopoDS_Edge {
  const ent = entityMap.get(seg.sourceEntityId);
  if (!ent) {
    throw new Error(`buildRegionFace: Missing entity [${seg.sourceEntityId}].`);
  }

  const makeLineEdge = (a2d: Point2D, b2d: Point2D): TopoDS_Edge => {
    const a3d = project2Dto3D(a2d, plane);
    const b3d = project2Dto3D(b2d, plane);
    const p1 = scope.track(new oc.gp_Pnt_3(a3d.x, a3d.y, a3d.z));
    const p2 = scope.track(new oc.gp_Pnt_3(b3d.x, b3d.y, b3d.z));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    if (!mkEdge.IsDone()) {
      throw new Error(`buildRegionFace: Failed to build LINE edge for [${seg.sourceEntityId}].`);
    }
    return scope.track(mkEdge.Edge());
  };

  const makeArcEdge = (
    center: Point2D,
    radius: number,
    aStart: number,
    aEnd: number,
    reversed: boolean,
    sPtOverride?: Point2D,
    ePtOverride?: Point2D
  ): TopoDS_Edge => {
    const p0 = reversed ? aEnd : aStart;
    const p1 = reversed ? aStart : aEnd;
    const midAngle = (p0 + p1) * 0.5;
    const startPt = sPtOverride ?? {
      x: center.x + radius * Math.cos(p0),
      y: center.y + radius * Math.sin(p0),
    };
    const midPt: Point2D = {
      x: center.x + radius * Math.cos(midAngle),
      y: center.y + radius * Math.sin(midAngle),
    };
    const endPt = ePtOverride ?? {
      x: center.x + radius * Math.cos(p1),
      y: center.y + radius * Math.sin(p1),
    };

    const s3 = project2Dto3D(startPt, plane);
    const m3 = project2Dto3D(midPt, plane);
    const e3 = project2Dto3D(endPt, plane);
    const gp1 = scope.track(new oc.gp_Pnt_3(s3.x, s3.y, s3.z));
    const gp2 = scope.track(new oc.gp_Pnt_3(m3.x, m3.y, m3.z));
    const gp3 = scope.track(new oc.gp_Pnt_3(e3.x, e3.y, e3.z));
    const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(gp1, gp2, gp3));
    if (!mkArc.IsDone()) {
      throw new Error(`buildRegionFace: Failed to build ARC for [${seg.sourceEntityId}].`);
    }
    const trimmed = scope.track(mkArc.Value());
    const hCurve = scope.track(new oc.Handle_Geom_Curve_2(trimmed.get()));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
    if (!mkEdge.IsDone()) {
      throw new Error(`buildRegionFace: Failed to build ARC edge for [${seg.sourceEntityId}].`);
    }
    return scope.track(mkEdge.Edge());
  };

  if (ent.type === 'LINE') {
    const def = getSegmentTraversalEndpoints(seg, entityMap);
    return makeLineEdge(snappedStart ?? def.start, snappedEnd ?? def.end);
  }

  if (ent.type === 'CIRCLE') {
    const span = Math.abs(seg.paramEnd - seg.paramStart);
    if (span >= TWO_PI - 1e-5) {
      const center3D = project2Dto3D(ent.center, plane);
      const pCenter = scope.track(new oc.gp_Pnt_3(center3D.x, center3D.y, center3D.z));
      const nDir = scope.track(new oc.gp_Dir_4(plane.normal.x, plane.normal.y, plane.normal.z));
      const xDir = scope.track(new oc.gp_Dir_4(plane.xDir.x, plane.xDir.y, plane.xDir.z));
      const ax2 = scope.track(new oc.gp_Ax2_2(pCenter, nDir, xDir));
      const gpCirc = scope.track(new oc.gp_Circ_2(ax2, ent.radius));
      const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(gpCirc));
      if (!mkEdge.IsDone()) {
        throw new Error(`buildRegionFace: Failed to build CIRCLE edge [${seg.sourceEntityId}].`);
      }
      const edge = scope.track(mkEdge.Edge());
      if (seg.reversed) {
        (edge as TopoDS_Shape).Reverse?.();
      }
      return edge;
    }
    return makeArcEdge(
      ent.center,
      ent.radius,
      seg.paramStart,
      seg.paramEnd,
      seg.reversed,
      snappedStart,
      snappedEnd
    );
  }

  if (ent.type === 'ARC') {
    return makeArcEdge(
      ent.center,
      ent.radius,
      seg.paramStart,
      seg.paramEnd,
      seg.reversed,
      snappedStart,
      snappedEnd
    );
  }

  if (ent.type === 'ELLIPSE' || ent.type === 'ARC_OF_ELLIPSE') {
    const axes = computeConicAxes3D(ent.center, ent.rotation, plane);
    const pCenter = scope.track(new oc.gp_Pnt_3(axes.center3D.x, axes.center3D.y, axes.center3D.z));
    const nDir = scope.track(
      new oc.gp_Dir_4(axes.normalDir3D.x, axes.normalDir3D.y, axes.normalDir3D.z)
    );
    const xDir = scope.track(
      new oc.gp_Dir_4(axes.majorDir3D.x, axes.majorDir3D.y, axes.majorDir3D.z)
    );
    const ax2 = scope.track(new oc.gp_Ax2_2(pCenter, nDir, xDir));
    const elips = scope.track(new oc.gp_Elips_2(ax2, ent.majorRadius, ent.minorRadius));

    const span = Math.abs(seg.paramEnd - seg.paramStart);
    if (ent.type === 'ELLIPSE' && span >= TWO_PI - 1e-5) {
      const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_12(elips));
      if (!mkEdge.IsDone()) {
        throw new Error(`buildRegionFace: Failed to build ELLIPSE edge [${seg.sourceEntityId}].`);
      }
      const edge = scope.track(mkEdge.Edge());
      if (seg.reversed) (edge as TopoDS_Shape).Reverse?.();
      return edge;
    }

    const arcMaker = scope.track(
      new oc.GC_MakeArcOfEllipse_1(elips, seg.paramStart, seg.paramEnd, true)
    );
    if (!arcMaker.IsDone()) {
      throw new Error(`buildRegionFace: Failed to build ARC_OF_ELLIPSE [${seg.sourceEntityId}].`);
    }
    const trimmed = scope.track(arcMaker.Value());
    const hCurve = scope.track(new oc.Handle_Geom_Curve_2(trimmed.get()));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
    if (!mkEdge.IsDone()) {
      throw new Error(`buildRegionFace: Failed to build ARC_OF_ELLIPSE edge [${seg.sourceEntityId}].`);
    }
    const edge = scope.track(mkEdge.Edge());
    if (seg.reversed) (edge as TopoDS_Shape).Reverse?.();
    return edge;
  }

  if (ent.type === 'BSPLINE') {
    const span = Math.abs(seg.paramEnd - seg.paramStart);
    let targetBsp: SketchBSplineEntity = ent;
    if (span < 1 - 1e-5) {
      let piece = ent;
      if (seg.paramEnd < 1 - 1e-5) {
        const [left] = splitBSplineAtParam(piece, seg.paramEnd);
        piece = left;
      }
      if (seg.paramStart > 1e-5) {
        const [, right] = splitBSplineAtParam(piece, seg.paramStart / Math.max(1e-6, seg.paramEnd));
        piece = right;
      }
      targetBsp = piece;
    }
    const built = buildOCCTBSpline(oc, targetBsp, plane, scope);
    if (seg.reversed) (built.edge as TopoDS_Shape).Reverse?.();
    return built.edge;
  }

  if (ent.type === 'SLOT') {
    const partIdx = Math.min(3, Math.max(0, Math.floor((seg.paramStart + seg.paramEnd) * 0.5)));
    const sub = getSlotSubPrimitive(ent, partIdx);
    if (sub.kind === 'LINE') {
      const def = getSegmentTraversalEndpoints(seg, entityMap);
      return makeLineEdge(snappedStart ?? def.start, snappedEnd ?? def.end);
    }
    const aStart = sub.startAngle + (seg.paramStart - partIdx) * sub.sweep;
    const aEnd = sub.startAngle + (seg.paramEnd - partIdx) * sub.sweep;
    return makeArcEdge(
      sub.center,
      sub.radius,
      aStart,
      aEnd,
      seg.reversed,
      snappedStart,
      snappedEnd
    );
  }

  throw new Error(`buildRegionFace: Unsupported entity type [${ent.type}].`);
}

function buildWireFromSegments(
  oc: OpenCascadeInstance,
  segments: ContourSegmentRef[],
  entityMap: Map<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  pln: ReturnType<OpenCascadeInstance['gp_Pln_3']['prototype']['constructor'] extends never ? never : never> | unknown,
  refFace: TopoDS_Face | null,
  tol: GeometryTolerance,
  useShapeFix: boolean,
  internalScope: OCCTScope
): { wire: TopoDS_Wire; repaired: boolean } {
  void pln;
  const n = segments.length;
  if (n === 0) {
    throw new Error('buildRegionFace: Empty segment list in contour wire.');
  }

  let repaired = false;
  const endpoints = segments.map((s) => getSegmentTraversalEndpoints(s, entityMap));
  const snappedStarts: Array<Point2D | undefined> = new Array(n).fill(undefined);
  const snappedEnds: Array<Point2D | undefined> = new Array(n).fill(undefined);

  if (n > 1) {
    for (let k = 0; k < n; k++) {
      const next = (k + 1) % n;
      const gap = dist2D(endpoints[k].end, endpoints[next].start);
      if (gap > 1e-7 && gap <= tol.vertexTolerance) {
        const mid: Point2D = {
          x: (endpoints[k].end.x + endpoints[next].start.x) * 0.5,
          y: (endpoints[k].end.y + endpoints[next].start.y) * 0.5,
        };
        snappedEnds[k] = mid;
        snappedStarts[next] = mid;
        repaired = true;
      }
    }
  }

  const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let k = 0; k < n; k++) {
    const edge = buildEdgeForSegment(
      oc,
      segments[k],
      entityMap,
      plane,
      internalScope,
      snappedStarts[k],
      snappedEnds[k]
    );
    mkWire.Add_1(edge);
  }

  if (!mkWire.IsDone()) {
    throw new Error('buildRegionFace: BRepBuilderAPI_MakeWire failed to assemble closed wire.');
  }
  let wire = internalScope.track(mkWire.Wire());

  if (
    useShapeFix &&
    refFace &&
    typeof oc.ShapeAnalysis_Wire_2 === 'function' &&
    typeof oc.ShapeFix_Wire_2 === 'function'
  ) {
    try {
      const analysis = internalScope.track(
        new oc.ShapeAnalysis_Wire_2(wire, refFace, tol.vertexTolerance)
      );
      analysis.Perform();
      const needsConnFix = analysis.CheckConnected_1 ? analysis.CheckConnected_1(tol.vertexTolerance) : false;
      const needsClosedFix = analysis.CheckClosed ? analysis.CheckClosed(tol.vertexTolerance) : false;
      const needsOrderFix = analysis.CheckOrder_1 ? analysis.CheckOrder_1(false) : false;
      if (needsConnFix || needsClosedFix || needsOrderFix) {
        const fixer = internalScope.track(
          new oc.ShapeFix_Wire_2(wire, refFace, tol.vertexTolerance)
        );
        fixer.FixReorder_1?.();
        fixer.FixConnected_1?.(tol.vertexTolerance);
        fixer.FixClosed?.(tol.vertexTolerance);
        if (fixer.Perform()) {
          const fixedWire = internalScope.track(fixer.Wire());
          if (!fixedWire.IsNull()) {
            wire = fixedWire;
            repaired = true;
          }
        }
      }
    } catch {
      // ShapeAnalysis/ShapeFix 僅作輔助檢修；基礎線框有效時不阻斷成面
    }
  }

  return { wire, repaired };
}

function buildRegionFaceInternal(
  oc: OpenCascadeInstance,
  region: ContourRegion,
  entityMap: Map<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  tol: GeometryTolerance,
  useShapeFix: boolean
): { resolved: ResolvedContourFace; repairedWireCount: number } {
  const internalScope = new OCCTScope();
  try {
    const pOrig = internalScope.track(
      new oc.gp_Pnt_3(plane.origin.x, plane.origin.y, plane.origin.z)
    );
    const nDir = internalScope.track(
      new oc.gp_Dir_4(plane.normal.x, plane.normal.y, plane.normal.z)
    );
    const pln = internalScope.track(new oc.gp_Pln_3(pOrig, nDir));

    let refFace: TopoDS_Face | null = null;
    if (typeof oc.BRepBuilderAPI_MakeFace_9 === 'function') {
      const mkRef = internalScope.track(
        new oc.BRepBuilderAPI_MakeFace_9(pln, -1e4, 1e4, -1e4, 1e4)
      );
      if (mkRef.IsDone()) {
        refFace = internalScope.track(mkRef.Face());
      }
    }

    let repairedWireCount = 0;
    const outerBuilt = buildWireFromSegments(
      oc,
      region.outerSegments,
      entityMap,
      plane,
      pln,
      refFace,
      tol,
      useShapeFix,
      internalScope
    );
    const outerWire = outerBuilt.wire;
    if (outerBuilt.repaired) repairedWireCount++;

    if (computePolygonSignedArea(region.outerPolygon) < 0) {
      (outerWire as TopoDS_Shape).Reverse?.();
    }

    let mkFace =
      typeof oc.BRepBuilderAPI_MakeFace_16 === 'function'
        ? internalScope.track(new oc.BRepBuilderAPI_MakeFace_16(pln, outerWire, true))
        : internalScope.track(new oc.BRepBuilderAPI_MakeFace_15(outerWire, true));

    if (!mkFace.IsDone()) {
      mkFace = internalScope.track(new oc.BRepBuilderAPI_MakeFace_15(outerWire, true));
    }
    if (!mkFace.IsDone()) {
      throw new Error(`buildRegionFace: MakeFace failed for region [${region.id}].`);
    }

    const innerWires: TopoDS_Wire[] = [];
    for (let h = 0; h < region.innerSegments.length; h++) {
      const holeBuilt = buildWireFromSegments(
        oc,
        region.innerSegments[h],
        entityMap,
        plane,
        pln,
        refFace,
        tol,
        useShapeFix,
        internalScope
      );
      const holeWire = holeBuilt.wire;
      if (holeBuilt.repaired) repairedWireCount++;

      // 內孔須為 CW 順時針 (signedArea < 0)
      if (h < region.innerPolygons.length && computePolygonSignedArea(region.innerPolygons[h]) > 0) {
        (holeWire as TopoDS_Shape).Reverse?.();
      }
      mkFace.Add(holeWire);
      innerWires.push(holeWire);
    }

    const face = internalScope.track(mkFace.Face());
    const analyzer = internalScope.track(new oc.BRepCheck_Analyzer(face, true));
    const isValid = analyzer.IsValid_1(face);
    if (!isValid) {
      throw new Error(
        `buildRegionFace: Generated face for region [${region.id}] failed BRepCheck_Analyzer.`
      );
    }

    // 僅將最終輸出物件之所有權移轉給外部 scope
    internalScope.untrack(face);
    scope.track(face);
    internalScope.untrack(outerWire);
    scope.track(outerWire);
    for (const hw of innerWires) {
      internalScope.untrack(hw);
      scope.track(hw);
    }

    return {
      resolved: {
        region,
        face,
        outerWire,
        innerWires,
        isValid,
      },
      repairedWireCount,
    };
  } finally {
    internalScope.dispose();
  }
}

/**
 * 將單一 ContourRegion 轉為經過驗證的 OCCT TopoDS_Face
 */
export function buildRegionFace(
  oc: OpenCascadeInstance,
  region: ContourRegion,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  tolerances?: Partial<GeometryTolerance>,
  useShapeFix = true
): ResolvedContourFace {
  const tol = mergeTolerances(tolerances);
  const entityList = toEntityArray(entities);
  const entityMap = new Map<string, SketchEntity>();
  for (const e of entityList) entityMap.set(e.id, e);
  const { resolved } = buildRegionFaceInternal(
    oc,
    region,
    entityMap,
    plane,
    scope,
    tol,
    useShapeFix
  );
  return resolved;
}

function selectTargetRegions(
  regions: ContourRegion[],
  options?: ContourResolveOptions
): ContourRegion[] {
  if (options?.selectedContourIds) {
    const selected: ContourRegion[] = [];
    for (const id of options.selectedContourIds) {
      const found = regions.find((r) => r.id === id);
      if (!found) {
        throw new Error(`resolveContours: Selected contour ID [${id}] not found in sketch.`);
      }
      if (!selected.some((s) => s.id === found.id)) {
        selected.push(found);
      }
    }
    return selected;
  }

  if (options?.selectedContours) {
    const selected: ContourRegion[] = [];
    for (const req of options.selectedContours.regions) {
      let found = regions.find((r) => r.id === req.id);
      if (!found) {
        found = regions.find((r) => {
          if (!isPointInPolygon(req.interiorPoint, r.outerPolygon)) return false;
          return !r.innerPolygons.some((hole) => isPointInPolygon(req.interiorPoint, hole));
        });
      }
      if (!found) {
        throw new Error(
          `resolveContours: Selected contour [${req.id}] in sketch [${options.selectedContours.sketchId}] could not be matched.`
        );
      }
      if (!selected.some((s) => s.id === found.id)) {
        selected.push(found);
      }
    }
    return selected;
  }

  return [...regions];
}

/**
 * 共用輪廓解析主入口（Phase A 核心）
 */
export function resolveContours(
  oc: OpenCascadeInstance,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  options?: ContourResolveOptions
): ContourResolveResult {
  const tol = mergeTolerances(options?.tolerances);
  const useShapeFix = options?.useShapeFix !== false;
  const { regions, diagnostics } = resolveSketchContours2D(entities, { tolerances: tol });
  const selectedRegions = selectTargetRegions(regions, options);

  const entityMap = new Map<string, SketchEntity>();
  for (const e of toEntityArray(entities)) {
    entityMap.set(e.id, e);
  }

  const resolvedFaces: ResolvedContourFace[] = [];
  const faces: TopoDS_Face[] = [];
  let repairedWireCount = diagnostics.repairedWireCount;

  for (const region of selectedRegions) {
    const built = buildRegionFaceInternal(
      oc,
      region,
      entityMap,
      plane,
      scope,
      tol,
      useShapeFix
    );
    repairedWireCount += built.repairedWireCount;
    resolvedFaces.push(built.resolved);
    faces.push(built.resolved.face);
  }

  return {
    regions,
    selectedRegions,
    resolvedFaces,
    faces,
    diagnostics: {
      ...diagnostics,
      repairedWireCount,
    },
  };
}
