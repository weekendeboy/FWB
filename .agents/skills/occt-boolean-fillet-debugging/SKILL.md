---
name: occt-boolean-fillet-debugging
description: >-
  Debugging cheatsheet and geometric invariants for OCCT 7.6.2 Boolean
  UnifySameDomain, Shell (MakeThickSolidByJoin / multi-thickness), STEP
  export copy safety, hybrid BSpline fillet recovery, seam-split BSpline
  fillet merging (mergeSeamSplitBSplineFilletFaces), and long Vitest OCCT
  runs in FreeWebCAD. Use when investigating split BSpline edges/faces,
  collapsed unions, shell face-count drops, STEP mutation, or OCCT timeouts.
---

# OCCT 7.6.2 Boolean, Shell & Hybrid Fillet Debugging

## 1. `ShapeUpgrade_UnifySameDomain` & `concatBSplines` Invariants

- **Copy-protect & volume-guard**: In OCCT 7.6+, `ShapeUpgrade_UnifySameDomain`
  with relaxed angular tolerance (`1e-4` rad) can mutate inputs or collapse
  curved solids. Always copy via `BRepBuilderAPI_Copy_2`, enforce volume guard
  with strict native tolerance fallback, and avoid adding heavy `BRepCheck_Analyzer`
  inside tight `unifySameDomain` loops (can trigger Emscripten heap growth in
  200-iteration leak tests).
- **Split C1 BSpline edges vs `MakeThickSolidByJoin`**:
  - UI pixel-quantized sketches can leave 2-valent vertices splitting C1 BSpline
    intersection curves (e.g., `301-1` Stage 3 VF1 `10` edges instead of `8`).
  - `unifyBooleanShape` (`booleanToleranceAndCutHealing.ts`) safely merges those
    via `unifyFaces: false, concatBSplines: true` guarded by
    `afterFaces === beforeFaces && afterEdges < beforeEdges && BRepCheck`.
  - **Critical boundary**: Apply `unifyBooleanShape` ONLY on `CUT` operations
    (`booleanCoreExecutor.ts` / `booleanBatchExecutor.ts`). Running
    `concatBSplines: true` on `FUSE` prior to `MakeThickSolidByJoin` (e.g.,
    `301-1` `2.1-hub` -> `2.2-shell`) re-approximates PCurves, degrading Shell
    from `15F` to `10F` and causing ~`0.14 mm³` volume drift.

## 2. `tryHybridFilletRecovery` & OCCT Fixture Discipline

- `tryHybridFilletRecovery` (`filletHybridStageAB.ts`) strictly requires a
  **mixed edge loop**: `singTargetEdges.length > 0` (touching BSpline/Bezier/Offset
  faces, e.g., `R15` concave saddle) AND `regTargetEdges.length > 0` (touching
  analytic faces, e.g., `GeomAbs_Torus`). Converting the entire swept arm to
  BSpline removes `regTargetEdges` and causes early `null` return.
- In OCCT 7.6.2, `BRepOffsetAPI_MakePipe_2` upgrades circular-on-circular sweeps
  to exact analytic `GeomAbs_Torus`. For complex multi-feature regression fixtures,
  construct base geometry through `DAGEngine` (`SWEEP` + `COMMON` + `PAD UP_TO_SURFACE`)
  rather than raw `MakePipe_2` + un-unified `Common` + protruding fixed-height cylinders.

## 3. Running Full 74-File OCCT Suite

- Command (from `FreeWebCad/`):
  `.\node-v24.21.0-win-x64\node.exe .\node_modules\vitest\vitest.mjs --config vitest.occt.config.ts run`
- Expect `~8–15 min` total runtime because `exam-304-2-headless.occt.test.ts`
  takes `~8–14 min` across Stages 1–3. Always inspect active progress logs
  (`manage_task status`) before assuming a worker hang.

## 4. Guided Loft (`> 90°` Bend) & `useUniformKnots` Invariants

- **Minimum-twist loop alignment (`loftSectionAndNormal.ts`)**: Never orient
  section loops against fixed Section 0 normal (`dot(normal, refNormal) < 0`);
  on `> 90°` bends (e.g., handle-to-head transitions) this flips loop direction
  and causes self-intersection. Always align pairwise against `prevLoop` via
  minimum-twist 3D energy + multi-anchor consistency.
