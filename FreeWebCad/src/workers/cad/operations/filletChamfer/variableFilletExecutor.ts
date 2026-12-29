/**
 * 變化半徑圓角 (Variable Fillet) 站點內插與執行器
 * File: FreeWebCad/src/workers/cad/operations/filletChamfer/variableFilletExecutor.ts
 */

import { VariableFilletEdgeSpec } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { buildSubShapeIndex, getSubShape } from '../tesselate';
import {
  requireResolvedSubShape,
} from '../../TNPEngine';
import {
  healFilletedSolidIfInvalid,
  healViaStepRoundTrip,
} from '../filletRecovery/filletShapeHealer';
import {
  type MakeFilletParams,
  findEdgeIndexInSubIndex,
  computeAllEdgeEndpointTangents,
} from './filletEdgeRemapper';
import {
  type FilletRadiusLaw,
  alignFilletRadiusLawToEdge,
  filletRadiusLawFromSpec,
  sampleFilletRadiusLawForOCCT,
} from './filletRadiusLaw';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';

function measureShapeAbsVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, true, false, false);
  return Math.abs(props.Mass());
}

function copyShapeForFillet(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (typeof oc.BRepBuilderAPI_Copy_2 !== 'function') {
    return shape;
  }
  const copyOp = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
  const copied = scope.track(copyOp.Shape());
  if (copied && !copied.IsNull()) {
    return copied;
  }
  return shape;
}

