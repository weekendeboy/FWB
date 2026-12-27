---
name: occt-boolean-fillet-debugging
description: >-
  Debugging cheatsheet and geometric invariants for OCCT 7.6.2 Boolean
  UnifySameDomain, Shell (MakeThickSolidByJoin / multi-thickness), STEP
  export copy safety, hybrid BSpline fillet recovery, seam-split BSpline
  fillet merging (mergeSeamSplitBSplineFilletFaces), and long Vitest OCCT
  runs in FreeWebCAD. Use when investigating split BSpline edges/faces,
  collapsed unions, shell face-count drops, STEP mutation, OFFSET_SURFACE
  STEP round-trip drift, STEP tessellation recovery, or OCCT timeouts.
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
  - `oc.BRepLib.SameParameter_1(edge, forced)` is a **2-argument** overload
    expecting a `TopoDS_Edge` (passing `TopoDS_Shape` throws `Expected null or
    instance of TopoDS_Edge`). For whole shapes use the **3-argument**
    `oc.BRepLib.SameParameter_3(shape, tol, forced)` (note: `SameParameter_2`
    expects 4 args). Always pair with `ShapeFix_Shape_2` fallback (`0.1 mm`).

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

## 10. Bounded `ShellSolidV2Shape` Probing, `BRepOffset` Failure Modes & Embind Gaps

- **Always probe offsets with a soft deadline**: Prefer
  `oc.FwcKernelFacade.ShellSolidV2Shape(inputSolid, openingFaceIndicesCsv, signedOffset, closingTol, deadlineMs, optionsBitmask)`
  (where `optionsBitmask` bits are `1=optNorm`, `2=optDivide/DIVIDE_CLOSED_FACES`,
  `4=optPackBin`, `8=optPreflightOnly`; e.g., `deadlineMs = 2800–10000`, `optionsBitmask = 0`)
  over unbounded `BRepOffsetAPI_MakeOffsetShape.PerformByJoin(..., GeomAbs_Intersection)`,
  which can hang `> 120s` in WASM (and emits bbox runaway `±1e7` on open shells).
- **`tryOffsetShape` deadline & observability (`thickSolidMultiThickness.ts`)**:
  `tryOffsetShape` now routes through `FwcKernelFacade.OffsetShapeWithDeadline`
  (falling back to legacy JS when unavailable), logging structured failure
  reason, `status`, `timedOut`, and `elapsedMs` with an outer budget guard.
- **Known WASM traps in `occt-7.6.2-b42bbcc` (`prebuilt-image`)**:
  - `ShapeUpgrade_ClosedFaceDivide::Perform()` (`SHELL_V2_OPTIONS.DIVIDE_CLOSED_FACES`,
    bit `2`) traps with `getWasmTableEntry(0)` even on a clean cylinder;
    production callers keep it disabled and `shellPreflightAndNormalize.ts`
    throws explicitly if set.
  - Opening a `BSpline` side-fill face (`OPEN_F4/F5` in `301-2`) in
    `ShellSolidV2Shape` throws `NCollection_DataMap::Find` (`code: -6`).
  - Opening a `GeomAbs_SurfaceOfRevolution` face (`OPEN_F6` in `301-2`) in
    `ShellSolidV2Shape` can trap with
    `RuntimeError: null function or function signature mismatch`.
  - `ShellSolidV2Shape` intentionally returns an empty `TopoDS_Shape()` on
    `statusCode: -5` (`!valid`).
- **Facade-wrapped vs raw Embind bindings (`occt-7.6.2-2947da0`)**:
  `BOPAlgo_MakerVolume`, `ShapeFix_Solid`, `ShapeFix_Shell`,
  `ShapeAnalysis_FreeBounds`, and `BRepCheck_Analyzer::Result` are now exposed
  through Sprint 2 `FwcKernelFacade` helpers (`BuildVolumeFromFaces`,
  `BuildOffsetCavityVolume`, `HealShellOrSolid`, `InspectShapeDiagnostics`)
  rather than raw Embind classes. For direct checks use `IsValid_2()` (0-arg)
  or `IsValid_1(subShape)` (1-arg). `DIVIDE_CLOSED_FACES` / `OPEN_F6_Rev` are
  guarded in C++ to return safe status codes instead of trapping WASM.
- **Silent detached islands in `MakeOffsetShape(Arc)`**: A pure offset can
  report `BRepCheck.IsValid_2() === true` while leaving a drafted face
  disconnected as an extra closed boundary loop (e.g., `308-3` `Face #22` 25°
  cone detached as `LOOP#2`: 3 loops vs 2 outer loops). Always count free-edge
  loops via edge-to-face incidence when evaluating pure-offset cavities.
