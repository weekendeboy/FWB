# CAD Kernel Performance Profile — exam-301-2-headless

- Test File: `src/workers/__tests__/exam-301-2-headless.occt.test.ts`
- Generated: `2026-12-23T08:11:21.267Z`
- Wall Duration: **201023.31 ms** (Stage sum: **201021.56 ms**)
- Spans: total **11588** (Stage 6 / Feature 572 / Procedure 1170 / OCCT API 9840)
- Duplicate Candidates: **257** groups, **321** extra calls, wasted inclusive **5494.37 ms** (exclusive **5494.37 ms**)

## 1. Stage 耗時
| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| beforeAll / setup | OK | 448.66 | 448.66 | 0 (0/0) | 0 | 0 |
| 0. Multi-thickness THICK_SOLID unit check (closed box 2mm default + 5mm bottom) | OK | 383.80 | 6.81 | 11 (11/0) | 21 | 149 |
| Stage 1: Surface sweeps + trims + closure sew matches 301-2-1.stp | OK | 5108.49 | 30.96 | 64 (64/0) | 86 | 1088 |
| Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | OK | 35817.80 | 315.99 | 115 (115/0) | 174 | 2328 |
| Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | OK | 43590.21 | 522.37 | 122 (122/0) | 228 | 2409 |
| Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | OK | 115672.61 | 3047.09 | 260 (182/78) | 661 | 3866 |

## 2. Feature 耗時排名 (Top 25)
| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `shell-3-5` | THICK_SOLID | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 39386.84 | 38408.02 | 4 (2/0/0) | 22 | 114 |
| `shell-3-5` | THICK_SOLID | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 19770.99 | 19317.78 | 1 (0/0/0) | 11 | 57 |
| `shell-3-5` | THICK_SOLID | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 19457.39 | 18970.17 | 1 (0/0/0) | 11 | 57 |
| `fillet-outer-r3` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 8271.38 | 500.62 | 2 (0/0/0) | 96 | 106 |
| `pocket-valve-keyway` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 7108.16 | 1408.06 | 4 (2/0/0) | 38 | 60 |
| `fillet-valve-r3` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 5728.67 | 619.29 | 1 (0/0/0) | 14 | 30 |
| `pad-valve-od` | PAD | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 4642.92 | 40.33 | 4 (2/0/0) | 34 | 52 |
| `surf-side-pos` | SURFACE_FILL | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 4326.14 | 25.03 | 6 (2/0/0) | 36 | 488 |
| `surf-side-neg` | SURFACE_FILL | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 4215.04 | 21.70 | 6 (2/0/0) | 36 | 488 |
| `pocket-valve-keyway` | POCKET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 3999.09 | 773.07 | 1 (0/0/0) | 19 | 30 |
| `fillet-nose-r15` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 3837.11 | 310.78 | 5 (2/0/0) | 24 | 78 |
| `pocket-holes-d254` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 3764.92 | 753.46 | 3 (1/0/0) | 36 | 34 |
| `surf-side-neg` | SURFACE_FILL | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 3258.90 | 15.58 | 3 (0/0/0) | 27 | 366 |
| `surf-side-neg` | SURFACE_FILL | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 3165.99 | 18.56 | 3 (0/0/0) | 27 | 366 |
| `surf-side-pos` | SURFACE_FILL | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 3161.55 | 19.61 | 3 (0/0/0) | 27 | 366 |
| `surf-side-pos` | SURFACE_FILL | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 3063.26 | 16.58 | 3 (0/0/0) | 27 | 366 |
| `pocket-hole-spout` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2815.24 | 303.11 | 3 (1/0/0) | 36 | 34 |
| `pocket-valve-cbore` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2785.00 | 409.57 | 4 (2/0/0) | 36 | 34 |
| `fillet-nose-r15` | FILLET | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 2757.40 | 223.02 | 2 (0/0/0) | 16 | 52 |
| `pad-valve-od` | PAD | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2677.15 | 25.48 | 1 (0/0/0) | 17 | 26 |
| `fillet-nose-r15` | FILLET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2462.53 | 200.82 | 2 (0/0/0) | 16 | 52 |
| `pocket-hole-d6` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2446.20 | 2.06 | 3 (1/0/0) | 36 | 32 |
| `fuse-boss-r7` | BOOLEAN | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2259.72 | 2.65 | 3 (1/0/0) | 34 | 160 |
| `surf-trim-top-sides` | SURFACE_TRIM | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 1503.71 | 17.64 | 8 (2/0/0) | 0 | 444 |
| `pocket-valve-cbore` | POCKET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 1425.85 | 190.69 | 1 (0/0/0) | 18 | 17 |