export function executeVariableFillet(
  oc: OpenCascadeInstance,
  params: MakeFilletParams,
  scope: OCCTScope
): TopoDS_Shape {
  void scope;
  const { baseShape, variableSpecs, tangentPropagation } = params;

  if (!variableSpecs || variableSpecs.length === 0) {
    throw new Error('變化半徑圓角 (Variable Fillet) 至少需要指定一條邊線與半徑規格。');
  }

  // 1. 透過共用半徑曲線模組驗證並正規化參數（非正值、非有限值、u 範圍與重複/亂序站點）
  const normalizedLaws: FilletRadiusLaw[] = [];
  for (let i = 0; i < variableSpecs.length; i++) {
    normalizedLaws.push(
      filletRadiusLawFromSpec(variableSpecs[i], {
        edgeLabel: `第 ${i + 1} 條邊線`,
      })
    );
  }

  const hasLinearMode = normalizedLaws.some((law) => law.transitionMode === 'LINEAR');
  const filletShapeEnum = hasLinearMode
    ? (oc.ChFi3d_FilletShape.ChFi3d_Polynomial ??
        oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular ??
        oc.ChFi3d_FilletShape.ChFi3d_Rational)
    : oc.ChFi3d_FilletShape.ChFi3d_Rational;

  const runVariableFilletOnBase = (
    sourceBase: TopoDS_Shape,
    allowUpdateSpecRef: boolean,
    localScope: OCCTScope
  ): { result: TopoDS_Shape | null; anyDone: boolean } => {
    const workingBase = copyShapeForFillet(oc, sourceBase, localScope);

    // 2. TNP 拓撲重定位解析每條邊線，並將半徑曲線對齊至 OCCT MakeFillet 參數方向
    const subIndex = buildSubShapeIndex(oc, workingBase, localScope);
    interface ResolvedVarSpec {
      spec: VariableFilletEdgeSpec;
      edge: TopoDS_Edge;
      edgeIndex: number;
      alignedLaw: FilletRadiusLaw;
    }
    const resolvedList: ResolvedVarSpec[] = [];
    const usedEdgeIndices = new Set<number>();

    for (let i = 0; i < variableSpecs.length; i++) {
      const spec = variableSpecs[i];
      const law = normalizedLaws[i];
      let edgeShape: TopoDS_Shape | null = null;
      let resolvedIndex = -1;
      let updatedRef = spec.edgeRef;

      const resolved = requireResolvedSubShape(
        oc,
        workingBase,
        spec.edgeRef,
        '變化半徑圓角 (Variable Fillet)',
        localScope
      );
      edgeShape = resolved.resolvedShape;
      resolvedIndex = findEdgeIndexInSubIndex(subIndex, edgeShape);
      if (resolvedIndex < 0) {
        resolvedIndex = resolved.resolvedIndex;
      }
      updatedRef = resolved.updatedRef;

      if (!edgeShape || edgeShape.IsNull()) {
        throw new Error(
          `變化半徑圓角無法解析目標邊線 (persistentId=${spec.edgeRef.persistentId}, localIndex=${spec.edgeRef.localIndex})。`
        );
      }

      if (allowUpdateSpecRef && !Object.isFrozen(spec)) {
        spec.edgeRef = updatedRef;
      }

      const edge = localScope.track(oc.TopoDS.Edge_1(edgeShape));
      if (edge.IsNull()) {
        throw new Error(
          `變化半徑圓角目標拓撲轉換 TopoDS_Edge 失敗 (localIndex=${resolvedIndex})。`
        );
      }

      const { alignedLaw } = alignFilletRadiusLawToEdge(oc, edge, law);

      if (resolvedIndex >= 0 && resolvedIndex < subIndex.edgeCount) {
        usedEdgeIndices.add(resolvedIndex);
      }
      resolvedList.push({ spec, edge, edgeIndex: resolvedIndex, alignedLaw });
    }

    // 3. 若啟用相切傳播，以對齊至曲線參數方向之端點半徑銜接鄰接切線連鎖邊
    const chainedConstantEdges: Array<{ edge: TopoDS_Edge; radius: number }> = [];
    if (tangentPropagation && resolvedList.length > 0) {
      const endpointsList = computeAllEdgeEndpointTangents(oc, subIndex, localScope);
      const queue: Array<{ idx: number; rStart: number; rEnd: number }> = resolvedList
        .filter((r) => r.edgeIndex >= 0)
        .map((r) => ({
          idx: r.edgeIndex,
          rStart: r.alignedLaw.startRadius,
          rEnd: r.alignedLaw.endRadius,
        }));

      while (queue.length > 0) {
        const cur = queue.shift()!;
        const curInfo = endpointsList[cur.idx];
        if (!curInfo) continue;

        for (let candIdx = 0; candIdx < subIndex.edgeCount; candIdx++) {
          if (usedEdgeIndices.has(candIdx)) continue;
          const candInfo = endpointsList[candIdx];
          if (!candInfo) continue;

          const pairs: Array<[Vector3D, Vector3D, Vector3D, Vector3D, number]> = [
            [curInfo.p1, curInfo.t1, candInfo.p1, candInfo.t1, cur.rStart],
            [curInfo.p1, curInfo.t1, candInfo.p2, candInfo.t2, cur.rStart],
            [curInfo.p2, curInfo.t2, candInfo.p1, candInfo.t1, cur.rEnd],
            [curInfo.p2, curInfo.t2, candInfo.p2, candInfo.t2, cur.rEnd],
          ];

          for (const [pa, ta, pb, tb, matchedRadius] of pairs) {
            const dist = Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z);
            if (dist < 1e-3) {
              const dot = Math.abs(ta.x * tb.x + ta.y * tb.y + ta.z * tb.z);
              if (dot > 0.999) {
                usedEdgeIndices.add(candIdx);
                const candShape = getSubShape(oc, subIndex, 'EDGE', candIdx);
                const candEdge = localScope.track(oc.TopoDS.Edge_1(candShape));
                if (!candEdge.IsNull()) {
                  chainedConstantEdges.push({ edge: candEdge, radius: matchedRadius });
                }
                queue.push({ idx: candIdx, rStart: matchedRadius, rEnd: matchedRadius });
                break;
              }
            }
          }
        }
      }
    }

    // 4. 填入站點與連鎖邊並執行驗證階梯
    const populateVariableFillet = (
      builder: InstanceType<OpenCascadeInstance['BRepFilletAPI_MakeFillet']>,
      bScope: OCCTScope,
      useRawStations = false,
      sampleCount = 21
    ): void => {
      for (const { edge, alignedLaw } of resolvedList) {
        if (alignedLaw.controlPoints.length === 0) {
          builder.Add_3(alignedLaw.startRadius, alignedLaw.endRadius, edge);
        } else {
          const stations = useRawStations
            ? alignedLaw.stations
            : sampleFilletRadiusLawForOCCT(alignedLaw, sampleCount);
          const arr = bScope.track(new oc.TColgp_Array1OfPnt2d_2(1, stations.length));
          for (let i = 0; i < stations.length; i++) {
            const p2d = bScope.track(new oc.gp_Pnt2d_3(stations[i].u, stations[i].radius));
            arr.SetValue(i + 1, p2d);
          }
          builder.Add_5(arr, edge);
        }
      }

      for (const { edge, radius } of chainedConstantEdges) {
        builder.Add_2(radius, edge);
      }
    };

    let anyDone = false;
    const tryBuildValid = (
      useRawStations: boolean,
      useTunedParams: boolean,
      sampleCount = 21
    ): TopoDS_Shape | null => {
      const bScope = new OCCTScope();
      try {
        const builder = bScope.track(new oc.BRepFilletAPI_MakeFillet(workingBase, filletShapeEnum));
        if (useTunedParams && typeof builder.SetParams === 'function') {
          builder.SetParams(0.05, 1e-3, 1e-4, 1e-3, 1e-4, 5e-3);
        }
        populateVariableFillet(builder, bScope, useRawStations, sampleCount);
        builder.Build();
        if (!builder.IsDone()) {
          return null;
        }
        anyDone = true;
        const result = builder.Shape();
        if (!result || result.IsNull()) {
          if (result) bScope.track(result);
          return null;
        }

        const analyzer = bScope.track(new oc.BRepCheck_Analyzer(result, true));
        if (analyzer.IsValid_1(result)) {
          return result;
        }

        const healInput = copyShapeForFillet(oc, result, bScope);
        const healed = healFilletedSolidIfInvalid(oc, healInput, bScope);
        result.delete();
        return healed;
      } finally {
        bScope.dispose();
      }
    };

    const hasControlPoints = resolvedList.some((r) => r.alignedLaw.controlPoints.length > 0);
    const ladder: Array<[boolean, boolean, number]> = [
      [false, false, 21],
      [false, true, 21],
    ];
    if (hasControlPoints) {
      ladder.push(
        [true, false, 21],
        [true, true, 21],
        [false, false, 5],
        [false, true, 5]
      );
    }

    for (const [useRaw, useTuned, sampleCount] of ladder) {
      const validResult = tryBuildValid(useRaw, useTuned, sampleCount);
      if (validResult) {
        return { result: validResult, anyDone };
      }
    }

    return { result: null, anyDone };
  };

  try {
    const pass1Scope = new OCCTScope();
    let anyDone = false;
    try {
      const pass1 = runVariableFilletOnBase(baseShape, true, pass1Scope);
      anyDone = pass1.anyDone;
      if (pass1.result) {
        return pass1.result;
      }
    } finally {
      pass1Scope.dispose();
    }

    // Pass 2: 僅當所有直接階梯嘗試皆失敗時，嘗試經 STEP 往返調理且體積守衛通過之基底
    const rtScope = new OCCTScope();
    try {
      const origVol = measureShapeAbsVolume(oc, baseShape, rtScope);
      const reconditioned = healViaStepRoundTrip(oc, baseShape, rtScope);
      if (reconditioned && !reconditioned.IsNull()) {
        const rtVol = measureShapeAbsVolume(oc, reconditioned, rtScope);
        const volOk =
          Number.isFinite(origVol) &&
          origVol > 1e-6 &&
          Number.isFinite(rtVol) &&
          Math.abs(rtVol - origVol) / origVol <= 0.001;
        if (volOk) {
          const pass2 = runVariableFilletOnBase(reconditioned, false, rtScope);
          anyDone = anyDone || pass2.anyDone;
          if (pass2.result) {
            return pass2.result;
          }
        }
      }
    } finally {
      rtScope.dispose();
    }

    if (!anyDone) {
      throw new Error(
        '變化半徑圓角成型失敗：半徑過大、超出相鄰表面邊界或產生自相交。'
      );
    }
    throw new Error('變化半徑圓角幾何驗證失敗：產生了無效拓撲實體 (BRepCheck_Analyzer IsValid = false)。');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('變化半徑圓角')) {
      throw new Error(msg);
    }
    throw new Error(`變化半徑圓角運算中止: ${msg}`);
  }
}

/**
 * 執行 3D 邊界圓角或倒角運算
 */