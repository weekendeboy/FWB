# CAD Kernel Performance Profile — exam-301-2-headless

- Test File: `src/workers/__tests__/exam-301-2-headless.occt.test.ts`
- Generated: `2026-12-23T07:36:05.891Z`
- Wall Duration: **173528.41 ms** (Stage sum: **173526.46 ms**)
- Spans: total **12719** (Stage 6 / Feature 572 / Procedure 1170 / OCCT API 10971)
- Duplicate Candidates: **283** groups, **362** extra calls, wasted inclusive **9177.25 ms** (exclusive **9177.25 ms**)

## 1. Stage 耗時
| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| beforeAll / setup | OK | 415.05 | 415.05 | 0 (0/0) | 0 | 0 |
| 0. Multi-thickness THICK_SOLID unit check (closed box 2mm default + 5mm bottom) | OK | 265.19 | 4.93 | 11 (11/0) | 21 | 169 |
| Stage 1: Surface sweeps + trims + closure sew matches 301-2-1.stp | OK | 3425.24 | 18.09 | 64 (64/0) | 86 | 1113 |
| Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | OK | 23940.50 | 199.72 | 115 (115/0) | 174 | 2475 |
| Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | OK | 29347.54 | 348.97 | 122 (122/0) | 228 | 2576 |
| Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | OK | 116132.95 | 3307.75 | 260 (182/78) | 661 | 4638 |

## 2. Feature 耗時排名 (Top 25)
| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `shell-3-5` | THICK_SOLID | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 31787.51 | 30840.21 | 4 (2/0/0) | 22 | 114 |
| `shell-3-5` | THICK_SOLID | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 12647.53 | 12317.68 | 1 (0/0/0) | 11 | 57 |
| `shell-3-5` | THICK_SOLID | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 12482.08 | 12158.06 | 1 (0/0/0) | 11 | 57 |
| `fillet-valve-r3` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 11249.08 | 183.11 | 1 (0/0/0) | 14 | 187 |
| `pocket-valve-keyway` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 8408.04 | 1633.99 | 4 (2/0/0) | 38 | 60 |
| `fillet-outer-r3` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 8182.93 | 58.90 | 2 (0/0/0) | 96 | 242 |
| `pad-valve-od` | PAD | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 5452.50 | 49.90 | 4 (2/0/0) | 34 | 52 |
| `pocket-holes-d254` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 3747.41 | 740.66 | 3 (1/0/0) | 36 | 34 |
| `fillet-nose-r15` | FILLET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 3439.64 | 62.85 | 5 (2/0/0) | 24 | 207 |
| `pocket-valve-cbore` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 3354.57 | 437.28 | 4 (2/0/0) | 36 | 34 |
| `surf-side-neg` | SURFACE_FILL | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2825.93 | 15.46 | 6 (2/0/0) | 36 | 488 |
| `surf-side-pos` | SURFACE_FILL | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2824.42 | 14.59 | 6 (2/0/0) | 36 | 488 |
| `pocket-hole-spout` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2760.31 | 291.52 | 3 (1/0/0) | 36 | 34 |
| `pocket-valve-keyway` | POCKET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2566.47 | 499.84 | 1 (0/0/0) | 19 | 30 |
| `pocket-hole-d6` | POCKET | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2495.98 | 2.24 | 3 (1/0/0) | 36 | 32 |
| `fillet-nose-r15` | FILLET | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 2369.06 | 50.44 | 2 (0/0/0) | 16 | 138 |
| `fuse-boss-r7` | BOOLEAN | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 2348.18 | 2.24 | 3 (1/0/0) | 34 | 160 |
| `fillet-nose-r15` | FILLET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2277.24 | 42.13 | 2 (0/0/0) | 16 | 138 |
| `surf-side-pos` | SURFACE_FILL | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 2126.09 | 11.34 | 3 (0/0/0) | 27 | 366 |
| `surf-side-neg` | SURFACE_FILL | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp | 2115.43 | 11.11 | 3 (0/0/0) | 27 | 366 |
| `surf-side-pos` | SURFACE_FILL | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2091.50 | 10.53 | 3 (0/0/0) | 27 | 366 |
| `surf-side-neg` | SURFACE_FILL | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 2075.94 | 10.44 | 3 (0/0/0) | 27 | 366 |
| `pad-valve-od` | PAD | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 1647.95 | 14.10 | 1 (0/0/0) | 17 | 26 |
| `surf-trim-top-sides` | SURFACE_TRIM | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp | 1030.32 | 11.86 | 8 (2/0/0) | 0 | 444 |
| `pocket-valve-cbore` | POCKET | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp | 1007.21 | 137.58 | 1 (0/0/0) | 18 | 17 |