- **Closed multi-thickness failure vs single-face `PerformBySimple`**: On
  mixed `BSpline` + `Torus` + `SurfaceOfRevolution` closed solids (e.g.,
  `301-2` `shell-3-5`), `ShellSolidV2Shape` fails with `code: -6`
  (`BRepAlgo_Image::FirstImageFrom`) even at `-1 mm`, whereas offsetting the
  10 cavity faces individually via `PerformBySimple` succeeds in `~53.2 ms`
  (`10/10 valid`). Note that those 10 offset faces are **untrimmed/unsewn**
  (input starting point for a Sprint 2 mutual-trim cavity solver). For
  drafted base + chute parts (e.g., `308-3`), prefer the hybrid C2 flow:
  shell base first, fuse chute, then cut a 2-segment inner cavity split at
  the concave-fillet pinch-out height (`Y ≈ 107.32` for `R2.0018`).

## 11. `orientAllSolids` In-Place Contract, `sewSurfaces` & Lightweight `ReSew` Heal

- **Never change `orientAllSolids(oc, shape, scope): void` return contract**:
  It has 19 in-place call sites across `stepReader.ts` (6), `makeLoft.ts` (1),
  `makePrism.ts` (1), `makeSurfaceOps.ts` (5), `shellAssembly.ts` (2),
  `analyticDraftPrism.ts` (3), and `filletShapeHealer.ts` (1). Dropping a
  returned shape silently regresses `thickenSurface` (`surfaceOpsAndHybrid`)
  with negative volume.
- **Why `sew-solid` produced `orient: 1 (REVERSED)`**:
  When `mass < 0`, `orientAllSolids` directly calls `shape.Reverse()`, which
  flips only the outer `TopoDS_Solid` wrapper (`orient: 1`) without flipping
  the underlying `TopoDS_Shell` (by contrast, `MakeSolid_3` +
  `BRepLib.OrientClosedSolid` alone produced `orient: 0` in the `301-2`
  probe). Downstream `BRepFilletAPI_MakeFillet` strips `orient: 1` back to
  `0`, exposing a negative signed volume. In `sewSurfaces`
  (`makeSurfaceOps.ts`), run `normalizeClosedSolidForward` (collect all
  shells, rebuild via `BRepBuilderAPI_MakeSolid_3` + `Add` for multi-shell +
  `OrientClosedSolid`, fall back to `shells[i].Reversed()`) on the **returned**
  shape.
- **`tryLightweightReSewHeal` (`filletShapeHealer.ts`)**: Before running
  `ShapeFix_Shape_2`, `healFilletedSolidIfInvalid` tries
  `Sewing(1e-3 -> 1e-2)` + `MakeSolid_3` + `OrientClosedSolid`, gated strictly
  on `solids === 1`, `faces === origFaces`, positive volume with drift
  `<= 0.1%`, and `BRepCheck_Analyzer.IsValid_1(shape) === true`. In
  `exam-301-2` on the rebuilt `orient: 0` `SEW_SOLID_ACTUAL`, the `ReSew`
  candidate (`368,333.64`) was rejected (`BRepCheck === false`) and
  `ShapeFix_Shape_2` produced the valid solid (`368,350.21`) — so `ReSew` is a
  zero-drift first attempt and `ShapeFix_Shape_2` must remain as fallback.

## 12. Open-Spine `alreadyAtStart` & PowerShell 5.1 Recursive Search Tip

- **`makeSurfaceSweep` reversed open spines**: `buildSketchPathWire` /
  `orderEdgesIntoSingleSpine` may order an open spine from the opposite end,
  placing a profile physically at `frames[last]`. Checking only `frames[0]`
  triggers `autoAlignProfile` (`planeOrigin -> frames[0]`), shifting the
  profile perpendicular to the spine and tripping `checkSweepCurvatureSafety`
  (`Jacobian <= 0.05`). For open spines (`!isClosedG1`), check both
  `frames[0]` and `frames[last]` requiring both distance tolerance
  (`nearTol = Math.max(1e-2, 0.05 * profLen)`) and normal parallelism
  (`Math.abs(dotVec(srcNormalZ, endFrame.tangent)) > 0.99`), and pass
  `endFrame` as `baseFrame` when matched at the end. **Never** relax
  `Jacobian <= 0.05`.
