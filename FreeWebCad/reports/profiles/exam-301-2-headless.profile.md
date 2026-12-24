# CAD Kernel Performance Profile — exam-301-2-headless

- Test File: `src/workers/__tests__/exam-301-2-headless.occt.test.ts`
- Generated: `2026-12-24T00:21:22.500Z`
- Wall Duration: **183564.22 ms** (Stage sum: **183562.44 ms**)
- Spans: total **11599** (Stage 6 / Feature 572 / Procedure 1170 / OCCT API 9851)
- Duplicate Candidates: **255** groups, **316** extra calls, wasted inclusive **4704.83 ms** (exclusive **4704.83 ms**)

## 1. Stage 耗時
| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| beforeAll / setup | OK | 529.93 | 529.93 | 0 (0/0) | 0 | 0 |
| 0. Multi-thickness THICK_SOLID unit check (closed box 2mm default + 5mm bottom) | OK | 376.24 | 6.27 | 11 (11/0) | 21 | 148 |
| Stage 1: Surface sweeps + trims + closure sew matches 301-2-1.stp | OK | 5340.62 | 23.14 | 64 (64/0) | 86 | 1088 |
| Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | OK | 33434.27 | 197.95 | 115 (115/0) | 174 | 2331 |
| Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | OK | 32895.95 | 688.01 | 122 (122/0) | 228 | 2412 |
| Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | OK | 110985.43 | 2772.82 | 260 (182/78) | 661 | 3872 |

## 2. Feature 耗時排名 (Top 25)
| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `shell-3-5` | THICK_SOLID | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 41407.54 | 40419.88 | 4 (2/0/0) | 22 | 120 |
| `shell-3-5` | THICK_SOLID | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 18143.16 | 17665.79 | 1 (0/0/0) | 11 | 60 |
| `shell-3-5` | THICK_SOLID | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 12718.37 | 12367.93 | 1 (0/0/0) | 11 | 60 |
| `pocket-valve-keyway` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 6774.68 | 1313.58 | 4 (2/0/0) | 38 | 60 |
| `fillet-outer-r3` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 6130.75 | 389.65 | 2 (0/0/0) | 96 | 106 |
| `fillet-valve-r3` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 5708.84 | 550.65 | 1 (0/0/0) | 14 | 30 |
| `pocket-valve-keyway` | POCKET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 4625.48 | 809.70 | 1 (0/0/0) | 19 | 30 |
| `pad-valve-od` | PAD | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 4125.82 | 35.25 | 4 (2/0/0) | 34 | 52 |
| `surf-side-neg` | SURFACE_FILL | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 4104.63 | 21.19 | 6 (2/0/0) | 36 | 488 |
| `surf-side-pos` | SURFACE_FILL | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 4100.87 | 20.34 | 6 (2/0/0) | 36 | 488 |
| `fillet-nose-r15` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 3861.91 | 348.90 | 5 (2/0/0) | 24 | 78 |
| `surf-side-pos` | SURFACE_FILL | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 3304.54 | 17.13 | 3 (0/0/0) | 27 | 366 |
| `surf-side-neg` | SURFACE_FILL | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 3180.73 | 16.91 | 3 (0/0/0) | 27 | 366 |
| `pocket-holes-d254` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2990.54 | 603.45 | 3 (1/0/0) | 36 | 34 |
| `pocket-valve-cbore` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2551.14 | 368.16 | 4 (2/0/0) | 36 | 34 |
| `fillet-nose-r15` | FILLET | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 2523.18 | 239.06 | 2 (0/0/0) | 16 | 52 |
| `surf-side-pos` | SURFACE_FILL | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2114.19 | 11.07 | 3 (0/0/0) | 27 | 366 |
| `surf-side-neg` | SURFACE_FILL | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2110.31 | 11.50 | 3 (0/0/0) | 27 | 366 |
| `pocket-hole-spout` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2104.40 | 228.70 | 3 (1/0/0) | 36 | 34 |
| `pocket-hole-d6` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 1989.67 | 2.02 | 3 (1/0/0) | 36 | 32 |
| `fuse-boss-r7` | BOOLEAN | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 1688.39 | 2.05 | 3 (1/0/0) | 34 | 160 |
| `pad-valve-od` | PAD | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 1662.95 | 14.24 | 1 (0/0/0) | 17 | 26 |
| `surf-trim-top-sides` | SURFACE_TRIM | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 1658.17 | 18.70 | 8 (2/0/0) | 0 | 444 |
| `fillet-nose-r15` | FILLET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 1638.84 | 141.85 | 2 (0/0/0) | 16 | 52 |
| `surf-trim-top-sides` | SURFACE_TRIM | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 1407.39 | 17.09 | 5 (0/0/0) | 0 | 370 |