## 3. Procedure 耗時排名 (Top 25)
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `DAGEngine.recomputeDocument` | DAG_RECOMPUTE | 23 | 179698.03 | 41.39 | 7812.96 | 47669.71 |
| `executeClassifiedBooleanOp` | BOOLEAN_PIPELINE | 17 | 25137.05 | 27.74 | 1478.65 | 2713.99 |
| `unifySameDomain` | HEALING | 38 | 6613.73 | 51.26 | 174.04 | 1375.91 |
| `tesselateShape` | TESSELLATION | 40 | 6387.80 | 3413.20 | 159.69 | 937.41 |
| `tesselateBodyOutputs` | TESSELLATION | 23 | 5559.18 | 2.83 | 241.70 | 937.64 |
| `unifyBooleanShape` | HEALING | 15 | 5132.63 | 7.46 | 342.18 | 476.04 |
| `readStepStream` | STEP_IMPORT | 8 | 5035.72 | 80.62 | 629.47 | 1349.75 |
| `executeMultiBodyBooleanFeature` | BOOLEAN_PIPELINE | 2 | 1912.12 | 0.74 | 956.06 | 1017.56 |
| `tryLocalizedBooleanFuse` | BOOLEAN_PIPELINE | 5 | 1695.69 | 231.59 | 339.14 | 905.43 |
| `finalizeBooleanResult` | HEALING | 17 | 1448.22 | 1.23 | 85.19 | 145.47 |
| `healDegenerateSliverFaces` | HEALING | 17 | 1389.62 | 1358.32 | 81.74 | 134.67 |
| `validateGeometry` | VALIDATION | 23 | 945.01 | 67.86 | 41.09 | 316.28 |
| `exportStepFromShapes` | STEP_EXPORT | 4 | 737.45 | 50.35 | 184.36 | 455.12 |
| `healInvalidBooleanCut` | HEALING | 12 | 723.27 | 10.72 | 60.27 | 122.80 |
| `classifySingleBooleanOutcome` | CLASSIFICATION | 17 | 305.87 | 1.29 | 17.99 | 105.42 |
| `buildSubShapeIndex` | SUBSHAPE_INDEX | 789 | 74.23 | 74.23 | 0.09 | 3.14 |
| `sanitizeInflatedBooleanTolerances` | HEALING | 17 | 54.63 | 54.63 | 3.21 | 10.62 |
| `normalizeInputIfBloated` | HEALING | 34 | 25.35 | 25.35 | 0.74 | 2.91 |
| `stripStrayOpenInternalShells` | HEALING | 17 | 2.24 | 2.24 | 0.13 | 0.59 |
| `filterDegenerateSliverSolids` | HEALING | 29 | 0.92 | 0.92 | 0.03 | 0.17 |
| `detectCrossSolidContact` | VALIDATION | 23 | 0.37 | 0.37 | 0.02 | 0.13 |

