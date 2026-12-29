/**
 * Task 3.33 深化驗收測試：3D 薄殼、旋轉跨軸/圓弧軸、超大貫穿、非對稱倒角參照面與圓角面邊界環/相切傳播
 * File: FreeWebCad/src/workers/__tests__/shellRevolvePrismDeepening.occt.test.ts
 *
 * 涵蓋修復項目：
 * - P0-05：無開口面 (`openingFaces: []`) 封閉中空薄殼掏空 (Offset + Cut)
 * - P2-10：多 Solid 複合體 (`TopoDS_Compound`) 薄殼拆解與重組
 * - P0-09 / N-05：旋轉特徵曲線弧肚跨軸與整圓跨軸自相交攔截
 * - N-04 / P2-11 / P1-13 / P3-05：圓弧/圓邊圓心軸萃取、非線/非圓弧邊防偽拒絕與首特徵跨草圖參照
 * - P1-09：`Pocket` `Through All` 超大尺寸 (`> 1500 mm`) 動態包圍盒跨距計算
 * - P1-06 & P3-04：非對稱倒角 `refFaceSubShapeRef`、圓角整面選邊與相切連續傳播
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { makeRevol, resolveRevolutionAxis } from '../cad/operations/makeRevol';
import { makePrism } from '../cad/operations/makePrism';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { cutShapes } from '../cad/operations/booleanOps';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { DAGEngine, extractEdgeAxisFromSolid } from '../cad/DAGEngine';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { OCCTScope, Deletable } from '../cad/OCCTScope';
import { SKETCH_PLANE_FRONT, createSketchPlane } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import { ChamferFeature, RevolveFeature, SketchFeature } from '../../types/features';
import { OpenCascadeInstance, TopoDS_Edge, TopoDS_Shape } from '../../types/occ';
import { TopoSubShapeRef } from '../../types/tnp';
import { getOcctEnumToken } from '../cad/occtCompat';

function computeSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function countUniqueSubShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeEnum: number,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, shapeEnum, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((u) => (u.IsSame ? u.IsSame(cur) : u === cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

function findEdgeIndicesByLength(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetLength: number,
  scope: OCCTScope
): number[] {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  const matches: number[] = [];
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const topoEdge = scope.track(oc.TopoDS.Edge_1(subIndex.edges[i]));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(topoEdge, props, false, false);
    if (Math.abs(props.Mass() - targetLength) < 1e-2) {
      matches.push(i);
    }
  }
  return matches;
}

function findFaceIndexByAreaAndNormalZ(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetArea: number,
  expectedCentroidZ: number,
  scope: OCCTScope
): number {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.faceCount; i++) {
    const topoFace = scope.track(oc.TopoDS.Face_1(subIndex.faces[i]));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(topoFace, props, false, false);
    const area = props.Mass();
    const com = scope.track(props.CentreOfMass());
    if (Math.abs(area - targetArea) < 1e-1 && Math.abs(com.Z() - expectedCentroidZ) < 1e-2) {
      return i;
    }
  }
  throw new Error(`Face with area ${targetArea} and z=${expectedCentroidZ} not found`);
}

function findAdjacentFaceIndicesForEdge(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  edgeIndex: number,
  scope: OCCTScope
): number[] {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  const targetEdge = subIndex.edges[edgeIndex];
  const adjFaces: number[] = [];
  for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
    const faceShape = subIndex.faces[fIdx];
    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        faceShape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      const curEdge = scope.track(edgeExp.Current());
      if (curEdge.IsSame && curEdge.IsSame(targetEdge)) {
        adjFaces.push(fIdx);
        break;
      }
      edgeExp.Next();
    }
  }
  return adjFaces;
}

describe('Task 3.33: 3D 實體建模深化 OCCT WASM 驗收測試', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  });

  it('1. [P0-05] 無開口面 (openingFaces: []) 封閉中空薄殼：20x20x10 mm 方塊 t=1 mm 體積精確為 1408 mm³ 且共 12 面', () => {
    const scope = new OCCTScope();
    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 10));
      const box = scope.track(mkBox.Shape());

      const closedShell = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: box,
            thickness: 1.0,
            openingFaces: [],
          },
          scope
        )
      );

      expect(closedShell.IsNull()).toBe(false);
      // 4000 - (18 * 18 * 8) = 4000 - 2592 = 1408 mm³
      const vol = computeSolidVolume(oc, closedShell, scope);
      expect(Math.abs(vol - 1408)).toBeLessThan(0.5);

      const faceCount = countUniqueSubShapes(
        oc,
        closedShell,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        scope
      );
      expect(faceCount).toBe(12);

      // 壁厚超過實體最小寬度一半 (6 mm >= 5 mm) 應安全拋錯
      expect(() => {
        makeThickSolid(
          oc,
          {
            baseShape: box,
            thickness: 6.0,
            openingFaces: [],
          },
          scope
        );
      }).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('2. [P2-10] 多 Solid 複合體 (TopoDS_Compound) 支援開口薄殼與無開口封閉中空掏空', () => {
    const scope = new OCCTScope();
    try {
      // 將 50x20x10 方塊從中間切斷，形成 2 個獨立 20x20x10 Solid 組成的 TopoDS_Compound
      const p1 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(p1, 50, 20, 10));
      const baseBox = scope.track(mkBox.Shape());

      const pCut = scope.track(new oc.gp_Pnt_3(20, -5, -5));
      const mkCutBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(pCut, 10, 30, 20));
      const cutBox = scope.track(mkCutBox.Shape());

      const splitCompound = scope.track(cutShapes(oc, baseBox, cutBox, scope));
      const solidCount = countUniqueSubShapes(
        oc,
        splitCompound,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        scope
      );
      expect(solidCount).toBe(2);

      // (a) 僅選取第一個 Solid 的頂面 (面積 400, Z=10) 作為開口面
      const subIndex = buildSubShapeIndex(oc, splitCompound, scope);
      let firstTopFaceIdx = -1;
      for (let i = 0; i < subIndex.faceCount; i++) {
        const tf = scope.track(oc.TopoDS.Face_1(subIndex.faces[i]));
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(tf, props, false, false);
        const com = scope.track(props.CentreOfMass());
        if (Math.abs(props.Mass() - 400) < 0.5 && Math.abs(com.Z() - 10) < 0.1) {
          firstTopFaceIdx = i;
          break;
        }
      }
      expect(firstTopFaceIdx).toBeGreaterThanOrEqual(0);

      const openRef: TopoSubShapeRef = {
        persistentId: `split:Face:${firstTopFaceIdx}`,
        sourceFeatureId: 'split',
        subType: 'FACE',
        localIndex: firstTopFaceIdx,
        fingerprint: {
          areaOrLength: 400,
          centroid: { x: 10, y: 10, z: 10 },
          adjacentSubShapeHashes: [],
        },
      };

      const openCompoundShell = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: splitCompound,
            thickness: 1.0,
            openingFaces: [openRef],
          },
          scope
        )
      );
      expect(openCompoundShell.IsNull()).toBe(false);
      // 一個 Solid 掏空為 1084 mm³ + 另一個 Solid 維持 4000 mm³ = 5084 mm³
      expect(Math.abs(computeSolidVolume(oc, openCompoundShell, scope) - 5084)).toBeLessThan(1.0);

      // (b) 無開口模式對多 Solid 複合體全部封閉掏空：1408 + 1408 = 2816 mm³
      const closedCompoundShell = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: splitCompound,
            thickness: 1.0,
            openingFaces: [],
          },
          scope
        )
      );
      expect(closedCompoundShell.IsNull()).toBe(false);
      expect(Math.abs(computeSolidVolume(oc, closedCompoundShell, scope) - 2816)).toBeLessThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  it('3. [P0-09 / N-05] 旋轉輪廓端點在軸同側但弧肚跨軸、以及整圓跨軸皆必須明確攔截', () => {
    const scope = new OCCTScope();
    try {
      // (a) 端點皆在 +X (5, 2) 與 (5, 12)，但圓弧往左側 (-X) 凸出跨過 Y 軸 (X=0)
      const cx = 2;
      const cy = 7;
      const radius = Math.hypot(5 - cx, 12 - cy);
      const startAngle = Math.atan2(12 - cy, 5 - cx);
      const endAngle = Math.atan2(2 - cy, 5 - cx) + Math.PI * 2;
      const bowingArcEntities: SketchEntity[] = [
        {
          id: 'arc-bow',
          type: 'ARC',
          center: { x: cx, y: cy },
          radius,
          startAngle,
          endAngle,
          isConstruction: false,
        },
        {
          id: 'line-close',
          type: 'LINE',
          start: { x: 5, y: 2 },
          end: { x: 5, y: 12 },
          isConstruction: false,
        },
      ];
      const arcFaces = makeWireFaces(oc, bowingArcEntities, SKETCH_PLANE_FRONT, scope);
      expect(arcFaces.length).toBe(1);

      expect(() => {
        makeRevol(
          oc,
          {
            profileShape: arcFaces[0],
            axisRef: 'axis-y',
            angle: 360,
            sketchPlane: SKETCH_PLANE_FRONT,
          },
          scope
        );
      }).toThrow(/crosses the axis of revolution/i);

      // (b) 完整圓形跨軸 (圓心 X=2, R=10 -> 單一接縫頂點在 X=+12，但圓弧跨過 X=0)
      const crossingCircle: SketchEntity[] = [
        {
          id: 'circle-cross',
          type: 'CIRCLE',
          center: { x: 2, y: 0 },
          radius: 10,
          isConstruction: false,
        },
      ];
      const circleFaces = makeWireFaces(oc, crossingCircle, SKETCH_PLANE_FRONT, scope);
      expect(circleFaces.length).toBe(1);

      expect(() => {
        makeRevol(
          oc,
          {
            profileShape: circleFaces[0],
            axisRef: 'axis-y',
            angle: 360,
            sketchPlane: SKETCH_PLANE_FRONT,
          },
          scope
        );
      }).toThrow(/crosses the axis of revolution/i);
    } finally {
      scope.dispose();
    }
  });

  it('4. [N-04 / P2-11 / P1-13] 圓弧邊圓心法向軸萃取、非直線/非圓弧邊拒絕與首特徵跨草圖軸解析', () => {
    const scope = new OCCTScope();
    try {
      // (a) 從圓柱體圓弧邊萃取圓心軸 (GeomAbs_Circle -> Circle().Axis())
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(15, 30));
      const cyl = scope.track(mkCyl.Shape());
      const subIdx = buildSubShapeIndex(oc, cyl, scope);

      let circleEdgeIdx = -1;
      const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown>;
      const circleVal = getOcctEnumToken(curveEnum.GeomAbs_Circle);
      for (let i = 0; i < subIdx.edgeCount; i++) {
        const te = scope.track(oc.TopoDS.Edge_1(subIdx.edges[i]));
        const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(te));
        if (getOcctEnumToken(adaptor.GetType()) === circleVal) {
          circleEdgeIdx = i;
          break;
        }
      }
      expect(circleEdgeIdx).toBeGreaterThanOrEqual(0);

      const resolvedAxis = resolveRevolutionAxis(
        oc,
        `cyl:Edge:${circleEdgeIdx}`,
        undefined,
        undefined,
        cyl,
        scope
      );
      expect(Math.hypot(resolvedAxis.direction.x, resolvedAxis.direction.y, resolvedAxis.direction.z)).toBeCloseTo(1, 5);
      expect(Math.abs(resolvedAxis.direction.z)).toBeCloseTo(1, 5);
      expect(resolvedAxis.origin.x).toBeCloseTo(0, 5);
      expect(resolvedAxis.origin.y).toBeCloseTo(0, 5);

      const edgeAxisRef: TopoSubShapeRef = {
        persistentId: `cyl:Edge:${circleEdgeIdx}`,
        sourceFeatureId: 'cyl',
        subType: 'EDGE',
        localIndex: circleEdgeIdx,
        fingerprint: {
          areaOrLength: 2 * Math.PI * 15,
          centroid: { x: 0, y: 0, z: 30 },
          adjacentSubShapeHashes: [],
        },
      };
      const extracted = extractEdgeAxisFromSolid(oc, cyl, edgeAxisRef, scope);
      expect(extracted).not.toBeNull();
      expect(Math.abs(extracted!.direction.z)).toBeCloseTo(1, 5);

      // (b) 非直線且非圓弧曲線邊 (GeomAbs_Ellipse) 必須拒絕以弦向量冒充旋轉軸 (N-04)
      const ocExtra = oc as unknown as {
        gp_Elips_2: new (ax2: unknown, majorR: number, minorR: number) => Deletable;
        BRepBuilderAPI_MakeEdge_12: new (elips: Deletable) => {
          Edge(): TopoDS_Edge;
          delete(): void;
        };
      };
      const elipOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const elipDir = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const elipAx2 = scope.track(new oc.gp_Ax2_3(elipOrigin, elipDir));
      const elips = scope.track(new ocExtra.gp_Elips_2(elipAx2, 10, 5));
      const mkElipEdge = scope.track(new ocExtra.BRepBuilderAPI_MakeEdge_12(elips));
      const elipEdge = scope.track(mkElipEdge.Edge());

      expect(() => {
        resolveRevolutionAxis(oc, 'elip:Edge:0', undefined, undefined, elipEdge, scope);
      }).toThrow(/straight line or circular arc/i);

      const elipRef: TopoSubShapeRef = {
        persistentId: 'elip:Edge:0',
        sourceFeatureId: 'elip',
        subType: 'EDGE',
        localIndex: 0,
        fingerprint: {
          areaOrLength: 0,
          centroid: { x: 0, y: 0, z: 0 },
          adjacentSubShapeHashes: [],
        },
      };
      expect(extractEdgeAxisFromSolid(oc, elipEdge, elipRef, scope)).toBeNull();

      // (c) 首個旋轉特徵無上游基礎實體 (baseShape 為空)，跨草圖引用另張草圖線段作為旋轉軸 (P1-13)
      const skAxis: SketchFeature = {
        id: 'sk-axis',
        name: '旋轉軸草圖',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          'axis-line-1': {
            id: 'axis-line-1',
            type: 'LINE',
            start: { x: 0, y: 0 },
            end: { x: 0, y: 20 },
            isConstruction: true,
          },
        },
        constraints: {},
      };
      const skProfile: SketchFeature = {
        id: 'sk-prof',
        name: '旋轉輪廓草圖',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 15 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 15 }, end: { x: 10, y: 15 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: 10, y: 15 }, end: { x: 10, y: 0 }, isConstruction: false },
        },
        constraints: {},
      };
      const firstRevolve: RevolveFeature = {
        id: 'rev-first',
        name: '首旋轉特徵',
        type: 'REVOLVE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-prof',
        axisRef: 'sk-axis:axis-line-1',
        angle: 360,
        isReversed: false,
      };
      const doc: DocumentTree = {
        id: 'doc-cross-sketch-revol',
        name: 'CrossSketchRevol',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [skAxis, skProfile, firstRevolve],
          },
        ],
      };

      const reg = new ShapeRegistry();
      const dag = new DAGEngine(reg);
      const payloads = dag.recomputeDocument(doc, oc);
      const revShape = reg.get('rev-first');
      expect(revShape).toBeDefined();
      expect(revShape!.IsNull()).toBe(false);
      expect(payloads.some((p) => p.featureId === 'rev-first')).toBe(true);

      const revVol = computeSolidVolume(oc, revShape!, scope);
      expect(Math.abs(revVol - 4500 * Math.PI)).toBeLessThan(1.0);
      reg.clear();

      // (d) [P3-05] 未指定軸與無建構線時，預設 fallback 統一為草圖局部 v-axis (plane.yDir)
      const defaultAxisFront = resolveRevolutionAxis(oc, '', SKETCH_PLANE_FRONT, {}, undefined, scope);
      const explicitVAxisFront = resolveRevolutionAxis(oc, 'v-axis', SKETCH_PLANE_FRONT, {}, undefined, scope);
      expect(defaultAxisFront.direction).toEqual(explicitVAxisFront.direction);
      const customRotatedPlane = createSketchPlane({ x: 5, y: 10, z: 0 }, { x: 0, y: 1, z: 0 });
      const defaultAxisCustom = resolveRevolutionAxis(oc, '', customRotatedPlane, {}, undefined, scope);
      const explicitVAxisCustom = resolveRevolutionAxis(oc, 'v-axis', customRotatedPlane, {}, undefined, scope);
      expect(defaultAxisCustom.direction).toEqual(explicitVAxisCustom.direction);
    } finally {
      scope.dispose();
    }
  });

  it('5. [P1-09] Pocket Through All 動態包圍盒跨距：1600 mm 長方體 (>1500 mm) 完全貫穿除料', () => {
    const scope = new OCCTScope();
    try {
      const p0 = scope.track(new oc.gp_Pnt_3(-50, -50, 0));
      const mkBigBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(p0, 100, 100, 1600));
      const bigBox = scope.track(mkBigBox.Shape());
      const initialVolume = computeSolidVolume(oc, bigBox, scope);
      expect(Math.abs(initialVolume - 100 * 100 * 1600)).toBeLessThan(1e-2);

      // 於 Z=1600 頂面建立 R=10 圓形草圖，刻意傳入極小預設 depth=10，測試 isThroughAll 動態計算
      const topPlane = createSketchPlane({ x: 0, y: 0, z: 1600 }, { x: 0, y: 0, z: 1 });
      const holeEntities: SketchEntity[] = [
        {
          id: 'big-hole',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 10,
          isConstruction: false,
        },
      ];
      const holeFaces = makeWireFaces(oc, holeEntities, topPlane, scope);
      expect(holeFaces.length).toBe(1);

      const toolSolid = scope.track(
        makePrism(
          oc,
          {
            profileShape: holeFaces[0],
            normal: topPlane.normal,
            depth: 10,
            isThroughAll: true,
            isReversed: true,
            baseShapeForThroughAll: bigBox,
          },
          scope
        )
      );

      const cutSolid = scope.track(cutShapes(oc, bigBox, toolSolid, scope));
      const finalVolume = computeSolidVolume(oc, cutSolid, scope);
      const expectedHoleVol = Math.PI * 10 * 10 * 1600;
      const actualHoleVol = initialVolume - finalVolume;
      expect(Math.abs(actualHoleVol - expectedHoleVol)).toBeLessThan(5.0);
    } finally {
      scope.dispose();
    }
  });

  it('6. [P1-06 & P3-04] 非對稱倒角參照面切換、3D 圓角整面選邊與相切連續傳播', () => {
    const scope = new OCCTScope();
    try {
      // (a) P1-06: 20x20x10 方塊對同一條 20 mm 邊執行 d1=1.0, d2=3.0 非對稱倒角，分別指定兩個相鄰面
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 10));
      const box = scope.track(mkBox.Shape());
      const edges20 = findEdgeIndicesByLength(oc, box, 20, scope);
      expect(edges20.length).toBeGreaterThan(0);
      const targetEdgeIdx = edges20[0];
      const adjFaces = findAdjacentFaceIndicesForEdge(oc, box, targetEdgeIdx, scope);
      expect(adjFaces.length).toBe(2);

      const makeEdgeRefForShape = (targetShape: TopoDS_Shape, idx: number, featId = 'box'): TopoSubShapeRef => {
        const sub = buildSubShapeIndex(oc, targetShape, scope);
        const fp = computeSubShapeFingerprint(oc, sub.edges[idx], 'EDGE', scope);
        return {
          persistentId: `${featId}:Edge:${idx}`,
          sourceFeatureId: featId,
          subType: 'EDGE',
          localIndex: idx,
          fingerprint: fp,
        };
      };

      const makeFaceRefForShape = (targetShape: TopoDS_Shape, idx: number, featId = 'box'): TopoSubShapeRef => {
        const sub = buildSubShapeIndex(oc, targetShape, scope);
        const fp = computeSubShapeFingerprint(oc, sub.faces[idx], 'FACE', scope);
        return {
          persistentId: `${featId}:Face:${idx}`,
          sourceFeatureId: featId,
          subType: 'FACE',
          localIndex: idx,
          fingerprint: fp,
        };
      };

      const chamA = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: box,
            distance: 1.0,
            distance2: 3.0,
            targetEdges: [makeEdgeRefForShape(box, targetEdgeIdx)],
            refFaceSubShapeRef: makeFaceRefForShape(box, adjFaces[0]),
          },
          scope
        )
      );
      const chamB = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: box,
            distance: 1.0,
            distance2: 3.0,
            targetEdges: [makeEdgeRefForShape(box, targetEdgeIdx)],
            refFaceSubShapeRef: makeFaceRefForShape(box, adjFaces[1]),
          },
          scope
        )
      );

      // 兩者體積減少量皆為 0.5 * 1 * 3 * 20 = 30 mm³ -> 剩餘 3970 mm³
      expect(Math.abs(computeSolidVolume(oc, chamA, scope) - 3970)).toBeLessThan(1e-2);
      expect(Math.abs(computeSolidVolume(oc, chamB, scope) - 3970)).toBeLessThan(1e-2);

      // 確認兩者產生的倒角斜面重心不同 (D1/D2 朝向隨參照面切換)
      const getLargestNewPlaneCentroid = (s: TopoDS_Shape) => {
        const sub = buildSubShapeIndex(oc, s, scope);
        let best = { x: 0, y: 0, z: 0 };
        const expectedArea = Math.hypot(1, 3) * 20;
        for (let i = 0; i < sub.faceCount; i++) {
          const tf = scope.track(oc.TopoDS.Face_1(sub.faces[i]));
          const props = scope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.SurfaceProperties_1(tf, props, false, false);
          if (Math.abs(props.Mass() - expectedArea) < 0.2) {
            const c = scope.track(props.CentreOfMass());
            best = { x: c.X(), y: c.Y(), z: c.Z() };
            break;
          }
        }
        return best;
      };
      const centA = getLargestNewPlaneCentroid(chamA);
      const centB = getLargestNewPlaneCentroid(chamB);
      expect(
        Math.hypot(centA.x - centB.x, centA.y - centB.y, centA.z - centB.z)
      ).toBeGreaterThan(0.5);

      // 驗證 DAGEngine 完整傳遞 ChamferFeature.refFaceSubShapeRef
      const reg = new ShapeRegistry();
      const dag = new DAGEngine(reg);
      const skRect: SketchFeature = {
        id: 'sk-cham',
        name: '底面草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
        },
        constraints: {},
      };
      const padId = 'pad-cham';
      const padFeat = {
        id: padId,
        name: 'Pad',
        type: 'PAD' as const,
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-cham',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };
      const dagDocBase: DocumentTree = {
        id: 'doc-cham',
        name: 'ChamferRefDoc',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [skRect, padFeat],
          },
        ],
      };
      dag.recomputeDocument(dagDocBase, oc);
      const padShape = reg.get(padId)!;
      const padEdges20 = findEdgeIndicesByLength(oc, padShape, 20, scope);
      const padAdjFaces = findAdjacentFaceIndicesForEdge(oc, padShape, padEdges20[0], scope);

      const chamFeat: ChamferFeature = {
        id: 'cham-dag',
        name: '非對稱倒角',
        type: 'CHAMFER',
        isVisible: true,
        isSuppressed: false,
        distance: 1.0,
        distance2: 3.0,
        targetEdges: [makeEdgeRefForShape(padShape, padEdges20[0], padId)],
        refFaceSubShapeRef: makeFaceRefForShape(padShape, padAdjFaces[0], padId),
      };
      const dagDoc: DocumentTree = {
        ...dagDocBase,
        bodies: [
          {
            ...dagDocBase.bodies[0],
            features: [skRect, padFeat, chamFeat],
          },
        ],
      };
      dag.recomputeDocument(dagDoc, oc);
      const chamRes = reg.get('cham-dag');
      expect(chamRes).toBeDefined();
      expect(Math.abs(computeSolidVolume(oc, chamRes!, scope) - 3970)).toBeLessThan(1e-2);
      reg.clear();

      // (b) P3-04 Face Edges: 傳入頂面 (FACE) 直接對其 4 條邊界環倒圓角
      const topFaceIdx = findFaceIndexByAreaAndNormalZ(oc, box, 400, 10, scope);
      const faceTargetList: TopoSubShapeRef[] = [makeFaceRefForShape(box, topFaceIdx)];
      const faceFilleted = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: box,
            radius: 1.5,
            targetEdges: faceTargetList,
          },
          scope
        )
      );
      expect(faceTargetList.length).toBe(4);
      expect(faceTargetList.every((e) => e.subType === 'EDGE')).toBe(true);
      expect(
        countUniqueSubShapes(oc, faceFilleted, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope)
      ).toBe(10); // 原 6 面 + 4 圓角邊面

      // (c) P3-04 Tangent Propagation: 對四角已倒 R=4 垂直圓角之 30x20x10 方塊，僅選取頂面 1 條直線邊並啟用相切傳播
      const mkBox30 = scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 20, 10));
      const box30 = scope.track(mkBox30.Shape());
      const vertEdges = findEdgeIndicesByLength(oc, box30, 10, scope);
      expect(vertEdges.length).toBe(4);

      const roundedBox = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: box30,
            radius: 4.0,
            targetEdges: vertEdges.map((idx) => makeEdgeRefForShape(box30, idx, 'box30')),
          },
          scope
        )
      );

      // 在 roundedBox 頂面 (Z=10) 找 1 條直線邊
      const roundedSub = buildSubShapeIndex(oc, roundedBox, scope);
      const lineEnumVal = getOcctEnumToken(oc.GeomAbs_CurveType?.GeomAbs_Line);
      let topStraightEdgeIdx = -1;
      for (let i = 0; i < roundedSub.edgeCount; i++) {
        const te = scope.track(oc.TopoDS.Edge_1(roundedSub.edges[i]));
        const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(te));
        if (getOcctEnumToken(adaptor.GetType()) === lineEnumVal) {
          const p1 = scope.track(adaptor.Value(adaptor.FirstParameter()));
          const p2 = scope.track(adaptor.Value(adaptor.LastParameter()));
          if (Math.abs(p1.Z() - 10) < 1e-3 && Math.abs(p2.Z() - 10) < 1e-3) {
            topStraightEdgeIdx = i;
            break;
          }
        }
      }
      expect(topStraightEdgeIdx).toBeGreaterThanOrEqual(0);

      const tangentTargets: TopoSubShapeRef[] = [
        makeEdgeRefForShape(roundedBox, topStraightEdgeIdx, 'rounded'),
      ];
      const tangentFilleted = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: roundedBox,
            radius: 1.0,
            targetEdges: tangentTargets,
            tangentPropagation: true,
          },
          scope
        )
      );
      expect(tangentFilleted.IsNull()).toBe(false);
      // 頂面環由 4 條直線 + 4 條相切圓弧組成，共傳播為 8 條邊
      expect(tangentTargets.length).toBe(8);
    } finally {
      scope.dispose();
    }
  });
});
