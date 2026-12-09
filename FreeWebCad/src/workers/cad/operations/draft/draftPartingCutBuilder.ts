/**
 * 分模線切割刀片、子實體切分分析與階梯豎面偵測
 * File: FreeWebCad/src/workers/cad/operations/draft/draftPartingCutBuilder.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Face,
} from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import {
  normalizeVec,
  dotVec,
  crossVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import { requireMatchingSubShape } from '../../TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../tesselate';
import {
  extractSolidsFromShape,
} from '../booleanOps';
import {
  type EdgeGeomInfo,
  type FaceGeomInfo,
  type TargetFaceDescriptor,
  computeBBoxInfo,
  collectUniqueFaces,
  collectUniqueEdges,
  getEdgeGeomInfo,
  getFaceGeomInfo,
  computeBoxInfoFromShape,
  distSq,
  isSameEdge,
  isEdgeNearFaceBoundary,
} from './draftGeometryProbe';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import { validateDraftableFace, validateDraftResultSolid } from './draftGeometryProbe';

export function tryProjectWireAndSplitFaces(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  wire: TopoDS_Shape,
  projDirVec: Vector3D,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (
    typeof oc.BRepProj_Projection_1 !== 'function' ||
    typeof oc.BRepFeat_SplitShape_2 !== 'function'
  ) {
    return null;
  }

  try {
    const dir = scope.track(new oc.gp_Dir_4(projDirVec.x, projDirVec.y, projDirVec.z));
    const proj = scope.track(new oc.BRepProj_Projection_1(wire, baseShape, dir));
    if (!proj.IsDone()) {
      return null;
    }

    const projectedWires: TopoDS_Shape[] = [];
    proj.Init();
    while (proj.More()) {
      const cw = scope.track(proj.Current());
      if (cw && !cw.IsNull()) {
        projectedWires.push(cw);
      }
      proj.Next();
    }
    if (projectedWires.length === 0) {
      return null;
    }

    const splitOp = scope.track(new oc.BRepFeat_SplitShape_2(baseShape));
    splitOp.SetCheckInterior(true);

    const faces = collectUniqueFaces(oc, baseShape, scope);
    let addedCount = 0;

    for (const pw of projectedWires) {
      const pwEdges = collectUniqueEdges(oc, pw, scope);
      if (pwEdges.length === 0) continue;
      const edgeInfos = pwEdges.map((e) => getEdgeGeomInfo(oc, e, projDirVec, scope));

      for (const f of faces) {
        const fBox = computeBoxInfoFromShape(oc, f, scope);
        // 檢查投影線段取樣點是否有任一點落在此面的包圍盒內
        const hitsFace = edgeInfos.some((ei) =>
          ei.samples.some(
            (pt) =>
              pt.x >= fBox.min.x - 0.15 &&
              pt.x <= fBox.max.x + 0.15 &&
              pt.y >= fBox.min.y - 0.15 &&
              pt.y <= fBox.max.y + 0.15 &&
              pt.z >= fBox.min.z - 0.15 &&
              pt.z <= fBox.max.z + 0.15
          )
        );
        if (!hitsFace) continue;

        try {
          splitOp.Add_2(pw as unknown as import('../../../../types/occ').TopoDS_Wire, f);
          addedCount++;
        } catch {
          // 某些表面未完全貫穿 Wire 時改逐邊 Add_3
          for (const ei of edgeInfos) {
            try {
              splitOp.Add_3(ei.edge, f);
              addedCount++;
            } catch {
              // 忽略不屬於此面的投影邊
            }
          }
        }
      }
    }

    if (addedCount === 0) {
      return null;
    }

    splitOp.Build();
    if (!splitOp.IsDone()) {
      return null;
    }
    const splitShape = splitOp.Shape();
    if (!splitShape || splitShape.IsNull()) {
      return null;
    }
    return splitShape;
  } catch {
    return null;
  }
}

export function buildPlanarBlade(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  normal: Vector3D,
  targetCenter: Vector3D,
  diag: number,
  scope: OCCTScope
): TopoDS_Shape {
  const n = normalizeVec(normal);
  const refAxis = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const xDir = normalizeVec(crossVec(refAxis, n));
  const yDir = normalizeVec(crossVec(n, xDir));

  const toTarget = subVec(targetCenter, origin);
  const uCenter = dotVec(toTarget, xDir);
  const vCenter = dotVec(toTarget, yDir);
  const bladeCenter: Vector3D = {
    x: origin.x + xDir.x * uCenter + yDir.x * vCenter,
    y: origin.y + xDir.y * uCenter + yDir.y * vCenter,
    z: origin.z + xDir.z * uCenter + yDir.z * vCenter,
  };

  const halfSpan = Math.max(50, diag * 2.5);
  const corners: [number, number, number][] = [
    [
      bladeCenter.x - xDir.x * halfSpan - yDir.x * halfSpan,
      bladeCenter.y - xDir.y * halfSpan - yDir.y * halfSpan,
      bladeCenter.z - xDir.z * halfSpan - yDir.z * halfSpan,
    ],
    [
      bladeCenter.x + xDir.x * halfSpan - yDir.x * halfSpan,
      bladeCenter.y + xDir.y * halfSpan - yDir.y * halfSpan,
      bladeCenter.z + xDir.z * halfSpan - yDir.z * halfSpan,
    ],
    [
      bladeCenter.x + xDir.x * halfSpan + yDir.x * halfSpan,
      bladeCenter.y + xDir.y * halfSpan + yDir.y * halfSpan,
      bladeCenter.z + xDir.z * halfSpan + yDir.z * halfSpan,
    ],
    [
      bladeCenter.x - xDir.x * halfSpan + yDir.x * halfSpan,
      bladeCenter.y - xDir.y * halfSpan + yDir.y * halfSpan,
      bladeCenter.z - xDir.z * halfSpan + yDir.z * halfSpan,
    ],
  ];

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkEdge.Edge()));
  }
  const wire = scope.track(mkWire.Wire());
  const pOrg = scope.track(new oc.gp_Pnt_3(origin.x, origin.y, origin.z));
  const pDir = scope.track(new oc.gp_Dir_4(n.x, n.y, n.z));
  const pln = scope.track(new oc.gp_Pln_3(pOrg, pDir));

  if (typeof oc.BRepBuilderAPI_MakeFace_16 === 'function') {
    const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_16(pln, wire, true));
    if (mkFace.IsDone()) {
      const f = scope.track(mkFace.Face());
      if (f && !f.IsNull()) return f;
    }
  }
  const mkFace15 = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  if (!mkFace15.IsDone()) {
    throw new Error('建立分模切割刀片失敗');
  }
  return scope.track(mkFace15.Face());
}

/**
 * 依據 3D 分模邊線建構切穿實體的分模薄膜曲面（共面時為延伸平面刀片，非共面時依主方向拉伸）
 */
