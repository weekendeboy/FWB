# CAD Kernel Performance Profile — exam-304-2-headless

- Test File: `src/workers/__tests__/exam-304-2-headless.occt.test.ts`
- Generated: `2026-12-23T07:22:41.405Z`
- Wall Duration: **225406.29 ms** (Stage sum: **225403.74 ms**)
- Spans: total **2878** (Stage 4 / Feature 179 / Procedure 463 / OCCT API 2232)
- Duplicate Candidates: **122** groups, **137** extra calls, wasted inclusive **273.34 ms** (exclusive **271.74 ms**)

## 1. Stage 耗時
| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| beforeAll / setup | OK | 3791.58 | 414.29 | 0 (0/0) | 5 | 23 |
| Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | OK | 2418.30 | 6.28 | 19 (19/0) | 43 | 193 |
| Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | OK | 138597.34 | 40.49 | 83 (83/0) | 295 | 1026 |
| Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | OK | 80596.51 | 51.68 | 77 (17/60) | 120 | 990 |

## 2. Feature 耗時排名 (Top 25)
| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `shell-1mm` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 51502.78 | 1.52 | 1 (0/0/0) | 18 | 26 |
| `trim-hex` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 31675.58 | 1.78 | 1 (0/0/0) | 19 | 15 |
| `fuse-stage3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 24573.02 | 3.58 | 1 (0/0/0) | 17 | 263 |
| `shell-a` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 23639.90 | 1.55 | 1 (0/0/0) | 15 | 11 |
| `pat-l1-mir-4` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 19269.34 | 0.72 | 1 (0/0/0) | 18 | 16 |
| `fuse-inner-1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 16878.99 | 1.07 | 1 (0/0/0) | 22 | 17 |
| `trim-hex-out` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 7589.84 | 3.06 | 1 (0/0/0) | 14 | 10 |
| `pat-l1-4` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 6361.46 | 1.00 | 1 (0/0/0) | 16 | 14 |
| `fuse-wings-3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 5367.37 | 1.50 | 1 (0/0/0) | 17 | 15 |
| `pat-l2-3` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 2821.64 | 1.90 | 1 (0/0/0) | 19 | 18 |
| `pat-l2-1` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 2731.83 | 2.12 | 1 (0/0/0) | 23 | 23 |
| `pat-l2-2` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1728.23 | 1.47 | 1 (0/0/0) | 19 | 17 |
| `fuse-stage1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1402.20 | 0.74 | 2 (0/0/0) | 34 | 42 |
| `cut-l1-in` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 943.96 | 7.94 | 1 (0/0/0) | 3 | 18 |
| `cut-l2` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 868.79 | 5.86 | 2 (0/0/0) | 6 | 42 |
| `fillet-r5` | FILLET | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 795.62 | 17.22 | 1 (0/0/0) | 8 | 255 |
| `cut-l1` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 747.48 | 9.21 | 2 (0/0/0) | 6 | 40 |
| `fuse-stage1` | BOOLEAN | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 747.27 | 0.53 | 1 (0/0/0) | 17 | 21 |
| `common-wings` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 679.17 | 1.95 | 1 (0/0/0) | 15 | 13 |
| `cut-l2-in` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 587.98 | 4.36 | 1 (0/0/0) | 3 | 21 |
| `cut-l1-in-mir-raw` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 537.60 | 3.02 | 1 (0/0/0) | 3 | 18 |
| `cut-l1` | CUT_WITH_SURFACE | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 455.76 | 8.31 | 1 (0/0/0) | 3 | 20 |
| `cut-l2` | CUT_WITH_SURFACE | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 447.40 | 3.34 | 1 (0/0/0) | 3 | 21 |
| `cut-l1-mir-raw` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 403.48 | 3.48 | 1 (0/0/0) | 3 | 18 |
| `surf-l1-fill` | SURFACE_FILL | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 240.45 | 3.18 | 2 (0/0/0) | 0 | 58 |

