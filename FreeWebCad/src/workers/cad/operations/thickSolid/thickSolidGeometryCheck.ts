/**
 * 薄殼幾何驗證、體積測量與基礎閉合薄殼執行
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/thickSolidGeometryCheck.ts
 */


import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
} from '../../../../types/occ';
import { TopoSubShapeRef } from '../../../../types/tnp';
import { ThickSolidFaceOverride } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { createConfiguredBooleanOp } from '../booleanOps/booleanTypesAndConfig';
import { createMakeOffsetShape, createMakeThickSolid, createProgressRange } from '../../occtCompat';

export function computeBBoxSpans(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): [number, number, number] {
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  const pMin = scope.track(box.CornerMin());
  const pMax = scope.track(box.CornerMax());
  return [
    Math.max(0, pMax.X() - pMin.X()),
    Math.max(0, pMax.Y() - pMin.Y()),
    Math.max(0, pMax.Z() - pMin.Z()),
  ];
}

export interface MakeThickSolidParams {
  baseShape: TopoDS_Shape;
  thickness: number;
  openingFaces: TopoSubShapeRef[];
  isOutward?: boolean;
  closingTolerance?: number;
  faceThicknessOverrides?: ThickSolidFaceOverride[];
  /** Sprint 1 軟逾時截止預算 (ms)；超過預算時主動中止深層回退鏈 */
  deadlineMs?: number;
  /** Sprint 1 控制位元遮罩 (SHELL_V2_OPTIONS) */
  optionsBitmask?: number;
}

/**
 * 計算 TopoDS_Shape 體積 (mm³)
 */
export function computeShapeVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!oc.BRepGProp || typeof oc.BRepGProp.VolumeProperties_1 !== 'function') {
    return 1;
  }
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

/**
 * 透過 Bnd_Box 檢查單一 Solid 最小包圍盒跨距是否足以容納雙側向內薄殼壁厚
 */
export function canSolidAccommodateThickness(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  wallThickness: number,
  scope: OCCTScope
): boolean {
  if (
    typeof oc.Bnd_Box_1 === 'function' &&
    oc.BRepBndLib &&
    typeof oc.BRepBndLib.Add === 'function'
  ) {
    const bnd = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(solid, bnd, false);
    if (bnd.IsVoid()) {
      return false;
    }
    const cMin = scope.track(bnd.CornerMin());
    const cMax = scope.track(bnd.CornerMax());
    const minSpan = Math.min(
      cMax.X() - cMin.X(),
      cMax.Y() - cMin.Y(),
      cMax.Z() - cMin.Z()
    );
    if (wallThickness * 2 >= minSpan - 1e-3) {
      return false;
    }
  }
  return true;
}

/**
 * 對單一 Solid 執行無開口封閉中空薄殼運算 (P0-05)
 * 透過 BRepOffsetAPI_MakeOffsetShape.PerformByJoin 與 BRepAlgoAPI_Cut_3 生成中空內腔
 */
