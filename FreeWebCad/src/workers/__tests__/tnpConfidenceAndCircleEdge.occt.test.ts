/**
 * Task 3.30 真實 OpenCASCADE WASM 整合測試：
 * 1. 圓柱體圓弧邊指紋提取 (CurveType = 'CIRCLE', 封閉圓軸向 normalOrDirection)
 * 2. 視埠真實 Mesh 子圖元指紋 (computeMeshSubShapeFingerprint) 對接 TNPEngine 完成 3D 圓角 (Fillet) 與倒角 (Chamfer)
 * 3. 相容舊存檔簡化指紋 (areaOrLength <= 0)
 * 4. TNP 低信心門檻拒絕機制 (MAX_TNP_MATCH_SCORE = 1.25 -> 回傳 null 並標記 DANGLING，絕不靜默錯配)
 * File: FreeWebCad/src/workers/__tests__/tnpConfidenceAndCircleEdge.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { tesselateShape, buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import {
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
  resolveSubShapeRef,
  areCurveTypesCompatible,
  MAX_TNP_MATCH_SCORE,
} from '../cad/TNPEngine';
import { createModelMeshGroup, disposeModelGroup } from '../../viewport/RenderPipeline';
import { computeMeshSubShapeFingerprint } from '../../viewport/SelectionRaycaster';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { SketchEntity } from '../../types/sketch';
import type { TopoSubShapeRef } from '../../types/tnp';

function makeRectSketch(id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${id}-1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

function measureSolidVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return props.Mass();
}

describe('Task 3.30 Real OCCT WASM: Circle Edge Fillet/Chamfer & TNP Confidence Rejection', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('1. 圓柱體圓弧邊：OCCT 指紋與前端 Mesh 指紋皆正確識別 CIRCLE 與圓心軸向，並成功執行 3D 圓角與倒角', () => {
    const scope = new OCCTScope();
    try {
      const radius = 15;
      const height = 30;
      const circleFaces = makeWireFaces(
        oc,
        [{ id: 'cyl-c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius, isConstruction: false }],
        SKETCH_PLANE_FRONT,
        scope
      );
      expect(circleFaces.length).toBe(1);

      const cylinder = scope.track(
        makePrism(
          oc,
          {
            profileShape: circleFaces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: height,
          },
          scope
        )
      );

      const initialVol = measureSolidVolume(oc, cylinder, scope);
      expect(initialVol).toBeCloseTo(Math.PI * radius * radius * height, 0);

      // 驗證 OCCT 側面指紋為 CYLINDER，圓弧邊為 CIRCLE
      const subIdx = buildSubShapeIndex(oc, cylinder, scope);
      expect(subIdx.faceCount).toBe(3);

      let cylFaceCount = 0;
      for (let f = 0; f < subIdx.faceCount; f++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, subIdx, 'FACE', f), 'FACE', scope);
        if (fp.surfaceType === 'CYLINDER') cylFaceCount++;
      }
      expect(cylFaceCount).toBe(1);

      const expectedCircumference = 2 * Math.PI * radius;
      const circleEdgeIndices: number[] = [];
      for (let e = 0; e < subIdx.edgeCount; e++) {
        const eFp = computeSubShapeFingerprint(oc, getSubShape(oc, subIdx, 'EDGE', e), 'EDGE', scope);
        if (eFp.curveType === 'CIRCLE') {
          circleEdgeIndices.push(e);
          expect(eFp.areaOrLength).toBeCloseTo(expectedCircumference, 1);
          expect(eFp.normalOrDirection).toBeDefined();
          expect(Math.abs(eFp.normalOrDirection!.z)).toBeGreaterThan(0.99);
        }
      }
      expect(circleEdgeIndices.length).toBe(2);

      // 模擬視埠端：對 tesselateShape 產出之 Mesh 呼叫 computeMeshSubShapeFingerprint
      const payload = tesselateShape(oc, cylinder, 'pad-cyl');
      const group = createModelMeshGroup(payload);

      try {
        const topEdgeIdx =
          circleEdgeIndices.find((idx) => {
            const fp = computeMeshSubShapeFingerprint(group, 'EDGE', idx);
            return fp.centroid.z > 15;
          }) ?? circleEdgeIndices[0];
        const bottomEdgeIdx =
          circleEdgeIndices.find((idx) => idx !== topEdgeIdx) ?? circleEdgeIndices[1];

        const topMeshFp = computeMeshSubShapeFingerprint(group, 'EDGE', topEdgeIdx);
        expect(topMeshFp.curveType).toBe('CIRCLE');
        expect(topMeshFp.areaOrLength).toBeCloseTo(expectedCircumference, 0);
        expect(Math.abs(topMeshFp.normalOrDirection?.z ?? 0)).toBeGreaterThan(0.98);

        // 即使故意打亂 localIndex = 999，TNPEngine 仍須憑藉前端真實 Mesh 指紋 100% 尋回原圓弧邊！
        const scrambledMeshRef: TopoSubShapeRef = {
          persistentId: `pad-cyl:Edge:${topEdgeIdx}`,
          sourceFeatureId: 'pad-cyl',
          subType: 'EDGE',
          localIndex: 999,
          fingerprint: topMeshFp,
        };

        const resolved = resolveSubShapeRef(oc, cylinder, scrambledMeshRef, scope);
        expect(resolved).not.toBeNull();
        expect(resolved!.resolvedIndex).toBe(topEdgeIdx);
        expect(resolved!.matchScore).toBeLessThan(0.2);
        expect(resolved!.status).toBe('MATCHED');

        // 執行 3D 圓角 (R=2 mm)
        const filleted = scope.track(
          makeFilletChamfer(
            oc,
            {
              type: 'FILLET',
              baseShape: cylinder,
              radius: 2,
              targetEdges: [scrambledMeshRef],
            },
            scope
          )
        );
        expect(filleted.IsNull()).toBe(false);
        expect(measureSolidVolume(oc, filleted, scope)).toBeLessThan(initialVol);

        const filletedSubIdx = buildSubShapeIndex(oc, filleted, scope);
        expect(filletedSubIdx.faceCount).toBe(4); // 2 端面 + 1 圓柱面 + 1 圓環過渡面 (TORUS)
        let torusCount = 0;
        for (let f = 0; f < filletedSubIdx.faceCount; f++) {
          const fp = computeSubShapeFingerprint(
            oc,
            getSubShape(oc, filletedSubIdx, 'FACE', f),
            'FACE',
            scope
          );
          if (fp.surfaceType === 'TORUS') torusCount++;
        }
        expect(torusCount).toBe(1);

        // 執行 3D 倒角 (D=1.5 mm) 於另一條圓弧邊
        const bottomMeshFp = computeMeshSubShapeFingerprint(group, 'EDGE', bottomEdgeIdx);
        const chamferRef: TopoSubShapeRef = {
          persistentId: `pad-cyl:Edge:${bottomEdgeIdx}`,
          sourceFeatureId: 'pad-cyl',
          subType: 'EDGE',
          localIndex: 999,
          fingerprint: bottomMeshFp,
        };
        const chamfered = scope.track(
          makeFilletChamfer(
            oc,
            {
              type: 'CHAMFER',
              baseShape: cylinder,
              distance: 1.5,
              targetEdges: [chamferRef],
            },
            scope
          )
        );
        expect(chamfered.IsNull()).toBe(false);
        expect(measureSolidVolume(oc, chamfered, scope)).toBeLessThan(initialVol);
      } finally {
        disposeModelGroup(group);
      }
    } finally {
      scope.dispose();
    }
  });

  it('2. 相容舊存檔簡化指紋 (areaOrLength <= 0)：快速路徑正確回填並防止不當型別剔除', () => {
    const scope = new OCCTScope();
    try {
      const circleFaces = makeWireFaces(
        oc,
        [{ id: 'legacy-c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false }],
        SKETCH_PLANE_FRONT,
        scope
      );
      const cylinder = scope.track(
        makePrism(
          oc,
          { profileShape: circleFaces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 },
          scope
        )
      );

      const subIdx = buildSubShapeIndex(oc, cylinder, scope);
      let circEdgeIdx = -1;
      for (let e = 0; e < subIdx.edgeCount; e++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, subIdx, 'EDGE', e), 'EDGE', scope);
        if (fp.curveType === 'CIRCLE') {
          circEdgeIdx = e;
          break;
        }
      }
      expect(circEdgeIdx).toBeGreaterThanOrEqual(0);

      // A. 快速路徑：舊存檔曾錯誤將圓弧邊標記為 curveType: 'LINE' 且 areaOrLength: 0，但 localIndex 仍正確
      const legacyFastRef: TopoSubShapeRef = {
        persistentId: `legacy:Edge:${circEdgeIdx}`,
        sourceFeatureId: 'legacy',
        subType: 'EDGE',
        localIndex: circEdgeIdx,
        fingerprint: {
          curveType: 'LINE',
          areaOrLength: 0,
          centroid: { x: 10, y: 0, z: 0 },
          adjacentSubShapeHashes: [],
        },
      };

      const fastRes = resolveSubShapeRef(oc, cylinder, legacyFastRef, scope);
      expect(fastRes).not.toBeNull();
      expect(fastRes!.resolvedIndex).toBe(circEdgeIdx);
      expect(legacyFastRef.fingerprint.curveType).toBe('CIRCLE');
      expect(legacyFastRef.fingerprint.areaOrLength).toBeCloseTo(2 * Math.PI * 10, 1);

      // B. 完整搜尋：若 areaOrLength <= 0 且 localIndex 越界，不可被錯誤 curveType 全部踢除
      const legacyCentroid = { ...legacyFastRef.fingerprint.centroid };
      const legacyFullRef: TopoSubShapeRef = {
        persistentId: `legacy:Edge:${circEdgeIdx}`,
        sourceFeatureId: 'legacy',
        subType: 'EDGE',
        localIndex: 999,
        fingerprint: {
          curveType: 'LINE',
          areaOrLength: 0,
          centroid: legacyCentroid,
          adjacentSubShapeHashes: [],
        },
      };
      const fullRes = resolveSubShapeRef(oc, cylinder, legacyFullRef, scope);
      expect(fullRes).not.toBeNull();
      expect(fullRes!.resolvedIndex).toBe(circEdgeIdx);
    } finally {
      scope.dispose();
    }
  });

  it('3. TNP 信心門檻拒絕機制 (N-02)：當來源特徵已被刪除時，拒絕靜默錯配並回傳 null (DANGLING)', () => {
    const scope = new OCCTScope();
    try {
      expect(MAX_TNP_MATCH_SCORE).toBe(1.25);

      // 建立底座方塊 60x60x10 與上方獨立凸台 12x12x25
      const baseFace = makeWireFaces(oc, makeRectSketch('base', 0, 0, 60, 60), SKETCH_PLANE_FRONT, scope)[0];
      const basePlate = scope.track(
        makePrism(oc, { profileShape: baseFace, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope)
      );

      const bossPlane = { ...SKETCH_PLANE_FRONT, origin: { x: 0, y: 0, z: 10 } };
      const bossFace = makeWireFaces(oc, makeRectSketch('boss', 24, 24, 36, 36), bossPlane, scope)[0];
      const bossPad = scope.track(
        makePrism(oc, { profileShape: bossFace, normal: { x: 0, y: 0, z: 1 }, depth: 25 }, scope)
      );

      // 取得凸台頂部 (z=35, len=12) 邊線之指紋
      const bossSubIdx = buildSubShapeIndex(oc, bossPad, scope);
      let bossEdgeIdx = -1;
      for (let e = 0; e < bossSubIdx.edgeCount; e++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, bossSubIdx, 'EDGE', e), 'EDGE', scope);
        if (Math.abs(fp.centroid.z - 35) < 1e-2 && Math.abs(fp.areaOrLength - 12) < 1e-2) {
          bossEdgeIdx = e;
          break;
        }
      }
      expect(bossEdgeIdx).toBeGreaterThanOrEqual(0);

      const bossEdgeRef = createTopoSubShapeRef(
        oc,
        bossPad,
        'EDGE',
        bossEdgeIdx,
        'boss-pad',
        'boss-pad:Edge',
        scope
      );
      const originalIndex = bossEdgeRef.localIndex;
      const originalCentroid = { ...bossEdgeRef.fingerprint.centroid };

      // 模擬凸台特徵已被使用者刪除，目前實體僅剩 basePlate (60x60x10)
      const danglingEdgeRes = resolveSubShapeRef(oc, basePlate, bossEdgeRef, scope);
      expect(danglingEdgeRes).toBeNull();
      expect((bossEdgeRef as { status?: string }).status).toBe('DANGLING');
      // 嚴禁靜默覆寫為錯誤邊線索引或指紋
      expect(bossEdgeRef.localIndex).toBe(originalIndex);
      expect(bossEdgeRef.fingerprint.centroid).toEqual(originalCentroid);

      // 驗證凸台頂面 (z=35, area=144, normal=+Z) 在遠離且面積差異懸殊之無關位移實體上亦應拒絕錯配
      let bossTopFaceIdx = -1;
      for (let f = 0; f < bossSubIdx.faceCount; f++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, bossSubIdx, 'FACE', f), 'FACE', scope);
        if (Math.abs(fp.centroid.z - 35) < 1e-2 && (fp.normalOrDirection?.z ?? 0) > 0.99) {
          bossTopFaceIdx = f;
          break;
        }
      }
      expect(bossTopFaceIdx).toBeGreaterThanOrEqual(0);
      const bossFaceRef = createTopoSubShapeRef(
        oc,
        bossPad,
        'FACE',
        bossTopFaceIdx,
        'boss-pad',
        'boss-pad:Face',
        scope
      );
      // 針對遠離 40mm 之底座實體（z=10），高偏移小特徵面也必須拒絕轉接
      const danglingFaceRes = resolveSubShapeRef(oc, basePlate, bossFaceRef, scope);
      expect(danglingFaceRes).toBeNull();
      expect((bossFaceRef as { status?: string }).status).toBe('DANGLING');

      // 圓弧邊針對僅含直線邊之方塊實體：100% 拒絕錯配
      const cylFace = makeWireFaces(
        oc,
        [{ id: 'c-del', type: 'CIRCLE', center: { x: 30, y: 30 }, radius: 5, isConstruction: false }],
        SKETCH_PLANE_FRONT,
        scope
      )[0];
      const cylSolid = scope.track(
        makePrism(oc, { profileShape: cylFace, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope)
      );
      const cylIdx = buildSubShapeIndex(oc, cylSolid, scope);
      let cylCircleIdx = -1;
      for (let e = 0; e < cylIdx.edgeCount; e++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, cylIdx, 'EDGE', e), 'EDGE', scope);
        if (fp.curveType === 'CIRCLE') {
          cylCircleIdx = e;
          break;
        }
      }
      const circleRef = createTopoSubShapeRef(
        oc,
        cylSolid,
        'EDGE',
        cylCircleIdx,
        'cyl-deleted',
        'cyl-deleted:Edge',
        scope
      );
      const danglingCircleRes = resolveSubShapeRef(oc, basePlate, circleRef, scope);
      expect(danglingCircleRes).toBeNull();
      expect((circleRef as { status?: string }).status).toBe('DANGLING');
    } finally {
      scope.dispose();
    }
  });

  it('4. 曲線家族相容保護 (Task 3.68)：網格擬合 CIRCLE 指紋可精準對接 OCCT BSPLINE 圓弧邊而不誤選同心小圓，同時維持 CIRCLE/LINE 隔離', () => {
    expect(areCurveTypesCompatible('CIRCLE', 'BSPLINE')).toBe(true);
    expect(areCurveTypesCompatible('BSPLINE', 'CIRCLE')).toBe(true);
    expect(areCurveTypesCompatible('CIRCLE', 'ELLIPSE')).toBe(true);
    expect(areCurveTypesCompatible('ELLIPSE', 'CIRCLE')).toBe(true);
    expect(areCurveTypesCompatible('CIRCLE', 'LINE')).toBe(false);
    expect(areCurveTypesCompatible('ELLIPSE', 'LINE')).toBe(false);
    expect(areCurveTypesCompatible('LINE', 'BSPLINE')).toBe(false);

    const scope = new OCCTScope();
    try {
      // 以兩圓一橢圓建立平滑 Loft (isRuled=false)，產生 BSPLINE 圓弧邊 (R=36, 週長 ~226.19)
      const wOuterBot = makeWireFaces(
        oc,
        [{ id: 'b-out', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 36, isConstruction: false }],
        SKETCH_PLANE_FRONT,
        scope
      )[0];
      const wMidEllipse = makeWireFaces(
        oc,
        [{ id: 'm-ell', type: 'ELLIPSE', center: { x: 0, y: 0 }, majorRadius: 41, minorRadius: 36.5, rotation: 0, isConstruction: false }],
        { ...SKETCH_PLANE_FRONT, origin: { x: 0, y: 0, z: 15 } },
        scope
      )[0];
      const wOuterTop = makeWireFaces(
        oc,
        [{ id: 't-out', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 36, isConstruction: false }],
        { ...SKETCH_PLANE_FRONT, origin: { x: 0, y: 0, z: 30 } },
        scope
      )[0];
      expect(wOuterBot).toBeDefined();
      expect(wMidEllipse).toBeDefined();
      expect(wOuterTop).toBeDefined();

      const loftMaker = scope.track(new oc.BRepOffsetAPI_ThruSections(true, false, 1e-6));
      const wireExp1 = scope.track(new oc.TopExp_Explorer_2(wOuterBot, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      const wireExp2 = scope.track(new oc.TopExp_Explorer_2(wMidEllipse, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      const wireExp3 = scope.track(new oc.TopExp_Explorer_2(wOuterTop, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      loftMaker.AddWire(oc.TopoDS.Wire_1(wireExp1.Current()));
      loftMaker.AddWire(oc.TopoDS.Wire_1(wireExp2.Current()));
      loftMaker.AddWire(oc.TopoDS.Wire_1(wireExp3.Current()));
      loftMaker.Build();
      const loftSolid = scope.track(loftMaker.Shape());
      const subIdx = buildSubShapeIndex(oc, loftSolid, scope);

      let bsplineIdx = -1;
      for (let e = 0; e < subIdx.edgeCount; e++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, subIdx, 'EDGE', e), 'EDGE', scope);
        if (fp.curveType === 'BSPLINE' && fp.areaOrLength > 220 && Math.abs(fp.centroid.z) < 0.05) {
          bsplineIdx = e;
          break;
        }
      }
      expect(bsplineIdx).toBeGreaterThanOrEqual(0);

      // 同時於 z=0 同質心挖一個同心小圓柱孔 (產生同質心、同法向之較小 analytic CIRCLE)
      const holeFace = makeWireFaces(
        oc,
        [{ id: 'inner-c', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 15, isConstruction: false }],
        SKETCH_PLANE_FRONT,
        scope
      )[0];
      const holeTool = scope.track(
        makePrism(oc, { profileShape: holeFace, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope)
      );
      const cutApi = scope.track(new oc.BRepAlgoAPI_Cut_3(loftSolid, holeTool));
      const cutSolid = scope.track(cutApi.Shape());
      const cutIdx = buildSubShapeIndex(oc, cutSolid, scope);

      let cutOuterIdx = -1;
      for (let e = 0; e < cutIdx.edgeCount; e++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, cutIdx, 'EDGE', e), 'EDGE', scope);
        if (fp.curveType === 'BSPLINE' && fp.areaOrLength > 220 && Math.abs(fp.centroid.z) < 0.05) {
          cutOuterIdx = e;
          break;
        }
      }
      expect(cutOuterIdx).toBeGreaterThanOrEqual(0);

      const trueFp = computeSubShapeFingerprint(oc, getSubShape(oc, cutIdx, 'EDGE', cutOuterIdx), 'EDGE', scope);
      // 1) 快速路徑：模擬前端 Three.js 網格擬合回傳 CIRCLE + 0.15% 離散弦長誤差
      const uiMeshRefFast: TopoSubShapeRef = {
        persistentId: `loft-test:Edge:${cutOuterIdx}`,
        sourceFeatureId: 'loft-test',
        subType: 'EDGE',
        localIndex: cutOuterIdx,
        fingerprint: {
          ...trueFp,
          curveType: 'CIRCLE',
          areaOrLength: trueFp.areaOrLength * 0.9985,
          adjacentSubShapeHashes: [],
        },
      };
      const resolvedFast = resolveSubShapeRef(oc, cutSolid, uiMeshRefFast, scope);
      expect(resolvedFast).not.toBeNull();
      expect(resolvedFast!.resolvedIndex).toBe(cutOuterIdx);

      // 2) 重定址路徑 (索引偏移為 99)：仍需命中外緣 R=36 BSPLINE，絕不誤跳為同心 R=15 CIRCLE
      const uiMeshRefSearch: TopoSubShapeRef = {
        persistentId: `loft-test:Edge:${cutOuterIdx}`,
        sourceFeatureId: 'loft-test',
        subType: 'EDGE',
        localIndex: 99,
        fingerprint: {
          ...trueFp,
          curveType: 'CIRCLE',
          areaOrLength: trueFp.areaOrLength * 0.9985,
          adjacentSubShapeHashes: [],
        },
      };
      const resolvedSearch = resolveSubShapeRef(oc, cutSolid, uiMeshRefSearch, scope);
      expect(resolvedSearch).not.toBeNull();
      expect(resolvedSearch!.resolvedIndex).toBe(cutOuterIdx);
    } finally {
      scope.dispose();
    }
  });
});