## 3. Procedure 耗時排名 (Top 25)
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `DAGEngine.recomputeDocument` | DAG_RECOMPUTE | 5 | 208261.80 | 36.35 | 41652.36 | 131440.54 |
| `executeMultiBodyBooleanFeature` | BOOLEAN_PIPELINE | 12 | 181764.16 | 3.85 | 15147.01 | 51487.35 |
| `batchBooleanShapes` | BOOLEAN_PIPELINE | 8 | 101353.69 | 34.43 | 12669.21 | 51472.19 |
| `executeClassifiedBooleanOp` | BOOLEAN_PIPELINE | 8 | 93316.34 | 25.11 | 11664.54 | 31459.92 |
| `verifyBatchCutCoverage` | COVERAGE | 1 | 29873.35 | 11.65 | 29873.35 | 29873.35 |
| `tryLocalizedBooleanFuse` | BOOLEAN_PIPELINE | 4 | 23494.44 | 5074.30 | 5873.61 | 23493.37 |
| `readStepStream` | STEP_IMPORT | 7 | 7218.60 | 129.91 | 1031.23 | 3498.16 |
| `tesselateBodyOutputs` | TESSELLATION | 5 | 4067.45 | 1.07 | 813.49 | 2217.18 |
| `tesselateShape` | TESSELLATION | 5 | 4066.38 | 667.69 | 813.28 | 2216.80 |
| `unifySameDomain` | HEALING | 26 | 2797.62 | 25.92 | 107.60 | 1218.06 |
| `validateGeometry` | VALIDATION | 39 | 2177.64 | 75.89 | 55.84 | 1123.67 |
| `exportStepFromShapes` | STEP_EXPORT | 7 | 1812.20 | 131.84 | 258.89 | 930.04 |
| `classifySingleBooleanOutcome` | CLASSIFICATION | 8 | 1590.15 | 1.79 | 198.77 | 1288.93 |
| `finalizeBooleanResult` | HEALING | 16 | 1339.60 | 0.93 | 83.72 | 268.42 |
| `healDegenerateSliverFaces` | HEALING | 16 | 1315.45 | 1257.81 | 82.22 | 263.78 |
| `healInvalidBooleanCut` | HEALING | 3 | 1070.77 | 7.99 | 356.92 | 813.20 |
| `unifyBooleanShape` | HEALING | 4 | 481.82 | 1.12 | 120.46 | 398.48 |
| `buildSubShapeIndex` | SUBSHAPE_INDEX | 137 | 55.40 | 55.40 | 0.40 | 3.05 |
| `normalizeInputIfBloated` | HEALING | 52 | 22.59 | 22.59 | 0.43 | 3.77 |
| `sanitizeInflatedBooleanTolerances` | HEALING | 16 | 21.52 | 21.52 | 1.34 | 5.07 |
| `stripStrayOpenInternalShells` | HEALING | 16 | 1.12 | 1.12 | 0.07 | 0.26 |
| `filterDegenerateSliverSolids` | HEALING | 24 | 1.00 | 1.00 | 0.04 | 0.18 |
| `areAllNonManifoldEdgesBalanced` | VALIDATION | 5 | 0.99 | 0.99 | 0.20 | 0.40 |
| `detectCrossSolidContact` | VALIDATION | 39 | 0.50 | 0.50 | 0.01 | 0.09 |