export function shellSingleSolidClosed(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  effectiveOffset: number,
  closingTolerance: number,
  scope: OCCTScope
): TopoDS_Shape {
  if (typeof oc.BRepOffsetAPI_MakeOffsetShape_1 !== 'function') {
    throw new Error(
      'ThickSolid (Shell) closed hollowing requires BRepOffsetAPI_MakeOffsetShape_1.'
    );
  }

  const wallThickness = Math.abs(effectiveOffset);
  const origVol = computeShapeVolume(oc, solid, scope);

  if (effectiveOffset < 0) {
    if (!canSolidAccommodateThickness(oc, solid, wallThickness, scope)) {
      throw new Error(
        `ThickSolid (Shell) operation failed: thickness (${wallThickness} mm) exceeds solid dimensions.`
      );
    }

    const mkOffset = scope.track(createMakeOffsetShape(oc));
    const offsetProg = createProgressRange(oc, scope);
    mkOffset.PerformByJoin(
      solid,
      -wallThickness,
      closingTolerance,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
      offsetProg
    );

    if (!mkOffset.IsDone()) {
      throw new Error(
        `ThickSolid (Shell) closed inward offset failed for thickness ${wallThickness} mm.`
      );
    }

    const innerSolid = scope.track(mkOffset.Shape());
    if (!innerSolid || innerSolid.IsNull()) {
      throw new Error('ThickSolid (Shell) closed inward offset produced a null inner cavity.');
    }

    const innerVol = computeShapeVolume(oc, innerSolid, scope);
    if (innerVol <= 1e-6) {
      throw new Error(
        `ThickSolid (Shell) operation failed: thickness (${wallThickness} mm) collapsed the inner cavity.`
      );
    }

    const mkCut = createConfiguredBooleanOp(oc, 'CUT', solid, innerSolid, undefined, scope);
    if (!mkCut.IsDone()) {
      throw new Error('ThickSolid (Shell) closed cavity boolean cut failed.');
    }

    const hollowShape = mkCut.Shape();
    if (!hollowShape || hollowShape.IsNull()) {
      throw new Error('ThickSolid (Shell) closed operation produced a null shape.');
    }

    const hollowVol = computeShapeVolume(oc, hollowShape, scope);
    if (
      hollowVol <= 1e-6 ||
      (origVol > 1e-6 && hollowVol >= origVol) ||
      countUniqueSolids(oc, hollowShape, scope) !== 1 ||
      !isShapeValid(oc, hollowShape, scope)
    ) {
      scope.track(hollowShape);
      throw new Error('ThickSolid (Shell) closed inward operation failed validity or volume checks.');
    }

    return hollowShape;
  } else {
    const mkOffset = scope.track(createMakeOffsetShape(oc));
    const offsetProg = createProgressRange(oc, scope);
    mkOffset.PerformByJoin(
      solid,
      wallThickness,
      closingTolerance,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
      offsetProg
    );

    if (!mkOffset.IsDone()) {
      throw new Error(
        `ThickSolid (Shell) closed outward offset failed for thickness ${wallThickness} mm.`
      );
    }

    const outerSolid = scope.track(mkOffset.Shape());
    if (!outerSolid || outerSolid.IsNull()) {
      throw new Error('ThickSolid (Shell) closed outward offset produced a null outer shell.');
    }

    const outerVol = computeShapeVolume(oc, outerSolid, scope);
    if (outerVol <= 1e-6 || (origVol > 1e-6 && outerVol <= origVol + 1e-6)) {
      throw new Error('ThickSolid (Shell) closed outward offset failed outer volume expansion check.');
    }

    const mkCut = createConfiguredBooleanOp(oc, 'CUT', outerSolid, solid, undefined, scope);
    if (!mkCut.IsDone()) {
      throw new Error('ThickSolid (Shell) closed outward cavity boolean cut failed.');
    }

    const hollowShape = mkCut.Shape();
    if (!hollowShape || hollowShape.IsNull()) {
      throw new Error('ThickSolid (Shell) closed outward operation produced a null shape.');
    }

    const hollowVol = computeShapeVolume(oc, hollowShape, scope);
    if (
      hollowVol <= 1e-6 ||
      hollowVol >= outerVol ||
      countUniqueSolids(oc, hollowShape, scope) !== 1 ||
      !isShapeValid(oc, hollowShape, scope)
    ) {
      scope.track(hollowShape);
      throw new Error('ThickSolid (Shell) closed outward operation failed validity or volume checks.');
    }

    return hollowShape;
  }
}

export interface FaceTopologyInfo {
  face: TopoDS_Face;
  edges: TopoDS_Edge[];
  verts: TopoDS_Vertex[];
  area: number;
  centroid: [number, number, number];
}

export function computeFaceAreaAndCentroid(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { area: number; centroid: [number, number, number] } {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const cm = scope.track(props.CentreOfMass());
  return { area: props.Mass(), centroid: [cm.X(), cm.Y(), cm.Z()] };
}

export function isShapeValid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (typeof oc.BRepCheck_Analyzer !== 'function') {
    return true;
  }
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_2();
}

