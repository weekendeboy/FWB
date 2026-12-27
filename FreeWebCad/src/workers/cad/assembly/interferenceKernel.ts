/**
 * OCCT 7.6.2 精確干涉檢驗與間隙分析核心 (Narrow-Phase)
 * File: FreeWebCad/src/workers/cad/assembly/interferenceKernel.ts
 *
 * 1. 啟用 FwcKernelFacade.FuzzyBoolean(2, ..., SetNonDestructive=true, fuzzy=1e-4) 保護共享原型。
 * 2. 四層貼合接觸過濾：Fuzzy Tolerance -> Solid 解包 -> 體積 V & 等效厚度 t_eff = 2V/S 雙門檻。
 * 3. 間隙分析繞過 OCCT 7.6.2 Bug #0032960：呼叫 BRepExtrema_DistShapeShape 前強制烘焙相對變換並移除 TopLoc_Location。
 */

import type { InterferenceClassification } from '../../../types/assembly';
import type { Matrix4x4, Vector3D } from '../../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import { OCCTScope } from '../OCCTScope';
import { tesselateShape } from '../operations/tesselate';
import { createLocatedInstanceShape, matrix4x4ToGpTrsf } from './PartShapeCache';

export interface PairInterferenceOptions {
  fuzzyToleranceMm?: number;
  volumeThresholdMm3?: number;
  thicknessThresholdMm?: number;
  treatCoincidenceAsInterference?: boolean;
  includeMesh?: boolean;
}

export interface PairInterferenceResult {
  classification: InterferenceClassification;
  hasCollision: boolean;
  volumeMm3: number;
  surfaceAreaMm2: number;
  effectiveThicknessMm: number;
  centroid?: Vector3D;
  interferenceMesh?: TransferableMeshPayload;
}

export interface PairClearanceResult {
  clearanceMm: number;
  closestPoint1: Vector3D;
  closestPoint2: Vector3D;
}

/**
 * 剛體 4x4 列主序矩陣反矩陣 T^-1 = [R^T, -R^T * t; 0, 1]
 */
function invertRigidMatrix4x4(m: Matrix4x4): Matrix4x4 {
  const tx = m[12];
  const ty = m[13];
  const tz = m[14];
  return [
    m[0], m[4], m[8], 0,
    m[1], m[5], m[9], 0,
    m[2], m[6], m[10], 0,
    -(m[0] * tx + m[1] * ty + m[2] * tz),
    -(m[4] * tx + m[5] * ty + m[6] * tz),
    -(m[8] * tx + m[9] * ty + m[10] * tz),
    1,
  ];
}