- **PowerShell 5.1 recursive search**: `Select-String -Path "src\**\*.ts"` only
  searches one subdirectory deep in PS 5.1. Always use
  `Get-ChildItem -Path "src\..." -Recurse -Filter "*.ts" | Select-String -Pattern ...`.

## 13. Closed Multi-Thickness Cavity Solver & `OFFSET_SURFACE(SURFACE_OF_REVOLUTION)` STEP Bug

- **`BuildOffsetCavityVolume` / `BuildVolumeFromFaces` `optionsBitmask = 13`**:
  Disable bit `1` (`strictInsideRefBBox`) — OCCT `BRepBndLib::Add`
  control-polygon inflation falsely rejects valid BSpline/OffsetSurface
  cavities (`status = -5`). Keep `ShapeFix (1) | requireSmallerThanRefVol (4) | orientForward (8) = 13`.
- **NEVER call `HealShellOrSolid(mode=0)` on dual-shell hollow solids**:
  `ShapeFix_Solid` silently drops the inner cavity shell and leaves only the
  outer shell. Use guarded direct hollow assembly (`outerFwd + innerRev` via
  `BRep_Builder.MakeSolid`/`Add`), gated by:
  1. Gate 1: `BRepClass3d_SolidClassifier_2` on true on-face UV samples (`TopAbs_IN`),
  2. Gate 2: `FuzzyBoolean(2 /* COMMON */)` empty-intersection check (`faces=0, edges=0`),
  3. Per-edge benign `inc1Free` audit (`Degenerated || TopAbs_INTERNAL || wireOcc >= 2`
     seam with `closedLoopCount === 0 && openLoopCount === 0`).
- **OCCT 7.6.2 `OFFSET_SURFACE(SURFACE_OF_REVOLUTION)` STEP round-trip bug**:
  `PerformBySimple` wraps `GeomAbs_SurfaceOfRevolution` offsets as
  `Geom_OffsetSurface`. Exporting via `STEPControl_Writer` and re-importing via
  `STEPControl_Reader` blows shared edge tolerances up **126×**
  (`0.086 -> 10.826 mm`), shifts face area (`+55.5 mm²`), and drifts solid
  volume by `~1%` (`-1,345 mm³` in `exam-301-2` Stage 2; SolidWorks ground truth
  `301-2-2.stp` has `0` `OFFSET_SURFACE` entities). `BRepLib.SameParameter_3`
  does **not** fix it.
  - **Fix (`thickSolidMultiThickness.ts`)**: `buildRevolSafeOffsetFacesCompound` +
    `convertOffsetFaceToBSpline` converts only `SurfaceOfRevolution` faces
    producing `Geom_OffsetSurface` into smooth cubic `Geom_BSplineSurface` via
    `GeomAPI_PointsToBSpline_2` + `BRepOffsetAPI_ThruSections(false, false, 1e-4)`
    (`17×13` grid, `pad=0.05`, `~8 ms`; wrap `fit.Curve()` with
    `Handle_Geom_Curve_2(curve.get())`), then passes the compound to
    `BuildVolumeFromFaces` (`optionsBitmask = 13`). This drops `maxEdgeTol` to
    `0.04–0.08 mm` and STEP RT drift from `-1,345 mm³` to `+6–17 mm³`
    (`exam-301-2` Stage 1–4 B-Rep all `< 0.20%`).
- **NEVER globally strip `SURFACE_CURVE` in `stepWriter.ts`**:
  Redirecting all `EDGE_CURVE` references away from `SURFACE_CURVE` regresses
  B-Rep volumes by `+22%` to `+55%`.

## 14. STEP Round-Trip Tessellation Recovery (`tesselate.ts`) & Debug Tips

- **Tier 2 pure-3D-edge rebuild (`recoverNullFaceTriangulation`)**:
  Corrupted 2D PCurves affect both `triHandle.IsNull()` faces (e.g., `301-2`
  Stage 4 `fi: 14`) and non-null under-covered/flipped faces (`coverage < 0.95`
  or `flippedAreaRatio > 0.05` against `BRepGProp_Face_2::Normal`, which already
  incorporates `TopAbs_REVERSED`).
  - Retry Tier 2 with `stripPCurves = true` (`[false, true]` on null faces,
    `[true]` on A2 repairs): extract 3D curves via `BRep_Tool.Curve_2` ->
    `BRepBuilderAPI_MakeEdge_25` (or `Geom_TrimmedCurve` + `Handle_Geom_Curve_2`;
    **never** `scope.track` the raw `Geom_TrimmedCurve` pointer alongside
    `Handle_Geom_Curve_2` to avoid double-free), preserve original edge/vertex
    tolerances, pass `Inside = false` to `BRepBuilderAPI_MakeFace_21`, and run
    `ShapeFix_Face_2(prec=1e-4, maxTol=1e-2)`.