- **Monotonic clamped guide intersections (`guidedLoftPipeline.ts`, `sweepFrameAndGuideMath.ts`)**:
  Pre-assemble ordered guide edge chains, enforce `[sMin, sMax]` monotonic
  clamping, reject grazing roots (`minNormalAlignment: 0.15`), and pick the
  nearest valid intersection with exact OCCT curve evaluation fallback.
- **`useUniformKnots = true` prevents `M×N` knot explosion (`cubicSplineHermiteMath.ts`)**:
  Non-uniform chord-length knots in `ThruSections` explode control-point/knot
  counts and stall downstream `BRepOffset_MakeOffset` (`SURFACE_OFFSET`, e.g.
  `69,061` ents / `> 15m` hang). Uniform knots + `SetMaxDegree(3)` keep output
  lightweight (`< 900` ents, `~8s`).
- **Inner fillet & tangent sweep ordering**:
  - Run inner cavity / boss-root fillets (`FilletR3`) **before** any through
    `SweepCut` that breaks the cavity wall, keeping the sweep entry loop clean.
  - Combine coaxial straight bore + curved channel cuts into a single multi-segment
    tangent `SweepCut` (over a solid revolve) rather than hollowing separately,
    eliminating micron-offset crescent planes at the overlap seam.

## 5. Post-Fillet Seam-Split BSpline Face Merge & WASM API Gotchas

- **Oblique fillet transitions & `concatBSplines` scope**: Pre-fillet cylinder
  seam relocation (`trySeamRelocatedFillet`) cannot prevent a vertical cylinder
  seam (`u = const`) from splitting a fillet face when adjacent fillet
  transitions run obliquely around the cylinder; additionally,
  `ShapeUpgrade_UnifySameDomain(..., concatBSplines=true)` merges C1 BSpline
  **edges**, not two `Geom_BSplineSurface` faces.
- **`mergeSeamSplitBSplineFilletFaces` (`filletSeamRelocation.ts`)**: Detect G1
  BSpline face pairs (`dot(nA, nB) > 0.995`) meeting at a cylinder seam
  endpoint, sample cross-section iso-curves via `Geom_BSplineSurface.UIso_1` /
  `VIso_1` + `BRepBuilderAPI_MakeEdge_24`, loft via
  `BRepOffsetAPI_ThruSections(false, false, 1e-4)` (`CheckCompatibility(true)`,
  `SetMaxDegree(3)`), trim with the outer boundary wire + `ShapeFix_Face_2`
  (`FixWireMode = 1`, `FixOrientationMode = 1`), sew into a closed solid, and
  enforce exact `-1` face drop, `BRepCheck_Analyzer`, volume drift `< 0.1%`,
  and `maxTol <= 0.15 mm`.
- **WASM bindings gotchas**:
  - `TColgp_Array2OfPnt` / `TColStd_Array2` are not bound in the custom OCCT
    7.6.2 WASM bundle; use `ThruSections` over `UIso_1`/`VIso_1` edges rather
    than raw pole-array BSpline surface construction.
  - `oc.BRepLib.SameParameter_1(shape, forced)` is a **2-argument** overload
    (`len=2`); passing `(shape, tol, forced)` throws and fails silently if
    wrapped in `try/catch`, leaving `BRepCheck_Analyzer` invalid after face
    replacement/sewing. Always pair with `ShapeFix_Shape_2` fallback (`0.1 mm`).

## 6. Post-Fillet Zero-Area Degenerate BSpline Sliver Removal

- **Singular cusp slivers after `BRepFilletAPI_MakeFillet` / STEP healing**:
  Oblique or corner-converging fillets (e.g., `301-1` Stage 2 `Step 9c-r2` at
  `[14.039, 8.909, 21.884]` or `filletHybridRecovery` `sR15`) can leave a
  microscopic `Geom_BSplineSurface` sliver (`area < 1e-4 mm²`, e.g.,
  `5.59e-7 mm²` with 2 edges shorter than edge tolerance) causing `+1` face.