export function buildPartingSheetFromEdges(
  oc: OpenCascadeInstance,
  edgeInfos: EdgeGeomInfo[],
  baseShape: TopoDS_Shape,
  pullVec: Vector3D,
  scope: OCCTScope
): TopoDS_Shape | null {
  const horizEdges = edgeInfos.filter((e) => !e.isVerticalStep);
  if (horizEdges.length === 0) return null;

  const targetBox = computeBBoxInfo(oc, baseShape, scope);
  let pMin = Infinity;
  let pMax = -Infinity;
  let pSum = 0;
  let wSum = 0;
  const avgPt: Vector3D = { x: 0, y: 0, z: 0 };

  for (const e of horizEdges) {
    if (e.pMin < pMin) pMin = e.pMin;
    if (e.pMax > pMax) pMax = e.pMax;
    const w = Math.max(e.length, 1e-3);
    pSum += e.pAvg * w;
    wSum += w;
    avgPt.x += e.midpoint.x * w;
    avgPt.y += e.midpoint.y * w;
    avgPt.z += e.midpoint.z * w;
  }

  if (wSum > 0) {
    avgPt.x /= wSum;
    avgPt.y /= wSum;
    avgPt.z /= wSum;
  }

  // 共面水平分模邊線（或同一斜平面）
  if (pMax - pMin <= 0.05) {
    return buildPlanarBlade(oc, avgPt, pullVec, targetBox.center, targetBox.diag, scope);
  }

  // 階梯式分模邊線：對各條水平邊線沿垂直 pullVec 橫向拉伸成台階刀片並組成複合刀片
  if (typeof oc.BRep_Builder_1 === 'function' && typeof oc.TopoDS_Compound_1 === 'function') {
    const builder = scope.track(new oc.BRep_Builder_1());
    const comp = scope.track(new oc.TopoDS_Compound_1());
    builder.MakeCompound(comp);
    let added = 0;
    const span = Math.max(50, targetBox.diag * 2.0);

    for (const e of edgeInfos) {
      // 垂直連接邊與水平邊一同拉伸形成密閉切分階梯網面
      const crossDir = e.isVerticalStep
        ? crossVec(edgeInfos[0].direction, pullVec)
        : crossVec(e.direction, pullVec);
      const lenCross = Math.hypot(crossDir.x, crossDir.y, crossDir.z);
      if (lenCross < 1e-4) continue;
      const extDir = normalizeVec(crossDir);

      const trsf = scope.track(new oc.gp_Trsf_1());
      const shiftVec = scope.track(
        new oc.gp_Vec_4(-extDir.x * span, -extDir.y * span, -extDir.z * span)
      );
      trsf.SetTranslation_1(shiftVec);
      const mover = scope.track(new oc.BRepBuilderAPI_Transform_2(e.edge, trsf, false));
      const shiftedEdge = scope.track(mover.Shape());
      const fullVec = scope.track(
        new oc.gp_Vec_4(extDir.x * span * 2, extDir.y * span * 2, extDir.z * span * 2)
      );
      const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(shiftedEdge, fullVec, false, true));
      prism.Build();
      if (prism.IsDone()) {
        const s = scope.track(prism.Shape());
        if (s && !s.IsNull()) {
          builder.Add(comp, s);
          added++;
        }
      }
    }
    if (added > 0) {
      return comp;
    }
  }

  return null;
}

