/**
 * 閉合殼層外／內腔包覆分析與實體組裝共用輔助模組
 * File: FreeWebCad/src/workers/cad/operations/shellAssembly.ts
 *
 * 解決既有 BRepBuilderAPI_MakeSolid_3 僅能取單一外殼、在多殼中空實體或
 * 切分多實體情境下靜默丟棄內腔或次要實體之問題。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Shell,
  gp_Pnt,
} from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';
import {
  collectFaces,
  orientAllSolids,
  computeSolidCentroid,
} from './makeSurfaceOps';

interface ShellAnalysis {
  shell: TopoDS_Shell;
  shellShape: TopoDS_Shape;
  standaloneSolid: TopoDS_Shape;
  absVolume: number;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  interiorPoint: gp_Pnt | null;
}

function getNumericEnum(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function computeSignedSolidMass(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const gp = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, gp, true, false, false);
  return gp.Mass();
}

function computeShapeBBoxBounds(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { min: [number, number, number]; max: [number, number, number] } {
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  const pMin = scope.track(box.CornerMin());
  const pMax = scope.track(box.CornerMax());
  return {
    min: [pMin.X(), pMin.Y(), pMin.Z()],
    max: [pMax.X(), pMax.Y(), pMax.Z()],
  };
}

function isPointInsideSolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  pt: gp_Pnt,
  scope: OCCTScope
): boolean {
  if (typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' || !oc.TopAbs_State) {
    return false;
  }
  const inVal = getNumericEnum(oc.TopAbs_State.TopAbs_IN);
  const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(solid));
  cls.Perform(pt, 1e-6);
  const stateVal = getNumericEnum(cls.State());
  return inVal !== undefined && stateVal === inVal;
}

function findInteriorPointForSolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  bbox: { min: [number, number, number]; max: [number, number, number] },
  scope: OCCTScope
): gp_Pnt | null {
  const { centroid } = computeSolidCentroid(oc, solid, scope);
  const centroidPt = scope.track(new oc.gp_Pnt_3(centroid.x, centroid.y, centroid.z));
  if (isPointInsideSolid(oc, solid, centroidPt, scope)) {
    return centroidPt;
  }

  const bboxCenter = scope.track(
    new oc.gp_Pnt_3(
      0.5 * (bbox.min[0] + bbox.max[0]),
      0.5 * (bbox.min[1] + bbox.max[1]),
      0.5 * (bbox.min[2] + bbox.max[2])
    )
  );
  if (isPointInsideSolid(oc, solid, bboxCenter, scope)) {
    return bboxCenter;
  }

  // 非凸內腔兜底：沿面法向往內探測一組微小步距尋找保證落於實體內部之取樣點
  const span = Math.max(
    bbox.max[0] - bbox.min[0],
    bbox.max[1] - bbox.min[1],
    bbox.max[2] - bbox.min[2],
    1e-3
  );
  const faces = collectFaces(oc, solid, scope);
  for (const face of faces) {
    try {
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      if (
        !surf.FirstUParameter ||
        !surf.LastUParameter ||
        !surf.FirstVParameter ||
        !surf.LastVParameter ||
        !surf.Value
      ) {
        continue;
      }
      const uMin = surf.FirstUParameter();
      const uMax = surf.LastUParameter();
      const vMin = surf.FirstVParameter();
      const vMax = surf.LastVParameter();
      if (!Number.isFinite(uMin) || !Number.isFinite(uMax) || !Number.isFinite(vMin) || !Number.isFinite(vMax)) {
        continue;
      }
      const uMid = 0.5 * (uMin + uMax);
      const vMid = 0.5 * (vMin + vMax);
      const du = Math.max(1e-5, (uMax - uMin) * 1e-3);
      const dv = Math.max(1e-5, (vMax - vMin) * 1e-3);
      const p0 = scope.track(surf.Value(uMid, vMid));
      const pu = scope.track(surf.Value(Math.min(uMax, uMid + du), vMid));
      const pv = scope.track(surf.Value(uMid, Math.min(vMax, vMid + dv)));
      const ax = pu.X() - p0.X();
      const ay = pu.Y() - p0.Y();
      const az = pu.Z() - p0.Z();
      const bx = pv.X() - p0.X();
      const by = pv.Y() - p0.Y();
      const bz = pv.Z() - p0.Z();
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen <= 1e-12) continue;

      const stepSizes = [span * 0.02, span * 0.005, span * 0.1, 1e-2];
      for (const h of stepSizes) {
        for (const sign of [-1, 1]) {
          const probe = scope.track(
            new oc.gp_Pnt_3(
              p0.X() + (sign * h * nx) / nLen,
              p0.Y() + (sign * h * ny) / nLen,
              p0.Z() + (sign * h * nz) / nLen
            )
          );
          if (isPointInsideSolid(oc, solid, probe, scope)) {
            return probe;
          }
        }
      }
    } catch {
      // 略過退化面繼續探測
    }
  }

  return null;
}

function bboxEncloses(
  outer: ShellAnalysis,
  inner: ShellAnalysis,
  tol: number = 1e-3
): boolean {
  return (
    outer.bboxMin[0] <= inner.bboxMin[0] + tol &&
    outer.bboxMin[1] <= inner.bboxMin[1] + tol &&
    outer.bboxMin[2] <= inner.bboxMin[2] + tol &&
    outer.bboxMax[0] >= inner.bboxMax[0] - tol &&
    outer.bboxMax[1] >= inner.bboxMax[1] - tol &&
    outer.bboxMax[2] >= inner.bboxMax[2] - tol
  );
}

/**
 * 將多個閉合殼層依空間包覆深度組裝為一個或多個有效實體（保留中空內腔與切分多實體）。
 * 回傳值為未納入 caller scope 的實體陣列（呼叫端須自行負責後續保留或 track 釋放）。
 */