## 4. OCCT API 統計
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 287 | 30266.82 | 30266.82 | 105.46 | 717.76 | 66 | 5007.06 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 44 | 17572.66 | 17572.66 | 399.38 | 468.99 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 85 | 11618.92 | 11618.92 | 136.69 | 522.38 | 0 | 0.00 |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 13 | 8330.88 | 8330.88 | 640.84 | 2006.54 | 0 | 0.00 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 10 | 8221.63 | 8221.63 | 822.16 | 2456.17 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 136 | 7786.75 | 7786.75 | 57.26 | 507.39 | 1 | 203.77 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 5930 | 6729.80 | 6729.80 | 1.14 | 12.53 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 3 | 4845.10 | 4845.10 | 1615.03 | 1796.56 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 191 | 3384.49 | 3384.49 | 17.72 | 207.21 | 11 | 170.76 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 8 | 2666.64 | 2666.64 | 333.33 | 620.42 | 0 | 0.00 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 8 | 2288.46 | 2288.46 | 286.06 | 714.15 | 0 | 0.00 |
| `BRepBuilderAPI_Sewing.Perform` | OCCT_SEWING | 182 | 743.02 | 743.02 | 4.08 | 71.14 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 19 | 739.32 | 739.32 | 38.91 | 280.29 | 0 | 0.00 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 234 | 441.25 | 441.25 | 1.89 | 26.82 | 3 | 1.97 |
| `BRepAlgoAPI_BuilderAlgo.Build` | OCCT_BOOLEAN | 2 | 367.08 | 367.08 | 183.54 | 198.16 | 0 | 0.00 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 76 | 356.37 | 356.37 | 4.69 | 36.30 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 4 | 346.76 | 346.76 | 86.69 | 207.94 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 425 | 337.78 | 337.78 | 0.80 | 12.48 | 67 | 52.65 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 4 | 318.15 | 318.15 | 79.54 | 207.15 | 0 | 0.00 |
| `BRepBndLib.Add` | OCCT_BBOX | 266 | 179.44 | 179.44 | 0.68 | 7.94 | 24 | 41.05 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 12 | 134.96 | 134.96 | 11.25 | 32.06 | 0 | 0.00 |
| `BRepOffsetAPI_MakePipeShell.Build` | OCCT_SWEEP | 38 | 67.80 | 67.80 | 1.78 | 13.49 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 20 | 49.28 | 49.28 | 2.46 | 16.20 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 190 | 35.85 | 35.85 | 0.19 | 2.76 | 95 | 1.79 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 1523 | 27.32 | 27.32 | 0.02 | 0.35 | 0 | 0.00 |
| `BRepAlgoAPI_Section_3` | OCCT_SECTION | 76 | 14.46 | 14.46 | 0.19 | 1.24 | 38 | 13.70 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 52 | 6.08 | 6.08 | 0.12 | 0.41 | 16 | 1.64 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 2 | 3.14 | 3.14 | 1.57 | 1.59 | 0 | 0.00 |

## 5. 重複運算候選清單 (Top 30)
| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| DUP-253 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 682.02 | 682.02 | feat:fillet-valve-r3@1 | FILLET:fillet-valve-r3, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-251 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 575.62 | 575.62 | feat:fillet-outer-r3@2 | FILLET:fillet-outer-r3, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-72 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 347.41 | 347.41 | feat:shell-3-5@1 | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp, THICK_SOLID:shell-3-5 |
| DUP-228 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 328.13 | 328.13 | feat:shell-3-5@4 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, THICK_SOLID:shell-3-5 |
| DUP-129 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 306.17 | 306.17 | feat:pocket-valve-keyway@1 | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp, unifySameDomain |
| DUP-247 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 205.98 | 205.98 | feat:pocket-holes-d254@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-249 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 204.64 | 204.64 | feat:pocket-hole-spout@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-134 | DUPLICATE_OCCT_OP | `BRepMesh_IncrementalMesh_2` | 2 (1) | 203.77 | 203.77 | feat:pocket-valve-keyway@1 | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp |
| DUP-234 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 163.22 | 163.22 | feat:pocket-valve-cbore@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-121 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 159.60 | 159.60 | feat:shell-3-5@2 | THICK_SOLID:shell-3-5 |
| DUP-238 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 157.48 | 157.48 | feat:pocket-valve-keyway@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-179 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 153.16 | 153.16 | feat:shell-3-5@3 | THICK_SOLID:shell-3-5 |
| DUP-243 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 148.66 | 148.66 | feat:fuse-boss-r7@2 | BOOLEAN:fuse-boss-r7, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-245 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 147.64 | 147.64 | feat:pocket-hole-d6@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-232 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 139.36 | 139.36 | feat:pad-valve-od@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-227 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 115.67 | 115.67 | feat:fillet-nose-r15@7 | FILLET:fillet-nose-r15, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-24 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 110.26 | 110.26 | feat:sew-solid@1 | SURFACE_SEW:sew-solid, Stage 1: Surface sweeps + trims + closure sew matches 301-2-1.stp |
| DUP-119 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 104.22 | 104.22 | out:OCCT_FILLET#6509@1 | FILLET:fillet-nose-r15 |
| DUP-59 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 85.62 | 85.62 | out:OCCT_FILLET#3240@1 | FILLET:fillet-nose-r15 |
| DUP-222 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 84.71 | 84.71 | feat:sew-solid@11 | SURFACE_SEW:sew-solid, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-225 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 73.04 | 73.04 | out:OCCT_FILLET#10820@1 | FILLET:fillet-nose-r15 |
| DUP-177 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 68.94 | 68.94 | out:OCCT_FILLET#9269@1 | FILLET:fillet-nose-r15 |
| DUP-166 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 65.29 | 65.29 | out:OCCT_FILLET#8618@1 | FILLET:fillet-nose-r15 |
| DUP-108 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 62.31 | 62.31 | out:OCCT_FILLET#5858@1 | FILLET:fillet-nose-r15 |
| DUP-70 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 62.05 | 62.05 | out:OCCT_FILLET#3891@1 | FILLET:fillet-nose-r15 |
| DUP-46 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 48.55 | 48.55 | feat:sew-solid@2 | SURFACE_SEW:sew-solid |
| DUP-174 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 47.93 | 47.93 | feat:sew-solid@10 | SURFACE_SEW:sew-solid |
| DUP-95 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 42.50 | 42.50 | feat:sew-solid@5 | SURFACE_SEW:sew-solid |
| DUP-67 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 42.33 | 42.33 | feat:sew-solid@4 | SURFACE_SEW:sew-solid |
| DUP-163 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 41.04 | 41.04 | feat:sew-solid@9 | SURFACE_SEW:sew-solid |