export function splitSolidWithCuttingTool(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  if (typeof oc.BRepAlgoAPI_Splitter_1 !== 'function') {
    throw new Error('目前 OCCT WASM 未匯出 BRepAlgoAPI_Splitter_1');
  }
  const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1());
  const argsList = scope.track(new oc.TopTools_ListOfShape_1());
  const toolsList = scope.track(new oc.TopTools_ListOfShape_1());
  argsList.Append_1(baseShape);
  toolsList.Append_1(toolShape);
  splitter.SetArguments(argsList);
  splitter.SetTools(toolsList);
  splitter.Build();
  if (!splitter.IsDone()) {
    throw new Error('沿分模面切割實體失敗 (BRepAlgoAPI_Splitter.IsDone === false)');
  }
  const splitRes = scope.track(splitter.Shape());
  if (!splitRes || splitRes.IsNull()) {
    throw new Error('沿分模面切割實體結果為空');
  }
  return extractSolidsFromShape(oc, splitRes, scope);
}

/**
 * 在兩群或多個切分後的子實體間偵測重合的內部分割剖面（cap interfaces）與相對上下側分類
 */
export function analyzeSplitSubSolids(
  oc: OpenCascadeInstance,
  subSolids: TopoDS_Shape[],
  pullVec: Vector3D,
  scope: OCCTScope
): {
  perSolidFaceInfos: FaceGeomInfo[][];
  interfaceFacePerSolid: Set<TopoDS_Face>[];
  sidePerSolid: ('UPPER' | 'LOWER')[];
  seamEdgesPerSolid: EdgeGeomInfo[][];
} {
  const perSolidFaceInfos = subSolids.map((s) =>
    collectUniqueFaces(oc, s, scope).map((f) => getFaceGeomInfo(oc, f, pullVec, scope))
  );
  const interfaceFacePerSolid = subSolids.map(() => new Set<TopoDS_Face>());

  for (let i = 0; i < subSolids.length; i++) {
    for (let j = i + 1; j < subSolids.length; j++) {
      for (const fA of perSolidFaceInfos[i]) {
        for (const fB of perSolidFaceInfos[j]) {
          const areaTol = Math.max(0.5, 0.02 * Math.max(fA.area, fB.area));
          if (Math.abs(fA.area - fB.area) > areaTol) continue;
          if (distSq(fA.centroid, fB.centroid) > 0.15 * 0.15) continue;
          if (dotVec(fA.normal, fB.normal) < -0.9) {
            interfaceFacePerSolid[i].add(fA.face);
            interfaceFacePerSolid[j].add(fB.face);
          }
        }
      }
    }
  }

  // 依據分割介面法向判斷上側 (+P) 與下側 (-P)：上側底蓋外法向朝向 -P，下側頂蓋外法向朝向 +P
  const sidePerSolid: ('UPPER' | 'LOWER')[] = [];
  const solidCentroids = subSolids.map((s) => {
    const props = scope.track(new oc.GProp_GProps_1());
    if (typeof oc.BRepGProp.VolumeProperties_2 === 'function') {
      oc.BRepGProp.VolumeProperties_2(s, props, 1e-4, false, false);
    } else {
      try {
        oc.BRepGProp.VolumeProperties_1(s, props, false, false, false);
      } catch {
        oc.BRepGProp.VolumeProperties_1(s, props, false, false);
      }
    }
    const com = scope.track(props.CentreOfMass());
    return dotVec({ x: com.X(), y: com.Y(), z: com.Z() }, pullVec);
  });

  const avgSolidP =
    solidCentroids.reduce((acc, v) => acc + v, 0) / Math.max(1, solidCentroids.length);

  for (let i = 0; i < subSolids.length; i++) {
    const capSet = interfaceFacePerSolid[i];
    if (capSet.size > 0) {
      let score = 0;
      for (const fi of perSolidFaceInfos[i]) {
        if (capSet.has(fi.face)) {
          // interfaceCap 外法向點積 pullVec，加權面積
          score += -dotVec(fi.normal, pullVec) * fi.area;
        }
      }
      if (Math.abs(score) > 1e-3) {
        sidePerSolid.push(score > 0 ? 'UPPER' : 'LOWER');
        continue;
      }
    }
    sidePerSolid.push(solidCentroids[i] >= avgSolidP ? 'UPPER' : 'LOWER');
  }

  // 蒐集各子實體介面剖面上的非垂直縫合邊線
  const seamEdgesPerSolid: EdgeGeomInfo[][] = perSolidFaceInfos.map((faceList, idx) => {
    const capSet = interfaceFacePerSolid[idx];
    const edges: EdgeGeomInfo[] = [];
    for (const fi of faceList) {
      if (!capSet.has(fi.face)) continue;
      for (const e of fi.boundaryEdges) {
        if (!edges.some((existing) => isSameEdge(existing.edge, e))) {
          edges.push(getEdgeGeomInfo(oc, e, pullVec, scope));
        }
      }
    }
    return edges;
  });

  return {
    perSolidFaceInfos,
    interfaceFacePerSolid,
    sidePerSolid,
    seamEdgesPerSolid,
  };
}