export function assembleSolidsFromClosedShells(
  oc: OpenCascadeInstance,
  shellShapes: TopoDS_Shape[],
  callerScope?: OCCTScope
): TopoDS_Shape[] {
  void callerScope;
  if (shellShapes.length === 0 || typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function') {
    return [];
  }

  const workScope = new OCCTScope();
  try {
    const analyses: ShellAnalysis[] = [];
    for (const shShape of shellShapes) {
      if (!shShape || shShape.IsNull()) continue;
      try {
        const sh = workScope.track(oc.TopoDS.Shell_1(shShape));
        const mk = workScope.track(new oc.BRepBuilderAPI_MakeSolid_3(sh));
        if (!mk.IsDone()) continue;
        const solid = workScope.track(mk.Shape());
        if (!solid || solid.IsNull()) continue;
        orientAllSolids(oc, solid, workScope);
        const absVol = Math.abs(computeSignedSolidMass(oc, solid, workScope));
        if (!Number.isFinite(absVol) || absVol <= 1e-9) continue;
        const bbox = computeShapeBBoxBounds(oc, solid, workScope);
        const interiorPoint = findInteriorPointForSolid(oc, solid, bbox, workScope);
        analyses.push({
          shell: sh,
          shellShape: shShape,
          standaloneSolid: solid,
          absVolume: absVol,
          bboxMin: bbox.min,
          bboxMax: bbox.max,
          interiorPoint,
        });
      } catch {
        // 略過無法構成有效封閉實體之開放殼層
      }
    }

    if (analyses.length === 0) {
      return [];
    }

    if (analyses.length === 1) {
      const onlySolid = analyses[0].standaloneSolid;
      workScope.untrack(onlySolid);
      return [onlySolid];
    }

    // 依體積由大至小排序以判定包覆層級 (depth=0/偶數為實體外殼；depth=奇數為直接包覆父層之內腔殼)
    analyses.sort((a, b) => b.absVolume - a.absVolume);

    const parentIdx: number[] = new Array(analyses.length).fill(-1);
    const depth: number[] = new Array(analyses.length).fill(0);

    for (let i = 1; i < analyses.length; i++) {
      const child = analyses[i];
      if (!child.interiorPoint) continue;
      // 由最接近自己的小外殼往上找直接包覆父層
      for (let j = i - 1; j >= 0; j--) {
        const candidateParent = analyses[j];
        if (candidateParent.absVolume <= child.absVolume * (1 + 1e-6)) continue;
        if (!bboxEncloses(candidateParent, child)) continue;
        if (isPointInsideSolid(oc, candidateParent.standaloneSolid, child.interiorPoint, workScope)) {
          parentIdx[i] = j;
          depth[i] = depth[j] + 1;
          break;
        }
      }
    }

    const cavityMap = new Map<number, ShellAnalysis[]>();
    const outerIndices: number[] = [];
    for (let i = 0; i < analyses.length; i++) {
      if (depth[i] % 2 === 0) {
        outerIndices.push(i);
      } else {
        const pid = parentIdx[i];
        const list = cavityMap.get(pid) ?? [];
        list.push(analyses[i]);
        cavityMap.set(pid, list);
      }
    }

    const builtSolids: TopoDS_Shape[] = [];
    for (const outerIdx of outerIndices) {
      const outer = analyses[outerIdx];
      const cavities = cavityMap.get(outerIdx) ?? [];

      if (
        cavities.length === 0 ||
        typeof oc.BRepBuilderAPI_MakeSolid_1 !== 'function'
      ) {
        workScope.untrack(outer.standaloneSolid);
        builtSolids.push(outer.standaloneSolid);
        continue;
      }

      // 依實機 WASM 驗證：逐腔測試原方向與反轉方向，取 BRepCheck 有效且總體積嚴格下降之合法組裝
      let currentShells: TopoDS_Shell[] = [outer.shell];
      let currentVol = outer.absVolume;
      let currentSolid: TopoDS_Shape = outer.standaloneSolid;

      for (const cav of cavities) {
        const reversedCav = cav.shell.Reversed
          ? workScope.track(oc.TopoDS.Shell_1(workScope.track(cav.shell.Reversed())))
          : null;
        const candidates = reversedCav ? [cav.shell, reversedCav] : [cav.shell];

        let accepted = false;
        for (const candCavShell of candidates) {
          try {
            const mk = workScope.track(new oc.BRepBuilderAPI_MakeSolid_1());
            if (typeof mk.Add !== 'function') break;
            for (const s of currentShells) {
              mk.Add(s);
            }
            mk.Add(candCavShell);
            if (!mk.IsDone()) continue;
            const built = workScope.track(mk.Solid());
            if (!built || built.IsNull()) continue;
            orientAllSolids(oc, built, workScope);
            const builtVol = computeSignedSolidMass(oc, built, workScope);
            const chk = workScope.track(new oc.BRepCheck_Analyzer(built, true));
            if (
              chk.IsValid_1(built) &&
              Number.isFinite(builtVol) &&
              builtVol > 1e-9 &&
              builtVol < currentVol - 1e-6
            ) {
              currentShells = [...currentShells, candCavShell];
              currentVol = builtVol;
              currentSolid = built;
              accepted = true;
              break;
            }
          } catch {
            // 嘗試另一殼方向
          }
        }
        if (!accepted) {
          // 若任一內腔與外殼存在不合法干涉無法併入，維持前一個有效實體，不強行毀損外殼
          continue;
        }
      }

      workScope.untrack(currentSolid);
      builtSolids.push(currentSolid);
    }

    return builtSolids;
  } finally {
    workScope.dispose();
  }
}