## 4. OCCT API 統計
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 3 | 73939.42 | 73939.42 | 24646.47 | 30724.13 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 10 | 51386.35 | 51386.35 | 5138.64 | 18612.72 | 0 | 0.00 |
| `BRepAlgoAPI_Common.Build` | OCCT_COMMON | 13 | 38956.39 | 38956.39 | 2996.65 | 7714.23 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.Build` | OCCT_BOOLEAN | 1 | 16778.01 | 16778.01 | 16778.01 | 16778.01 | 0 | 0.00 |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 278 | 11533.20 | 11533.20 | 41.49 | 781.15 | 38 | 185.34 |
| `BRepBndLib.AddOptimal` | OCCT_BBOX | 10 | 6216.12 | 6216.12 | 621.61 | 2434.02 | 0 | 0.00 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 7 | 4162.29 | 4162.29 | 594.61 | 2047.20 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 10 | 3408.82 | 3408.82 | 340.88 | 451.49 | 0 | 0.00 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 7 | 2926.41 | 2926.41 | 418.06 | 1402.87 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 57 | 1607.64 | 1607.64 | 28.20 | 333.42 | 1 | 11.67 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 316 | 1521.50 | 1521.50 | 4.82 | 51.08 | 2 | 10.51 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 152 | 1364.67 | 1364.67 | 8.98 | 289.05 | 0 | 0.00 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 7 | 857.70 | 857.70 | 122.53 | 423.89 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 7 | 799.78 | 799.78 | 114.25 | 434.07 | 0 | 0.00 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 16 | 388.72 | 388.72 | 24.30 | 55.44 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 247 | 276.96 | 276.96 | 1.12 | 6.27 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 273 | 265.91 | 265.91 | 0.97 | 13.12 | 47 | 23.40 |
| `BRepBndLib.Add` | OCCT_BBOX | 349 | 198.18 | 198.18 | 0.57 | 15.67 | 5 | 36.63 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 44 | 112.77 | 112.77 | 2.56 | 7.51 | 0 | 0.00 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 1 | 103.67 | 103.67 | 103.67 | 103.67 | 0 | 0.00 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 3 | 92.67 | 92.67 | 30.89 | 34.14 | 0 | 0.00 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 26 | 78.99 | 78.99 | 3.04 | 24.29 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 4 | 20.29 | 20.29 | 5.07 | 8.30 | 0 | 0.00 |
| `BRepBuilderAPI_Sewing.Perform` | OCCT_SEWING | 1 | 19.21 | 19.21 | 19.21 | 19.21 | 0 | 0.00 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 284 | 10.52 | 10.52 | 0.04 | 0.30 | 0 | 0.00 |
| `BRepPrimAPI_MakeRevol_1` | OCCT_REVOL | 20 | 9.64 | 9.64 | 0.48 | 2.91 | 10 | 0.19 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 69 | 8.48 | 8.48 | 0.12 | 0.36 | 16 | 0.93 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 2 | 7.64 | 7.64 | 3.82 | 6.28 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 14 | 4.22 | 4.22 | 0.30 | 1.61 | 7 | 0.18 |
| `BRepPrimAPI_MakeRevol.Build` | OCCT_REVOL | 1 | 0.02 | 0.02 | 0.02 | 0.02 | 0 | 0.00 |

## 5. 重複運算候選清單 (Top 30)
| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| DUP-31 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 36.36 | 36.36 | feat:pat-l2-3@1 | batchBooleanShapes, unifySameDomain |
| DUP-82 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBndLib.Add` | 3 (2) | 27.99 | 27.99 | feat:fuse-stage3@1 | BOOLEAN:fuse-stage3, healDegenerateSliverFaces, tesselateShape |
| DUP-30 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 24.18 | 24.18 | feat:pat-l2-2@1 | executeClassifiedBooleanOp, unifySameDomain |
| DUP-33 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 22.68 | 22.68 | ephem#355@1 | CUT_WITH_SURFACE:cut-l1-in, unifySameDomain |
| DUP-83 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBuilderAPI_Copy_2` | 2 (1) | 11.82 | 11.82 | feat:fuse-stage3@1 | exportStepFromShapes, tesselateShape |
| DUP-29 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 11.67 | 11.67 | feat:pat-l2-1@1 | validateGeometry |
| DUP-37 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 11.14 | 11.14 | ephem#387@1 | CUT_WITH_SURFACE:cut-l2-in, unifySameDomain |
| DUP-3 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.54 | 9.54 | ephem#46@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-6 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.26 | 9.26 | ephem#77@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-24 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.26 | 9.26 | ephem#274@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-42 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.17 | 9.17 | ephem#426@1 | CUT_WITH_SURFACE:cut-l1-in-mir-raw, unifySameDomain |
| DUP-8 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 9.16 | 9.16 | feat:fuse-stage1@1 | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp, unifySameDomain |
| DUP-13 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.15 | 9.15 | ephem#124@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-16 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.10 | 9.10 | ephem#155@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-21 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.05 | 9.05 | ephem#243@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-27 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 8.64 | 8.64 | ephem#307@1 | CUT_WITH_SURFACE:cut-l1-mir-raw, unifySameDomain |
| DUP-44 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBndLib.Add` | 2 (1) | 7.91 | 7.91 | feat:shell-1mm@1 | healDegenerateSliverFaces, tesselateShape |
| DUP-35 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepGProp.SurfaceProperties_1` | 2 (1) | 6.03 | 6.03 | feat:surf-l2-in@1 | CUT_WITH_SURFACE:cut-l2-in, SURFACE_OFFSET:surf-l2-in |
| DUP-40 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepGProp.SurfaceProperties_1` | 2 (1) | 4.49 | 4.49 | feat:surf-l1-in-mir@1 | CUT_WITH_SURFACE:cut-l1-in-mir-raw, SURFACE_OFFSET:surf-l1-in-mir |
| DUP-81 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBuilderAPI_Copy_2` | 2 (1) | 4.23 | 4.23 | feat:trim-hex/solid[0]@1 | BOOLEAN:trim-hex, tryLocalizedBooleanFuse |
| DUP-78 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 1.92 | 1.92 | out:OCCT_REVOL#1784@1 | REVOLVE:rev-wing |
| DUP-38 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 1.89 | 1.89 | tool:rev-l2-in-wedge:FUSE@1 | CUT_WITH_SURFACE:cut-l2-in |
| DUP-120 | UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-wedge` | 1 (1) | 1.25 | 0.69 | feat:cut-l1@3 | DAGEngine.recomputeDocument |
| DUP-17 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 1.23 | 1.23 | tool:rev-l2-wedge:FUSE@2 | CUT_WITH_SURFACE:cut-l2 |
| DUP-116 | UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-wedge` | 1 (1) | 1.17 | 0.68 | feat:pad-base@3 | DAGEngine.recomputeDocument |
| DUP-112 | UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-base` | 1 (1) | 1.11 | 0.57 | - | DAGEngine.recomputeDocument |
| DUP-7 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 0.86 | 0.86 | tool:rev-l2-wedge:FUSE@1 | CUT_WITH_SURFACE:cut-l2 |
| DUP-34 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 0.74 | 0.74 | tool:rev-l1-in-wedge:FUSE@1 | CUT_WITH_SURFACE:cut-l1-in |
| DUP-25 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 0.72 | 0.72 | tool:rev-l2-wedge:FUSE@3 | CUT_WITH_SURFACE:cut-l2 |
| DUP-10 | DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 2 (1) | 0.56 | 0.56 | feat:fuse-stage1@1 | exportStepFromShapes |