- **`removeDegenerateZeroAreaFilletFaces` (`filletShapeHealer.ts`, wired via
  `makeFilletChamfer.ts`)**: Strips tiny faces where `nonDegEdgeCount === 0`,
  `maxEdgeLen <= 0.05 mm` (scaled for `< 10 mm` parts), `allEdgesWithinTolerance`,
  or `<= 2` edges with `area < 1e-5 mm²`; rebuilds via tight sewing
  (`1e-3 / 5e-3 / 1e-2`) with adaptive `ShapeFix_FixSmallFace` fallback and 6
  strict guards (`BRepCheck_Analyzer`, solid count, non-tiny face count, volume
  drift `<= 1e-4`, bbox drift `<= 1e-2 mm`, max tolerance guard).
- **Downstream face-count baseline invariant**: Removing pre-existing `0`-area
  slivers on `sR15` (`11 -> 10` faces) means `filletHybridRecovery.occt.test.ts`
  `sR10` cleanly yields `12` faces (`7 hub + 3 R15 + 2 R10`), not `13`.

## 7. STEP Export Copy-Protection & Multi-Thickness Shell Invariants

- **`STEPControl_Writer.Transfer` mutates input shapes (`stepWriter.ts`)**:
  Always copy each exported `TopoDS_Shape` with
  `oc.BRepBuilderAPI_Copy_2(shape, true, false)` before `writer.Transfer`; passing
  a `ShapeRegistry`-cached shape directly can mutate topology/orientation and
  corrupt subsequent volume/BBox reads.
- **Multi-thickness `THICK_SOLID` (`thickSolidMultiThickness.ts`)**: Sort faces
  deterministically (`sortFacesDeterministically`), measure exact vertex spans
  (`computeVertexSortedSpans`, avoiding `Bnd_Box` tolerance padding), prune
  vanishing narrow step faces (`spans[1] <= |offsetDist| + 0.1`) before group
  offsetting, score cavity chunks by `BRepClass3d_SolidClassifier_2` (`TopAbs_IN`),
  and finish with `unifySameDomain(oc, rawHollow, scope, true, true, true)`.

## 8. Headless OCCT Vitest Event-Loop Yielding

- Uninterrupted synchronous `DAGEngine.recomputeDocument` chains blocking Node's
  event loop `> 60s` trigger `Error: [vitest-worker]: Timeout calling
  "onTaskUpdate"` even if assertions pass. Make multi-stage test builders
  `async` and yield `await new Promise((r) => setTimeout(r, 0));` between
  internal probe recomputes.

## 9. `buildAnalyticDraftedPrism` Multi-Loop Isolation & Grazing-Sliver Guard

- **Why multi-loop profiles fail under UI solver variance**:
  Passing outer and inner-hole wires' infinite splitting planes and extended
  cones (`padU`) into a single `BRepAlgoAPI_Splitter_1` lets concentric or
  nearly tangent outer-vs-hole cones (e.g., `302-2` Stage 3 `pad-lug-frame`
  where `f-lug-a-top` and `h2-a` share center `(-23, 27), R=3.5`) graze under
  `~5e-6` `planegcs` tolerance, dropping inner flat walls (`h2-25`,
  `60 -> 59` faces) or splitting `0.003 mm³` corner slivers that trigger
  `BRepAlgoAPI_Fuse_3 produced collapsed union`.
- **Canonical multi-wire & sliver-safe strategy (`analyticDraftPrism.ts`)**:
  1. When a base cap face (`|dot(n, pullDir)| > 0.99` at `tMin`) has `> 1`
     closed wire (`BRepTools.OuterWire` + inner hole wires), extract each loop
     into its own extruded prism (`BRepBuilderAPI_MakeFace_15` +
     `BRepPrimAPI_MakePrism_1` + `orientAllSolids`), draft outer with
     `+draftAngleDeg` and each hole plug (`holePad = min(0.05, H * 0.05)`)
     with `-draftAngleDeg`, then subtract via `cutShapes` + `unifySameDomain`.
  2. Within single-loop splitting, sort `keptEntries` by descending `mass`
     before `fuseShapes`, and guard micro tangent slivers
     (`< Math.min(0.02, totalKeptMass * 5e-4)`) against `collapsed union`
     without skipping significant solids.