export function collectUniqueShellsFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const shells: TopoDS_Shape[] = [];
  if (!shape || shape.IsNull()) return shells;

  const shellEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SHELL);
  const shapeType = getNumericEnum(shape.ShapeType?.());
  if (shellEnum !== undefined && shapeType === shellEnum) {
    shells.push(shape);
    return shells;
  }

  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!shells.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur))) {
      shells.push(cur);
    }
    exp.Next();
  }
  return shells;
}

export function combineSolidsIntoShape(
  oc: OpenCascadeInstance,
  solids: TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Shape | null {
  const valid = solids.filter((s) => s && !s.IsNull());
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];

  const rec = oc as unknown as Record<string, unknown>;
  const BuilderCtor = (rec.BRep_Builder_1 ?? rec.BRep_Builder) as
    | (new () => {
        MakeCompound: (c: TopoDS_Shape) => void;
        Add: (c: TopoDS_Shape, s: TopoDS_Shape) => void;
        delete: () => void;
      })
    | undefined;
  const CompoundCtor = (rec.TopoDS_Compound_1 ?? rec.TopoDS_Compound) as
    | (new () => TopoDS_Shape)
    | undefined;
  if (typeof BuilderCtor !== 'function' || typeof CompoundCtor !== 'function') {
    return valid[0];
  }

  const builder = scope.track(new BuilderCtor());
  const comp = scope.track(new CompoundCtor());
  builder.MakeCompound(comp);
  for (const s of valid) {
    builder.Add(comp, s);
  }
  scope.untrack(comp);
  return comp;
}
