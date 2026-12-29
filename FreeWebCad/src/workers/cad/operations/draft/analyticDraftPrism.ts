import { getOcctEnumToken, isSameOcctEnum, OcctEnumToken } from '../../occtCompat';
/**
 * 解析幾何拔模柱體建構器 (Analytic Drafted Prism Builder)
 * File: FreeWebCad/src/workers/cad/operations/draft/analyticDraftPrism.ts
 *
 * 背景：
 * OCCT 7.6.2 的 BRepOffsetAPI_DraftAngle 在面對「相鄰非切線圓柱側面」（例如圓弧接圓弧的尖角柱體）時，
 * 於 Draft_Modification::Perform / Build 內部會進入無限迴圈掛死。
 * 本模組針對由平面與圓柱側面組成的伸長柱體，直接以精確解析幾何（傾斜平面 + 旋轉解析圓錐面）
 * 透過 BRepAlgoAPI_Splitter 分割定向包圍板塊，並於中性基準面進行三角化內點分類與布林合併，
 * 產出 100% 精確解析面（PLANE + CONICAL_SURFACE，零 B-Spline 近似）的水密實體。
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * - 所有暫存 OCCT C++ 實例皆納入內部 OCCTScope 自動逆序釋放。
 * - 嚴格模式，零 any。
 */

import { Vector3D } from '../../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import { getFaceTriangulation } from '../../occtCompat';
import { measureMaxVertexEdgeTolerance } from '../booleanOps/booleanToleranceAndCutHealing';
import { applyHistoryOption, cutShapes, fuseShapes, unifySameDomain } from '../booleanOps';
import {
  buildPlaneEnvelopeFace,
  collectFaces,
  collectSolids,
  computeSolidCentroid,
  getShapeBoundingBox,
  orientAllSolids,
} from '../makeSurfaceOps';

interface LateralFaceProbe {
  hasAdjacentCurved: boolean;
  allSupportedAnalytic: boolean;
}