## 6. Cache 命中統計
| Bucket | Hits | Misses | Total | Hit Rate (%) |
| :--- | ---: | ---: | ---: | ---: |
| `dagFeatureCache` | 60 | 119 | 179 | 33.52% |
| `tipMeshCache` | 0 | 5 | 5 | 0.00% |
| `solidMassCache` | 725 | 90 | 815 | 88.96% |
| `fusePairCheckCache` | 9 | 1 | 10 | 90.00% |

## 7. 最耗時前 20 個程序 (Single Span)
| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |
| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| 1 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 131440.54 | 9.82 | OK |
| 2 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 73026.15 | 21.21 | OK |
| 3 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-1mm | scopedBooleanExecutor | 51487.35 | 0.20 | OK |
| 4 | PROCEDURE | `batchBooleanShapes` | shell-1mm | booleanBatchExecutor | 51472.19 | 7.04 | OK |
| 5 | PROCEDURE | `executeMultiBodyBooleanFeature` | trim-hex | scopedBooleanExecutor | 31460.04 | 0.13 | OK |
| 6 | PROCEDURE | `executeClassifiedBooleanOp` | trim-hex | booleanCoreExecutor | 31459.92 | 16.19 | OK |
| 7 | OCCT_API | `BRepAlgoAPI_Cut.Build` | trim-hex | executeClassifiedBooleanOp | 30724.13 | 30724.13 | OK |
| 8 | PROCEDURE | `verifyBatchCutCoverage` | shell-1mm | booleanBatchExecutor | 29873.35 | 11.65 | OK |
| 9 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-stage3 | scopedBooleanExecutor | 23776.35 | 0.16 | OK |
| 10 | PROCEDURE | `executeClassifiedBooleanOp` | fuse-stage3 | booleanCoreExecutor | 23776.20 | 0.15 | OK |
| 11 | PROCEDURE | `tryLocalizedBooleanFuse` | fuse-stage3 | localizedBooleanFuse | 23493.37 | 5073.23 | OK |
| 12 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-a | scopedBooleanExecutor | 23333.65 | 0.28 | OK |
| 13 | PROCEDURE | `executeClassifiedBooleanOp` | shell-a | booleanCoreExecutor | 23333.37 | 4.36 | OK |
| 14 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-a | executeClassifiedBooleanOp | 22702.87 | 22702.87 | OK |
| 15 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-1mm | batchBooleanShapes | 20512.42 | 20512.42 | OK |
| 16 | PROCEDURE | `executeMultiBodyBooleanFeature` | pat-l1-mir-4 | scopedBooleanExecutor | 19261.05 | 0.23 | OK |
| 17 | PROCEDURE | `batchBooleanShapes` | pat-l1-mir-4 | booleanBatchExecutor | 19246.97 | 6.98 | OK |
| 18 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | pat-l1-mir-4 | batchBooleanShapes | 18612.72 | 18612.72 | OK |
| 19 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-inner-1 | scopedBooleanExecutor | 16871.11 | 0.87 | OK |
| 20 | PROCEDURE | `batchBooleanShapes` | fuse-inner-1 | booleanBatchExecutor | 16831.88 | 4.13 | OK |