export function buildTargetFaceDescriptors(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  targetFaces: TopoSubShapeRef[],
  pullVec: Vector3D,
  scope: OCCTScope
): {
  descriptors: TargetFaceDescriptor[];
  repairedRefs?: TopoSubShapeRef[];
  resolvedFaces: TopoDS_Face[];
} {
  if (!targetFaces || targetFaces.length === 0) {
    return { descriptors: [], resolvedFaces: [] };
  }

  const subIndex = buildSubShapeIndex(oc, baseShape, scope);
  const repairedRefs: TopoSubShapeRef[] = [];
  const descriptors: TargetFaceDescriptor[] = [];
  const resolvedFaces: TopoDS_Face[] = [];
  const seen = new Set<number>();
  let anyRepaired = false;

  for (const faceRef of targetFaces) {
    if (faceRef.subType !== 'FACE') continue;
    const match = requireMatchingSubShape(
      oc,
      baseShape,
      faceRef,
      '拔模 (Draft)',
      scope
    );
    const resolvedIndex = match.resolvedIndex;
    if (resolvedIndex < 0 || resolvedIndex >= subIndex.faceCount) {
      throw new Error(`找不到拔模目標表面 (${faceRef.persistentId})`);
    }
    if (match.resolvedIndex !== faceRef.localIndex) {
      anyRepaired = true;
    }
    repairedRefs.push({ ...faceRef, localIndex: resolvedIndex });
    if (seen.has(resolvedIndex)) continue;
    seen.add(resolvedIndex);

    const faceShape = getSubShape(oc, subIndex, 'FACE', resolvedIndex);
    const topoFace = scope.track(oc.TopoDS.Face_1(faceShape));
    validateDraftableFace(oc, topoFace, pullVec, faceRef.persistentId, scope);
    const info = getFaceGeomInfo(oc, topoFace, pullVec, scope);
    resolvedFaces.push(topoFace);
    descriptors.push({
      normal: info.normal,
      centroid: info.centroid,
      bbox: info.bbox,
    });
  }

  return {
    descriptors,
    repairedRefs: anyRepaired ? repairedRefs : undefined,
    resolvedFaces,
  };
}

