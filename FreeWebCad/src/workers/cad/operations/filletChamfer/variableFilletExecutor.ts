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
} from '../filletHybridRecovery';
import {
  type MakeFilletParams,
  findEdgeIndexInSubIndex,
  computeAllEdgeEndpointTangents,
} from './filletEdgeRemapper';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';

export function executeVariableFillet(
  oc: OpenCascadeInstance,
  params: MakeFilletParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { baseShape, variableSpecs, tangentPropagation } = params;

  if (!variableSpecs || variableSpecs.length === 0) {
    throw new Error('變化半徑圓角 (Variable Fillet) 至少需要指定一條邊線與半徑規格。');
  }

  // 1. 參數護欄檢核
  for (let i = 0; i < variableSpecs.length; i++) {
    const spec = variableSpecs[i];
    if (!Number.isFinite(spec.startRadius) || spec.startRadius <= 0) {
      throw new Error(
        `變化半徑圓角第 ${i + 1} 條邊線起點半徑 (startRadius) 必須為大於 0 之有限正數（目前為 ${spec.startRadius} mm）。`
      );
    }
    if (!Number.isFinite(spec.endRadius) || spec.endRadius <= 0) {
      throw new Error(
        `變化半徑圓角第 ${i + 1} 條邊線終點半徑 (endRadius) 必須為大於 0 之有限正數（目前為 ${spec.endRadius} mm）。`
      );
    }
    if (spec.controlPoints && spec.controlPoints.length > 0) {
      for (let k = 0; k < spec.controlPoints.length; k++) {
        const cp = spec.controlPoints[k];
        if (!Number.isFinite(cp.u) || cp.u <= 0 || cp.u >= 1) {
          throw new Error(
            `變化半徑圓角控制站點比例 u 必須嚴格介於 (0, 1) 之間（目前為 ${cp.u}）。`
          );
        }
        if (!Number.isFinite(cp.radius) || cp.radius <= 0) {
          throw new Error(
            `變化半徑圓角控制站點半徑必須為大於 0 之有限正數（目前為 ${cp.radius} mm）。`
          );
        }
      }
    }
  }

  // 2. TNP 拓撲重定位解析每條邊線
  const subIndex = buildSubShapeIndex(oc, baseShape, scope);
  interface ResolvedVarSpec {
    spec: VariableFilletEdgeSpec;
    edge: TopoDS_Edge;
    edgeIndex: number;
  }
  const resolvedList: ResolvedVarSpec[] = [];
  const usedEdgeIndices = new Set<number>();

  for (const spec of variableSpecs) {
    let edgeShape: TopoDS_Shape | null = null;
    let resolvedIndex = -1;
    let updatedRef = spec.edgeRef;

    const resolved = requireResolvedSubShape(
      oc,
      baseShape,
      spec.edgeRef,
      '變化半徑圓角 (Variable Fillet)',
      scope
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

    if (!Object.isFrozen(spec)) {
      spec.edgeRef = updatedRef;
    }

    const edge = scope.track(oc.TopoDS.Edge_1(edgeShape));
    if (edge.IsNull()) {
      throw new Error(
        `變化半徑圓角目標拓撲轉換 TopoDS_Edge 失敗 (localIndex=${resolvedIndex})。`
      );
    }

    if (resolvedIndex >= 0 && resolvedIndex < subIndex.edgeCount) {
      usedEdgeIndices.add(resolvedIndex);
    }
    resolvedList.push({ spec, edge, edgeIndex: resolvedIndex });
  }

  // 3. 若啟用相切傳播，自動為未納入之切線連鎖邊銜接鄰接端半徑
  const chainedConstantEdges: Array<{ edge: TopoDS_Edge; radius: number }> = [];
  if (tangentPropagation && resolvedList.length > 0) {
    const endpointsList = computeAllEdgeEndpointTangents(oc, subIndex, scope);
    const queue: Array<{ idx: number; rStart: number; rEnd: number }> = resolvedList
      .filter((r) => r.edgeIndex >= 0)
      .map((r) => ({
        idx: r.edgeIndex,
        rStart: r.spec.startRadius,
        rEnd: r.spec.endRadius,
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
              const candEdge = scope.track(oc.TopoDS.Edge_1(candShape));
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

  // 4. 依過渡模式決定 ChFi3d_FilletShape
  const hasLinearMode = variableSpecs.some((s) => s.transitionMode === 'LINEAR');
  const filletShapeEnum = hasLinearMode
    ? (oc.ChFi3d_FilletShape.ChFi3d_Polynomial ??
        oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular ??
        oc.ChFi3d_FilletShape.ChFi3d_Rational)
    : oc.ChFi3d_FilletShape.ChFi3d_Rational;

  try {
    const populateVariableFillet = (
      builder: InstanceType<OpenCascadeInstance['BRepFilletAPI_MakeFillet']>
    ): void => {
      for (const { spec, edge } of resolvedList) {
        const cps = spec.controlPoints ?? [];
        if (cps.length === 0) {
          builder.Add_3(spec.startRadius, spec.endRadius, edge);
        } else {
          const sorted = [...cps].sort((a, b) => a.u - b.u);
          const rawPts = [
            { u: 0, radius: spec.startRadius },
            ...sorted,
            { u: 1, radius: spec.endRadius },
          ];
          const deduped: Array<{ u: number; radius: number }> = [];
          for (const pt of rawPts) {
            if (deduped.length === 0) {
              deduped.push(pt);
            } else {
              const prev = deduped[deduped.length - 1];
              if (Math.abs(pt.u - prev.u) < 1e-4) {
                if (pt.u === 1) {
                  deduped[deduped.length - 1] = pt;
                }
              } else {
                deduped.push(pt);
              }
            }
          }

          const arr = scope.track(new oc.TColgp_Array1OfPnt2d_2(1, deduped.length));
          for (let i = 0; i < deduped.length; i++) {
            const p2d = scope.track(new oc.gp_Pnt2d_3(deduped[i].u, deduped[i].radius));
            arr.SetValue(i + 1, p2d);
          }
          builder.Add_5(arr, edge);
        }
      }

      for (const { edge, radius } of chainedConstantEdges) {
        builder.Add_2(radius, edge);
      }
    };

    let activeBuilder = scope.track(new oc.BRepFilletAPI_MakeFillet(baseShape, filletShapeEnum));
    populateVariableFillet(activeBuilder);
    activeBuilder.Build();

    if (!activeBuilder.IsDone() && typeof activeBuilder.SetParams === 'function') {
      const mkFilletTuned = scope.track(new oc.BRepFilletAPI_MakeFillet(baseShape, filletShapeEnum));
      if (typeof mkFilletTuned.SetParams === 'function') {
        mkFilletTuned.SetParams(0.05, 1e-3, 1e-4, 1e-3, 1e-4, 5e-3);
      }
      populateVariableFillet(mkFilletTuned);
      mkFilletTuned.Build();
      if (mkFilletTuned.IsDone()) {
        activeBuilder = mkFilletTuned;
      }
    }

    if (!activeBuilder.IsDone()) {
      throw new Error(
        '變化半徑圓角成型失敗：半徑過大、超出相鄰表面邊界或產生自相交。'
      );
    }

    const result = activeBuilder.Shape();
    if (!result || result.IsNull()) {
      throw new Error('變化半徑圓角產生了空的幾何實體。');
    }

    const analyzer = scope.track(new oc.BRepCheck_Analyzer(result, true));
    if (!analyzer.IsValid_1(result)) {
      const healed = healFilletedSolidIfInvalid(oc, result, scope);
      result.delete();
      if (healed) {
        return healed;
      }
      throw new Error('變化半徑圓角幾何驗證失敗：產生了無效拓撲實體 (BRepCheck_Analyzer IsValid = false)。');
    }

    return result;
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