## 6. Cache 命中統計
| Bucket | Hits | Misses | Total | Hit Rate (%) |
| :--- | ---: | ---: | ---: | ---: |
| `dagFeatureCache` | 78 | 494 | 572 | 13.64% |
| `tipMeshCache` | 0 | 15 | 15 | 0.00% |
| `solidMassCache` | 66 | 87 | 153 | 43.14% |
| `fusePairCheckCache` | 17 | 0 | 17 | 100.00% |

## 7. 最耗時前 20 個程序 (Single Span)
| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |
| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| 1 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 47669.71 | 8.66 | OK |
| 2 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 32811.30 | 2.11 | OK |
| 3 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 32298.44 | 2.30 | OK |
| 4 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 24867.63 | 1.64 | OK |
| 5 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 6681.94 | 3.52 | OK |
| 6 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4995.87 | 4.87 | OK |
| 7 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4445.00 | 1.30 | OK |
| 8 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4328.31 | 1.27 | OK |
| 9 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4270.87 | 1.82 | OK |
| 10 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3084.87 | 1.21 | OK |
| 11 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3003.40 | 0.91 | OK |
| 12 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 2888.39 | 0.89 | OK |
| 13 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 2784.31 | 0.95 | OK |
| 14 | PROCEDURE | `executeClassifiedBooleanOp` | pocket-valve-keyway | booleanCoreExecutor | 2713.99 | 2.16 | OK |
| 15 | PROCEDURE | `executeClassifiedBooleanOp` | pocket-valve-keyway | booleanCoreExecutor | 2497.28 | 2.19 | OK |
| 16 | OCCT_API | `BRepFilletAPI_MakeFillet.Build` | fillet-outer-r3 | FILLET:fillet-outer-r3 | 2456.17 | 2456.17 | OK |
| 17 | PROCEDURE | `executeClassifiedBooleanOp` | pad-valve-od | booleanCoreExecutor | 2294.04 | 3.89 | OK |
| 18 | OCCT_API | `BRepFilletAPI_MakeFillet.Build` | fillet-outer-r3 | FILLET:fillet-outer-r3 | 2245.07 | 2245.07 | OK |
| 19 | PROCEDURE | `executeClassifiedBooleanOp` | pad-valve-od | booleanCoreExecutor | 2120.62 | 0.69 | OK |
| 20 | OCCT_API | `BRepAlgoAPI_Cut.Build` | pocket-valve-keyway | executeClassifiedBooleanOp | 2006.54 | 2006.54 | OK |