export function matchesAnyTargetDescriptor(
  faceInfo: FaceGeomInfo,
  descriptors: TargetFaceDescriptor[]
): boolean {
  if (descriptors.length === 0) return true;
  const margin = 0.5;
  return descriptors.some((d) => {
    const nDot = Math.abs(dotVec(faceInfo.normal, d.normal));
    if (nDot < 0.96) return false;
    const c = faceInfo.centroid;
    return (
      c.x >= d.bbox.min.x - margin &&
      c.x <= d.bbox.max.x + margin &&
      c.y >= d.bbox.min.y - margin &&
      c.y <= d.bbox.max.y + margin &&
      c.z >= d.bbox.min.z - margin &&
      c.z <= d.bbox.max.z + margin
    );
  });
}

/**
 * 為單一側壁面尋找最佳局部分模錨點 Q_i（優先採用該面邊界上共用的非垂直分模邊中點）
 */
export function pickLocalAnchorPointForFace(
  oc: OpenCascadeInstance,
  faceInfo: FaceGeomInfo,
  candidateEdges: EdgeGeomInfo[],
  pullVec: Vector3D,
  preferLowerAnchor: boolean,
  fallbackOrigin: Vector3D,
  scope: OCCTScope
): Vector3D {
  const horizCandidates = candidateEdges.filter((e) => !e.isVerticalStep && e.length > 1e-4);
  if (horizCandidates.length === 0) {
    return fallbackOrigin;
  }

  const boundaryMatches = horizCandidates.filter((e) =>
    isEdgeNearFaceBoundary(e, faceInfo, oc, scope, 0.08)
  );

  const pool = boundaryMatches.length > 0 ? boundaryMatches : horizCandidates;

  // 若邊界上的水平分模邊都處在同一高度層（或同一條波形縫合線），計算加權平均中點
  if (boundaryMatches.length > 0) {
    let minP = Infinity;
    let maxP = -Infinity;
    for (const e of boundaryMatches) {
      if (e.pAvg < minP) minP = e.pAvg;
      if (e.pAvg > maxP) maxP = e.pAvg;
    }

    if (maxP - minP <= 0.1) {
      let wx = 0;
      let wy = 0;
      let wz = 0;
      let wTot = 0;
      for (const e of boundaryMatches) {
        const w = Math.max(e.length, 1e-3);
        wx += e.midpoint.x * w;
        wy += e.midpoint.y * w;
        wz += e.midpoint.z * w;
        wTot += w;
      }
      if (wTot > 0) {
        return { x: wx / wTot, y: wy / wTot, z: wz / wTot };
      }
    }

    // L 型跨台階表面同時觸及不同高度水平邊時，選擇對應基準台階邊緣以防自交
    const sorted = [...boundaryMatches].sort((a, b) =>
      preferLowerAnchor ? a.pAvg - b.pAvg : b.pAvg - a.pAvg
    );
    return sorted[0].midpoint;
  }

  // 非直接邊界鄰接時，選擇距表面質心最近的分模邊中點，同時保持分模線投影點在面範圍或鄰近高度
  let best = pool[0];
  let bestDist = Infinity;
  for (const e of pool) {
    const d = distSq(faceInfo.centroid, e.midpoint);
    const pDiff = Math.abs(dotVec(faceInfo.centroid, pullVec) - e.pAvg);
    const score = d + pDiff * 0.1;
    if (score < bestDist) {
      bestDist = score;
      best = e;
    }
  }
  return best.midpoint;
}

/**
 * 識別 STEP_DRAFT 中的階梯過渡直立面（Step Riser / Transition Face）
 */