## 3. Procedure 耗時排名 (Top 25)
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `DAGEngine.recomputeDocument` | DAG_RECOMPUTE | 23 | 151756.85 | 33.09 | 6598.12 | 54373.73 |
| `executeClassifiedBooleanOp` | BOOLEAN_PIPELINE | 17 | 25228.24 | 27.30 | 1484.01 | 2784.39 |
| `tesselateShape` | TESSELLATION | 40 | 8894.73 | 1959.67 | 222.37 | 2161.70 |
| `tesselateBodyOutputs` | TESSELLATION | 23 | 7682.37 | 2.37 | 334.02 | 2162.07 |
| `unifySameDomain` | HEALING | 38 | 6875.36 | 47.02 | 180.93 | 1511.40 |
| `unifyBooleanShape` | HEALING | 15 | 5276.13 | 8.70 | 351.74 | 557.27 |
| `readStepStream` | STEP_IMPORT | 8 | 4732.73 | 72.93 | 591.59 | 1563.99 |
| `executeMultiBodyBooleanFeature` | BOOLEAN_PIPELINE | 2 | 1960.91 | 0.80 | 980.46 | 983.71 |
| `tryLocalizedBooleanFuse` | BOOLEAN_PIPELINE | 5 | 1769.44 | 264.89 | 353.89 | 887.56 |
| `finalizeBooleanResult` | HEALING | 17 | 1447.64 | 1.13 | 85.16 | 118.48 |
| `healDegenerateSliverFaces` | HEALING | 17 | 1388.05 | 1352.46 | 81.65 | 114.27 |
| `validateGeometry` | VALIDATION | 23 | 875.58 | 70.86 | 38.07 | 300.80 |
| `healInvalidBooleanCut` | HEALING | 12 | 785.20 | 9.40 | 65.43 | 114.48 |
| `exportStepFromShapes` | STEP_EXPORT | 4 | 559.02 | 40.47 | 139.76 | 342.68 |
| `classifySingleBooleanOutcome` | CLASSIFICATION | 17 | 269.86 | 1.19 | 15.87 | 83.19 |
| `buildSubShapeIndex` | SUBSHAPE_INDEX | 789 | 59.69 | 59.69 | 0.08 | 2.80 |
| `sanitizeInflatedBooleanTolerances` | HEALING | 17 | 55.71 | 55.71 | 3.28 | 9.95 |
| `normalizeInputIfBloated` | HEALING | 34 | 23.70 | 23.70 | 0.70 | 3.10 |
| `stripStrayOpenInternalShells` | HEALING | 17 | 2.25 | 2.25 | 0.13 | 0.45 |
| `filterDegenerateSliverSolids` | HEALING | 29 | 0.96 | 0.96 | 0.03 | 0.13 |
| `detectCrossSolidContact` | VALIDATION | 23 | 0.29 | 0.29 | 0.01 | 0.10 |

