import { getOcctEnumToken } from '../occtCompat';
/**
 * OpenCASCADE 3D 加強肋特徵建模核心 (Rib Feature Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeRib.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）與鐵律三（Worker 隔離）：
 * 1. 支援開放單線、折線、圓弧、橢圓弧、B-Spline 骨架草圖（無須手動封閉）以及封閉草圖輪廓。
 * 2. 支援雙延伸模式：
 *    - PARALLEL_TO_SKETCH（平行於草圖平面向實體延伸貼合，厚度沿草圖法向對稱/單側展開）
 *    - NORMAL_TO_SKETCH（於草圖平面內對開放曲線單側/兩側偏移加厚成截面，再垂直草圖平面向實體延伸貼合）
 * 3. 自動透過 BRepClass3d_SolidClassifier_2 與包圍盒診斷指向實體之填充方向，
 *    並以 cutShapes 裁剪超出實體外壁之多餘包絡體，再與基底實體執行 fuseShapes + unifySameDomain。
 * 4. 所有暫存 C++ 實例 100% 納入 OCCTScope 管理釋放。
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../types/occ';
import type {
  RibThicknessMode,
  SketchFeature,
} from '../../../types/features';
import type { Point2D } from '../../../types/sketch';
import {
  project2Dto3D,
  project3Dto2D,
  normalizeVec,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import { makeWireFaces } from './makeWireFace';
import {
  normalizeSketchEntities,
  buildEdgeSegmentsAndLoops,
} from './wireEdgeBuilder';
import { computePolygonSignedArea } from './wireFaceNesting';
import { makePrism } from './makePrism';
import {
  fuseShapes,
  cutShapes,
} from './booleanOps';
import { cloneShape } from './makeTransform';
import {
  type MakeRibParams,
  type MakeRibResult,
  computeShapeBBox,
  classifyPointInShape,
  assembleOpenChain2D,
  computeThicknessSpan,
  resolveInPlaneFillDirection2D,
  extendEndpointToSolidIfNeeded,
  buildOffsetRibbonFace2D,
  selectConnectedRibSolids,
} from './ribProfile2DBuilder';

export { type MakeRibParams, type MakeRibResult };

export function makeRibToolShape(
  oc: OpenCascadeInstance,
  params: MakeRibParams,
  _scope?: OCCTScope
): TopoDS_Shape {
  const { rib, baseShape, allFeatures, evaluatedSketchPlanes } = params;

  if (!baseShape || baseShape.IsNull()) {
    throw new Error('加強肋 (Rib) 需要依附於既有的 3D 實體上');
  }
  if (!Number.isFinite(rib.thickness) || rib.thickness <= 1e-4) {
    throw new Error(`加強肋厚度 (${rib.thickness} mm) 必須為大於 0 之有效正數`);
  }

  const skFeat = allFeatures.find(
    (f): f is SketchFeature => f.type === 'SKETCH' && f.id === rib.sketchId
  );
  if (!skFeat) {
    throw new Error(`找不到加強肋參照的草圖 (${rib.sketchId})`);
  }

  const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
  if (!plane) {
    throw new Error(`加強肋草圖「${skFeat.name}」缺少空間基準面定義`);
  }

  const internalScope = new OCCTScope();
  try {
    const bbox = computeShapeBBox(oc, baseShape, internalScope);
    const bboxCenter2D = project3Dto2D(bbox.center, plane);
    const maxSpan = bbox.diag + 20;

    // 檢查草圖是否已為封閉輪廓
    const normalized = normalizeSketchEntities(skFeat.entities);
    const { closedLoops, segments } = buildEdgeSegmentsAndLoops(
      oc,
      normalized,
      plane,
      internalScope
    );

    const thicknessMode: RibThicknessMode = rib.thicknessMode ?? 'BOTH_SIDES';
    const extrudeMode = rib.extrudeMode ?? 'PARALLEL_TO_SKETCH';
    const { offsetStart, totalThickness } = computeThicknessSpan(rib.thickness, thicknessMode);
    const nVec = normalizeVec(plane.normal);

    // 情況 0：若使用者繪製的是封閉草圖輪廓，直接相容支援
    if (closedLoops.length > 0 && segments.length === 0) {
      const closedFaces = makeWireFaces(oc, skFeat.entities, plane, internalScope);
      if (closedFaces.length > 0) {
        const trsf = internalScope.track(new oc.gp_Trsf_1());
        const shiftVec = internalScope.track(
          new oc.gp_Vec_4(nVec.x * offsetStart, nVec.y * offsetStart, nVec.z * offsetStart)
        );
        trsf.SetTranslation_1(shiftVec);
        const movedFace = internalScope.track(
          new oc.BRepBuilderAPI_Transform_2(closedFaces[0], trsf, true)
        );
        const prism = makePrism(
          oc,
          {
            profileShape: internalScope.track(movedFace.Shape()),
            normal: nVec,
            depth: totalThickness,
            isSymmetric: false,
            isReversed: false,
            draftAngle: rib.draftAngle,
            planeOrigin: plane.origin,
          },
          internalScope
        );
        return prism;
      }
    }

    const chain = assembleOpenChain2D(segments, normalized.lines.length);

    if (extrudeMode === 'NORMAL_TO_SKETCH') {
      const ribbonFace = buildOffsetRibbonFace2D(
        oc,
        chain,
        plane,
        rib.thickness,
        thicknessMode,
        internalScope
      );

      // 判定沿 +normal 或 -normal 朝向實體
      const mid2D = chain.points2D[Math.floor(chain.points2D.length * 0.5)];
      const mid3D = project2Dto3D(mid2D, plane);
      let posHits = 0;
      let negHits = 0;
      for (const frac of [0.05, 0.15, 0.3, 0.5, 0.75]) {
        const d = maxSpan * frac;
        const pPos = { x: mid3D.x + nVec.x * d, y: mid3D.y + nVec.y * d, z: mid3D.z + nVec.z * d };
        const pNeg = { x: mid3D.x - nVec.x * d, y: mid3D.y - nVec.y * d, z: mid3D.z - nVec.z * d };
        if (classifyPointInShape(oc, baseShape, pPos, internalScope) !== 'OUT') posHits++;
        if (classifyPointInShape(oc, baseShape, pNeg, internalScope) !== 'OUT') negHits++;
      }

      let extrudeSign = posHits >= negHits ? 1 : -1;
      if (posHits === negHits) {
        const toCenter = {
          x: bbox.center.x - mid3D.x,
          y: bbox.center.y - mid3D.y,
          z: bbox.center.z - mid3D.z,
        };
        const dot = toCenter.x * nVec.x + toCenter.y * nVec.y + toCenter.z * nVec.z;
        extrudeSign = dot >= 0 ? 1 : -1;
      }
      if (rib.isReversed) {
        extrudeSign *= -1;
      }

      const extDir: Vector3D = {
        x: nVec.x * extrudeSign,
        y: nVec.y * extrudeSign,
        z: nVec.z * extrudeSign,
      };

      let solidExtForward = maxSpan;
      const midDotExt = mid3D.x * extDir.x + mid3D.y * extDir.y + mid3D.z * extDir.z;
      let maxCornerDot = -Infinity;
      for (const bx of [bbox.min.x, bbox.max.x]) {
        for (const by of [bbox.min.y, bbox.max.y]) {
          for (const bz of [bbox.min.z, bbox.max.z]) {
            const d = bx * extDir.x + by * extDir.y + bz * extDir.z;
            if (d > maxCornerDot) maxCornerDot = d;
          }
        }
      }
      if (Number.isFinite(maxCornerDot)) {
        solidExtForward = Math.max(2.0, Math.min(maxSpan, maxCornerDot - midDotExt + 1.0));
      }

      const rawPrism = internalScope.track(
        makePrism(
          oc,
          {
            profileShape: ribbonFace,
            normal: extDir,
            depth: solidExtForward,
            isSymmetric: false,
            isReversed: false,
            draftAngle: rib.draftAngle,
            planeOrigin: plane.origin,
          },
          internalScope
        )
      );

      const diffShape = internalScope.track(cutShapes(oc, rawPrism, baseShape, internalScope));
      const probePoints3D: Vector3D[] = [
        {
          x: mid3D.x + extDir.x * 0.2,
          y: mid3D.y + extDir.y * 0.2,
          z: mid3D.z + extDir.z * 0.2,
        },
        {
          x: mid3D.x + extDir.x * 1.0,
          y: mid3D.y + extDir.y * 1.0,
          z: mid3D.z + extDir.z * 1.0,
        },
      ];
      const farRejectPoints3D: Vector3D[] = [
        {
          x: mid3D.x + extDir.x * (solidExtForward - 0.5),
          y: mid3D.y + extDir.y * (solidExtForward - 0.5),
          z: mid3D.z + extDir.z * (solidExtForward - 0.5),
        },
      ];

      return selectConnectedRibSolids(
        oc,
        diffShape,
        probePoints3D,
        farRejectPoints3D,
        internalScope
      );
    }

    // PARALLEL_TO_SKETCH（經典 L 型角落支撐肋：於草圖平面內向實體延伸閉合成包絡面，法向擠出厚度，再以 cutShapes 修剪外壁凸出）
    const dFill2D = resolveInPlaneFillDirection2D(
      oc,
      chain,
      plane,
      baseShape,
      bboxCenter2D,
      maxSpan,
      Boolean(rib.isReversed),
      internalScope
    );

    const extStart2D = extendEndpointToSolidIfNeeded(
      oc,
      chain.start2D,
      { x: -chain.startTangent2D.x, y: -chain.startTangent2D.y },
      plane,
      baseShape,
      maxSpan,
      internalScope
    );
    const extEnd2D = extendEndpointToSolidIfNeeded(
      oc,
      chain.end2D,
      chain.endTangent2D,
      plane,
      baseShape,
      maxSpan,
      internalScope
    );

    let maxProj = -Infinity;
    for (const pt of [...chain.points2D, extStart2D, extEnd2D]) {
      const proj = pt.x * dFill2D.x + pt.y * dFill2D.y;
      if (proj > maxProj) maxProj = proj;
    }

    // 限制包絡延伸深度於基底實體包圍盒邊界 (+0.2 mm 裕度)，徹底消除過大平面原點座標外洩至 STEP
    let solidMaxProj = -Infinity;
    for (const bx of [bbox.min.x, bbox.max.x]) {
      for (const by of [bbox.min.y, bbox.max.y]) {
        for (const bz of [bbox.min.z, bbox.max.z]) {
          const c2 = project3Dto2D({ x: bx, y: by, z: bz }, plane);
          const p = c2.x * dFill2D.x + c2.y * dFill2D.y;
          if (p > solidMaxProj) solidMaxProj = p;
        }
      }
    }

    const targetProj = Number.isFinite(solidMaxProj)
      ? Math.max(maxProj + 0.2, Math.min(maxProj + maxSpan, solidMaxProj + 0.5))
      : maxProj + maxSpan;

    // 沿填充法向推進至超過 solidMaxProj (+0.5 mm)，再依 3D 包圍盒各軸向獨立夾限（±0.45 mm），
    // 兼顧 45° 斜向肋板不截切內角且匯出 STEP 座標跨距絕不超界。
    const clampEnvVertex2D = (pt2D: Point2D, projAlongFill: number): Point2D => {
      const rawDist = Math.max(1.5, targetProj - projAlongFill);
      const rawQ2D: Point2D = {
        x: pt2D.x + dFill2D.x * rawDist,
        y: pt2D.y + dFill2D.y * rawDist,
      };
      const q3 = project2Dto3D(rawQ2D, plane);
      const margin = 0.45;
      const clamped3: Vector3D = {
        x: Math.max(bbox.min.x - margin, Math.min(bbox.max.x + margin, q3.x)),
        y: Math.max(bbox.min.y - margin, Math.min(bbox.max.y + margin, q3.y)),
        z: Math.max(bbox.min.z - margin, Math.min(bbox.max.z + margin, q3.z)),
      };
      const clamped2D = project3Dto2D(clamped3, plane);
      const clampedProj = clamped2D.x * dFill2D.x + clamped2D.y * dFill2D.y;
      return clampedProj > projAlongFill + 0.5 ? clamped2D : rawQ2D;
    };

    const endProj = extEnd2D.x * dFill2D.x + extEnd2D.y * dFill2D.y;
    const startProj = extStart2D.x * dFill2D.x + extStart2D.y * dFill2D.y;
    const qEnd2D: Point2D = clampEnvVertex2D(extEnd2D, endProj);
    const qStart2D: Point2D = clampEnvVertex2D(extStart2D, startProj);

    const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());

    // 若起點曾向外延伸，加入延伸段 extStart2D -> chain.start2D
    if (Math.hypot(extStart2D.x - chain.start2D.x, extStart2D.y - chain.start2D.y) > 1e-4) {
      const a3 = project2Dto3D(extStart2D, plane);
      const b3 = project2Dto3D(chain.start2D, plane);
      const mkE = internalScope.track(
        new oc.BRepBuilderAPI_MakeEdge_3(
          internalScope.track(new oc.gp_Pnt_3(a3.x, a3.y, a3.z)),
          internalScope.track(new oc.gp_Pnt_3(b3.x, b3.y, b3.z))
        )
      );
      if (mkE.IsDone()) mkWire.Add_1(internalScope.track(mkE.Edge()));
    }

    for (const edge of chain.edges) {
      mkWire.Add_1(edge);
    }

    // 若終點曾向外延伸，加入延伸段 chain.end2D -> extEnd2D
    if (Math.hypot(extEnd2D.x - chain.end2D.x, extEnd2D.y - chain.end2D.y) > 1e-4) {
      const a3 = project2Dto3D(chain.end2D, plane);
      const b3 = project2Dto3D(extEnd2D, plane);
      const mkE = internalScope.track(
        new oc.BRepBuilderAPI_MakeEdge_3(
          internalScope.track(new oc.gp_Pnt_3(a3.x, a3.y, a3.z)),
          internalScope.track(new oc.gp_Pnt_3(b3.x, b3.y, b3.z))
        )
      );
      if (mkE.IsDone()) mkWire.Add_1(internalScope.track(mkE.Edge()));
    }

    // 封閉包絡線三邊：extEnd2D -> qEnd2D -> qStart2D -> extStart2D
    const closingPairs: Array<[Point2D, Point2D]> = [
      [extEnd2D, qEnd2D],
      [qEnd2D, qStart2D],
      [qStart2D, extStart2D],
    ];
    for (const [a2, b2] of closingPairs) {
      if (Math.hypot(b2.x - a2.x, b2.y - a2.y) <= 1e-4) continue;
      const a3 = project2Dto3D(a2, plane);
      const b3 = project2Dto3D(b2, plane);
      const mkE = internalScope.track(
        new oc.BRepBuilderAPI_MakeEdge_3(
          internalScope.track(new oc.gp_Pnt_3(a3.x, a3.y, a3.z)),
          internalScope.track(new oc.gp_Pnt_3(b3.x, b3.y, b3.z))
        )
      );
      if (mkE.IsDone()) {
        mkWire.Add_1(internalScope.track(mkE.Edge()));
      }
    }

    if (!mkWire.IsDone()) {
      throw new Error('加強肋 (PARALLEL_TO_SKETCH) 包絡線框組裝失敗');
    }

    const envWire = internalScope.track(mkWire.Wire());
    const envPoly2D: Point2D[] = [
      extStart2D,
      ...chain.points2D,
      extEnd2D,
      qEnd2D,
      qStart2D,
    ];
    if (computePolygonSignedArea(envPoly2D) < 0) {
      (envWire as TopoDS_Shape).Reverse?.();
    }
    const mkFace = internalScope.track(new oc.BRepBuilderAPI_MakeFace_15(envWire, true));
    if (!mkFace.IsDone()) {
      throw new Error('加強肋 (PARALLEL_TO_SKETCH) 包絡平面建構失敗');
    }
    let envFace: TopoDS_Shape = internalScope.track(mkFace.Face());

    if (Math.abs(offsetStart) > 1e-7) {
      const trsf = internalScope.track(new oc.gp_Trsf_1());
      const shiftVec = internalScope.track(
        new oc.gp_Vec_4(nVec.x * offsetStart, nVec.y * offsetStart, nVec.z * offsetStart)
      );
      trsf.SetTranslation_1(shiftVec);
      const xform = internalScope.track(new oc.BRepBuilderAPI_Transform_2(envFace, trsf, true));
      envFace = internalScope.track(xform.Shape());
    }

    const extVec = internalScope.track(
      new oc.gp_Vec_4(
        nVec.x * totalThickness,
        nVec.y * totalThickness,
        nVec.z * totalThickness
      )
    );
    const mkPrism = internalScope.track(
      new oc.BRepPrimAPI_MakePrism_1(envFace, extVec, false, true)
    );
    mkPrism.Build();
    if (!mkPrism.IsDone()) {
      throw new Error('加強肋 (PARALLEL_TO_SKETCH) 厚度擠出失敗');
    }
    const rawEnvelope = internalScope.track(mkPrism.Shape());
    if (oc.BRepGProp && typeof oc.BRepGProp.VolumeProperties_1 === 'function') {
      const vProps = internalScope.track(new oc.GProp_GProps_1());
      try {
        oc.BRepGProp.VolumeProperties_1(rawEnvelope, vProps, false, false, false);
      } catch {
        oc.BRepGProp.VolumeProperties_1(rawEnvelope, vProps, false, false);
      }
      if (vProps.Mass() < 0) {
        rawEnvelope.Reverse?.();
      }
    }

    const diffShape = internalScope.track(cutShapes(oc, rawEnvelope, baseShape, internalScope));

    const zMidOffset = offsetStart + totalThickness * 0.5;
    const midShift: Vector3D = {
      x: nVec.x * zMidOffset,
      y: nVec.y * zMidOffset,
      z: nVec.z * zMidOffset,
    };

    const probePoints3D: Vector3D[] = [];
    const sampleFracs = [0.25, 0.5, 0.75];
    const depthSteps = [0.1, 0.5, 1.5, 3.0];
    for (const frac of sampleFracs) {
      const idx = Math.max(
        0,
        Math.min(chain.points2D.length - 1, Math.floor(chain.points2D.length * frac))
      );
      const pt2 = chain.points2D[idx];
      for (const dStep of depthSteps) {
        const p2: Point2D = {
          x: pt2.x + dFill2D.x * dStep,
          y: pt2.y + dFill2D.y * dStep,
        };
        const p3 = project2Dto3D(p2, plane);
        probePoints3D.push({
          x: p3.x + midShift.x,
          y: p3.y + midShift.y,
          z: p3.z + midShift.z,
        });
      }
    }

    const qMid2D: Point2D = {
      x: (qStart2D.x + qEnd2D.x) * 0.5 - dFill2D.x * 0.25,
      y: (qStart2D.y + qEnd2D.y) * 0.5 - dFill2D.y * 0.25,
    };
    const qStartIn2D: Point2D = {
      x: qStart2D.x - dFill2D.x * 0.25,
      y: qStart2D.y - dFill2D.y * 0.25,
    };
    const qEndIn2D: Point2D = {
      x: qEnd2D.x - dFill2D.x * 0.25,
      y: qEnd2D.y - dFill2D.y * 0.25,
    };
    const farRejectPoints3D: Vector3D[] = [qMid2D, qStartIn2D, qEndIn2D].map((p2) => {
      const p3 = project2Dto3D(p2, plane);
      return {
        x: p3.x + midShift.x,
        y: p3.y + midShift.y,
        z: p3.z + midShift.z,
      };
    });

    let ribToolSolid = selectConnectedRibSolids(
      oc,
      diffShape,
      probePoints3D,
      farRejectPoints3D,
      internalScope
    );

    // 可選肋板側面拔模斜度
    if (rib.draftAngle && Math.abs(rib.draftAngle) > 1e-4) {
      const draftTracked = internalScope.track(ribToolSolid);
      const angleRad = (rib.draftAngle * Math.PI) / 180;
      const pull3D = normalizeVec({
        x: -(plane.xDir.x * dFill2D.x + plane.yDir.x * dFill2D.y),
        y: -(plane.xDir.y * dFill2D.x + plane.yDir.y * dFill2D.y),
        z: -(plane.xDir.z * dFill2D.x + plane.yDir.z * dFill2D.y),
      });
      const midCurve2D = chain.points2D[Math.floor(chain.points2D.length * 0.5)];
      const midCurve3D = project2Dto3D(midCurve2D, plane);
      const pNeut = internalScope.track(
        new oc.gp_Pnt_3(midCurve3D.x, midCurve3D.y, midCurve3D.z)
      );
      const pullDir = internalScope.track(new oc.gp_Dir_4(pull3D.x, pull3D.y, pull3D.z));
      const neutralPln = internalScope.track(new oc.gp_Pln_3(pNeut, pullDir));
      const mkDraft = internalScope.track(new oc.BRepOffsetAPI_DraftAngle_2(draftTracked));

      const faceExp = internalScope.track(
        new oc.TopExp_Explorer_2(
          draftTracked,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      let addedCount = 0;
      while (faceExp.More()) {
        const cur = internalScope.track(faceExp.Current());
        const face = internalScope.track(oc.TopoDS.Face_1(cur));
        const surf = internalScope.track(new oc.BRepAdaptor_Surface_2(face, true));
        const sType = getOcctEnumToken(surf.GetType());
        if (
          oc.GeomAbs_SurfaceType?.GeomAbs_Plane &&
          sType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)
        ) {
          const pln = internalScope.track(surf.Plane());
          const pos = internalScope.track(pln.Position());
          const fDir = internalScope.track(pos.Direction());
          const dotN = Math.abs(fDir.X() * nVec.x + fDir.Y() * nVec.y + fDir.Z() * nVec.z);
          if (dotN > 0.99) {
            try {
              mkDraft.Add(face, pullDir, angleRad, neutralPln, true);
              addedCount++;
            } catch {
              // ignore non-draftable side
            }
          }
        }
        faceExp.Next();
      }
      if (addedCount > 0) {
        try {
          mkDraft.Build();
          if (mkDraft.IsDone()) {
            const drafted = mkDraft.Shape();
            if (drafted && !drafted.IsNull()) {
              return drafted;
            }
          }
        } catch {
          // fallback to non-drafted rib if draft self-intersects
        }
      }
      return cloneShape(oc, draftTracked, internalScope);
    }

    return ribToolSolid;
  } finally {
    internalScope.dispose();
  }
}

/**
 * 執行完整加強肋 (Rib) 建模並與基底實體聯集統一
 * @returns toolShape (tracked in caller `scope`) 與 resultSolid (untracked，由呼叫者或 ShapeRegistry 納管)
 */
export function makeRib(
  oc: OpenCascadeInstance,
  params: MakeRibParams,
  scope: OCCTScope
): MakeRibResult {
  const { baseShape } = params;
  const toolRaw = makeRibToolShape(oc, params, scope);
  const toolShape = scope.track(toolRaw);

  const resultSolid = fuseShapes(oc, baseShape, toolShape, scope);
  if (!resultSolid || resultSolid.IsNull()) {
    throw new Error('加強肋與基底實體布林聯集失敗');
  }

  return {
    toolShape,
    resultSolid,
  };
}