## 8. Feature 上下游呼叫關係 (Top 20)
| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `shell-3-5` | THICK_SOLID | fillet-nose-r15 | pad-valve-od | 78615.22 | buildSubShapeIndex(44) | BRepGProp.VolumeProperties_1(16), BRepAlgoAPI_Section.Build(4) |
| `surf-side-pos` | SURFACE_FILL | sk-base-r122-pos, surf-nose, surf-trim-bot-nose, surf-trim-top-nose | sew-solid | 11685.97 | buildSubShapeIndex(99) | BRepOffsetAPI_MakeFilling.Build(22), BRepExtrema_DistShapeShape_2(1210) |
| `surf-side-neg` | SURFACE_FILL | sk-base-r122-neg, surf-nose, surf-trim-bot-nose, surf-trim-top-nose | sew-solid | 11644.51 | buildSubShapeIndex(99) | BRepOffsetAPI_MakeFilling.Build(22), BRepExtrema_DistShapeShape_2(1210) |
| `pocket-valve-keyway` | POCKET | pocket-valve-cbore, sk-valve-keyway, surf-trim-top-nose | fuse-boss-r7, pad-boss-r7-raw, surf-offset-back-wall | 11107.25 | executeClassifiedBooleanOp(3), unifySameDomain(9) | BRepAlgoAPI_Cut.Build(3), BRepGProp.VolumeProperties_1(30) |
| `fillet-nose-r15` | FILLET | sew-solid | shell-3-5 | 9057.03 | buildSubShapeIndex(56) | BRepGProp.VolumeProperties_1(56), BRepFilletAPI_MakeFillet.Build(7) |
| `fillet-outer-r3` | FILLET | pocket-hole-spout | fillet-valve-r3 | 8271.38 | buildSubShapeIndex(96) | BRepFilletAPI_MakeFillet.Build(2), BRepGProp.VolumeProperties_1(6) |
| `pad-valve-od` | PAD | shell-3-5, sk-valve-od, surf-trim-top-nose | pocket-valve-cbore | 7320.07 | executeClassifiedBooleanOp(3), unifySameDomain(6) | BRepAlgoAPI_Fuse.Build(3), BRepGProp.VolumeProperties_1(30) |
| `fillet-valve-r3` | FILLET | fillet-outer-r3 | - | 5728.67 | unifySameDomain(1), buildSubShapeIndex(13) | BRepGProp.VolumeProperties_1(6), BRepCheck_Analyzer(4) |
| `surf-trim-top-sides` | SURFACE_TRIM | sk-trim-top-sides, surf-sweep-top | surf-trim-top-nose | 5042.60 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(1235) |
| `pocket-valve-cbore` | POCKET | pad-valve-od, sk-valve-cbore | pocket-valve-keyway | 4210.85 | executeClassifiedBooleanOp(3), unifyBooleanShape(3) | BRepGProp.VolumeProperties_1(12), BRepAlgoAPI_Cut.Build(3) |
| `surf-trim-bot-sides` | SURFACE_TRIM | sk-trim-bot-sides, surf-sweep-bot | surf-trim-bot-nose | 4072.10 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(1235) |
| `pocket-holes-d254` | POCKET | pocket-hole-d6, sk-holes-d254 | pocket-hole-spout | 3764.92 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `pocket-hole-spout` | POCKET | pocket-holes-d254, sk-hole-spout | fillet-outer-r3 | 2815.24 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `sew-solid` | SURFACE_SEW | surf-bottom, surf-nose, surf-side-neg, surf-side-pos, surf-trim-bot-nose, surf-trim-top-nose | fillet-nose-r15 | 2468.54 | - | BRepGProp.VolumeProperties_1(33), BRepBuilderAPI_Sewing.Perform(11) |
| `pocket-hole-d6` | POCKET | fuse-boss-r7, sk-hole-d6 | pocket-holes-d254 | 2446.20 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `fuse-boss-r7` | BOOLEAN | cut-boss-by-wall, pocket-valve-keyway | pocket-hole-d6 | 2259.72 | executeMultiBodyBooleanFeature(2), executeClassifiedBooleanOp(2) | BRepGProp.VolumeProperties_1(6), BRepMesh_IncrementalMesh_2(6) |
| `surf-trim-top-nose` | SURFACE_TRIM | sk-trim-nose-r100, surf-trim-top-sides | pad-valve-od, pocket-valve-keyway, sew-solid, surf-bottom, surf-nose, surf-side-neg, surf-side-pos | 1383.42 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(494) |
| `cut-boss-by-wall` | CUT_WITH_SURFACE | pad-boss-r7-raw, surf-offset-back-wall | fuse-boss-r7 | 940.38 | unifySameDomain(2), buildSubShapeIndex(4) | BRepGProp.VolumeProperties_1(21), BRepAlgoAPI_Splitter.Build(2) |
| `surf-trim-bot-nose` | SURFACE_TRIM | sk-trim-nose-r100, surf-trim-bot-sides | sew-solid, surf-bottom, surf-nose, surf-side-neg, surf-side-pos | 314.28 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(494) |
| `shell-u-box` | THICK_SOLID | pad-u-box | - | 266.22 | unifySameDomain(2), buildSubShapeIndex(5) | BRepAlgoAPI_Splitter.Build(1), BRepExtrema_DistShapeShape_2(52) |