## 4. OCCT API 統計
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 344 | 35998.24 | 35998.24 | 104.65 | 847.35 | 91 | 8299.23 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 44 | 11809.79 | 11809.79 | 268.40 | 287.40 | 0 | 0.00 |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 13 | 8261.62 | 8261.62 | 635.51 | 2030.94 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 85 | 8210.51 | 8210.51 | 96.59 | 456.07 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 136 | 7782.81 | 7782.81 | 57.23 | 746.82 | 1 | 146.58 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 1292 | 6256.88 | 6256.88 | 4.84 | 60.33 | 3 | 2.58 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 10 | 6165.64 | 6165.64 | 616.56 | 2312.53 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 3 | 4710.98 | 4710.98 | 1570.33 | 1865.90 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 5930 | 4293.08 | 4293.08 | 0.72 | 3.47 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 207 | 3701.04 | 3701.04 | 17.88 | 245.72 | 27 | 613.21 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 8 | 2415.47 | 2415.47 | 301.93 | 728.47 | 0 | 0.00 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 8 | 2244.34 | 2244.34 | 280.54 | 819.40 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 19 | 687.39 | 687.39 | 36.18 | 368.95 | 0 | 0.00 |
| `BRepBuilderAPI_Sewing.Perform` | OCCT_SEWING | 182 | 504.01 | 504.01 | 2.77 | 42.57 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.Build` | OCCT_BOOLEAN | 2 | 435.09 | 435.09 | 217.55 | 230.91 | 0 | 0.00 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 76 | 369.45 | 369.45 | 4.86 | 49.18 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 425 | 324.50 | 324.50 | 0.76 | 12.48 | 67 | 62.58 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 4 | 258.69 | 258.69 | 64.67 | 164.63 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 4 | 248.53 | 248.53 | 62.13 | 148.77 | 0 | 0.00 |
| `BRepBndLib.Add` | OCCT_BBOX | 266 | 159.12 | 159.12 | 0.60 | 11.71 | 24 | 39.55 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 12 | 122.17 | 122.17 | 10.18 | 18.90 | 0 | 0.00 |
| `BRepOffsetAPI_MakePipeShell.Build` | OCCT_SWEEP | 38 | 49.97 | 49.97 | 1.31 | 7.97 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 20 | 33.77 | 33.77 | 1.69 | 12.49 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 190 | 26.11 | 26.11 | 0.14 | 2.38 | 95 | 1.27 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 1523 | 20.21 | 20.21 | 0.01 | 0.28 | 0 | 0.00 |
| `BRepAlgoAPI_Section_3` | OCCT_SECTION | 76 | 11.08 | 11.08 | 0.15 | 0.85 | 38 | 10.56 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 52 | 6.49 | 6.49 | 0.13 | 0.27 | 16 | 1.69 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 2 | 3.87 | 3.87 | 1.94 | 2.00 | 0 | 0.00 |

## 5. 重複運算候選清單 (Top 30)
| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| DUP-279 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 1617.92 | 1617.92 | feat:fillet-valve-r3@1 | FILLET:fillet-valve-r3, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-276 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 767.66 | 767.66 | out:OCCT_UNIFY_SAME_DOMAIN#12278@1 | FILLET:fillet-valve-r3, unifySameDomain |
| DUP-274 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 751.33 | 751.33 | out:OCCT_FILLET#12262@1 | FILLET:fillet-valve-r3 |
| DUP-272 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 630.34 | 630.34 | feat:fillet-outer-r3@2 | FILLET:fillet-outer-r3, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-273 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 628.17 | 628.17 | out:OCCT_SHAPE_COPY#12252@1 | FILLET:fillet-valve-r3 |
| DUP-249 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 348.33 | 348.33 | feat:shell-3-5@4 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, THICK_SOLID:shell-3-5 |
| DUP-255 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 226.63 | 226.63 | feat:pocket-valve-cbore@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-141 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 223.61 | 223.61 | feat:pocket-valve-keyway@1 | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp, unifySameDomain |
| DUP-78 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 216.08 | 216.08 | feat:shell-3-5@1 | Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp, THICK_SOLID:shell-3-5 |
| DUP-266 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 191.15 | 191.15 | feat:pocket-hole-d6@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-277 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 191.05 | 191.05 | out:OCCT_UNIFY_SAME_DOMAIN#12278@1 | FILLET:fillet-valve-r3 |
| DUP-259 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 180.94 | 180.94 | feat:pocket-valve-keyway@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-270 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 170.97 | 170.97 | feat:pocket-hole-spout@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-268 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 170.54 | 170.54 | feat:pocket-holes-d254@2 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-264 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 166.73 | 166.73 | feat:fuse-boss-r7@2 | BOOLEAN:fuse-boss-r7, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-275 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 165.03 | 165.03 | ephem#9547@1 | FILLET:fillet-valve-r3 |
| DUP-197 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 164.70 | 164.70 | feat:shell-3-5@3 | THICK_SOLID:shell-3-5 |
| DUP-253 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 161.83 | 161.83 | feat:pad-valve-od@3 | Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp, unifySameDomain |
| DUP-146 | DUPLICATE_OCCT_OP | `BRepMesh_IncrementalMesh_2` | 2 (1) | 146.58 | 146.58 | feat:pocket-valve-keyway@1 | Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp |
| DUP-133 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 105.27 | 105.27 | feat:shell-3-5@2 | THICK_SOLID:shell-3-5 |
| DUP-179 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 94.89 | 94.89 | out:OCCT_FILLET#9002@1 | FILLET:fillet-nose-r15 |
| DUP-244 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 93.98 | 93.98 | out:OCCT_FILLET#11532@1 | FILLET:fillet-nose-r15 |
| DUP-193 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 93.56 | 93.56 | out:OCCT_FILLET#9709@1 | FILLET:fillet-nose-r15 |
| DUP-74 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 93.08 | 93.08 | out:OCCT_FILLET#4017@1 | FILLET:fillet-nose-r15 |
| DUP-60 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 92.66 | 92.66 | out:OCCT_FILLET#3310@1 | FILLET:fillet-nose-r15 |
| DUP-129 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 92.47 | 92.47 | out:OCCT_FILLET#6782@1 | FILLET:fillet-nose-r15 |
| DUP-115 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 91.56 | 91.56 | out:OCCT_FILLET#6075@1 | FILLET:fillet-nose-r15 |
| DUP-240 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 78.39 | 78.39 | feat:sew-solid@11 | SURFACE_SEW:sew-solid, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-248 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 76.70 | 76.70 | feat:fillet-nose-r15@7 | FILLET:fillet-nose-r15, Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp |
| DUP-24 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 59.05 | 59.05 | feat:sew-solid@1 | SURFACE_SEW:sew-solid, Stage 1: Surface sweeps + trims + closure sew matches 301-2-1.stp |

## 6. Cache 命中統計
| Bucket | Hits | Misses | Total | Hit Rate (%) |
| :--- | ---: | ---: | ---: | ---: |
| `dagFeatureCache` | 78 | 494 | 572 | 13.64% |
| `tipMeshCache` | 0 | 15 | 15 | 0.00% |
| `solidMassCache` | 26 | 52 | 78 | 33.33% |
| `fusePairCheckCache` | 17 | 0 | 17 | 100.00% |

## 7. 最耗時前 20 個程序 (Single Span)
| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |
| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| 1 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 54373.73 | 6.57 | OK |
| 2 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 26277.93 | 1.86 | OK |
| 3 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 21356.18 | 1.78 | OK |
| 4 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 16353.54 | 1.16 | OK |
| 5 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 7340.21 | 4.05 | OK |
| 6 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 4487.68 | 3.37 | OK |
| 7 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3304.78 | 1.43 | OK |
| 8 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3231.07 | 0.91 | OK |
| 9 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 3187.70 | 0.92 | OK |
| 10 | PROCEDURE | `executeClassifiedBooleanOp` | pocket-valve-keyway | booleanCoreExecutor | 2784.39 | 2.78 | OK |
| 11 | PROCEDURE | `executeClassifiedBooleanOp` | pocket-valve-keyway | booleanCoreExecutor | 2610.24 | 2.27 | OK |
| 12 | PROCEDURE | `executeClassifiedBooleanOp` | pad-valve-od | booleanCoreExecutor | 2376.50 | 0.89 | OK |
| 13 | OCCT_API | `BRepFilletAPI_MakeFillet.Build` | fillet-outer-r3 | FILLET:fillet-outer-r3 | 2312.53 | 2312.53 | OK |
| 14 | PROCEDURE | `executeClassifiedBooleanOp` | pad-valve-od | booleanCoreExecutor | 2276.31 | 0.88 | OK |
| 15 | PROCEDURE | `tesselateBodyOutputs` | - | dagMeshAndHistoryHelpers | 2162.07 | 0.37 | OK |
| 16 | PROCEDURE | `tesselateShape` | - | tesselate | 2161.70 | 261.87 | OK |
| 17 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 2103.06 | 1.03 | OK |
| 18 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 2047.11 | 0.61 | OK |
| 19 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 2039.69 | 0.71 | OK |
| 20 | OCCT_API | `BRepAlgoAPI_Cut.Build` | pocket-valve-keyway | executeClassifiedBooleanOp | 2030.94 | 2030.94 | OK |

## 8. Feature 上下游呼叫關係 (Top 20)
| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `shell-3-5` | THICK_SOLID | fillet-nose-r15 | pad-valve-od | 56917.12 | buildSubShapeIndex(44) | BRepGProp.VolumeProperties_1(16), BRepBuilderAPI_Copy_2(8) |
| `fillet-valve-r3` | FILLET | fillet-outer-r3 | - | 11249.08 | unifySameDomain(1), buildSubShapeIndex(13) | BRepGProp.VolumeProperties_1(11), BRepGProp.SurfaceProperties_1(150) |
| `pocket-valve-keyway` | POCKET | pocket-valve-cbore, sk-valve-keyway, surf-trim-top-nose | fuse-boss-r7, pad-boss-r7-raw, surf-offset-back-wall | 10974.51 | executeClassifiedBooleanOp(3), unifySameDomain(9) | BRepAlgoAPI_Cut.Build(3), BRepGProp.VolumeProperties_1(30) |
| `fillet-outer-r3` | FILLET | pocket-hole-spout | fillet-valve-r3 | 8182.93 | buildSubShapeIndex(96) | BRepFilletAPI_MakeFillet.Build(2), BRepGProp.VolumeProperties_1(8) |
| `fillet-nose-r15` | FILLET | sew-solid | shell-3-5 | 8085.94 | buildSubShapeIndex(56) | BRepGProp.VolumeProperties_1(91), BRepFilletAPI_MakeFillet.Build(7) |
| `surf-side-pos` | SURFACE_FILL | sk-base-r122-pos, surf-nose, surf-trim-bot-nose, surf-trim-top-nose | sew-solid | 7783.45 | buildSubShapeIndex(99) | BRepOffsetAPI_MakeFilling.Build(22), BRepExtrema_DistShapeShape_2(1210) |
| `surf-side-neg` | SURFACE_FILL | sk-base-r122-neg, surf-nose, surf-trim-bot-nose, surf-trim-top-nose | sew-solid | 7724.83 | buildSubShapeIndex(99) | BRepOffsetAPI_MakeFilling.Build(22), BRepExtrema_DistShapeShape_2(1210) |
| `pad-valve-od` | PAD | shell-3-5, sk-valve-od, surf-trim-top-nose | pocket-valve-cbore | 7100.45 | executeClassifiedBooleanOp(3), unifySameDomain(6) | BRepAlgoAPI_Fuse.Build(3), BRepGProp.VolumeProperties_1(30) |
| `pocket-valve-cbore` | POCKET | pad-valve-od, sk-valve-cbore | pocket-valve-keyway | 4361.78 | executeClassifiedBooleanOp(3), unifyBooleanShape(3) | BRepGProp.VolumeProperties_1(12), BRepAlgoAPI_Cut.Build(3) |
| `pocket-holes-d254` | POCKET | pocket-hole-d6, sk-holes-d254 | pocket-hole-spout | 3747.41 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `surf-trim-top-sides` | SURFACE_TRIM | sk-trim-top-sides, surf-sweep-top | surf-trim-top-nose | 3309.90 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(1235) |
| `pocket-hole-spout` | POCKET | pocket-holes-d254, sk-hole-spout | fillet-outer-r3 | 2760.31 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `surf-trim-bot-sides` | SURFACE_TRIM | sk-trim-bot-sides, surf-sweep-bot | surf-trim-bot-nose | 2567.58 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(1235) |
| `pocket-hole-d6` | POCKET | fuse-boss-r7, sk-hole-d6 | pocket-holes-d254 | 2495.98 | executeClassifiedBooleanOp(2), unifyBooleanShape(2) | BRepGProp.VolumeProperties_1(8), BRepAlgoAPI_Cut.Build(2) |
| `fuse-boss-r7` | BOOLEAN | cut-boss-by-wall, pocket-valve-keyway | pocket-hole-d6 | 2348.18 | executeMultiBodyBooleanFeature(2), executeClassifiedBooleanOp(2) | BRepGProp.VolumeProperties_1(6), BRepMesh_IncrementalMesh_2(6) |
| `sew-solid` | SURFACE_SEW | surf-bottom, surf-nose, surf-side-neg, surf-side-pos, surf-trim-bot-nose, surf-trim-top-nose | fillet-nose-r15 | 1638.74 | - | BRepGProp.VolumeProperties_1(33), BRepBuilderAPI_Sewing.Perform(11) |
| `cut-boss-by-wall` | CUT_WITH_SURFACE | pad-boss-r7-raw, surf-offset-back-wall | fuse-boss-r7 | 978.68 | unifySameDomain(2), buildSubShapeIndex(4) | BRepGProp.VolumeProperties_1(21), BRepAlgoAPI_Splitter.Build(2) |
| `surf-trim-top-nose` | SURFACE_TRIM | sk-trim-nose-r100, surf-trim-top-sides | pad-valve-od, pocket-valve-keyway, sew-solid, surf-bottom, surf-nose, surf-side-neg, surf-side-pos | 917.77 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(494) |
| `surf-trim-bot-nose` | SURFACE_TRIM | sk-trim-nose-r100, surf-trim-bot-sides | sew-solid, surf-bottom, surf-nose, surf-side-neg, surf-side-pos | 216.52 | - | BRepAlgoAPI_Splitter.Build(19), BRepExtrema_DistShapeShape_2(494) |
| `shell-u-box` | THICK_SOLID | pad-u-box | - | 171.83 | unifySameDomain(2), buildSubShapeIndex(5) | BRepAlgoAPI_Splitter.Build(1), BRepExtrema_DistShapeShape_2(52) |