function mulMatrix4x4(a: Matrix4x4, b: Matrix4x4): Matrix4x4 {
  const out = new Array<number>(16).fill(0) as Matrix4x4;
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function applyMat4ToPoint(m: Matrix4x4, p: Vector3D): Vector3D {
  return {
    x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
  };
}

/**
 * 單對零件精確 B-Rep 干涉檢驗 (四層貼合過濾)
 */
export function checkPairInterferenceOCCT(
  oc: OpenCascadeInstance,
  protoShapeA: TopoDS_Shape,
  matrixA: Matrix4x4,
  protoShapeB: TopoDS_Shape,
  matrixB: Matrix4x4,
  options: PairInterferenceOptions = {}
): PairInterferenceResult {
  const fuzzy = options.fuzzyToleranceMm ?? 1e-4;
  const volThreshold = options.volumeThresholdMm3 ?? 1e-3;
  const thickThreshold = options.thicknessThresholdMm ?? 1e-3;
  const treatCoincidence = options.treatCoincidenceAsInterference ?? false;
  const includeMesh = options.includeMesh ?? false;

  const scope = new OCCTScope();
  try {
    const locA = createLocatedInstanceShape(oc, protoShapeA, matrixA, scope);
    const locB = createLocatedInstanceShape(oc, protoShapeB, matrixB, scope);

    let resultShape: TopoDS_Shape | null = null;

    if (oc.FwcKernelFacade && typeof oc.FwcKernelFacade.FuzzyBoolean === 'function') {
      const fRes = scope.track(
        oc.FwcKernelFacade.FuzzyBoolean(2, locA.shape, locB.shape, fuzzy, true, true, false)
      );
      if (!fRes.IsOk() || !fRes.IsDone()) {
        return {
          classification: 'ERROR',
          hasCollision: false,
          volumeMm3: 0,
          surfaceAreaMm2: 0,
          effectiveThicknessMm: 0,
        };
      }
      resultShape = scope.track(fRes.Shape());
    } else if (typeof oc.BRepAlgoAPI_Common_1 === 'function') {
      const commonOp = scope.track(new oc.BRepAlgoAPI_Common_1());
      const args = scope.track(new oc.TopTools_ListOfShape_1());
      const tools = scope.track(new oc.TopTools_ListOfShape_1());
      args.Append_1(locA.shape);
      tools.Append_1(locB.shape);
      commonOp.SetArguments?.(args);
      commonOp.SetTools?.(tools);
      commonOp.SetNonDestructive?.(true);
      commonOp.SetFuzzyValue?.(fuzzy);
      if (oc.Message_ProgressRange_1) {
        commonOp.Build(scope.track(new oc.Message_ProgressRange_1()));
      } else {
        commonOp.Build();
      }
      if (!commonOp.IsDone()) {
        return {
          classification: 'ERROR',
          hasCollision: false,
          volumeMm3: 0,
          surfaceAreaMm2: 0,
          effectiveThicknessMm: 0,
        };
      }
      resultShape = scope.track(commonOp.Shape());
    } else {
      const prog = oc.Message_ProgressRange_1
        ? scope.track(new oc.Message_ProgressRange_1())
        : undefined;
      const commonOp = scope.track(
        new oc.BRepAlgoAPI_Common_3(
          locA.shape,
          locB.shape,
          prog
        )
      );
      commonOp.SetNonDestructive?.(true);
      commonOp.SetFuzzyValue?.(fuzzy);
      if (!commonOp.IsDone()) {
        return {
          classification: 'ERROR',
          hasCollision: false,
          volumeMm3: 0,
          surfaceAreaMm2: 0,
          effectiveThicknessMm: 0,
        };
      }
      resultShape = scope.track(commonOp.Shape());
    }

    if (!resultShape || resultShape.IsNull()) {
      return {
        classification: 'CLEAR',
        hasCollision: false,
        volumeMm3: 0,
        surfaceAreaMm2: 0,
        effectiveThicknessMm: 0,
      };
    }

    // Layer 2: 解包檢查是否有 3D Solid
    const solidExp = scope.track(
      new oc.TopExp_Explorer_2(resultShape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    let solidCount = 0;
    while (solidExp.More()) {
      solidCount += 1;
      solidExp.Next();
    }

    if (solidCount === 0) {
      // 檢查是否有低維度接觸 (Face / Edge / Vertex)
      const faceExp = scope.track(
        new oc.TopExp_Explorer_2(resultShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      const edgeExp = scope.track(
        new oc.TopExp_Explorer_2(resultShape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      const hasContact = faceExp.More() || edgeExp.More();
      return {
        classification: hasContact ? 'TOUCHING' : 'CLEAR',
        hasCollision: hasContact && treatCoincidence,
        volumeMm3: 0,
        surfaceAreaMm2: 0,
        effectiveThicknessMm: 0,
      };
    }

    // Layer 3: 體積 V 與等效厚度 t_eff = 2V / S 雙門檻
    const vProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(resultShape, vProps, false, false, false);
    const volume = Math.max(0, vProps.Mass());

    const sProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(resultShape, sProps, false, false);
    const surfaceArea = Math.max(0, sProps.Mass());
    const tEff = surfaceArea > 1e-12 ? (2 * volume) / surfaceArea : 0;

    if (volume < volThreshold || tEff < thickThreshold) {
      return {
        classification: 'TOUCHING',
        hasCollision: treatCoincidence,
        volumeMm3: volume,
        surfaceAreaMm2: surfaceArea,
        effectiveThicknessMm: tEff,
      };
    }

    const comPnt = scope.track(vProps.CentreOfMass());
    const centroid: Vector3D = {
      x: comPnt.X(),
      y: comPnt.Y(),
      z: comPnt.Z(),
    };

    let interferenceMesh: TransferableMeshPayload | undefined;
    if (includeMesh) {
      interferenceMesh = tesselateShape(oc, resultShape, 'interference', 0.25, 0.35);
    }

    return {
      classification: 'INTERFERENCE',
      hasCollision: true,
      volumeMm3: volume,
      surfaceAreaMm2: surfaceArea,
      effectiveThicknessMm: tEff,
      centroid,
      interferenceMesh,
    };
  } finally {
    scope.dispose();
  }
}

/**
 * 精確最小間隙計算 — 內建 OCCT 7.6.2 Bug #0032960 繞過：
 * 先烘焙相對矩陣 T_rel = T_A^-1 * T_B 至零件 B (copy=true) 並移除兩者 TopLoc_Location，再呼叫 BRepExtrema_DistShapeShape。
 */
export function computePairClearanceOCCT(
  oc: OpenCascadeInstance,
  protoShapeA: TopoDS_Shape,
  matrixA: Matrix4x4,
  protoShapeB: TopoDS_Shape,
  matrixB: Matrix4x4
): PairClearanceResult | null {
  if (typeof oc.BRepExtrema_DistShapeShape_2 !== 'function') {
    return null;
  }

  const scope = new OCCTScope();
  try {
    const invA = invertRigidMatrix4x4(matrixA);
    const relMat = mulMatrix4x4(invA, matrixB);

    const idTrsf = scope.track(new oc.gp_Trsf_1());
    const relTrsf = matrix4x4ToGpTrsf(oc, relMat, scope);

    // 強制 copy=true 烘焙頂點座標以徹底移除 TopLoc_Location (避開 #0032960)
    const bakeA = scope.track(new oc.BRepBuilderAPI_Transform_2(protoShapeA, idTrsf, true));
    const bakedShapeA = scope.track(bakeA.Shape());

    const bakeB = scope.track(new oc.BRepBuilderAPI_Transform_2(protoShapeB, relTrsf, true));
    const bakedShapeB = scope.track(bakeB.Shape());

    const extrema = scope.track(
      new oc.BRepExtrema_DistShapeShape_2(
        bakedShapeA,
        bakedShapeB,
        oc.Extrema_ExtFlag?.Extrema_ExtFlag_MINMAX,
        oc.Extrema_ExtAlgo?.Extrema_ExtAlgo_Grad,
        oc.Message_ProgressRange_1 ? scope.track(new oc.Message_ProgressRange_1()) : undefined
      )
    );
    if (!extrema.IsDone()) {
      return null;
    }

    const distance = extrema.Value();
    let p1Local: Vector3D = { x: 0, y: 0, z: 0 };
    let p2Local: Vector3D = { x: 0, y: 0, z: 0 };
    if (typeof extrema.PointOnShape1 === 'function') {
      const p1 = scope.track(extrema.PointOnShape1(1));
      p1Local = { x: p1.X(), y: p1.Y(), z: p1.Z() };
    }
    if (typeof extrema.PointOnShape2 === 'function') {
      const p2 = scope.track(extrema.PointOnShape2(1));
      p2Local = { x: p2.X(), y: p2.Y(), z: p2.Z() };
    }

    return {
      clearanceMm: distance,
      closestPoint1: applyMat4ToPoint(matrixA, p1Local),
      closestPoint2: applyMat4ToPoint(matrixA, p2Local),
    };
  } finally {
    scope.dispose();
  }
}