## 8. Feature 上下游呼叫關係 (Top 20)
| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `shell-1mm` | BOOLEAN | cut-l1-in-mir, mv-l1-in-mir-180, mv-l1-in-mir-270, mv-l1-in-mir-90, shell-a | fuse-wings-3, rev-wing, trim-hex | 51502.78 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Common.Build(4), BRepAlgoAPI_Cut.Build(1) |
| `trim-hex` | BOOLEAN | shell-1mm, trim-hex-out | fuse-stage3 | 31675.58 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(4) |
| `fuse-stage3` | BOOLEAN | fuse-wings-3, trim-hex | - | 24573.02 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_BuilderAlgo.Build(1), BRepGProp.VolumeProperties_1(2) |
| `shell-a` | BOOLEAN | fuse-inner-1, pat-l1-mir-4 | rev-l1-in-mir-wedge, shell-1mm | 23639.90 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(2) |
| `pat-l1-mir-4` | BOOLEAN | cut-l1-mir, mv-l1-mir-180, mv-l1-mir-270, mv-l1-mir-90, pat-l1-4 | rev-l1-in-wedge, shell-a, trim-hex-out | 19269.34 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(5) |
| `fuse-inner-1` | BOOLEAN | cut-l1-in, cut-l2-in, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, mv-l2-in-180, mv-l2-in-270, mv-l2-in-90, pad-in-base | shell-a | 16879.01 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(9) |
| `trim-hex-out` | BOOLEAN | pad-hex, pat-l1-mir-4 | trim-hex | 7589.84 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Common.Build(1), BRepGProp.VolumeProperties_1(4) |
| `pat-l1-4` | CIRCULAR_PATTERN | cut-l1, pat-l2-3 | mv-l1-mir-90, pat-l1-mir-4 | 6361.46 | batchBooleanShapes(1), unifySameDomain(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(3) |
| `fuse-wings-3` | BOOLEAN | common-wings, mv-wing-120, mv-wing-240, shell-1mm | fuse-stage3, pad-hex | 5367.37 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(4) |
| `pat-l2-3` | CIRCULAR_PATTERN | cut-l2, pat-l2-2 | pat-l1-4 | 2821.64 | executeClassifiedBooleanOp(1), validateGeometry(2) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(7) |
| `pat-l2-1` | CIRCULAR_PATTERN | cut-l1-mir, cut-l2 | pat-l2-2 | 2731.83 | executeClassifiedBooleanOp(1), classifySingleBooleanOutcome(1) | BRepAlgoAPI_Fuse.Build(1), BRepAlgoAPI_Common.Build(1) |
| `fuse-stage1` | BOOLEAN | cut-l1, cut-l2, pad-base | rev-l1-mir-wedge | 2149.47 | executeMultiBodyBooleanFeature(3), batchBooleanShapes(3) | BRepAlgoAPI_Fuse.Build(3), BRepAlgoAPI_Common.Build(6) |
| `pat-l2-2` | CIRCULAR_PATTERN | cut-l2, pat-l2-1 | pat-l2-3 | 1728.23 | executeClassifiedBooleanOp(1), validateGeometry(2) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(6) |
| `cut-l2` | CUT_WITH_SURFACE | rev-l2-wedge, surf-l2-ext | fuse-stage1, pat-l2-1, pat-l2-2, pat-l2-3 | 1316.19 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(36) |
| `cut-l1` | CUT_WITH_SURFACE | rev-l1-wedge, surf-l1-ext | fuse-stage1, pat-l1-4, rev-l2-wedge | 1203.24 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(33) |
| `cut-l1-in` | CUT_WITH_SURFACE | rev-l1-in-wedge, surf-l1-in | fuse-inner-1, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, rev-l2-in-wedge | 943.96 | unifySameDomain(1), buildSubShapeIndex(2) | BRepAlgoAPI_Splitter.Build(1), BRepGProp.VolumeProperties_1(10) |
| `fillet-r5` | FILLET | pad-wing | common-wings | 795.62 | buildSubShapeIndex(8) | BRepGProp.VolumeProperties_1(5), BRepFilletAPI_MakeFillet.Build(1) |
| `common-wings` | BOOLEAN | fillet-r5, rev-wing | fuse-wings-3, mv-wing-120, mv-wing-240 | 679.17 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Common.Build(1), BRepGProp.VolumeProperties_1(4) |
| `cut-l2-in` | CUT_WITH_SURFACE | rev-l2-in-wedge, surf-l2-in | fuse-inner-1, mv-l2-in-180, mv-l2-in-270, mv-l2-in-90, pad-in-base | 587.98 | unifySameDomain(1), buildSubShapeIndex(2) | BRepAlgoAPI_Splitter.Build(1), BRepGProp.VolumeProperties_1(12) |
| `cut-l1-in-mir-raw` | CUT_WITH_SURFACE | rev-l1-in-mir-wedge, surf-l1-in-mir | cut-l1-in-mir | 537.60 | unifySameDomain(1), buildSubShapeIndex(2) | BRepGProp.VolumeProperties_1(10), BRepAlgoAPI_Splitter.Build(1) |
