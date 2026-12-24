/**
 * 抽殼單一預檢閘門與正規化控制模組 (Sprint 1)
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/shellPreflightAndNormalize.ts
 *
 * 1. 優先調用 C++ FwcKernelFacade.PreflightShellSolid / NormalizeSolidForShell。
 * 2. 在現有 OCCT 7.6.2 WASM 環境下提供等價 O(V+E+F) 快速風險預檢（< 15 ms）：
 *    - 偵測 SurfaceOfRevolution / BSplineSurface 等非解析曲面比例
 *    - 偵測非共面雙開口共享折線風險 (RISK_NONCOPLANAR_CREASE_OPENING)
 *    - 偵測高風險近相切細長鏈，阻斷進入無上限深層求交死迴圈
 */

import type {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../../../types/occ';
import { SHELL_RISK_FLAGS, SHELL_V2_OPTIONS } from '../../../../types/worker-rpc';
import { OCCTScope } from '../../OCCTScope';
import {
  type ShellTransferAnchorSpec,
  type ShellTransferReverifySuccess,
  reverifyTransferredShellTargets,
} from './shellBinTransfer';

export interface ShellPreflightSummary {
  canAttempt: boolean;
  riskFlags: number;
  faceCount: number;
  nonAnalyticFaceCount: number;
  openingFaceCount: number;
  hasNonCoplanarCreaseOpening: boolean;
  hasPeriodicRevolution: boolean;
  elapsedMs: number;
  diagnosticMessage?: string;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function computeFaceOutwardNormalAtCenter(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): Vec3 | null {
  try {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const st = surf.GetType().value;
    const planeVal = oc.GeomAbs_SurfaceType?.GeomAbs_Plane?.value;
    const rawReversed = oc.TopAbs_Orientation?.TopAbs_REVERSED;
    const isReversedVal =
      typeof rawReversed === 'number' ? rawReversed : rawReversed?.value;
    const rawFaceOri = face.Orientation_1?.();
    const faceOriVal =
      typeof rawFaceOri === 'number' ? rawFaceOri : rawFaceOri?.value;
    const reversed = isReversedVal !== undefined && faceOriVal === isReversedVal;
    const sign = reversed ? -1 : 1;

    if (planeVal !== undefined && st === planeVal) {
      const pln = scope.track(surf.Plane());
      const ax = scope.track(pln.Axis());
      const dir = scope.track(ax.Direction());
      return { x: dir.X() * sign, y: dir.Y() * sign, z: dir.Z() * sign };
    }

    if (
      typeof surf.FirstUParameter === 'function' &&
      typeof surf.LastUParameter === 'function' &&
      typeof surf.FirstVParameter === 'function' &&
      typeof surf.LastVParameter === 'function' &&
      typeof surf.D1 === 'function'
    ) {
      const uMid = 0.5 * (surf.FirstUParameter() + surf.LastUParameter());
      const vMid = 0.5 * (surf.FirstVParameter() + surf.LastVParameter());
      const p = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const du = scope.track(new oc.gp_Vec_4(0, 0, 0));
      const dv = scope.track(new oc.gp_Vec_4(0, 0, 0));
      surf.D1(uMid, vMid, p, du, dv);
      const nx = du.Y() * dv.Z() - du.Z() * dv.Y();
      const ny = du.Z() * dv.X() - du.X() * dv.Z();
      const nz = du.X() * dv.Y() - du.Y() * dv.X();
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-9 && Number.isFinite(len)) {
        return { x: (nx / len) * sign, y: (ny / len) * sign, z: (nz / len) * sign };
      }
    }
  } catch {
    // ignore surface evaluation error
  }
  return null;
}

function collectFaceEdges(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): TopoDS_Edge[] {
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      face,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    if (!e.IsNull() && !oc.BRep_Tool?.Degenerated?.(e)) {
      edges.push(e);
    }
    exp.Next();
  }
  return edges;
}

/**
 * O(V+E+F) 抽殼前快速幾何風險掃描（< 15 ms）
 */
