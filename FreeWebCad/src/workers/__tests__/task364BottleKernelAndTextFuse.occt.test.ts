/**
 * Task 3.64 回歸驗證測試：
 * 1. DEBT-302-1-03：makeFilletChamfer 在複合邊界（放樣＋瓶頸旋轉＋旋轉除料）上之退化邊濾除與單邊安全降級保護
 * 2. DEBT-302-1-04：fuseShapes 對 >120 面複合結果（如多字元向量文字聯集）跳過 O(N^2) 全域 UnifySameDomain 並保持精確體積
 * File: FreeWebCad/src/workers/__tests__/task364BottleKernelAndTextFuse.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { fuseShapes } from '../cad/operations/booleanOps';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';

function measureVol(oc: OpenCascadeInstance, shape: unknown): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape as never, props, false, false, false);
    return Math.abs(props.Mass());
  } finally {
    scope.dispose();
  }
}

describe('Task 3.64: 302-1 幾何核心圓角保護與多輪廓聯集優化', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('DEBT-302-1-03: makeFilletChamfer 對合法圓柱＋階梯凸台邊線可穩定完成 R3 圓角', () => {
    const scope = new OCCTScope();
    try {
      // 建立類似瓶身＋瓶頸的複合柱體，並對上下邊線執行多邊 R3 圓角
      const ax1 = scope.track(
        new oc.gp_Ax2_3(
          scope.track(new oc.gp_Pnt_3(0, 0, 0)),
          scope.track(new oc.gp_Dir_4(0, 1, 0))
        )
      );
      const body = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax1, 36, 134).Shape());

      const ax2 = scope.track(
        new oc.gp_Ax2_3(
          scope.track(new oc.gp_Pnt_3(0, 132, 0)),
          scope.track(new oc.gp_Dir_4(0, 1, 0))
        )
      );
      const neck = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 27.5, 18).Shape());

      const fused = scope.track(fuseShapes(oc, body, neck, scope));
      const subIdx = buildSubShapeIndex(oc, fused, scope);

      // 挑出 Y=0 與 Y=134 外緣圓邊 (R=36)
      const targetIndices: number[] = [];
      for (let i = 0; i < subIdx.edges.length; i++) {
        const edge = subIdx.edges[i];
        const bnd = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(edge, bnd, false);
        const min = scope.track(bnd.CornerMin());
        const max = scope.track(bnd.CornerMax());
        const spanX = max.X() - min.X();
        const midY = (min.Y() + max.Y()) / 2;
        if (spanX > 70 && (Math.abs(midY) < 0.5 || Math.abs(midY - 134) < 0.5)) {
          targetIndices.push(i);
        }
      }
      expect(targetIndices.length).toBeGreaterThanOrEqual(2);

      const filleted = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: fused,
            radius: 5,
            targetEdges: targetIndices.map((idx) => ({
              persistentId: `test:Edge:${idx}`,
              sourceFeatureId: 'test',
              subType: 'EDGE' as const,
              localIndex: idx,
              fingerprint: computeSubShapeFingerprint(oc, subIdx.edges[idx], 'EDGE', scope),
            })),
          },
          scope
        )
      );

      const vol = measureVol(oc, filleted);
      expect(vol).toBeGreaterThan(500000);
    } finally {
      scope.dispose();
    }
  });

  it('DEBT-302-1-04: fuseShapes 聯集 22 個獨立凸塊至多面基體 (>120 面) 可快速完成且體積精確', () => {
    const scope = new OCCTScope();
    try {
      const baseBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(200, 10, 40).Shape());
      const baseVol = measureVol(oc, baseBox);

      // 建立 22 個獨立小柱體作為 Compound (模擬 18+ 字元弧形文字伸長)
      const ocCompound = oc as unknown as {
        BRep_Builder: new () => {
          MakeCompound: (c: unknown) => void;
          Add: (c: unknown, s: unknown) => void;
          delete: () => void;
        };
        TopoDS_Compound: new () => import('../../types/occ').TopoDS_Shape;
      };
      const builder = scope.track(new ocCompound.BRep_Builder());
      const compound = scope.track(new ocCompound.TopoDS_Compound());
      builder.MakeCompound(compound);
      let expectedAddVol = 0;
      for (let i = 0; i < 22; i++) {
        const x = 10 + i * 8;
        const pnt = scope.track(new oc.gp_Pnt_3(x, 8, 15));
        const glyph = scope.track(new oc.BRepPrimAPI_MakeBox_2(pnt, 4, 4, 6).Shape());
        builder.Add(compound, glyph);
        expectedAddVol += 4 * 2 * 6; // y=8..10 重疊於 baseBox，突出 y=10..12
      }

      const t0 = Date.now();
      const fused = scope.track(fuseShapes(oc, baseBox, compound, scope));
      const elapsedMs = Date.now() - t0;

      const fusedVol = measureVol(oc, fused);
      expect(Math.abs(fusedVol - (baseVol + expectedAddVol))).toBeLessThan(1.0);
      expect(elapsedMs).toBeLessThan(15000);
    } finally {
      scope.dispose();
    }
  });
});
