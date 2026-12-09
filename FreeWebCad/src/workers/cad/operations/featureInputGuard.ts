/**
 * Topic A Tier 2 安全輸入隔離守衛 (FeatureInputGuard)
 * File: FreeWebCad/src/workers/cad/operations/featureInputGuard.ts
 *
 * 在任何可能原地修改容差、網格或局部拓撲之邊面驅動特徵（FILLET / CHAMFER / DRAFT /
 * THICK_SOLID / REPLACE_FACE）執行前，透過 BRepBuilderAPI_Copy_2 為上游 ShapeRegistry
 * 的精確實體建立隔離工作複本並同步重映子形體與 TNP 演變上下文。
 */

import { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';
import { remapActiveEvolutionInputShape } from '../tnpEvolutionHistory';

export interface WorkingShapeBundle<T extends TopoDS_Shape> {
  workingSolid: TopoDS_Shape;
  remappedSubShapes: T[];
  isolated: boolean;
}

function getNumericShapeType(shape: TopoDS_Shape): number | undefined {
  const raw = shape.ShapeType?.() as unknown;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function findSubShapeIndexIn(
  oc: OpenCascadeInstance,
  container: TopoDS_Shape,
  target: TopoDS_Shape,
  kind: number,
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(container, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur))) {
      if (typeof cur.IsSame === 'function' ? cur.IsSame(target) : cur === target) {
        return seen.length;
      }
      seen.push(cur);
    }
    exp.Next();
  }
  return -1;
}

function getSubShapeAtIndex(
  oc: OpenCascadeInstance,
  container: TopoDS_Shape,
  kind: number,
  index: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (index < 0) return null;
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(container, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur))) {
      if (seen.length === index) {
        return cur;
      }
      seen.push(cur);
    }
    exp.Next();
  }
  return null;
}

/**
 * 建立與上游 `exactSolid` 隔離的 `workingSolid`（確保任何容差膨脹／失敗／網格化絕不污染
 * ShapeRegistry 共享形體），並重映傳入子形體與活躍特徵演變上下文。
 */
export function prepareWorkingShapeWithSubShapes<T extends TopoDS_Shape>(
  oc: OpenCascadeInstance,
  scope: OCCTScope,
  exactSolid: TopoDS_Shape,
  subShapes: ReadonlyArray<T>,
  deepCopyGeom: boolean = false,
  castSubShape?: (s: TopoDS_Shape) => T
): WorkingShapeBundle<T> {
  if (
    !exactSolid ||
    exactSolid.IsNull() ||
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function'
  ) {
    return {
      workingSolid: exactSolid,
      remappedSubShapes: [...subShapes],
      isolated: false,
    };
  }

  try {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(exactSolid, deepCopyGeom, false));
    if (!copier.IsDone()) {
      return {
        workingSolid: exactSolid,
        remappedSubShapes: [...subShapes],
        isolated: false,
      };
    }
    const workingSolid = scope.track(copier.Shape());
    if (!workingSolid || workingSolid.IsNull()) {
      return {
        workingSolid: exactSolid,
        remappedSubShapes: [...subShapes],
        isolated: false,
      };
    }

    const cast = (raw: TopoDS_Shape): T => {
      if (castSubShape) {
        return scope.track(castSubShape(raw));
      }
      const kind = getNumericShapeType(raw);
      if (kind === getNumericShapeTypeFromEnum(oc.TopAbs_ShapeEnum.TopAbs_FACE)) {
        return scope.track(oc.TopoDS.Face_1(raw)) as unknown as T;
      }
      if (kind === getNumericShapeTypeFromEnum(oc.TopAbs_ShapeEnum.TopAbs_EDGE)) {
        return scope.track(oc.TopoDS.Edge_1(raw)) as unknown as T;
      }
      if (kind === getNumericShapeTypeFromEnum(oc.TopAbs_ShapeEnum.TopAbs_VERTEX)) {
        return scope.track(oc.TopoDS.Vertex_1(raw)) as unknown as T;
      }
      return raw as T;
    };

    const remapped: T[] = [];
    for (const sub of subShapes) {
      if (!sub || sub.IsNull()) {
        remapped.push(sub);
        continue;
      }
      let mapped: TopoDS_Shape | null = null;
      if (typeof copier.ModifiedShape === 'function') {
        try {
          const cand = copier.ModifiedShape(sub);
          if (cand && !cand.IsNull()) {
            mapped = scope.track(cand);
          }
        } catch {
          mapped = null;
        }
      }
      if (!mapped || mapped.IsNull()) {
        const subType = getNumericShapeType(sub) ?? getNumericShapeTypeFromEnum(oc.TopAbs_ShapeEnum.TopAbs_FACE)!;
        const idx = findSubShapeIndexIn(oc, exactSolid, sub, subType, scope);
        mapped = getSubShapeAtIndex(oc, workingSolid, subType, idx, scope);
      }
      if (!mapped || mapped.IsNull()) {
        return {
          workingSolid: exactSolid,
          remappedSubShapes: [...subShapes],
          isolated: false,
        };
      }
      remapped.push(cast(mapped));
    }

    remapActiveEvolutionInputShape(exactSolid, workingSolid);
    return {
      workingSolid,
      remappedSubShapes: remapped,
      isolated: true,
    };
  } catch {
    return {
      workingSolid: exactSolid,
      remappedSubShapes: [...subShapes],
      isolated: false,
    };
  }
}

function getNumericShapeTypeFromEnum(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}