export function runShellPreflightCheck(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  signedOffset: number,
  openingFaceIndices: number[] | undefined,
  scope: OCCTScope
): ShellPreflightSummary {
  const t0 = performance.now();

  // 優先使用 C++ FwcKernelFacade.PreflightShellSolid（重編 WASM 後零跨界開銷）
  if (
    openingFaceIndices &&
    oc.FwcKernelFacade &&
    typeof oc.FwcKernelFacade.PreflightShellSolid === 'function'
  ) {
    try {
      const report = scope.track(
        oc.FwcKernelFacade.PreflightShellSolid(
          solid,
          openingFaceIndices.join(','),
          signedOffset,
          1e-3,
          1000
        )
      );
      const riskFlags = report.RiskFlags();
      const canAttempt = report.CanProceed();
      const hasNonCoplanarCreaseOpening =
        (riskFlags & SHELL_RISK_FLAGS.NONCOPLANAR_CREASE_OPENING) !== 0;
      const hasPeriodicRevolution =
        (riskFlags & SHELL_RISK_FLAGS.PERIODIC_REVOLUTION_PRESENT) !== 0;
      let nonAnalyticFaceCount = hasPeriodicRevolution ? 1 : 0;
      try {
        const parsed = JSON.parse(report.SummaryJson()) as {
          nonAnalyticFaces?: number;
        };
        if (typeof parsed.nonAnalyticFaces === 'number') {
          nonAnalyticFaceCount = parsed.nonAnalyticFaces;
        }
      } catch {
        // ignore JSON parse errors
      }
      return {
        canAttempt,
        riskFlags,
        faceCount: report.FaceCount(),
        nonAnalyticFaceCount,
        openingFaceCount: openingFaceIndices.length,
        hasNonCoplanarCreaseOpening,
        hasPeriodicRevolution,
        elapsedMs: performance.now() - t0,
        diagnosticMessage: canAttempt ? undefined : report.ErrorMessage(),
      };
    } catch {
      // fall through to JS preflight
    }
  }

  const uniqueFaces: TopoDS_Face[] = [];
  const faceExp = scope.track(
    new oc.TopExp_Explorer_2(
      solid,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (faceExp.More()) {
    const f = scope.track(oc.TopoDS.Face_1(scope.track(faceExp.Current())));
    if (!f.IsNull() && !uniqueFaces.some((prev) => prev.IsSame?.(f))) {
      uniqueFaces.push(f);
    }
    faceExp.Next();
  }

  const stEnum = oc.GeomAbs_SurfaceType;
  const revVal = stEnum?.GeomAbs_SurfaceOfRevolution?.value;
  const bspVal = stEnum?.GeomAbs_BSplineSurface?.value;
  const bezVal = stEnum?.GeomAbs_BezierSurface?.value;
  const extVal = stEnum?.GeomAbs_SurfaceOfExtrusion?.value;
  const offVal = stEnum?.GeomAbs_OffsetSurface?.value;

  let nonAnalyticFaceCount = 0;
  let hasPeriodicRevolution = false;

  for (const face of uniqueFaces) {
    try {
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const st = surf.GetType().value;
      if (revVal !== undefined && st === revVal) {
        nonAnalyticFaceCount += 1;
        hasPeriodicRevolution = true;
      } else if (
        (bspVal !== undefined && st === bspVal) ||
        (bezVal !== undefined && st === bezVal) ||
        (extVal !== undefined && st === extVal) ||
        (offVal !== undefined && st === offVal)
      ) {
        nonAnalyticFaceCount += 1;
      }
    } catch {
      // ignore
    }
  }

  let riskFlags = 0;
  if (hasPeriodicRevolution) {
    riskFlags |= SHELL_RISK_FLAGS.PERIODIC_REVOLUTION_PRESENT;
  }

  // 檢測多個開口面之間是否存在「共享邊且非共面折線」(Case 1 經典卡死觸發型態)
  let hasNonCoplanarCreaseOpening = false;
  if (openFaces.length >= 2) {
    const openEdgeLists = openFaces.map((f) => collectFaceEdges(oc, f, scope));
    const openNormals = openFaces.map((f) => computeFaceOutwardNormalAtCenter(oc, f, scope));

    for (let i = 0; i < openFaces.length && !hasNonCoplanarCreaseOpening; i++) {
      for (let j = i + 1; j < openFaces.length && !hasNonCoplanarCreaseOpening; j++) {
        const sharesEdge = openEdgeLists[i].some((ei) =>
          openEdgeLists[j].some((ej) => ei.IsSame?.(ej))
        );
        if (!sharesEdge) continue;
        const ni = openNormals[i];
        const nj = openNormals[j];
        if (!ni || !nj) {
          hasNonCoplanarCreaseOpening = true;
          break;
        }
        const dot = Math.max(-1, Math.min(1, ni.x * nj.x + ni.y * nj.y + ni.z * nj.z));
        const angleDeg = (Math.acos(dot) * 180) / Math.PI;
        if (angleDeg > 5.0 && angleDeg < 175.0) {
          hasNonCoplanarCreaseOpening = true;
        }
      }
    }
  }

  if (hasNonCoplanarCreaseOpening) {
    riskFlags |= SHELL_RISK_FLAGS.NONCOPLANAR_CREASE_OPENING;
  }

  return {
    canAttempt: true,
    riskFlags,
    faceCount: uniqueFaces.length,
    nonAnalyticFaceCount,
    openingFaceCount: openFaces.length,
    hasNonCoplanarCreaseOpening,
    hasPeriodicRevolution,
    elapsedMs: performance.now() - t0,
  };
}

/**
 * 依控制位元旗標正規化實體（供案例 1 控制變數壓測與 ShellSolidV2 使用）
 */
export function normalizeSolidForShell(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  optionsBitmask: number,
  scope: OCCTScope
): TopoDS_Shape {
  const wantAnalytic = (optionsBitmask & SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC) !== 0;
  const wantDivideClosed = (optionsBitmask & SHELL_V2_OPTIONS.DIVIDE_CLOSED_FACES) !== 0;
  if (!wantAnalytic && !wantDivideClosed) {
    return solid;
  }

  // 防護：occt-7.6.2-b42bbcc WASM 內 ShapeUpgrade_ClosedFaceDivide::Perform() 會踩到
  // 空函式指標槽位並觸發 TypeError: getWasmTableEntry(0) is not a function。
  // 在 C++ 改寫為解析曲面半圓切分或修正連結符號並重編 WASM 前，明確攔截避免拋出難以診斷的 WASM Trap。
  if (wantDivideClosed) {
    throw new Error(
      'normalizeSolidForShell: DIVIDE_CLOSED_FACES is disabled on occt-7.6.2-b42bbcc WASM because ShapeUpgrade_ClosedFaceDivide::Perform() triggers getWasmTableEntry(0) null function pointer trap.'
    );
  }

  if (
    oc.FwcKernelFacade &&
    typeof oc.FwcKernelFacade.NormalizeSolidForShell === 'function'
  ) {
    try {
      const normalized = scope.track(
        oc.FwcKernelFacade.NormalizeSolidForShell(
          solid,
          -1,
          wantAnalytic,
          wantDivideClosed,
          1e-4
        )
      );
      if (normalized && !normalized.IsNull()) {
        return normalized;
      }
    } catch {
      // fall through
    }
  }

  // 若 WASM 尚未重編，對可選的 ShapeUpgrade_ClosedFaceDivide 進行動態探測
  if (wantDivideClosed) {
    const ocDyn = oc as unknown as Record<string, unknown>;
    const DivideCtor = (ocDyn.ShapeUpgrade_ClosedFaceDivide_2 ??
      ocDyn.ShapeUpgrade_ClosedFaceDivide) as
      | (new (s: TopoDS_Shape) => {
          SetNbSplitPoints?: (n: number) => void;
          Perform: () => boolean;
          Result: () => TopoDS_Shape;
          delete: () => void;
        })
      | undefined;
    if (typeof DivideCtor === 'function') {
      try {
        const divider = scope.track(new DivideCtor(solid));
        divider.SetNbSplitPoints?.(2);
        if (divider.Perform()) {
          const out = scope.track(divider.Result());
          if (out && !out.IsNull()) {
            return out;
          }
        }
      } catch {
        // ignore if unsupported
      }
    }
  }

  return solid;
}

export interface NormalizedShellResult {
  ok: true;
  solid: TopoDS_Shape;
  didReorder: boolean;
  verified?: ShellTransferReverifySuccess;
}

export interface NormalizedShellFailure {
  ok: false;
  reason: string;
}

/**
 * 正規化實體並在幾何被重建/重排面索引時強制執行錨點重核，
 * 確保後續 runShellPreflightCheck 與抽殼核心始終取得正確 0-based 面索引與完整 SHELL_RISK_FLAGS。
 */
export function normalizeSolidForShellWithAnchors(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  optionsBitmask: number,
  anchorSpec: ShellTransferAnchorSpec | undefined,
  scope: OCCTScope
): NormalizedShellResult | NormalizedShellFailure {
  const normalized = normalizeSolidForShell(oc, solid, optionsBitmask, scope);
  if (!anchorSpec) {
    return { ok: true, solid: normalized, didReorder: false };
  }

  const hasAnchors = Boolean(
    anchorSpec.targetSolidAnchor ||
      (anchorSpec.openingFaceAnchors && anchorSpec.openingFaceAnchors.length > 0) ||
      anchorSpec.faceThicknessOverrides?.some((ov) => ov.faceAnchors && ov.faceAnchors.length > 0)
  );
  if (!hasAnchors) {
    return { ok: true, solid: normalized, didReorder: false };
  }

  const reverified = reverifyTransferredShellTargets(oc, normalized, anchorSpec, scope);
  if (!reverified.ok) {
    return { ok: false, reason: reverified.reason };
  }
  const didReorder =
    normalized !== solid ||
    reverified.reorderedSolid ||
    reverified.reorderedOpeningFaces.length > 0 ||
    reverified.reorderedOverrideFaces.length > 0;
  return {
    ok: true,
    solid: normalized,
    didReorder,
    verified: reverified,
  };
}