export function countUniqueSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull() && !seen.some((s) => s.IsSame?.(cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

export function collectFacesWithTopology(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): FaceTopologyInfo[] {
  const result: FaceTopologyInfo[] = [];
  const expF = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (expF.More()) {
    const rawF = scope.track(expF.Current());
    const f = scope.track(oc.TopoDS.Face_1(rawF));
    if (!result.some((item) => item.face.IsSame?.(f))) {
      const edges: TopoDS_Edge[] = [];
      const expE = scope.track(
        new oc.TopExp_Explorer_2(
          f,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (expE.More()) {
        edges.push(scope.track(oc.TopoDS.Edge_1(scope.track(expE.Current()))));
        expE.Next();
      }
      const verts: TopoDS_Vertex[] = [];
      const expV = scope.track(
        new oc.TopExp_Explorer_2(
          f,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (expV.More()) {
        verts.push(scope.track(oc.TopoDS.Vertex_1(scope.track(expV.Current()))));
        expV.Next();
      }
      const { area, centroid } = computeFaceAreaAndCentroid(oc, f, scope);
      result.push({ face: f, edges, verts, area, centroid });
    }
    expF.Next();
  }
  return result;
}

export function getPlaneEnumValue(oc: OpenCascadeInstance): number {
  const raw = oc.GeomAbs_SurfaceType?.GeomAbs_Plane;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    return (raw as { value: number }).value;
  }
  return typeof raw === 'number' ? raw : 0;
}

export function matchFacesOnShape(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  refFaces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[] {
  const candidates = collectFacesWithTopology(oc, targetShape, scope);
  const matched: TopoDS_Face[] = [];
  const planeEnumVal = getPlaneEnumValue(oc);

  for (const rf of refFaces) {
    const rProps = computeFaceAreaAndCentroid(oc, rf, scope);
    const rSurf = scope.track(new oc.BRepAdaptor_Surface_2(rf, true));
    const rIsPlane = rSurf.GetType().value === planeEnumVal;
    let rDir: [number, number, number] | null = null;
    if (rIsPlane) {
      const rPln = scope.track(rSurf.Plane());
      const rAx = scope.track(rPln.Axis());
      const d = scope.track(rAx.Direction());
      rDir = [d.X(), d.Y(), d.Z()];
    }

    let best: TopoDS_Face | null = null;
    let bestDist = Infinity;
    for (const c of candidates) {
      if (rIsPlane && rDir) {
        const cSurf = scope.track(new oc.BRepAdaptor_Surface_2(c.face, true));
        if (cSurf.GetType().value !== planeEnumVal) continue;
        const cPln = scope.track(cSurf.Plane());
        const cAx = scope.track(cPln.Axis());
        const d = scope.track(cAx.Direction());
        const dot = Math.abs(d.X() * rDir[0] + d.Y() * rDir[1] + d.Z() * rDir[2]);
        if (dot < 0.999) continue;
        const planeDist = Math.abs(
          (c.centroid[0] - rProps.centroid[0]) * rDir[0] +
            (c.centroid[1] - rProps.centroid[1]) * rDir[1] +
            (c.centroid[2] - rProps.centroid[2]) * rDir[2]
        );
        if (planeDist > 0.05) continue;
      }
      const dist = Math.hypot(
        c.centroid[0] - rProps.centroid[0],
        c.centroid[1] - rProps.centroid[1],
        c.centroid[2] - rProps.centroid[2]
      );
      if (dist < bestDist) {
        bestDist = dist;
        best = c.face;
      }
    }
    if (best && !matched.some((m) => m.IsSame?.(best))) {
      matched.push(best);
    }
  }
  return matched;
}

/**
 * 共同健檢防線：確認單一水密實體、向內體積合理、無共面封膜（防線一）且無懸空開放端點（防線二）
 */
export function passesThickSolidSanityChecks(
  oc: OpenCascadeInstance,
  result: TopoDS_Shape,
  solidOpeningFaces: TopoDS_Face[],
  effectiveOffset: number,
  origVol: number,
  totalKeptArea: number,
  scope: OCCTScope,
  baseSolid?: TopoDS_Shape
): boolean {
  if (!result || result.IsNull()) {
    return false;
  }
  if (countUniqueSolids(oc, result, scope) !== 1 || !isShapeValid(oc, result, scope)) {
    return false;
  }

  const resVol = computeShapeVolume(oc, result, scope);
  if (resVol <= 1e-6) {
    return false;
  }
  if (effectiveOffset < 0 && origVol > 1e-6) {
    if (resVol >= origVol) {
      return false;
    }
    if (totalKeptArea > 0 && resVol > totalKeptArea * Math.abs(effectiveOffset) * 2.5) {
      return false;
    }
  } else if (effectiveOffset > 0 && baseSolid && !baseSolid.IsNull()) {
    const origSpans = computeBBoxSpans(oc, baseSolid, scope);
    const resSpans = computeBBoxSpans(oc, result, scope);
    const origSum = origSpans[0] + origSpans[1] + origSpans[2];
    const resSum = resSpans[0] + resSpans[1] + resSpans[2];
    if (
      resSum <= origSum + Math.abs(effectiveOffset) * 0.25 ||
      resSpans[0] < origSpans[0] - 1e-2 ||
      resSpans[1] < origSpans[1] - 1e-2 ||
      resSpans[2] < origSpans[2] - 1e-2
    ) {
      return false;
    }
  }

  // 防線一（共面薄膜攔截）：確認每個平面開口面皆已真正貫穿移除，不可在同一平面位置殘留面積 >= 90% 原開口面積之未挖空平面封膜
  const planeEnumVal = getPlaneEnumValue(oc);
  const resFaces = collectFacesWithTopology(oc, result, scope);
  for (const openFace of solidOpeningFaces) {
    const openSurf = scope.track(new oc.BRepAdaptor_Surface_2(openFace, true));
    if (openSurf.GetType().value !== planeEnumVal) continue;
    const openProps = computeFaceAreaAndCentroid(oc, openFace, scope);
    for (const rf of resFaces) {
      const rfSurf = scope.track(new oc.BRepAdaptor_Surface_2(rf.face, true));
      if (rfSurf.GetType().value !== planeEnumVal) continue;
      const dist = Math.hypot(
        rf.centroid[0] - openProps.centroid[0],
        rf.centroid[1] - openProps.centroid[1],
        rf.centroid[2] - openProps.centroid[2]
      );
      if (dist < 0.25 && rf.area >= openProps.area * 0.9) {
        return false;
      }
    }
  }

  // 防線二（懸空開放邊/頂點攔截）：若實體含多於 1 個面，任何非退化拓撲邊線兩端頂點不可為僅連接單一邊線之懸空端點
  if (resFaces.length >= 2) {
    const uniqueEdges: TopoDS_Edge[] = [];
    for (const rf of resFaces) {
      for (const e of rf.edges) {
        if (!uniqueEdges.some((ue) => ue.IsSame?.(e))) {
          uniqueEdges.push(e);
        }
      }
    }
    for (const ue of uniqueEdges) {
      let faceCountForEdge = 0;
      for (const rf of resFaces) {
        if (rf.edges.some((re) => re.IsSame?.(ue))) {
          faceCountForEdge++;
        }
      }
      if (faceCountForEdge < 2) {
        const edgeVerts: TopoDS_Vertex[] = [];
        const expEv = scope.track(
          new oc.TopExp_Explorer_2(
            ue,
            oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (expEv.More()) {
          const v = scope.track(oc.TopoDS.Vertex_1(scope.track(expEv.Current())));
          if (!edgeVerts.some((ev) => ev.IsSame?.(v))) {
            edgeVerts.push(v);
          }
          expEv.Next();
        }
        for (const ev of edgeVerts) {
          let distinctEdgeCount = 0;
          for (const other of uniqueEdges) {
            const expOv = scope.track(
              new oc.TopExp_Explorer_2(
                other,
                oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            let touches = false;
            while (expOv.More()) {
              const ov = scope.track(oc.TopoDS.Vertex_1(scope.track(expOv.Current())));
              if (ov.IsSame?.(ev)) {
                touches = true;
                break;
              }
              expOv.Next();
            }
            if (touches) distinctEdgeCount++;
          }
          if (distinctEdgeCount < 2) {
            return false;
          }
        }
      }
    }
  }

  return true;
}

/**
 * 執行單次 MakeThickSolidByJoin 並檢核單一水密實體與向內抽殼體積防線
 */
export function tryMakeThickSolidWithSanityCheck(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  solidOpeningFaces: TopoDS_Face[],
  effectiveOffset: number,
  closingTolerance: number,
  scope: OCCTScope,
  joinTypesOverride?: ReadonlyArray<OpenCascadeInstance['GeomAbs_JoinType']['GeomAbs_Arc']>
): TopoDS_Shape | null {
  let joinTypes: Array<OpenCascadeInstance['GeomAbs_JoinType']['GeomAbs_Arc']>;
  if (joinTypesOverride) {
    joinTypes = [...joinTypesOverride];
  } else {
    joinTypes = [oc.GeomAbs_JoinType.GeomAbs_Arc];
    if (oc.GeomAbs_JoinType.GeomAbs_Intersection) {
      joinTypes.push(oc.GeomAbs_JoinType.GeomAbs_Intersection);
    }
  }
  if (joinTypes.length === 0) {
    return null;
  }

  const origVol = computeShapeVolume(oc, solid, scope);
  const allFaces = collectFacesWithTopology(oc, solid, scope);
  let totalKeptArea = 0;
  for (const item of allFaces) {
    if (!solidOpeningFaces.some((of) => of.IsSame?.(item.face))) {
      totalKeptArea += item.area;
    }
  }

  const closingFaces = scope.track(new oc.TopTools_ListOfShape_1());
  for (const face of solidOpeningFaces) {
    closingFaces.Append_1(face);
  }

  for (const joinType of joinTypes) {
    for (const useIntersection of [false, true]) {
      const mkShell = scope.track(createMakeThickSolid(oc));
      try {
        const shellProg = createProgressRange(oc, scope);
        mkShell.MakeThickSolidByJoin(
          solid,
          closingFaces,
          effectiveOffset,
          closingTolerance,
          oc.BRepOffset_Mode.BRepOffset_Skin,
          useIntersection,
          false,
          joinType,
          false,
          shellProg
        );
      } catch {
        continue;
      }
      if (!mkShell.IsDone()) {
        continue;
      }

      const result = scope.track(mkShell.Shape());
      if (
        !passesThickSolidSanityChecks(
          oc,
          result,
          solidOpeningFaces,
          effectiveOffset,
          origVol,
          totalKeptArea,
          scope,
          solid
        )
      ) {
        continue;
      }

      scope.untrack(result);
      return result;
    }
  }

  return null;
}