function dot3(a: Vector3D, b: Vector3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sub3(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function add3(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale3(v: Vector3D, s: number): Vector3D {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function cross3(a: Vector3D, b: Vector3D): Vector3D {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize3(v: Vector3D): Vector3D {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= 1e-12) return { x: 0, y: 0, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function buildOrthonormalFrame(normal: Vector3D): { uAxis: Vector3D; vAxis: Vector3D } {
  const n = normalize3(normal);
  const ref: Vector3D = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const uAxis = normalize3(cross3(n, ref));
  const vAxis = normalize3(cross3(n, uAxis));
  return { uAxis, vAxis };
}

function getOrientationValue(shape: TopoDS_Shape): OcctEnumToken | undefined {
  if (typeof shape.Orientation_1 === 'function') {
    return getOcctEnumToken(shape.Orientation_1());
  }
  if (typeof shape.Orientation === 'function') {
    return getOcctEnumToken(shape.Orientation());
  }
  return undefined;
}

function quantizePointKey(p: Vector3D): string {
  return `${Math.round(p.x * 100)},${Math.round(p.y * 100)},${Math.round(p.z * 100)}`;
}

/**
 * 偵測柱體側面是否包含「共享垂直稜邊的相鄰圓柱面」（OCCT 7.6.2 DraftAngle 掛死觸發條件）
 */
export function probePrismLateralFacesForAnalyticDraft(
  oc: OpenCascadeInstance,
  prismSolid: TopoDS_Shape,
  pullDir: Vector3D,
  callerScope: OCCTScope
): LateralFaceProbe {
  const scope = new OCCTScope();
  try {
    void callerScope;
    const planeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
    const cylVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder);
    const faces = collectFaces(oc, prismSolid, scope);

    let allSupportedAnalytic = true;
    const cylEdgeOwners = new Map<string, Set<number>>();
    let cylIdx = 0;

    for (const face of faces) {
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const surfType = getOcctEnumToken(surf.GetType());

      if (planeVal !== undefined && surfType === planeVal) {
        continue;
      }

      if (cylVal !== undefined && surfType === cylVal && typeof surf.Cylinder === 'function') {
        const cyl = scope.track(surf.Cylinder());
        const ax = scope.track(cyl.Axis());
        const axDir = scope.track(ax.Direction());
        const align = Math.abs(axDir.X() * pullDir.x + axDir.Y() * pullDir.y + axDir.Z() * pullDir.z);
        if (align < 0.99) {
          allSupportedAnalytic = false;
          continue;
        }

        const myIdx = cylIdx++;
        const edgeExp = scope.track(
          new oc.TopExp_Explorer_2(
            face,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (edgeExp.More()) {
          const edgeShape = scope.track(edgeExp.Current());
          const vExp = scope.track(
            new oc.TopExp_Explorer_2(
              edgeShape,
              oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          const pts: Vector3D[] = [];
          while (vExp.More()) {
            const vShape = scope.track(vExp.Current());
            const vtx = scope.track(oc.TopoDS.Vertex_1(vShape));
            const p = scope.track(oc.BRep_Tool.Pnt(vtx));
            pts.push({ x: p.X(), y: p.Y(), z: p.Z() });
            vExp.Next();
          }
          if (pts.length >= 2) {
            const dv = sub3(pts[1], pts[0]);
            const len = Math.hypot(dv.x, dv.y, dv.z);
            if (len > 1e-4) {
              const par = Math.abs(dot3(dv, pullDir)) / len;
              if (par > 0.99) {
                const mid = scale3(add3(pts[0], pts[1]), 0.5);
                const key = quantizePointKey(mid);
                let owners = cylEdgeOwners.get(key);
                if (!owners) {
                  owners = new Set<number>();
                  cylEdgeOwners.set(key, owners);
                }
                owners.add(myIdx);
              }
            }
          }
          edgeExp.Next();
        }
        continue;
      }

      // 非平面亦非圓柱之自由曲面側面
      allSupportedAnalytic = false;
    }

    let hasAdjacentCurved = false;
    for (const owners of cylEdgeOwners.values()) {
      if (owners.size >= 2) {
        hasAdjacentCurved = true;
        break;
      }
    }

    return { hasAdjacentCurved, allSupportedAnalytic };
  } finally {
    scope.dispose();
  }
}

export interface AnalyticDraftPrismParams {
  undraftedPrism: TopoDS_Shape;
  pullDir: Vector3D;
  neutralOrigin: Vector3D;
  draftAngleDeg: number;
}

function projectOntoPull(p: Vector3D, origin: Vector3D, pullDir: Vector3D): number {
  return dot3(sub3(p, origin), pullDir);
}

function ccwDelta(fromRad: number, toRad: number): number {
  const twoPi = Math.PI * 2;
  let d = (toRad - fromRad) % twoPi;
  if (d < 0) d += twoPi;
  return d;
}

function collectSampleInteriorPointsOnFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): Vector3D[] {
  const mesh = scope.track(new oc.BRepMesh_IncrementalMesh_2(face, 0.4, false, 0.5, false));
  void mesh;
  const loc = scope.track(new oc.TopLoc_Location_1());
  const hTri = scope.track(getFaceTriangulation(oc, face, loc));
  if (!hTri || hTri.IsNull()) return [];

  const tri = hTri.get();
  const nbTris = tri.NbTriangles();
  const isIdentity = loc.IsIdentity();
  const trsf = isIdentity ? null : scope.track(loc.Transformation());

  const candidates: Array<{ area: number; center: Vector3D }> = [];
  for (let i = 1; i <= nbTris; i++) {
    const tObj = tri.Triangle(i);
    if (typeof (tObj as unknown as { delete?: () => void }).delete === 'function') {
      scope.track(tObj as unknown as { delete(): void });
    }
    const i1 = tObj.Value(1);
    const i2 = tObj.Value(2);
    const i3 = tObj.Value(3);
    const r1 = scope.track(tri.Node(i1));
    const r2 = scope.track(tri.Node(i2));
    const r3 = scope.track(tri.Node(i3));
    const p1 = trsf ? scope.track(r1.Transformed(trsf)) : r1;
    const p2 = trsf ? scope.track(r2.Transformed(trsf)) : r2;
    const p3 = trsf ? scope.track(r3.Transformed(trsf)) : r3;

    const v1: Vector3D = { x: p1.X(), y: p1.Y(), z: p1.Z() };
    const v2: Vector3D = { x: p2.X(), y: p2.Y(), z: p2.Z() };
    const v3: Vector3D = { x: p3.X(), y: p3.Y(), z: p3.Z() };
    const cr = cross3(sub3(v2, v1), sub3(v3, v1));
    const area = 0.5 * Math.hypot(cr.x, cr.y, cr.z);
    if (area > 1e-8) {
      candidates.push({
        area,
        center: {
          x: (v1.x + v2.x + v3.x) / 3,
          y: (v1.y + v2.y + v3.y) / 3,
          z: (v1.z + v2.z + v3.z) / 3,
        },
      });
    }
  }

  candidates.sort((a, b) => b.area - a.area);
  return candidates.slice(0, 8).map((c) => c.center);
}

/**
 * 以精確解析平面與圓錐面重構拔模伸長柱體
 */
export function buildAnalyticDraftedPrism(
  oc: OpenCascadeInstance,
  params: AnalyticDraftPrismParams,
  callerScope: OCCTScope
): TopoDS_Shape {
  const { undraftedPrism, neutralOrigin, draftAngleDeg } = params;
  const pullDir = normalize3(params.pullDir);
  const angleRad = (draftAngleDeg * Math.PI) / 180;
  const tanAngle = Math.tan(angleRad);
  const cosAngle = Math.cos(angleRad);
  const sinAngle = Math.sin(angleRad);

  if (
    typeof oc.BRepAlgoAPI_Splitter_1 !== 'function' ||
    typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' ||
    !oc.TopAbs_State
  ) {
    throw new Error('analyticDraftPrism: 當前 OCCT WASM 缺少 Splitter 或 SolidClassifier 綁定');
  }

  const scope = new OCCTScope();
  try {
    orientAllSolids(oc, undraftedPrism, scope);
    const bbox = getShapeBoundingBox(oc, undraftedPrism, scope);
    if (!bbox) {
      throw new Error('analyticDraftPrism: 無法計算柱體包圍盒');
    }

    const { uAxis, vAxis } = buildOrthonormalFrame(pullDir);
    const corners: Vector3D[] = [];
    for (const x of [bbox.min.x, bbox.max.x]) {
      for (const y of [bbox.min.y, bbox.max.y]) {
        for (const z of [bbox.min.z, bbox.max.z]) {
          corners.push({ x, y, z });
        }
      }
    }

    let tMin = Number.POSITIVE_INFINITY;
    let tMax = Number.NEGATIVE_INFINITY;
    let uMinB = Number.POSITIVE_INFINITY;
    let uMaxB = Number.NEGATIVE_INFINITY;
    let vMinB = Number.POSITIVE_INFINITY;
    let vMaxB = Number.NEGATIVE_INFINITY;
    for (const c of corners) {
      const rel = sub3(c, neutralOrigin);
      const t = dot3(rel, pullDir);
      const u = dot3(rel, uAxis);
      const v = dot3(rel, vAxis);
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
      if (u < uMinB) uMinB = u;
      if (u > uMaxB) uMaxB = u;
      if (v < vMinB) vMinB = v;
      if (v > vMaxB) vMaxB = v;
    }

    const totalHeight = tMax - tMin;
    if (totalHeight <= 1e-6) {
      throw new Error('analyticDraftPrism: 柱體沿拉伸方向高度無效');
    }

    const maxAbsT = Math.max(Math.abs(tMin), Math.abs(tMax));
    const maxShift = maxAbsT * Math.abs(tanAngle);
    const uCenter = 0.5 * (uMinB + uMaxB);
    const vCenter = 0.5 * (vMinB + vMaxB);

    // 若草圖含外輪廓與內孔等多重線框，將外輪廓與各內孔各自獨立解析拔模後執行布林差集，
    // 避免跨迴圈無限分割平面/延伸圓錐相互擦邊引發數值分裂退化。
    const origSolids = collectSolids(oc, undraftedPrism, scope);
    if (
      origSolids.length === 1 &&
      oc.BRepTools &&
      typeof oc.BRepTools.OuterWire === 'function' &&
      typeof oc.BRepBuilderAPI_MakeFace_15 === 'function' &&
      typeof oc.BRepPrimAPI_MakePrism_1 === 'function'
    ) {
      const planeTypeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
      const capFaces = collectFaces(oc, undraftedPrism, scope);
      let baseCapFace: TopoDS_Face | null = null;
      let bestCapDist = Number.POSITIVE_INFINITY;
      for (const cf of capFaces) {
        const ad = scope.track(new oc.BRepAdaptor_Surface_2(cf, true));
        if (planeTypeVal !== undefined && getOcctEnumToken(ad.GetType()) === planeTypeVal) {
          const pln = scope.track(ad.Plane());
          const ax = scope.track(pln.Axis());
          const dir = scope.track(ax.Direction());
          const align = Math.abs(dir.X() * pullDir.x + dir.Y() * pullDir.y + dir.Z() * pullDir.z);
          if (align > 0.99) {
            const locP = scope.track(pln.Location());
            const faceT = projectOntoPull(
              { x: locP.X(), y: locP.Y(), z: locP.Z() },
              neutralOrigin,
              pullDir
            );
            const dist = Math.abs(faceT - tMin);
            if (dist < 1e-2 && dist < bestCapDist) {
              bestCapDist = dist;
              baseCapFace = cf;
            }
          }
        }
      }

      if (baseCapFace) {
        const outerWire = scope.track(oc.BRepTools.OuterWire(baseCapFace));
        const holeWires: TopoDS_Wire[] = [];
        const wExp = scope.track(
          new oc.TopExp_Explorer_2(
            baseCapFace,
            oc.TopAbs_ShapeEnum.TopAbs_WIRE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (wExp.More()) {
          const w = scope.track(oc.TopoDS.Wire_1(scope.track(wExp.Current())));
          const isOuter = typeof w.IsSame === 'function' && w.IsSame(outerWire);
          const dupHole = holeWires.some((hw) => typeof w.IsSame === 'function' && w.IsSame(hw));
          if (!isOuter && !dupHole) {
            holeWires.push(w);
          }
          wExp.Next();
        }

        if (holeWires.length > 0) {
          const extrudeWireLoop = (
            wire: TopoDS_Wire,
            tStartShift: number,
            extLength: number
          ): TopoDS_Shape | null => {
            const mkLoopFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
            if (!mkLoopFace.IsDone()) return null;
            let loopFace: TopoDS_Shape = scope.track(mkLoopFace.Face());
            if (Math.abs(tStartShift) > 1e-7 && typeof oc.BRepBuilderAPI_Transform_2 === 'function') {
              const tr = scope.track(new oc.gp_Trsf_1());
              const sv = scope.track(
                new oc.gp_Vec_4(
                  pullDir.x * tStartShift,
                  pullDir.y * tStartShift,
                  pullDir.z * tStartShift
                )
              );
              tr.SetTranslation_1(sv);
              const mkT = scope.track(new oc.BRepBuilderAPI_Transform_2(loopFace, tr, true));
              const shifted = scope.track(mkT.Shape());
              if (!shifted || shifted.IsNull()) return null;
              loopFace = shifted;
            }
            const vec = scope.track(
              new oc.gp_Vec_4(pullDir.x * extLength, pullDir.y * extLength, pullDir.z * extLength)
            );
            const mkP = scope.track(new oc.BRepPrimAPI_MakePrism_1(loopFace, vec, false, true));
            mkP.Build();
            if (!mkP.IsDone()) return null;
            const prism = scope.track(mkP.Shape());
            orientAllSolids(oc, prism, scope);
            return prism;
          };

          const outerPrism = extrudeWireLoop(outerWire, 0, totalHeight);
          const holePad = Math.min(0.05, totalHeight * 0.05);
          const holePrisms: TopoDS_Shape[] = [];
          if (outerPrism) {
            for (const hw of holeWires) {
              const hp = extrudeWireLoop(hw, -holePad, totalHeight + 2 * holePad);
              if (!hp) {
                holePrisms.length = 0;
                break;
              }
              holePrisms.push(hp);
            }
          }

          if (outerPrism && holePrisms.length === holeWires.length) {
            let accOuter = scope.track(
              buildAnalyticDraftedPrism(
                oc,
                {
                  undraftedPrism: outerPrism,
                  pullDir,
                  neutralOrigin,
                  draftAngleDeg,
                },
                scope
              )
            );
            for (const hp of holePrisms) {
              const draftedHole = scope.track(
                buildAnalyticDraftedPrism(
                  oc,
                  {
                    undraftedPrism: hp,
                    pullDir,
                    neutralOrigin,
                    draftAngleDeg: -draftAngleDeg,
                  },
                  scope
                )
              );
              accOuter = scope.track(cutShapes(oc, accOuter, draftedHole, scope));
            }
            const unified = scope.track(unifySameDomain(oc, accOuter, scope));
            orientAllSolids(oc, unified, scope);
            if (typeof oc.BRepCheck_Analyzer === 'function') {
              const analyzer = scope.track(new oc.BRepCheck_Analyzer(unified, true));
              if (!analyzer.IsValid_1(unified)) {
                throw new Error(
                  `makePrism: 拔模角 (${draftAngleDeg}°) 導致解析實體拓撲無效 (BRepCheck_Analyzer)`
                );
              }
            }
            const { mass: unifiedMass } = computeSolidCentroid(oc, unified, scope);
            if (!Number.isFinite(unifiedMass) || unifiedMass <= 1e-6) {
              throw new Error(
                `makePrism: 拔模角 (${draftAngleDeg}°) 產生無效體積 (${unifiedMass})`
              );
            }
            scope.untrack(unified);
            void callerScope;
            return unified;
          }
        }
      }
    }

    const slabHalfSpan =
      Math.max(0.5 * (uMaxB - uMinB), 0.5 * (vMaxB - vMinB)) + maxShift * 2 + 20;

    // 1. 建立與草圖法向嚴格對齊之定向包圍板塊 [tMin, tMax]
    const slabBaseOrigin = add3(
      add3(neutralOrigin, scale3(pullDir, tMin)),
      add3(scale3(uAxis, uCenter), scale3(vAxis, vCenter))
    );
    const slabBaseFace = buildPlaneEnvelopeFace(
      oc,
      {
        id: 'analytic-draft-slab-base',
        name: 'slab-base',
        origin: slabBaseOrigin,
        normal: pullDir,
        xDir: uAxis,
        yDir: vAxis,
      },
      slabHalfSpan,
      scope
    );
    const slabVec = scope.track(
      new oc.gp_Vec_4(pullDir.x * totalHeight, pullDir.y * totalHeight, pullDir.z * totalHeight)
    );
    const mkSlab = scope.track(new oc.BRepPrimAPI_MakePrism_1(slabBaseFace, slabVec, false, true));
    mkSlab.Build();
    if (!mkSlab.IsDone()) {
      throw new Error('analyticDraftPrism: 建立定向包圍板塊失敗');
    }
    const slabSolid = scope.track(mkSlab.Shape());

    // 2. 掃描原柱體所有側面並建構對應之解析拔模曲面（傾斜平面 / 解析圓錐面）
    const planeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
    const cylVal = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder);
    const origFaces = collectFaces(oc, undraftedPrism, scope);
    const toolFaces: TopoDS_Shape[] = [];
    const tMid = 0.5 * (tMin + tMax);
    const faceHalfSize = Math.max(slabHalfSpan * 1.6, totalHeight * 1.6 + 40);

    interface CylConeGroup {
      locNeutral: Vector3D;
      r: number;
      drDt: number;
      tLow: number;
      tHigh: number;
      isFullCircle: boolean;
      arcs: Array<{ start: number; sweep: number }>;
    }
    const cylGroups: CylConeGroup[] = [];

    for (const face of origFaces) {
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const surfType = getOcctEnumToken(surf.GetType());
      const isReversed = isSameOcctEnum(getOrientationValue(face), oc.TopAbs_Orientation?.TopAbs_REVERSED);

      if (planeVal !== undefined && surfType === planeVal) {
        const pln = scope.track(surf.Plane());
        const ax = scope.track(pln.Axis());
        const dir = scope.track(ax.Direction());
        const rawN: Vector3D = { x: dir.X(), y: dir.Y(), z: dir.Z() };
        if (Math.abs(dot3(rawN, pullDir)) >= 0.1) {
          // 頂面或底面，略過
          continue;
        }
        const outNormal = normalize3(isReversed ? scale3(rawN, -1) : rawN);
        const locPnt = scope.track(pln.Location());
        const pOnPlane: Vector3D = { x: locPnt.X(), y: locPnt.Y(), z: locPnt.Z() };
        const pProj = projectOntoPull(pOnPlane, neutralOrigin, pullDir);
        const pNeutral = sub3(pOnPlane, scale3(pullDir, pProj));

        // 沿 pullDir 移動 +t 時，平面沿 -outNormal 內縮 t * tan(angleRad)
        const tiltedNormal = normalize3(
          add3(scale3(outNormal, cosAngle), scale3(pullDir, sinAngle))
        );
        const planeCenter = add3(
          add3(pNeutral, scale3(pullDir, tMid)),
          scale3(outNormal, -tMid * tanAngle)
        );
        const { uAxis: tX, vAxis: tY } = buildOrthonormalFrame(tiltedNormal);
        const tiltedFace = buildPlaneEnvelopeFace(
          oc,
          {
            id: 'analytic-draft-plane',
            name: 'draft-plane',
            origin: planeCenter,
            normal: tiltedNormal,
            xDir: tX,
            yDir: tY,
          },
          faceHalfSize,
          scope
        );
        toolFaces.push(tiltedFace);
        continue;
      }

      if (
        cylVal !== undefined &&
        surfType === cylVal &&
        typeof surf.Cylinder === 'function' &&
        typeof surf.FirstUParameter === 'function' &&
        typeof surf.LastUParameter === 'function' &&
        typeof surf.FirstVParameter === 'function' &&
        typeof surf.LastVParameter === 'function' &&
        typeof surf.D1 === 'function' &&
        typeof surf.Value === 'function'
      ) {
        const cyl = scope.track(surf.Cylinder());
        const locPnt = scope.track(cyl.Location());
        const r = cyl.Radius();
        const locVec: Vector3D = { x: locPnt.X(), y: locPnt.Y(), z: locPnt.Z() };
        const locT = projectOntoPull(locVec, neutralOrigin, pullDir);
        const locNeutral = sub3(locVec, scale3(pullDir, locT));

        const uFirst = surf.FirstUParameter();
        const uLast = surf.LastUParameter();
        const uMid = 0.5 * (uFirst + uLast);
        const vMid = 0.5 * (surf.FirstVParameter() + surf.LastVParameter());

        const pMidOcc = scope.track(new oc.gp_Pnt_1());
        const d1uOcc = scope.track(new oc.gp_Vec_1());
        const d1vOcc = scope.track(new oc.gp_Vec_1());
        surf.D1(uMid, vMid, pMidOcc, d1uOcc, d1vOcc);

        const d1u: Vector3D = { x: d1uOcc.X(), y: d1uOcc.Y(), z: d1uOcc.Z() };
        const d1v: Vector3D = { x: d1vOcc.X(), y: d1vOcc.Y(), z: d1vOcc.Z() };
        const rawNorm = normalize3(cross3(d1u, d1v));
        const outNormal = isReversed ? scale3(rawNorm, -1) : rawNorm;

        const pMid: Vector3D = { x: pMidOcc.X(), y: pMidOcc.Y(), z: pMidOcc.Z() };
        const relMid = sub3(pMid, locNeutral);
        const radMid = normalize3(sub3(relMid, scale3(pullDir, dot3(relMid, pullDir))));
        const isConvex = dot3(outNormal, radMid) > 0;

        // 凸面外法向朝軸外：沿 +pullDir 內縮 => 半徑減少 (-tanAngle)
        // 凹面或內孔法向朝軸心：沿 +pullDir 內縮 => 半徑增加 (+tanAngle)
        const drDt = (isConvex ? -1 : 1) * tanAngle;
        const rAtMin = r + tMin * drDt;
        const rAtMax = r + tMax * drDt;
        if (rAtMin <= 1e-4 || rAtMax <= 1e-4) {
          throw new Error(
            `makePrism: 拔模角 (${draftAngleDeg}°) 過大導致圓弧側面 (R=${r.toFixed(3)}) 自交塌陷`
          );
        }

        const extV = Math.max(4.0, totalHeight * 0.15);
        let tLow = tMin - extV;
        let tHigh = tMax + extV;
        if (r + tLow * drDt < 0.05) {
          tLow = (0.05 - r) / drDt;
        }
        if (r + tHigh * drDt < 0.05) {
          tHigh = (0.05 - r) / drDt;
        }

        const uSpanRaw = Math.abs(uLast - uFirst);
        const isFullCircle = uSpanRaw >= Math.PI * 2 - 1e-3;
        let startAng = 0;
        let sweepRad = Math.PI * 2;

        if (!isFullCircle) {
          const pStartOcc = scope.track(surf.Value(uFirst, vMid));
          const pEndOcc = scope.track(surf.Value(uLast, vMid));
          const pStart: Vector3D = { x: pStartOcc.X(), y: pStartOcc.Y(), z: pStartOcc.Z() };
          const pEnd: Vector3D = { x: pEndOcc.X(), y: pEndOcc.Y(), z: pEndOcc.Z() };

          const angleOf = (pt: Vector3D): number => {
            const d = sub3(pt, locNeutral);
            return Math.atan2(dot3(d, vAxis), dot3(d, uAxis));
          };
          const aStart = angleOf(pStart);
          const aMid = angleOf(pMid);
          const aEnd = angleOf(pEnd);

          const spanStartToEnd = ccwDelta(aStart, aEnd);
          const spanStartToMid = ccwDelta(aStart, aMid);
          if (spanStartToMid <= spanStartToEnd + 1e-6) {
            startAng = aStart;
            sweepRad = spanStartToEnd;
          } else {
            startAng = aEnd;
            sweepRad = ccwDelta(aEnd, aStart);
          }
        }

        // 合併共軸、同半徑、同斜率之圓錐群組，避免重複重疊圓錐互相切割出多餘接縫
        const existing = cylGroups.find(
          (g) =>
            Math.hypot(
              g.locNeutral.x - locNeutral.x,
              g.locNeutral.y - locNeutral.y,
              g.locNeutral.z - locNeutral.z
            ) < 1e-3 &&
            Math.abs(g.r - r) < 1e-3 &&
            Math.abs(g.drDt - drDt) < 1e-4
        );
        if (existing) {
          existing.tLow = Math.max(existing.tLow, tLow);
          existing.tHigh = Math.min(existing.tHigh, tHigh);
          if (isFullCircle) {
            existing.isFullCircle = true;
          } else {
            existing.arcs.push({ start: startAng, sweep: sweepRad });
          }
        } else {
          cylGroups.push({
            locNeutral,
            r,
            drDt,
            tLow,
            tHigh,
            isFullCircle,
            arcs: isFullCircle ? [] : [{ start: startAng, sweep: sweepRad }],
          });
        }
      }
    }

    const twoPi = Math.PI * 2;
    const baseToolFaces = [...toolFaces];
    const buildConeToolFaces = (forceFullCones: boolean): TopoDS_Shape[] => {
      const cones: TopoDS_Shape[] = [];
      for (const grp of cylGroups) {
        const { locNeutral, r, drDt, tLow, tHigh } = grp;
        const rLow = r + tLow * drDt;
        const rHigh = r + tHigh * drDt;
        let startAng = 0;
        let sweepRad = twoPi;

        if (forceFullCones && !grp.isFullCircle && grp.arcs.length === 1) {
          const arc = grp.arcs[0];
          startAng = (arc.start + arc.sweep * 0.5 + Math.PI) % twoPi;
          sweepRad = twoPi;
        } else if (!grp.isFullCircle && grp.arcs.length === 1) {
          const arc = grp.arcs[0];
          const padU = Math.min(
            Math.PI * 0.25,
            Math.max(0.12, (maxShift * 2.2 + 1.0) / Math.max(r, 0.5))
          );
          if (arc.sweep + 2 * padU >= twoPi - 1e-3) {
            startAng = arc.start + arc.sweep + 0.5 * (twoPi - arc.sweep);
            sweepRad = twoPi;
          } else {
            startAng = arc.start - padU;
            sweepRad = arc.sweep + 2 * padU;
          }
        } else if (!grp.isFullCircle && grp.arcs.length > 1) {
          // 多段同圓錐弧：找出最大空白角度區間，將單一完整圓錐的接縫放在空白區中央
          const intervals: Array<{ s: number; e: number }> = [];
          for (const a of grp.arcs) {
            let sv = a.start % twoPi;
            if (sv < 0) sv += twoPi;
            const ev = sv + a.sweep;
            if (ev <= twoPi) {
              intervals.push({ s: sv, e: ev });
            } else {
              intervals.push({ s: sv, e: twoPi });
              intervals.push({ s: 0, e: ev - twoPi });
            }
          }
          intervals.sort((a, b) => a.s - b.s);
          const merged: Array<{ s: number; e: number }> = [];
          for (const iv of intervals) {
            if (merged.length === 0 || iv.s > merged[merged.length - 1].e) {
              merged.push({ ...iv });
            } else {
              merged[merged.length - 1].e = Math.max(merged[merged.length - 1].e, iv.e);
            }
          }
          let bestGap = -1;
          let bestMid = 0;
          for (let i = 0; i < merged.length; i++) {
            const cur = merged[i];
            const next = merged[(i + 1) % merged.length];
            const gap = i + 1 < merged.length ? next.s - cur.e : twoPi - cur.e + next.s;
            if (gap > bestGap) {
              bestGap = gap;
              bestMid = (cur.e + gap * 0.5) % twoPi;
            }
          }
          startAng = bestMid;
          sweepRad = twoPi;
        }

        const startRadDir = add3(
          scale3(uAxis, Math.cos(startAng)),
          scale3(vAxis, Math.sin(startAng))
        );
        const pGen1 = add3(add3(locNeutral, scale3(pullDir, tLow)), scale3(startRadDir, rLow));
        const pGen2 = add3(add3(locNeutral, scale3(pullDir, tHigh)), scale3(startRadDir, rHigh));

        const gp1 = scope.track(new oc.gp_Pnt_3(pGen1.x, pGen1.y, pGen1.z));
        const gp2 = scope.track(new oc.gp_Pnt_3(pGen2.x, pGen2.y, pGen2.z));
        const mkGenEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(gp1, gp2));
        const genEdge = scope.track(mkGenEdge.Edge());

        const axPnt = scope.track(new oc.gp_Pnt_3(locNeutral.x, locNeutral.y, locNeutral.z));
        const axDir = scope.track(new oc.gp_Dir_4(pullDir.x, pullDir.y, pullDir.z));
        const ax1 = scope.track(new oc.gp_Ax1_2(axPnt, axDir));

        const mkRevol =
          sweepRad >= twoPi - 1e-4
            ? scope.track(new oc.BRepPrimAPI_MakeRevol_2(genEdge, ax1, false))
            : scope.track(new oc.BRepPrimAPI_MakeRevol_1(genEdge, ax1, sweepRad, false));
        mkRevol.Build();
        if (!mkRevol.IsDone()) {
          throw new Error('analyticDraftPrism: 建立解析拔模圓錐面失敗');
        }
        cones.push(scope.track(mkRevol.Shape()));
      }
      return cones;
    };

    const baseCones = buildConeToolFaces(false);
    if (baseToolFaces.length + baseCones.length === 0) {
      throw new Error(`makePrism: 找不到可套用拔模角 (${draftAngleDeg}°) 的有效側面`);
    }

    // 若板塊跨越中性平面 t=0（對稱、雙向或含 startClearance），加入 t=0 中性切面以保證精準內點分類
    const extraNeutralFaces: TopoDS_Shape[] = [];
    const splitsNeutral = tMin < -1e-4 && tMax > 1e-4;
    if (splitsNeutral) {
      const neutralCenter = add3(
        neutralOrigin,
        add3(scale3(uAxis, uCenter), scale3(vAxis, vCenter))
      );
      const neutralSplitFace = buildPlaneEnvelopeFace(
        oc,
        {
          id: 'analytic-draft-neutral',
          name: 'draft-neutral',
          origin: neutralCenter,
          normal: pullDir,
          xDir: uAxis,
          yDir: vAxis,
        },
        faceHalfSize,
        scope
      );
      extraNeutralFaces.push(neutralSplitFace);
    }

    const tRef = tMin <= 1e-4 && tMax >= -1e-4 ? 0 : tMin;
    const SplitterCtor = oc.BRepAlgoAPI_Splitter_1;
    const ClassifierCtor = oc.BRepClass3d_SolidClassifier_2;
    const topAbsIn = oc.TopAbs_State.TopAbs_IN;
    const origClassifier = scope.track(new ClassifierCtor(undraftedPrism));
    const epsProbe = Math.min(0.05, totalHeight * 0.02);

    const runSplitAndClassify = (
      toolFacesForRun: TopoDS_Shape[],
      fuzzyValue?: number
    ): { kept: Array<{ sol: TopoDS_Shape; mass: number }>; candidateCount: number } => {
      const splitter = scope.track(new SplitterCtor());
      const args = scope.track(new oc.TopTools_ListOfShape_1());
      args.Append_1(slabSolid);
      const tools = scope.track(new oc.TopTools_ListOfShape_1());
      for (const tf of toolFacesForRun) {
        tools.Append_1(tf);
      }
      splitter.SetArguments(args);
      splitter.SetTools(tools);
      if (fuzzyValue !== undefined) {
        (splitter as unknown as { SetFuzzyValue?: (v: number) => void }).SetFuzzyValue?.(
          fuzzyValue
        );
      }
      applyHistoryOption(splitter, undefined);
      splitter.Build();
      if (!splitter.IsDone()) {
        return { kept: [], candidateCount: 0 };
      }
      const splitCompound = scope.track(splitter.Shape());
      const candidateSolids = collectSolids(oc, splitCompound, scope);
      const kept: Array<{ sol: TopoDS_Shape; mass: number }> = [];

      for (const sol of candidateSolids) {
        orientAllSolids(oc, sol, scope);
        const { mass, centroid } = computeSolidCentroid(oc, sol, scope);
        if (!Number.isFinite(mass) || mass <= 1e-6) continue;
        const centroidT = projectOntoPull(centroid, neutralOrigin, pullDir);
        const dirSign = centroidT >= tRef ? 1 : -1;

        // 尋找位於 t = tRef 平面上的底/中性端面
        const solFaces = collectFaces(oc, sol, scope);
        let refFace: TopoDS_Face | null = null;
        for (const sf of solFaces) {
          const sAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(sf, true));
          if (planeVal !== undefined && getOcctEnumToken(sAdaptor.GetType()) === planeVal) {
            const pln = scope.track(sAdaptor.Plane());
            const ax = scope.track(pln.Axis());
            const dir = scope.track(ax.Direction());
            const align = Math.abs(dir.X() * pullDir.x + dir.Y() * pullDir.y + dir.Z() * pullDir.z);
            if (align > 0.99) {
              const locP = scope.track(pln.Location());
              const faceT = projectOntoPull(
                { x: locP.X(), y: locP.Y(), z: locP.Z() },
                neutralOrigin,
                pullDir
              );
              if (Math.abs(faceT - tRef) < 1e-2) {
                refFace = sf;
                break;
              }
            }
          }
        }
        if (!refFace) continue;

        const samplePts = collectSampleInteriorPointsOnFace(oc, refFace, scope);
        const solClassifier = scope.track(new ClassifierCtor(sol));
        let matched = false;

        for (const pt of samplePts) {
          const probePt = add3(pt, scale3(pullDir, dirSign * epsProbe));
          const gpProbe = scope.track(new oc.gp_Pnt_3(probePt.x, probePt.y, probePt.z));
          solClassifier.Perform(gpProbe, 1e-4);
          if (!isSameOcctEnum(solClassifier.State(), topAbsIn)) {
            continue;
          }
          origClassifier.Perform(gpProbe, 1e-4);
          if (isSameOcctEnum(origClassifier.State(), topAbsIn)) {
            matched = true;
          }
          break;
        }

        if (matched) {
          kept.push({ sol, mass });
        }
      }

      return { kept, candidateCount: candidateSolids.length };
    };

    const partialTools = [...baseToolFaces, ...baseCones, ...extraNeutralFaces];
    let fullTools: TopoDS_Shape[] | null = null;
    const attempts: Array<{ fullCones: boolean; fuzzy?: number }> = [
      { fullCones: false, fuzzy: undefined },
      { fullCones: false, fuzzy: 1e-3 },
      { fullCones: false, fuzzy: 1e-2 },
      { fullCones: true, fuzzy: 1e-3 },
      { fullCones: true, fuzzy: 1e-2 },
    ];

    let keptEntries: Array<{ sol: TopoDS_Shape; mass: number }> = [];
    let lastCandidateCount = 0;
    let lastToolCount = partialTools.length;

    for (const att of attempts) {
      if (att.fullCones && cylGroups.length === 0) continue;
      const toolsForRun = att.fullCones
        ? (fullTools ??= [...baseToolFaces, ...buildConeToolFaces(true), ...extraNeutralFaces])
        : partialTools;
      lastToolCount = toolsForRun.length;
      const res = runSplitAndClassify(toolsForRun, att.fuzzy);
      lastCandidateCount = res.candidateCount;
      if (res.kept.length > 0) {
        keptEntries = res.kept;
        break;
      }
    }

    if (keptEntries.length === 0) {
      // 退路：當 4+ 解析圓錐擦邊造成 BRepAlgoAPI_Splitter_1 無法切開板塊時，
      // 改用底面 2D 偏移 (BRepOffsetAPI_MakeOffset_2) + 直紋放樣 (BRepOffsetAPI_ThruSections)。
      if (
        typeof oc.BRepOffsetAPI_MakeOffset_2 === 'function' &&
        typeof oc.BRepOffsetAPI_ThruSections === 'function' &&
        typeof oc.BRepBuilderAPI_MakeFace_15 === 'function' &&
        oc.BRepTools &&
        typeof oc.BRepTools.OuterWire === 'function'
      ) {
        let baseCapFace: TopoDS_Face | null = null;
        let bestCapDist = Number.POSITIVE_INFINITY;
        for (const cf of origFaces) {
          const ad = scope.track(new oc.BRepAdaptor_Surface_2(cf, true));
          if (planeVal !== undefined && getOcctEnumToken(ad.GetType()) === planeVal) {
            const pln = scope.track(ad.Plane());
            const ax = scope.track(pln.Axis());
            const dir = scope.track(ax.Direction());
            const align = Math.abs(dir.X() * pullDir.x + dir.Y() * pullDir.y + dir.Z() * pullDir.z);
            if (align > 0.99) {
              const locP = scope.track(pln.Location());
              const faceT = projectOntoPull(
                { x: locP.X(), y: locP.Y(), z: locP.Z() },
                neutralOrigin,
                pullDir
              );
              const dist = Math.abs(faceT - tMin);
              if (dist < 1e-2 && dist < bestCapDist) {
                bestCapDist = dist;
                baseCapFace = cf;
              }
            }
          }
        }
        if (baseCapFace) {
          const outerWire = scope.track(oc.BRepTools.OuterWire(baseCapFace));
          const baseProps = scope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.SurfaceProperties_1(baseCapFace, baseProps, false, false);
          const baseArea = Math.abs(baseProps.Mass());
          const MakeOffset2 = oc.BRepOffsetAPI_MakeOffset_2;
          const MakeFace15 = oc.BRepBuilderAPI_MakeFace_15;
          const ThruSec = oc.BRepOffsetAPI_ThruSections;
          const normalizeWireWinding = (w: TopoDS_Wire): TopoDS_Wire => {
            try {
              const mkTestF = scope.track(new MakeFace15(w, true));
              if (mkTestF.IsDone()) {
                const testF = scope.track(mkTestF.Face());
                const adF = scope.track(new oc.BRepAdaptor_Surface_2(testF, true));
                if (planeVal !== undefined && getOcctEnumToken(adF.GetType()) === planeVal) {
                  const plnF = scope.track(adF.Plane());
                  const axF = scope.track(plnF.Axis());
                  const dirF = scope.track(axF.Direction());
                  const rev = isSameOcctEnum(getOrientationValue(testF), oc.TopAbs_Orientation?.TopAbs_REVERSED);
                  const sgn = rev ? -1 : 1;
                  const align = sgn * (dirF.X() * pullDir.x + dirF.Y() * pullDir.y + dirF.Z() * pullDir.z);
                  if (align < 0) {
                    w.Reverse?.();
                  }
                }
              }
            } catch {
              // ignore winding probe error
            }
            return w;
          };
          const buildOffsetWireAtT = (targetT: number): TopoDS_Wire | null => {
            const signedDelta = -targetT * tanAngle;
            let sectionWire: TopoDS_Wire | null = null;
            if (Math.abs(signedDelta) <= 1e-6) {
              sectionWire = outerWire;
            } else {
              const absDelta = Math.abs(signedDelta);
              let bestArea = -1;
              let bestWire: TopoDS_Wire | null = null;
              for (const sign of [-1, 1]) {
                try {
                  const mkOff = scope.track(
                    new MakeOffset2(baseCapFace!, oc.GeomAbs_JoinType.GeomAbs_Arc, false)
                  );
                  mkOff.Perform(sign * absDelta, 0.0);
                  if (!mkOff.IsDone()) continue;
                  const offShape = scope.track(mkOff.Shape());
                  const wExp = scope.track(
                    new oc.TopExp_Explorer_2(
                      offShape,
                      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
                      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
                    )
                  );
                  while (wExp.More()) {
                    const w = scope.track(oc.TopoDS.Wire_1(scope.track(wExp.Current())));
                    const mkF = scope.track(new MakeFace15(w, true));
                    if (mkF.IsDone()) {
                      const fOff = scope.track(mkF.Face());
                      const props = scope.track(new oc.GProp_GProps_1());
                      oc.BRepGProp.SurfaceProperties_1(fOff, props, false, false);
                      const area = Math.abs(props.Mass());
                      const ok =
                        signedDelta < 0
                          ? area > 1e-4 && area < baseArea - 1e-4
                          : area > baseArea + 1e-4;
                      if (ok && area > bestArea) {
                        bestArea = area;
                        const com = scope.track(props.CentreOfMass());
                        const curT = projectOntoPull(
                          { x: com.X(), y: com.Y(), z: com.Z() },
                          neutralOrigin,
                          pullDir
                        );
                        let candWire: TopoDS_Wire = w;
                        const fixShift = tMin - curT;
                        if (Math.abs(fixShift) > 1e-4 && typeof oc.BRepBuilderAPI_Transform_2 === 'function') {
                          const tr = scope.track(new oc.gp_Trsf_1());
                          const sv = scope.track(
                            new oc.gp_Vec_4(
                              pullDir.x * fixShift,
                              pullDir.y * fixShift,
                              pullDir.z * fixShift
                            )
                          );
                          tr.SetTranslation_1(sv);
                          const mkTr = scope.track(new oc.BRepBuilderAPI_Transform_2(candWire, tr, true));
                          const shifted = scope.track(mkTr.Shape());
                          if (shifted && !shifted.IsNull()) {
                            candWire = scope.track(oc.TopoDS.Wire_1(shifted));
                          }
                        }
                        bestWire = candWire;
                      }
                    }
                    wExp.Next();
                  }
                } catch {
                  // ignore failed offset direction
                }
              }
              sectionWire = bestWire;
            }
            if (!sectionWire) return null;
            const dz = targetT - tMin;
            if (Math.abs(dz) > 1e-6 && typeof oc.BRepBuilderAPI_Transform_2 === 'function') {
              const tr = scope.track(new oc.gp_Trsf_1());
              const sv = scope.track(
                new oc.gp_Vec_4(pullDir.x * dz, pullDir.y * dz, pullDir.z * dz)
              );
              tr.SetTranslation_1(sv);
              const mkTr = scope.track(new oc.BRepBuilderAPI_Transform_2(sectionWire, tr, true));
              const shifted = scope.track(mkTr.Shape());
              if (!shifted || shifted.IsNull()) return null;
              return normalizeWireWinding(scope.track(oc.TopoDS.Wire_1(shifted)));
            }
            return normalizeWireWinding(sectionWire);
          };
          const sectionTs = splitsNeutral ? [tMin, 0, tMax] : [tMin, tMax];
          const sectionWires: TopoDS_Wire[] = [];
          for (const st of sectionTs) {
            const sw = buildOffsetWireAtT(st);
            if (!sw) {
              sectionWires.length = 0;
              break;
            }
            sectionWires.push(sw);
          }
          if (sectionWires.length === sectionTs.length) {
            try {
              for (const checkCompat of [true, false]) {
                const loft = scope.track(new ThruSec(true, true, 1e-4));
                loft.CheckCompatibility(checkCompat);
                for (const sw of sectionWires) {
                  loft.AddWire(sw);
                }
                loft.Build();
                if (loft.IsDone()) {
                  const rawLoft = scope.track(loft.Shape());
                  if (rawLoft && !rawLoft.IsNull()) {
                    orientAllSolids(oc, rawLoft, scope);
                    const unified = scope.track(unifySameDomain(oc, rawLoft, scope));
                    orientAllSolids(oc, unified, scope);
                    const checkOk =
                      typeof oc.BRepCheck_Analyzer !== 'function' ||
                      scope.track(new oc.BRepCheck_Analyzer(unified, true)).IsValid_1(unified);
                    const loftMaxTol = measureMaxVertexEdgeTolerance(oc, unified);
                    const tolOk = Number.isFinite(loftMaxTol) && loftMaxTol <= 0.1;
                    const { mass: loftMass } = computeSolidCentroid(oc, unified, scope);
                    if (checkOk && tolOk && Number.isFinite(loftMass) && loftMass > 1e-6) {
                      scope.untrack(unified);
                      void callerScope;
                      return unified;
                    }
                  }
                }
              }
            } catch {
              // fall through to diagnostic throw
            }
          }
        }
      }
      throw new Error(
        `makePrism: 拔模角 (${draftAngleDeg}°) 解析重構未找到有效實體 (可能角度過大導致塌陷) [candidates=${lastCandidateCount}, cylGroups=${cylGroups.length}, tools=${lastToolCount}]`
      );
    }

    keptEntries.sort((a, b) => b.mass - a.mass);
    const totalKeptMass = keptEntries.reduce((accM, e) => accM + e.mass, 0);

    let finalShape: TopoDS_Shape;
    if (keptEntries.length === 1) {
      finalShape = scope.track(unifySameDomain(oc, keptEntries[0].sol, scope));
    } else {
      let acc = keptEntries[0].sol;
      for (let i = 1; i < keptEntries.length; i++) {
        const entry = keptEntries[i];
        const isMicroSliver = entry.mass < Math.min(0.02, totalKeptMass * 5e-4);
        if (isMicroSliver) {
          try {
            acc = scope.track(fuseShapes(oc, acc, entry.sol, scope));
          } catch {
            // 相切擦邊之極微小碎片若觸發 Fuse 塌陷，略過該雜訊碎片以維持主實體完整
          }
        } else {
          acc = scope.track(fuseShapes(oc, acc, entry.sol, scope));
        }
      }
      finalShape = scope.track(unifySameDomain(oc, acc, scope));
    }

    orientAllSolids(oc, finalShape, scope);

    if (typeof oc.BRepCheck_Analyzer === 'function') {
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(finalShape, true));
      if (!analyzer.IsValid_1(finalShape)) {
        throw new Error(
          `makePrism: 拔模角 (${draftAngleDeg}°) 導致解析實體拓撲無效 (BRepCheck_Analyzer)`
        );
      }
    }

    const { mass: finalMass } = computeSolidCentroid(oc, finalShape, scope);
    if (!Number.isFinite(finalMass) || finalMass <= 1e-6) {
      throw new Error(
        `makePrism: 拔模角 (${draftAngleDeg}°) 產生無效體積 (${finalMass})`
      );
    }

    scope.untrack(finalShape);
    void callerScope;
    return finalShape;
  } finally {
    scope.dispose();
  }
}