## 3. Procedure 耗時排名 (Top 25)
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `DAGEngine.recomputeDocument` | DAG_RECOMPUTE | 23 | 161983.92 | 37.83 | 7042.78 | 46578.62 |
| `executeClassifiedBooleanOp` | BOOLEAN_PIPELINE | 17 | 21593.29 | 28.07 | 1270.19 | 2990.45 |
| `unifySameDomain` | HEALING | 38 | 5992.89 | 48.58 | 157.71 | 1418.03 |
| `tesselateShape` | TESSELLATION | 40 | 5637.56 | 2987.80 | 140.94 | 940.23 |
| `readStepStream` | STEP_IMPORT | 8 | 5198.96 | 98.58 | 649.87 | 1276.97 |
| `tesselateBodyOutputs` | TESSELLATION | 23 | 4791.47 | 2.70 | 208.32 | 940.43 |
| `unifyBooleanShape` | HEALING | 15 | 4480.11 | 8.81 | 298.67 | 460.44 |
| `executeMultiBodyBooleanFeature` | BOOLEAN_PIPELINE | 2 | 1391.68 | 0.69 | 695.84 | 822.58 |
| `tryLocalizedBooleanFuse` | BOOLEAN_PIPELINE | 5 | 1230.70 | 189.92 | 246.14 | 723.84 |
| `finalizeBooleanResult` | HEALING | 17 | 1210.93 | 1.11 | 71.23 | 110.21 |
| `healDegenerateSliverFaces` | HEALING | 17 | 1160.76 | 1131.09 | 68.28 | 105.71 |
| `validateGeometry` | VALIDATION | 23 | 702.14 | 59.68 | 30.53 | 259.31 |
| `exportStepFromShapes` | STEP_EXPORT | 4 | 656.64 | 47.12 | 164.16 | 320.22 |
| `healInvalidBooleanCut` | HEALING | 12 | 621.77 | 8.56 | 51.81 | 99.77 |
| `classifySingleBooleanOutcome` | CLASSIFICATION | 17 | 241.02 | 1.08 | 14.18 | 85.52 |
| `buildSubShapeIndex` | SUBSHAPE_INDEX | 789 | 62.72 | 62.72 | 0.08 | 2.28 |
| `sanitizeInflatedBooleanTolerances` | HEALING | 17 | 46.02 | 46.02 | 2.71 | 6.45 |
| `normalizeInputIfBloated` | HEALING | 34 | 22.27 | 22.27 | 0.66 | 1.89 |
| `stripStrayOpenInternalShells` | HEALING | 17 | 2.49 | 2.49 | 0.15 | 0.65 |
| `filterDegenerateSliverSolids` | HEALING | 29 | 0.93 | 0.93 | 0.03 | 0.19 |
| `detectCrossSolidContact` | VALIDATION | 23 | 0.35 | 0.35 | 0.01 | 0.14 |