- **Bounded `GeomAbs_OffsetSurface` refinement (`refineCoarseOffsetSurfaceFace`)**:
  Offset faces with `coverage < 0.99` can still drift thousands of `mm³` while
  bypassing the `0.95` repair gate. Re-mesh isolated copies at
  `(max(0.02, lin*0.5), max(0.12, min(ang*0.5, 0.15)))` with triangle-count cap
  (`newNbTri > 4000 && newNbTri > origNbTri * 12`) and coverage/flip guards.
  Do **not** hardcode global fine deflection in `stepReader.ts:loadStepToMesh`
  or blindly switch it to `QUALITY` (coarser on `> 100 mm` parts and masks
  errors through cancellation).
- **`computeTightTrimmedDiagonal`**:
  On unmeshed shapes with spindle tori or inflated control polygons
  (`BRepBndLib.Add` returning `~920 mm` on a `240 mm` part), tighten via
  `BRepBndLib.AddOptimal` + vertex/curve sampling.
- **Fast diagnostic pitfalls**:
  - `faceRanges[].count` in `tesselate.ts` is **already triangle count**
    (`nbTriangles`), NOT index count — never divide by `3`.
  - For slow Stage 4 STEP round-trip tessellation bugs (`~150 s` DAG rebuild),
    write `stepBytes` once to `<artifactDir>/scratch/*.stp` and iterate on the
    saved STEP file in `< 8 s`.

## 15. Closed-U Loft Offset Refit, Trimmed Closure & Guided-Loft BRepCheck Heal

- **`tryRefitClosedUFaceToC2BSpline` (`makeSurface.ts`)**:
  - Shifting periodic U-sampling by `uShift = 0.25` moves the seam off the
    `Z = 0` symmetry plane (preventing `301-3` boss-root splitting & `flippedTriangleCount`
    spikes), **but** if applied to simple low-density 3-section closed lofts
    (e.g., `302-1`), it moves the seam onto side deboss cuts (`Z = ±36.5`),
    yielding `solids: 0`.
  - Always gate the closed-U C2 refit with `isHighComplexityBSplineFace`
    (`nbU > 20 && nbV > 20`) so low-density closed lofts retain native
    `Geom_OffsetSurface`, while dense guided lofts (`51 × 57`) get the shifted
    C2 refit.
- **Trimmed-face closure check before `ExtendFace` (`makePrism.ts`)**:
  - Never rely on untrimmed `BRepAdaptor_Surface_2(face, false)` +
    `IsUClosed()`/`IsVClosed()` to skip `ExtendFace`. Partial analytic patches
    (e.g., `301-1` `shellCeiling` torus patch) report closed on the underlying
    surface and silently skip extension (`feat-pocket-47` fails).
  - Read `[u1, u2, v1, v2]` from `restrictBounds = true` and mark an axis
    closed only when both `spanDist > 1e-3` AND `gapDist < 1e-3` on
    `restrictBounds = false`.
- **Guarded `BRepCheck_Analyzer` heal on guided lofts (`guidedLoftPipeline.ts`)**:
  - UI-quantized sketches can pass piercing (`<= 0.001 mm`) and L01 residual
    (`<= 0.05 mm`) yet still fail `BRepCheck_Analyzer` on the `ThruSections`
    solid. On `!IsValid_1(builtShape)`, heal a copy via
    `copyShapeClean(oc, builtShape, apis.hasCopy2, hScope)` (**4 arguments**) →
    `BRepLib.SameParameter_3(copied, 1e-4, true)` → `ShapeFix_Shape_2(1e-4, maxTol=1e-2)`,
    accepting only when `IsValid_1 === true` and volume drift `<= 0.1%`.
- **Datum/Fixture invariants spotted in `301-3`**:
  - In `301-3-1/2.stp`, the back wall at `r = 8.1` spans `[49.924, 51.723]` mm
    (`dBossBack = 50.8` sits centered). A stale short `dBossBack = 49.5` exposes
    a crescent plane splitting `bossRoot` into 2 open half-edges that fail
    native `BRepFilletAPI_MakeFillet` even at `r = 0.5 mm`.
  - `computeOffsetDatumPlane` (`datumAndCurveExecutor.ts`) preserves parent
    `xDir` even when `isReversed = true`; E2E sketches on reversed offset
    planes must not negate 2D `u` coordinates.
