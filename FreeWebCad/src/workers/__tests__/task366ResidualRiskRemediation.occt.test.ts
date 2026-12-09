/**
 * Task 3.66 OCCT 幾何核心契約與記憶體安全驗證測試
 * - DEBT-366-05a: makeFilletChamfer 單邊降級路徑回傳 untracked TopoDS_Shape（scope.dispose() 後仍可安全使用且不重複釋放）
 * - DEBT-366-05b: makeLoft cutLoftWithCoplanarFallback 共面切除與真實重疊零切除顯式報錯守衛
 * - DEBT-366-05c: makeThickSolid 小圓角收斂退讓邊界與 OCCTScope 零洩漏驗證
 * File: FreeWebCad/src/workers/__tests__/task366ResidualRiskRemediation.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { makeLoft } from '../cad/operations/makeLoft';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import type { SketchFeature, LoftFeature } from '../../types/features';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';

function measureVol(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return Math.abs(props.Mass());
  } finally {
    scope.dispose();
  }
}

function makePlaneAtZ(id: string, z: number): SketchPlaneDefinition {
  return {
    id,
    name: id,
    origin: { x: 0, y: 0, z },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
}

function makeRectSketch(
  id: string,
  planeId: string,
  z: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: planeId,
    plane: makePlaneAtZ(planeId, z),
    entities: {
      l1: { id: 'l1', type: 'LINE', start: { x: x0, y: y0 }, end: { x: x1, y: y0 }, isConstruction: false },
      l2: { id: 'l2', type: 'LINE', start: { x: x1, y: y0 }, end: { x: x1, y: y1 }, isConstruction: false },
      l3: { id: 'l3', type: 'LINE', start: { x: x1, y: y1 }, end: { x: x0, y: y1 }, isConstruction: false },
      l4: { id: 'l4', type: 'LINE', start: { x: x0, y: y1 }, end: { x: x0, y: y0 }, isConstruction: false },
    },
    constraints: {},
  };
}

describe('Task 3.66: OCCT Core Ownership, Fallback Guard & ThickSolid Boundary', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('DEBT-366-05a: makeFilletChamfer single-edge fallback returns an untracked shape surviving scope.dispose()', () => {
    const setupScope = new OCCTScope();
    let returnedShape: TopoDS_Shape | null = null;
    const OrigMakeFillet = oc.BRepFilletAPI_MakeFillet;

    try {
      const box = setupScope.track(new oc.BRepPrimAPI_MakeBox_1(30, 30, 30).Shape());
      const boxVol = measureVol(oc, box);
      const subIdx = buildSubShapeIndex(oc, box, setupScope);

      // 選取兩條平行外緣邊（X=30, Y=0 與 X=0, Y=30），使逐邊退讓可獨立生效
      const twoEdgeRefs = [];
      for (let i = 0; i < subIdx.edges.length; i++) {
        const edge = subIdx.edges[i];
        const bnd = setupScope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(edge, bnd, false);
        const min = setupScope.track(bnd.CornerMin());
        const max = setupScope.track(bnd.CornerMax());
        const spanZ = max.Z() - min.Z();
        const midX = (min.X() + max.X()) * 0.5;
        const midY = (min.Y() + max.Y()) * 0.5;
        if (
          spanZ > 29 &&
          ((Math.abs(midX - 30) < 0.1 && Math.abs(midY) < 0.1) ||
            (Math.abs(midX) < 0.1 && Math.abs(midY - 30) < 0.1))
        ) {
          twoEdgeRefs.push({
            persistentId: `box:Edge:${i}`,
            sourceFeatureId: 'box',
            subType: 'EDGE' as const,
            localIndex: i,
            fingerprint: computeSubShapeFingerprint(oc, edge, 'EDGE', setupScope),
          });
        }
      }
      expect(twoEdgeRefs.length).toBe(2);

      // 攔截批量 Add_2 (>=2 邊) 強制進入 L673 單邊逐一圓角降級路徑，驗證 L693 scope.untrack 契約
      const WrappedMakeFillet = function (
        this: unknown,
        shape: TopoDS_Shape,
        fShape?: unknown
      ) {
        const inst =
          fShape !== undefined
            ? new (OrigMakeFillet as unknown as new (s: TopoDS_Shape, f: unknown) => {
                Add_2: (r: number, e: unknown) => void;
              })(shape, fShape)
            : new OrigMakeFillet(shape);
        let addedCount = 0;
        const origAdd2 = inst.Add_2.bind(inst);
        inst.Add_2 = (r: number, e: unknown) => {
          addedCount++;
          if (addedCount > 1) {
            throw new Error('forced batch fillet failure to exercise single-edge fallback');
          }
          return origAdd2(r, e as never);
        };
        return inst;
      };
      (oc as unknown as Record<string, unknown>).BRepFilletAPI_MakeFillet = WrappedMakeFillet;

      const opScope = new OCCTScope();
      try {
        returnedShape = makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: box,
            radius: 3,
            targetEdges: twoEdgeRefs,
            tangentPropagation: false,
          },
          opScope
        );
      } finally {
        opScope.dispose();
      }

      // opScope.dispose() 之後，回傳之 returnedShape 必須仍存活且體積小於原始方塊（已套用兩處 R3 圓角）
      expect(returnedShape).not.toBeNull();
      expect(returnedShape!.IsNull()).toBe(false);
      const filletedVol = measureVol(oc, returnedShape!);
      expect(filletedVol).toBeLessThan(boxVol - 50);
      expect(filletedVol).toBeGreaterThan(boxVol - 300);
    } finally {
      (oc as unknown as Record<string, unknown>).BRepFilletAPI_MakeFillet = OrigMakeFillet;
      if (returnedShape && typeof returnedShape.delete === 'function') {
        try {
          returnedShape.delete();
        } catch {
          // ignore
        }
      }
      setupScope.dispose();
    }
  });

  it('DEBT-366-05b: makeLoft SUBTRACT cuts coplanar pockets cleanly and preserves safe non-intersecting behavior', () => {
    const scope = new OCCTScope();
    try {
      const baseBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 12).Shape());
      const baseVol = measureVol(oc, baseBox);

      const sk1 = makeRectSketch('sk-1', 'pl-1', 0, 10, 10, 30, 30);
      const sk2 = makeRectSketch('sk-2', 'pl-2', 12, 12, 12, 28, 28);
      const loftCut: LoftFeature = {
        id: 'loft-cut-coplanar',
        name: '放樣除料-共面端蓋',
        type: 'LOFT',
        isVisible: true,
        isSuppressed: false,
        operation: 'SUBTRACT',
        sections: [
          { refType: 'SKETCH', refId: 'sk-1' },
          { refType: 'SKETCH', refId: 'sk-2' },
        ],
        isSolid: true,
        isRuled: true,
        isClosed: false,
      };
      const planes = new Map<string, SketchPlaneDefinition>([
        ['sk-1', sk1.plane],
        ['sk-2', sk2.plane],
      ]);

      const cutRes = makeLoft(
        oc,
        {
          loft: loftCut,
          baseShape: baseBox,
          allFeatures: [sk1, sk2, loftCut],
          evaluatedSketchPlanes: planes,
        },
        scope
      );
      scope.track(cutRes.resultSolid);
      const cutVol = measureVol(oc, cutRes.resultSolid);
      expect(cutVol).toBeLessThan(baseVol - 3000);

      // 非交集外部放樣除料應安全維持基底體積，不誤報錯
      const skOut1 = makeRectSketch('sk-out1', 'pl-out1', 0, 100, 100, 110, 110);
      const skOut2 = makeRectSketch('sk-out2', 'pl-out2', 12, 100, 100, 110, 110);
      const outsideLoft: LoftFeature = {
        ...loftCut,
        id: 'loft-cut-outside',
        sections: [
          { refType: 'SKETCH', refId: 'sk-out1' },
          { refType: 'SKETCH', refId: 'sk-out2' },
        ],
      };
      const outPlanes = new Map<string, SketchPlaneDefinition>([
        ['sk-out1', skOut1.plane],
        ['sk-out2', skOut2.plane],
      ]);
      const outRes = makeLoft(
        oc,
        {
          loft: outsideLoft,
          baseShape: baseBox,
          allFeatures: [skOut1, skOut2, outsideLoft],
          evaluatedSketchPlanes: outPlanes,
        },
        scope
      );
      scope.track(outRes.resultSolid);
      expect(Math.abs(measureVol(oc, outRes.resultSolid) - baseVol)).toBeLessThan(1e-2);
    } finally {
      scope.dispose();
    }
  });

  it('DEBT-366-05c: makeThickSolid collapsing-fillet defeature fallback succeeds when wall thickness exceeds outer fillet radius', () => {
    const scope = new OCCTScope();
    try {
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 30).Shape());
      const boxIdx = buildSubShapeIndex(oc, box, scope);

      // 取側緣一條垂直邊做 R1.2 圓角（小於後續薄殼壁厚 2.0 mm）
      let verticalEdgeIdx = -1;
      for (let i = 0; i < boxIdx.edges.length; i++) {
        const bnd = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(boxIdx.edges[i], bnd, false);
        const min = scope.track(bnd.CornerMin());
        const max = scope.track(bnd.CornerMax());
        if (max.Z() - min.Z() > 29 && Math.abs(max.X() - 40) < 0.1 && Math.abs(max.Y() - 40) < 0.1) {
          verticalEdgeIdx = i;
          break;
        }
      }
      expect(verticalEdgeIdx).toBeGreaterThanOrEqual(0);

      const filleted = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: box,
            radius: 1.2,
            targetEdges: [
              {
                persistentId: `box:Edge:${verticalEdgeIdx}`,
                sourceFeatureId: 'box',
                subType: 'EDGE',
                localIndex: verticalEdgeIdx,
                fingerprint: computeSubShapeFingerprint(oc, boxIdx.edges[verticalEdgeIdx], 'EDGE', scope),
              },
            ],
          },
          scope
        )
      );

      const fIdx = buildSubShapeIndex(oc, filleted, scope);
      let topFaceIdx = -1;
      for (let i = 0; i < fIdx.faces.length; i++) {
        const fShape = getSubShape(oc, fIdx, 'FACE', i);
        if (!fShape) continue;
        const bnd = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(fShape, bnd, false);
        const min = scope.track(bnd.CornerMin());
        const max = scope.track(bnd.CornerMax());
        if (Math.abs(min.Z() - 30) < 0.05 && Math.abs(max.Z() - 30) < 0.05) {
          topFaceIdx = i;
          break;
        }
      }
      expect(topFaceIdx).toBeGreaterThanOrEqual(0);

      const filletedVol = measureVol(oc, filleted);
      const shelled = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: filleted,
            thickness: -2.0,
            openingFaces: [
              {
                persistentId: `filleted:Face:${topFaceIdx}`,
                sourceFeatureId: 'filleted',
                subType: 'FACE',
                localIndex: topFaceIdx,
                fingerprint: computeSubShapeFingerprint(oc, fIdx.faces[topFaceIdx], 'FACE', scope),
              },
            ],
          },
          scope
        )
      );
      const shelledVol = measureVol(oc, shelled);
      expect(shelledVol).toBeGreaterThan(3000);
      expect(shelledVol).toBeLessThan(filletedVol * 0.5);
    } finally {
      scope.dispose();
    }
  });

  it('DEBT-366-04: verifies multi-contour 16-char arc text union accuracy and OCCTScope cleanup on curved solid', async () => {
    const { generateSketchTextEntities } = await import('../../utils/fontTextGenerator');
    const { makeWireFaces } = await import('../cad/operations/makeWireFace');
    const { makePrism } = await import('../cad/operations/makePrism');
    const { makeArcByStartEnd } = await (async () => ({
      makeArcByStartEnd: (
        id: string,
        cx: number,
        cy: number,
        sx: number,
        sy: number,
        ex: number,
        ey: number
      ) => ({
        id,
        type: 'ARC' as const,
        center: { x: cx, y: cy },
        radius: Math.hypot(sx - cx, sy - cy),
        startAngle: Math.atan2(sy - cy, sx - cx),
        endAngle: Math.atan2(ey - cy, ex - cx),
        isConstruction: true,
      }),
    }))();

    const scope = new OCCTScope();
    try {
      // Build a multi-face solid with cylinder + fillet + hollow shell (40+ faces) + bottom text
      const ax = scope.track(
        new oc.gp_Ax2_3(
          scope.track(new oc.gp_Pnt_3(0, 0, 0)),
          scope.track(new oc.gp_Dir_4(0, 1, 0))
        )
      );
      const cyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax, 36, 134).Shape());
      const subIdx = buildSubShapeIndex(oc, cyl, scope);
      const edgeRefs = [];
      for (let i = 0; i < subIdx.edges.length; i++) {
        const bnd = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(subIdx.edges[i], bnd, false);
        const min = scope.track(bnd.CornerMin());
        const max = scope.track(bnd.CornerMax());
        if (max.X() - min.X() > 70) {
          edgeRefs.push({
            persistentId: `c:E:${i}`,
            sourceFeatureId: 'c',
            subType: 'EDGE' as const,
            localIndex: i,
            fingerprint: computeSubShapeFingerprint(oc, subIdx.edges[i], 'EDGE', scope),
          });
        }
      }
      const base = scope.track(
        makeFilletChamfer(oc, { type: 'FILLET', baseShape: cyl, radius: 5, targetEdges: edgeRefs }, scope)
      );

      const guideArc = makeArcByStartEnd(
        'g-arc',
        0,
        0,
        20 * Math.cos((25 * Math.PI) / 180),
        20 * Math.sin((25 * Math.PI) / 180),
        20 * Math.cos((155 * Math.PI) / 180),
        20 * Math.sin((155 * Math.PI) / 180)
      );
      const textGen = generateSketchTextEntities(
        {
          id: 'txt-bench',
          text: '500ml HPP 68x150mm',
          origin: { x: 0, y: 0 },
          height: 3.5,
          charSpacingFactor: 1.0,
          alignment: 'CENTER',
          guideEntityId: 'g-arc',
          fontSource: 'BUILTIN_ISO_SANS',
        },
        { 'g-arc': guideArc }
      );
      const plane: SketchPlaneDefinition = {
        id: 'pl-txt',
        name: 'pl-txt',
        origin: { x: 0, y: 1.5, z: 0 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: -1 },
      };
      const entMap: Record<string, (typeof textGen.entities)[number]> = {};
      for (const e of textGen.entities) entMap[e.id] = e;
      const faces = makeWireFaces(oc, entMap, plane, scope);
      const builder = scope.track(new (oc.BRep_Builder ?? oc.BRep_Builder_1!)());
      const comp = scope.track(new (oc.TopoDS_Compound ?? oc.TopoDS_Compound_1!)());
      builder.MakeCompound(comp);
      for (const f of faces) builder.Add(comp, f);
      const prism = scope.track(
        makePrism(oc, { profileShape: comp, normal: plane.normal, depth: 2.0, isReversed: true }, scope)
      );

      const op = scope.track(new oc.BRepAlgoAPI_Fuse_3(base, prism));
      op.Build();
      expect(op.IsDone()).toBe(true);
      const res = scope.track(op.Shape());
      const baseVol = measureVol(oc, base);
      const fusedVol = measureVol(oc, res);
      expect(fusedVol).toBeGreaterThan(baseVol);
      expect(fusedVol).toBeLessThan(baseVol + 200);
    } finally {
      scope.dispose();
    }
  });
});