export function detectStepRiserFaces(
  oc: OpenCascadeInstance,
  faceInfos: FaceGeomInfo[],
  partingEdges: EdgeGeomInfo[],
  solidPMin: number,
  solidPMax: number,
  scope: OCCTScope
): Set<TopoDS_Face> {
  const riserFaces = new Set<TopoDS_Face>();
  const horizEdges = partingEdges.filter((e) => !e.isVerticalStep && e.length > 1e-4);
  if (horizEdges.length < 2) {
    return riserFaces;
  }

  // 統計水平分模線的不同高度層
  const distinctLevels: number[] = [];
  for (const e of horizEdges) {
    if (!distinctLevels.some((lvl) => Math.abs(lvl - e.pAvg) <= 0.15)) {
      distinctLevels.push(e.pAvg);
    }
  }
  if (distinctLevels.length < 2) {
    return riserFaces;
  }

  const verticalStepEdges = partingEdges.filter((e) => e.isVerticalStep && e.length > 1e-4);

  for (const fi of faceInfos) {
    if (!fi.isDraftable) continue;
    const minNearLevel = distinctLevels.some((lvl) => Math.abs(fi.pMin - lvl) <= 0.15);
    const maxNearLevel = distinctLevels.some((lvl) => Math.abs(fi.pMax - lvl) <= 0.15);
    if (!minNearLevel || !maxNearLevel || fi.pMax - fi.pMin <= 0.15) {
      continue;
    }

    // 確認是否不延伸至整體底部或極限外部，且鄰接垂直階梯連接邊或上下分模層
    const reachesOuterBaseBelow =
      fi.pMin <= solidPMin + 0.1 && !distinctLevels.some((lvl) => Math.abs(lvl - solidPMin) <= 0.1);
    const touchesVertStep =
      verticalStepEdges.length === 0 ||
      verticalStepEdges.some((ve) => isEdgeNearFaceBoundary(ve, fi, oc, scope, 0.08));

    // 外圍長側壁面通常下探至整體底面 solidPMin（且底面不是分模高度層）；
    // 階梯豎立台階面 (Riser) 之 pMin 與 pMax 恰好夾於兩個不同分模高度層之間！
    const lowerLevelIsOuterBase = Math.abs(fi.pMin - solidPMin) <= 0.15 && distinctLevels.some((l) => l > fi.pMin + 0.15 && Math.abs(l - solidPMin) > 0.15);
    const allHorizNearFace = horizEdges.filter((he) => isEdgeNearFaceBoundary(he, fi, oc, scope, 0.08));
    const uniqueFaceLevels = new Set(
      allHorizNearFace.map((e) => Math.round(e.pAvg * 10))
    );

    // 若面同時夾於兩階梯高度層之間且底端並非外牆底邊（或本身與兩個垂直階梯邊共用而面積顯著小於主側壁），即判定為階梯台階過渡面
    if (
      !reachesOuterBaseBelow &&
      touchesVertStep &&
      (!lowerLevelIsOuterBase || uniqueFaceLevels.size >= 1) &&
      fi.pMax <= solidPMax + 0.1
    ) {
      // 更精確區分：Riser 面的下緣位於某個水平階梯平台高度（> solidPMin 或上緣 < solidPMax）
      if (fi.pMin > solidPMin + 0.15 || fi.pMax < solidPMax - 0.15) {
        riserFaces.add(fi.face);
      } else if (verticalStepEdges.filter((ve) => isEdgeNearFaceBoundary(ve, fi, oc, scope, 0.08)).length >= 2) {
        riserFaces.add(fi.face);
      }
    }
  }

  return riserFaces;
}

export function applyDraftWithPerFacePlanes(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  entries: Array<{ face: TopoDS_Face; anchorPoint: Vector3D }>,
  pullDirVec: Vector3D,
  angleRad: number,
  angleLabel: string,
  scope: OCCTScope
): TopoDS_Shape {
  if (entries.length === 0) {
    return solid;
  }

  const mkDraft = scope.track(new oc.BRepOffsetAPI_DraftAngle_2(solid));
  const pullDir = scope.track(new oc.gp_Dir_4(pullDirVec.x, pullDirVec.y, pullDirVec.z));

  for (const { face, anchorPoint } of entries) {
    const pOrigin = scope.track(
      new oc.gp_Pnt_3(anchorPoint.x, anchorPoint.y, anchorPoint.z)
    );
    const neutralPln = scope.track(new oc.gp_Pln_3(pOrigin, pullDir));
    try {
      mkDraft.Add(face, pullDir, angleRad, neutralPln, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`無法對表面套用 ${angleLabel} 分模線拔模: ${msg}`);
    }
    if (typeof mkDraft.AddDone === 'function' && !mkDraft.AddDone()) {
      throw new Error(`表面分模線拔模加入失敗：鄰接幾何不連續或與拉模方向衝突`);
    }
  }

  mkDraft.Build();
  if (!mkDraft.IsDone()) {
    throw new Error(
      `分模線拔模 (${angleLabel}) 建構失敗 (BRepOffsetAPI_DraftAngle.IsDone() === false)`
    );
  }
  const res = mkDraft.Shape();
  try {
    validateDraftResultSolid(oc, res, angleLabel, scope);
  } catch (valErr) {
    if (res && !res.IsNull()) {
      scope.track(res);
    }
    throw valErr;
  }
  return res;
}
