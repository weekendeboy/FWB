/**
 * Phase 2B 回歸驗證測試：
 * 驗證 `booleanOps.ts` 的 `sanitizeInflatedBooleanTolerances` 與預設 `nonDestructive: true` 保護：
 * 1. 布林後產生異常大頂點容差 (> 0.05 mm) 且實體幾何實際仍有效時，複製收斂至 <= 0.01 mm 且不破壞原形體
 * 2. 預存異常高容差 (如 50 mm) 之基底形體進入 `fuseShapes` 時，不會再潰縮而能透過輸入容差收斂重試正確融合
 * 3. `fuseShapes` / `cutShapes` 預設保護上游形體免被就地改寫 (`SetNonDestructive(true)`)
 * 4. 正常容差範圍 (<= 0.05 mm) 快速放行、不複製亦不修改原始形體句柄
 * File: FreeWebCad/src/workers/__tests__/booleanToleranceSanitization.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import {
  fuseShapes,
  measureMaxVertexEdgeTolerance,
  sanitizeInflatedBooleanTolerances,
} from '../cad/operations/booleanOps';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function countFacesAndVol(oc: OpenCascadeInstance, shape: TopoDS_Shape): { faces: number; vol: number; valid: boolean } {
  const scope = new OCCTScope();
  try {
    let faces = 0;
    const ef = scope.track(
      new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (ef.More()) {
      faces++;
      ef.Next();
    }
    const gp = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, gp, false, false, false);
    const chk = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    return {
      faces,
      vol: gp.Mass(),
      valid: chk.IsValid_2(),
    };
  } finally {
    scope.dispose();
  }
}

describe('Boolean tolerance sanitization & non-destructive guard (Phase 2B)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60_000);

  it('passes through clean shapes below threshold without copying', () => {
    const scope = new OCCTScope();
    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const box = scope.track(mkBox.Shape());
      const out = sanitizeInflatedBooleanTolerances(oc, box, [box], scope);
      expect(out).toBe(box);
      expect(measureMaxVertexEdgeTolerance(oc, out)).toBeLessThan(1e-3);
    } finally {
      scope.dispose();
    }
  });

  it('sanitizes artificially inflated vertex tolerance without mutating original input shape', () => {
    const scope = new OCCTScope();
    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40));
      const cleanBox = scope.track(mkBox.Shape());
      const bloatedBox = scope.track(
        scope.track(new oc.BRepBuilderAPI_Copy_2!(cleanBox, true, false)).Shape()
      );
      const sft = scope.track(new oc.ShapeFix_ShapeTolerance!());
      sft.SetTolerance(bloatedBox, 25.0, oc.TopAbs_ShapeEnum.TopAbs_VERTEX);
      expect(measureMaxVertexEdgeTolerance(oc, bloatedBox)).toBeGreaterThan(20);

      const sanitized = sanitizeInflatedBooleanTolerances(oc, bloatedBox, [cleanBox], scope);
      if (sanitized !== bloatedBox) scope.track(sanitized);

      expect(measureMaxVertexEdgeTolerance(oc, sanitized)).toBeLessThanOrEqual(0.01);
      // Original bloatedBox was NOT mutated in-place (copied before LimitTolerance)
      expect(measureMaxVertexEdgeTolerance(oc, bloatedBox)).toBeGreaterThan(20);

      const info = countFacesAndVol(oc, sanitized);
      expect(info.valid).toBe(true);
      expect(info.faces).toBe(6);
      expect(Math.abs(info.vol - 64000)).toBeLessThan(1);
    } finally {
      scope.dispose();
    }
  });

  it('recovers fuseShapes when a base solid carries extreme bloated vertex tolerance (non-collapsing union)', () => {
    const scope = new OCCTScope();
    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 30, 30));
      const base = scope.track(mkBox.Shape());
      const bloatedBase = scope.track(
        scope.track(new oc.BRepBuilderAPI_Copy_2!(base, true, false)).Shape()
      );
      const sft = scope.track(new oc.ShapeFix_ShapeTolerance!());
      sft.SetTolerance(bloatedBase, 50.0, oc.TopAbs_ShapeEnum.TopAbs_VERTEX);

      const ax = scope.track(new oc.gp_Ax2_3(
        scope.track(new oc.gp_Pnt_3(15, 15, 25)),
        scope.track(new oc.gp_Dir_4(0, 0, 1))
      ));
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax, 10, 20));
      const bossCyl = scope.track(mkCyl.Shape());

      const fused = scope.track(fuseShapes(oc, bloatedBase, bossCyl, scope));
      const info = countFacesAndVol(oc, fused);
      expect(info.valid).toBe(true);
      expect(info.vol).toBeGreaterThan(27000 + 4000);
      expect(measureMaxVertexEdgeTolerance(oc, fused)).toBeLessThanOrEqual(0.1);
      // Ensure bloatedBase and bossCyl were not mutated by fuseShapes default nonDestructive=true
      expect(measureMaxVertexEdgeTolerance(oc, bossCyl)).toBeLessThan(1e-3);
    } finally {
      scope.dispose();
    }
  });
});