## 4. OCCT API 統計
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 282 | 26745.19 | 26745.19 | 94.84 | 726.87 | 61 | 4173.74 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 44 | 16251.62 | 16251.62 | 369.36 | 488.46 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 85 | 11196.29 | 11196.29 | 131.72 | 567.56 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 144 | 8284.33 | 8284.33 | 57.53 | 497.83 | 1 | 284.15 |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 13 | 7683.47 | 7683.47 | 591.04 | 2076.20 | 0 | 0.00 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 10 | 6434.82 | 6434.82 | 643.48 | 2003.67 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 5930 | 5890.77 | 5890.77 | 0.99 | 11.10 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 3 | 3712.45 | 3712.45 | 1237.48 | 1575.91 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 191 | 3066.97 | 3066.97 | 16.06 | 232.90 | 11 | 140.32 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 8 | 2921.73 | 2921.73 | 365.22 | 597.34 | 0 | 0.00 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 8 | 2178.65 | 2178.65 | 272.33 | 654.86 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 19 | 725.08 | 725.08 | 38.16 | 297.72 | 0 | 0.00 |
| `BRepBuilderAPI_Sewing.Perform` | OCCT_SEWING | 182 | 677.93 | 677.93 | 3.73 | 73.45 | 0 | 0.00 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 234 | 408.18 | 408.18 | 1.74 | 32.17 | 3 | 1.75 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 76 | 344.99 | 344.99 | 4.54 | 39.17 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 433 | 322.15 | 322.15 | 0.74 | 8.74 | 67 | 50.43 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 4 | 300.17 | 300.17 | 75.04 | 150.19 | 0 | 0.00 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 4 | 294.61 | 294.61 | 73.65 | 142.81 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.Build` | OCCT_BOOLEAN | 2 | 267.45 | 267.45 | 133.72 | 153.69 | 0 | 0.00 |
| `BRepBndLib.Add` | OCCT_BBOX | 266 | 157.35 | 157.35 | 0.59 | 6.39 | 24 | 37.01 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 12 | 102.86 | 102.86 | 8.57 | 17.69 | 0 | 0.00 |
| `BRepOffsetAPI_MakePipeShell.Build` | OCCT_SWEEP | 38 | 66.78 | 66.78 | 1.76 | 9.37 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 20 | 39.15 | 39.15 | 1.96 | 12.21 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 190 | 33.51 | 33.51 | 0.18 | 3.10 | 95 | 1.81 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 1523 | 25.45 | 25.45 | 0.02 | 0.66 | 0 | 0.00 |
| `BRepAlgoAPI_Section_3` | OCCT_SECTION | 76 | 14.19 | 14.19 | 0.19 | 1.41 | 38 | 13.49 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 52 | 6.22 | 6.22 | 0.12 | 0.66 | 16 | 2.13 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 2 | 3.38 | 3.38 | 1.69 | 1.85 | 0 | 0.00 |

## 5. 重複運算候選清單 (Top 30)
| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| DUP-251 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 609.86 | 609.86 | feat:fillet-valve-r3@1 | FILLET:fillet-valve-r3, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-249 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 515.00 | 515.00 | feat:fillet-outer-r3@2 | FILLET:fillet-outer-r3, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-128 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 426.81 | 426.81 | feat:pocket-valve-keyway@1 | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp, unifySameDomain |
| DUP-133 | DUPLICATE_OCCT_OP | `BRepMesh_IncrementalMesh_2` | 2 (1) | 284.15 | 284.15 | feat:pocket-valve-keyway@1 | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp |
| DUP-243 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 203.06 | 203.06 | feat:pocket-hole-d6@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-247 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 190.69 | 190.69 | feat:pocket-hole-spout@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-236 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 177.54 | 177.54 | feat:pocket-valve-keyway@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-241 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 176.75 | 176.75 | feat:fuse-boss-r7@2 | BOOLEAN:fuse-boss-r7, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-230 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 170.79 | 170.79 | feat:pad-valve-od@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-245 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 169.52 | 169.52 | feat:pocket-holes-d254@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-232 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 155.42 | 155.42 | feat:pocket-valve-cbore@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-226 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 147.56 | 147.56 | feat:shell-3-5@4 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, THICK_SOLID:shell-3-5 |
| DUP-165 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 118.02 | 118.02 | out:OCCT_FILLET#8623@1 | FILLET:fillet-nose-r15 |
| DUP-72 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 109.31 | 109.31 | feat:shell-3-5@1 | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp, THICK_SOLID:shell-3-5 |
| DUP-225 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 91.09 | 91.09 | feat:fillet-nose-r15@7 | FILLET:fillet-nose-r15, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-24 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 85.24 | 85.24 | feat:sew-solid@1 | SURFACE_SEW:sew-solid, Stage 1: Surface sweeps + trims + closure sew matches 301-2-1.stp |
| DUP-59 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 74.13 | 74.13 | out:OCCT_FILLET#3239@1 | FILLET:fillet-nose-r15 |
| DUP-220 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 66.66 | 66.66 | feat:sew-solid@11 | SURFACE_SEW:sew-solid, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-176 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 63.44 | 63.44 | out:OCCT_FILLET#9274@1 | FILLET:fillet-nose-r15 |
| DUP-70 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 58.58 | 58.58 | out:OCCT_FILLET#3890@1 | FILLET:fillet-nose-r15 |
| DUP-56 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 56.34 | 56.34 | feat:sew-solid@3 | SURFACE_SEW:sew-solid |
| DUP-223 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 48.30 | 48.30 | out:OCCT_FILLET#10828@1 | FILLET:fillet-nose-r15 |
| DUP-108 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 48.29 | 48.29 | out:OCCT_FILLET#5860@1 | FILLET:fillet-nose-r15 |
| DUP-119 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 47.93 | 47.93 | out:OCCT_FILLET#6511@1 | FILLET:fillet-nose-r15 |
| DUP-173 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 47.70 | 47.70 | feat:sew-solid@10 | SURFACE_SEW:sew-solid |
| DUP-162 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 47.07 | 47.07 | feat:sew-solid@9 | SURFACE_SEW:sew-solid |
| DUP-152 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 45.29 | 45.29 | feat:sew-solid@8 | SURFACE_SEW:sew-solid |
| DUP-67 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 37.87 | 37.87 | feat:sew-solid@4 | SURFACE_SEW:sew-solid |
| DUP-46 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 35.90 | 35.90 | feat:sew-solid@2 | SURFACE_SEW:sew-solid |
| DUP-95 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 28.81 | 28.81 | feat:sew-solid@5 | SURFACE_SEW:sew-solid |

## 6. Cache 命中統計
| Bucket | Hits | Misses | Total | Hit Rate (%) |
| :--- | ---: | ---: | ---: | ---: |
| `dagFeatureCache` | 78 | 494 | 572 | 13.64% |
| `tipMeshCache` | 0 | 15 | 15 | 0.00% |
| `solidMassCache` | 70 | 100 | 170 | 41.18% |
| `fusePairCheckCache` | 17 | 0 | 17 | 100.00% |

## 7. 最耗時前 20 個程序 (Single Span)
| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |
| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| 1 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 46578.62 | 5.09 | OK |
| 2 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 31744.50 | 2.35 | OK |
| 3 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 23741.17 | 3.85 | OK |
| 4 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 22612.19 | 1.41 | OK |
| 5 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4976.82 | 1.48 | OK |
| 6 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4593.24 | 2.17 | OK |
| 7 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4431.21 | 2.87 | OK |
| 8 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3264.88 | 1.06 | OK |
| 9 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3220.80 | 4.12 | OK |
| 10 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3129.77 | 1.24 | OK |
| 11 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3097.56 | 0.97 | OK |
| 12 | PROCEDURE | `executeClassifiedBooleanOp` | pocket-valve-keyway | booleanCoreExecutor | 2990.45 | 3.23 | OK |
| 13 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 2817.31 | 1.02 | OK |
| 14 | PROCEDURE | `executeClassifiedBooleanOp` | pocket-valve-keyway | booleanCoreExecutor | 2653.12 | 2.85 | OK |
| 15 | PROCEDURE | `executeClassifiedBooleanOp` | pad-valve-od | booleanCoreExecutor | 2098.53 | 0.93 | OK |
| 16 | OCCT_API | `BRepAlgoAPI_Cut.Build` | pocket-valve-keyway | executeClassifiedBooleanOp | 2076.20 | 2076.20 | OK |
| 17 | OCCT_API | `BRepFilletAPI_MakeFillet.Build` | fillet-outer-r3 | FILLET:fillet-outer-r3 | 2003.67 | 2003.67 | OK |
| 18 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 1986.32 | 0.70 | OK |
| 19 | OCCT_API | `BRepAlgoAPI_Cut.Build` | pocket-valve-keyway | executeClassifiedBooleanOp | 1912.15 | 1912.15 | OK |
| 20 | PROCEDURE | `executeClassifiedBooleanOp` | pocket-valve-keyway | booleanCoreExecutor | 1664.46 | 1.76 | OK |

## 8. Feature 上下游呼叫關係 (Top 20)
| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `shell-3-5` | THICK_SOLID | fillet-nose-r15 | pad-valve-od | 72269.07 | buildSubShapeIndex(44) | BRepGProp.VolumeProperties_1(12), BRepMesh_IncrementalMesh_2(8) |
| `pocket-valve-keyway` | POCKET | pocket-valve-cbore, sk-valve-keyway, surf-trim-top-nose | fuse-boss-r7, pad-boss-r7-raw, surf-offset-back-wall | 11400.16 | executeClassifiedBooleanOp(3), unifySameDomain(9) | BRepAlgoAPI_Cut.Build(3), BRepGProp.VolumeProperties_1(30) |
| `surf-side-pos` | SURFACE_FILL | sk-base-r122-pos, surf-nose, surf-trim-bot-nose, surf-trim-top-nose | sew-solid | 10727.51 | buildSubShapeIndex(99) | BRepOffsetAPI_MakeFilling.Build(22), BRepExtrema_DistShapeShape_2(1210) |
| `surf-side-neg` | SURFACE_FILL | sk-base-r122-neg, surf-nose, surf-trim-bot-nose, surf-trim-top-nose | sew-solid | 10524.07 | buildSubShapeIndex(99) | BRepOffsetAPI_MakeFilling.Build(22), BRepExtrema_DistShapeShape_2(1210) |
| `fillet-nose-r15` | FILLET | sew-solid | shell-3-5 | 8023.93 | buildSubShapeIndex(56) | BRepGProp.VolumeProperties_1(56), BRepFilletAPI_MakeFillet.Build(7) |
| `fillet-outer-r3` | FILLET | pocket-hole-spout | fillet-valve-r3 | 6130.75 | buildSubShapeIndex(96) | BRepFilletAPI_MakeFillet.Build(2), BRepGProp.VolumeProperties_1(6) |
| `pad-valve-od` | PAD | shell-3-5, sk-valve-od, surf-trim-top-nose | pocket-valve-cbore | 5788.77 | executeClassifiedBooleanOp(3), unifySameDomain(6) | BRepAlgoAPI_Fuse.Build(3), BRepGProp.VolumeProperties_1(30) |
| `fillet-valve-r3` | FILLET | fillet-outer-r3 | - | 5708.84 | unifySameDomain(1), buildSubShapeIndex(13) | BRepGProp.VolumeProperties_1(6), BRepCheck_Analyzer(4) |
| `surf-trim-top-sides` | SURFACE_TRIM | sk-trim-top-sides, surf-sweep-top | surf-trim-top-nose | 4853.82 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(1235) |
| `surf-trim-bot-sides` | SURFACE_TRIM | sk-trim-bot-sides, surf-sweep-bot | surf-trim-bot-nose | 3884.17 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(1235) |
| `pocket-valve-cbore` | POCKET | pad-valve-od, sk-valve-cbore | pocket-valve-keyway | 3579.86 | executeClassifiedBooleanOp(3), unifyBooleanShape(3) | BRepGProp.VolumeProperties_1(12), BRepAlgoAPI_Cut.Build(3) |
| `pocket-holes-d254` | POCKET | pocket-hole-d6, sk-holes-d254 | pocket-hole-spout | 2990.54 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `sew-solid` | SURFACE_SEW | surf-bottom, surf-nose, surf-side-neg, surf-side-pos, surf-trim-bot-nose, surf-trim-top-nose | fillet-nose-r15 | 2203.32 | - | BRepGProp.VolumeProperties_1(33), BRepBuilderAPI_Sewing.Perform(11) |
| `pocket-hole-spout` | POCKET | pocket-holes-d254, sk-hole-spout | fillet-outer-r3 | 2104.40 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `pocket-hole-d6` | POCKET | fuse-boss-r7, sk-hole-d6 | pocket-holes-d254 | 1989.67 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `fuse-boss-r7` | BOOLEAN | cut-boss-by-wall, pocket-valve-keyway | pocket-hole-d6 | 1688.39 | executeMultiBodyBooleanFeature(2), executeClassifiedBooleanOp(2) | BRepGProp.VolumeProperties_1(6), BRepMesh_IncrementalMesh_2(6) |
| `surf-trim-top-nose` | SURFACE_TRIM | sk-trim-nose-r100, surf-trim-top-sides | pad-valve-od, pocket-valve-keyway, sew-solid, surf-bottom, surf-nose, surf-side-neg, surf-side-pos | 1354.48 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(494) |
| `cut-boss-by-wall` | CUT_WITH_SURFACE | pad-boss-r7-raw, surf-offset-back-wall | fuse-boss-r7 | 713.77 | unifySameDomain(2), buildSubShapeIndex(4) | BRepGProp.VolumeProperties_1(21), BRepAlgoAPI_Splitter.Build(2) |
| `surf-trim-bot-nose` | SURFACE_TRIM | sk-trim-nose-r100, surf-trim-bot-sides | sew-solid, surf-bottom, surf-nose, surf-side-neg, surf-side-pos | 323.02 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(494) |
| `shell-u-box` | THICK_SOLID | pad-u-box | - | 235.82 | unifySameDomain(2), buildSubShapeIndex(5) | BRepAlgoAPI_Splitter.Build(1), BRepExtrema_DistShapeShape_2(52) |
