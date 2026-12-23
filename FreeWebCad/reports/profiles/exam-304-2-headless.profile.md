# CAD Kernel Performance Profile — exam-304-2-headless

- Test File: `src/workers/__tests__/exam-304-2-headless.occt.test.ts`
- Generated: `2026-12-23T06:25:46.440Z`
- Wall Duration: **265586.81 ms** (Stage sum: **265584.52 ms**)
- Spans: total **3481** (Stage 4 / Feature 179 / Procedure 498 / OCCT API 2800)
- Duplicate Candidates: **112** groups, **126** extra calls, wasted inclusive **649.76 ms** (exclusive **647.46 ms**)

## 1. Stage 耗時
| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| beforeAll / setup | OK | 6121.51 | 489.46 | 0 (0/0) | 5 | 23 |
| Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | OK | 3697.74 | 8.73 | 19 (19/0) | 43 | 202 |
| Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | OK | 183829.15 | 32.35 | 83 (83/0) | 332 | 1406 |
| Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | OK | 71936.12 | 37.17 | 77 (17/60) | 118 | 1169 |

## 2. Feature 耗時排名 (Top 25)
| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `shell-1mm` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 46624.87 | 1.28 | 1 (0/0/0) | 18 | 107 |
| `shell-a` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 38844.14 | 1.99 | 1 (0/0/0) | 15 | 80 |
| `pat-l1-mir-4` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 32095.50 | 1.19 | 1 (0/0/0) | 18 | 63 |
| `fuse-stage3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 31932.56 | 14.65 | 1 (0/0/0) | 15 | 337 |
| `fuse-inner-1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 27209.59 | 2.07 | 1 (0/0/0) | 22 | 40 |
| `trim-hex` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 21284.42 | 1.58 | 1 (0/0/0) | 19 | 52 |
| `pat-l1-4` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 12141.76 | 4.77 | 1 (0/0/0) | 49 | 113 |
| `trim-hex-out` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 4994.22 | 2.61 | 1 (0/0/0) | 14 | 47 |
| `pat-l2-3` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 4508.35 | 3.39 | 1 (0/0/0) | 21 | 35 |
| `pat-l2-1` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 4379.97 | 2.90 | 1 (0/0/0) | 23 | 34 |
| `fuse-wings-3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 3689.67 | 1.03 | 1 (0/0/0) | 17 | 114 |
| `pat-l2-2` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 2889.45 | 2.25 | 1 (0/0/0) | 21 | 32 |
| `fuse-stage1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 2462.41 | 0.96 | 2 (0/0/0) | 34 | 60 |
| `cut-l2` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1384.15 | 9.01 | 2 (0/0/0) | 6 | 42 |
| `cut-l1-in` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1288.14 | 8.30 | 1 (0/0/0) | 3 | 18 |
| `cut-l1` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1207.33 | 13.52 | 2 (0/0/0) | 6 | 40 |
| `fuse-stage1` | BOOLEAN | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 1146.70 | 0.58 | 1 (0/0/0) | 17 | 30 |
| `cut-l1-in-mir-raw` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 835.32 | 5.50 | 1 (0/0/0) | 3 | 18 |
| `cut-l2-in` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 749.60 | 3.96 | 1 (0/0/0) | 3 | 21 |
| `cut-l2` | CUT_WITH_SURFACE | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 738.42 | 7.95 | 1 (0/0/0) | 3 | 21 |
| `cut-l1` | CUT_WITH_SURFACE | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 694.75 | 11.02 | 1 (0/0/0) | 3 | 20 |
| `cut-l1-mir-raw` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 634.22 | 4.51 | 1 (0/0/0) | 3 | 18 |
| `fillet-r5` | FILLET | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 471.75 | 11.86 | 1 (0/0/0) | 8 | 255 |
| `surf-l1-fill` | SURFACE_FILL | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 421.32 | 5.58 | 2 (0/0/0) | 0 | 58 |
| `common-wings` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 404.76 | 1.24 | 1 (0/0/0) | 15 | 21 |

## 3. Procedure 耗時排名 (Top 25)
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `DAGEngine.recomputeDocument` | DAG_RECOMPUTE | 5 | 248082.31 | 63.72 | 49616.46 | 176861.60 |
| `executeMultiBodyBooleanFeature` | BOOLEAN_PIPELINE | 12 | 209105.08 | 6.00 | 17425.42 | 46611.92 |
| `executeClassifiedBooleanOp` | BOOLEAN_PIPELINE | 11 | 118163.10 | 20.04 | 10742.10 | 38396.13 |
| `batchBooleanShapes` | BOOLEAN_PIPELINE | 7 | 112966.03 | 34.96 | 16138.00 | 46590.33 |
| `verifyBatchCutCoverage` | COVERAGE | 1 | 19340.42 | 8.19 | 19340.42 | 19340.42 |
| `readStepStream` | STEP_IMPORT | 7 | 6600.81 | 123.44 | 942.97 | 3112.18 |
| `finalizeBooleanResult` | HEALING | 18 | 3431.80 | 1.06 | 190.66 | 736.96 |
| `healDegenerateSliverFaces` | HEALING | 18 | 3406.76 | 11.03 | 189.26 | 732.43 |
| `tesselateBodyOutputs` | TESSELLATION | 5 | 3248.95 | 1.04 | 649.79 | 1948.38 |
| `tesselateShape` | TESSELLATION | 5 | 3247.91 | 469.79 | 649.58 | 1948.14 |
| `unifySameDomain` | HEALING | 29 | 3167.22 | 28.73 | 109.21 | 784.99 |
| `classifySingleBooleanOutcome` | CLASSIFICATION | 11 | 2877.16 | 2.77 | 261.56 | 2092.85 |
| `validateGeometry` | VALIDATION | 44 | 2279.30 | 89.36 | 51.80 | 324.93 |
| `exportStepFromShapes` | STEP_EXPORT | 7 | 1634.76 | 120.77 | 233.54 | 965.92 |
| `healInvalidBooleanCut` | HEALING | 3 | 1317.04 | 8.64 | 439.01 | 914.91 |
| `unifyBooleanShape` | HEALING | 7 | 766.38 | 0.92 | 109.48 | 268.17 |
| `tryLocalizedBooleanFuse` | BOOLEAN_PIPELINE | 7 | 587.81 | 4.86 | 83.97 | 586.88 |
| `buildSubShapeIndex` | SUBSHAPE_INDEX | 137 | 60.52 | 60.52 | 0.44 | 3.06 |
| `normalizeInputIfBloated` | HEALING | 54 | 32.17 | 32.17 | 0.60 | 4.32 |
| `sanitizeInflatedBooleanTolerances` | HEALING | 18 | 22.36 | 22.36 | 1.24 | 4.37 |
| `areAllNonManifoldEdgesBalanced` | VALIDATION | 5 | 4.95 | 4.95 | 0.99 | 3.90 |
| `stripStrayOpenInternalShells` | HEALING | 18 | 1.24 | 1.24 | 0.07 | 0.24 |
| `filterDegenerateSliverSolids` | HEALING | 25 | 0.80 | 0.80 | 0.03 | 0.21 |
| `detectCrossSolidContact` | VALIDATION | 44 | 0.63 | 0.63 | 0.01 | 0.11 |

## 4. OCCT API 統計
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 13 | 108910.31 | 108910.31 | 8377.72 | 30689.28 | 0 | 0.00 |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 3 | 83496.88 | 83496.88 | 27832.29 | 37151.69 | 0 | 0.00 |
| `BRepAlgoAPI_Common.Build` | OCCT_COMMON | 13 | 27098.58 | 27098.58 | 2084.51 | 5292.77 | 0 | 0.00 |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 293 | 13415.86 | 13415.86 | 45.79 | 765.23 | 39 | 411.52 |
| `BRepBndLib.AddOptimal` | OCCT_BBOX | 10 | 7304.94 | 7304.94 | 730.49 | 2366.61 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 10 | 5301.56 | 5301.56 | 530.16 | 678.46 | 0 | 0.00 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 993 | 4791.03 | 4791.03 | 4.83 | 36.03 | 2 | 13.73 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 7 | 3628.24 | 3628.24 | 518.32 | 1859.59 | 0 | 0.00 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 7 | 2849.14 | 2849.14 | 407.02 | 1206.91 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 63 | 2314.63 | 2314.63 | 36.74 | 355.06 | 4 | 191.85 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 111 | 835.28 | 835.28 | 7.53 | 280.69 | 0 | 0.00 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 7 | 789.70 | 789.70 | 112.81 | 469.09 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 7 | 691.75 | 691.75 | 98.82 | 412.61 | 0 | 0.00 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 16 | 678.22 | 678.22 | 42.39 | 104.74 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 327 | 511.88 | 511.88 | 1.56 | 8.02 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 248 | 291.45 | 291.45 | 1.18 | 22.93 | 33 | 5.04 |
| `BRepBndLib.Add` | OCCT_BBOX | 210 | 180.59 | 180.59 | 0.86 | 12.95 | 4 | 19.20 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 3 | 152.56 | 152.56 | 50.85 | 77.01 | 0 | 0.00 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 29 | 100.69 | 100.69 | 3.47 | 18.42 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 32 | 59.19 | 59.19 | 1.85 | 4.72 | 0 | 0.00 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 1 | 58.21 | 58.21 | 58.21 | 58.21 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 4 | 34.75 | 34.75 | 8.69 | 13.22 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 3 | 28.35 | 28.35 | 9.45 | 22.12 | 0 | 0.00 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 69 | 16.84 | 16.84 | 0.24 | 1.08 | 16 | 1.69 |
| `BRepPrimAPI_MakeRevol_1` | OCCT_REVOL | 20 | 13.39 | 13.39 | 0.67 | 3.85 | 10 | 0.21 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 284 | 9.17 | 9.17 | 0.03 | 0.22 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 14 | 4.19 | 4.19 | 0.30 | 2.17 | 7 | 0.18 |
| `BRepPrimAPI_MakeBox_3` | OCCT_BOX | 2 | 0.22 | 0.22 | 0.11 | 0.21 | 0 | 0.00 |
| `BRepPrimAPI_MakeRevol.Build` | OCCT_REVOL | 1 | 0.02 | 0.02 | 0.02 | 0.02 | 0 | 0.00 |

## 5. 重複運算候選清單 (Top 30)
| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| DUP-84 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 124.30 | 124.30 | feat:trim-hex/solid[0]@1 | BOOLEAN:trim-hex, tryLocalizedBooleanFuse |
| DUP-34 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 87.48 | 87.48 | feat:pat-l1-4@1 | validateGeometry |
| DUP-32 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 75.86 | 75.86 | feat:pat-l2-3@1 | executeClassifiedBooleanOp, unifySameDomain |
| DUP-31 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 51.96 | 51.96 | feat:pat-l2-2@1 | validateGeometry |
| DUP-33 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 38.13 | 38.13 | feat:pat-l2-3@1 | validateGeometry |
| DUP-30 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 30.00 | 30.00 | feat:pat-l2-2@1 | executeClassifiedBooleanOp, unifySameDomain |
| DUP-36 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 21.63 | 21.63 | ephem#548@1 | CUT_WITH_SURFACE:cut-l1-in, unifySameDomain |
| DUP-13 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 21.41 | 21.41 | ephem#133@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-6 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 17.17 | 17.17 | ephem#77@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-16 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 15.68 | 15.68 | ephem#164@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-29 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 14.28 | 14.28 | feat:pat-l2-1@1 | validateGeometry |
| DUP-21 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 14.22 | 14.22 | ephem#261@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-3 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 14.19 | 14.19 | ephem#46@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-27 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 14.17 | 14.17 | ephem#334@1 | CUT_WITH_SURFACE:cut-l1-mir-raw, unifySameDomain |
| DUP-8 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 14.06 | 14.06 | feat:fuse-stage1@1 | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp, unifySameDomain |
| DUP-24 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 13.52 | 13.52 | ephem#292@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-45 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 13.39 | 13.39 | ephem#711@1 | CUT_WITH_SURFACE:cut-l1-in-mir-raw, unifySameDomain |
| DUP-85 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBndLib.Add` | 2 (1) | 12.95 | 12.95 | feat:fuse-stage3@1 | healDegenerateSliverFaces, tesselateShape |
| DUP-40 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 11.61 | 11.61 | ephem#580@1 | CUT_WITH_SURFACE:cut-l2-in, unifySameDomain |
| DUP-43 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepGProp.SurfaceProperties_1` | 2 (1) | 7.01 | 7.01 | feat:surf-l1-in-mir@1 | CUT_WITH_SURFACE:cut-l1-in-mir-raw, SURFACE_OFFSET:surf-l1-in-mir |
| DUP-38 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepGProp.SurfaceProperties_1` | 2 (1) | 6.72 | 6.72 | feat:surf-l2-in@1 | CUT_WITH_SURFACE:cut-l2-in, SURFACE_OFFSET:surf-l2-in |
| DUP-47 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBndLib.Add` | 2 (1) | 5.12 | 5.12 | feat:shell-1mm@1 | healDegenerateSliverFaces, tesselateShape |
| DUP-7 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 3.01 | 3.01 | tool:rev-l2-wedge:FUSE@1 | CUT_WITH_SURFACE:cut-l2 |
| DUP-106 | UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-wedge` | 1 (1) | 2.32 | 1.32 | feat:pad-base@3 | DAGEngine.recomputeDocument |
| DUP-17 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 1.61 | 1.61 | tool:rev-l2-wedge:FUSE@2 | CUT_WITH_SURFACE:cut-l2 |
| DUP-110 | UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-wedge` | 1 (1) | 1.61 | 0.88 | feat:cut-l1@3 | DAGEngine.recomputeDocument |
| DUP-102 | UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-base` | 1 (1) | 1.12 | 0.54 | - | DAGEngine.recomputeDocument |
| DUP-25 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 1.04 | 1.04 | tool:rev-l2-wedge:FUSE@3 | CUT_WITH_SURFACE:cut-l2 |
| DUP-41 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 3 (2) | 1.02 | 1.02 | tool:rev-l2-in-wedge:FUSE@1 | CUT_WITH_SURFACE:cut-l2-in |
| DUP-81 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 0.90 | 0.90 | out:OCCT_REVOL#2210@1 | REVOLVE:rev-wing |

## 6. Cache 命中統計
| Bucket | Hits | Misses | Total | Hit Rate (%) |
| :--- | ---: | ---: | ---: | ---: |
| `dagFeatureCache` | 60 | 119 | 179 | 33.52% |
| `tipMeshCache` | 0 | 5 | 5 | 0.00% |
| `solidMassCache` | 726 | 91 | 817 | 88.86% |
| `fusePairCheckCache` | 12 | 1 | 13 | 92.31% |

## 7. 最耗時前 20 個程序 (Single Span)
| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |
| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| 1 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 176861.60 | 9.08 | OK |
| 2 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 64859.16 | 47.78 | OK |
| 3 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-1mm | scopedBooleanExecutor | 46611.92 | 0.48 | OK |
| 4 | PROCEDURE | `batchBooleanShapes` | shell-1mm | booleanBatchExecutor | 46590.33 | 5.48 | OK |
| 5 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-a | scopedBooleanExecutor | 38396.98 | 0.86 | OK |
| 6 | PROCEDURE | `executeClassifiedBooleanOp` | shell-a | booleanCoreExecutor | 38396.13 | 5.42 | OK |
| 7 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-a | executeClassifiedBooleanOp | 37151.69 | 37151.69 | OK |
| 8 | PROCEDURE | `executeMultiBodyBooleanFeature` | pat-l1-mir-4 | scopedBooleanExecutor | 32083.69 | 1.12 | OK |
| 9 | PROCEDURE | `batchBooleanShapes` | pat-l1-mir-4 | booleanBatchExecutor | 32037.10 | 13.02 | OK |
| 10 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-stage3 | scopedBooleanExecutor | 31127.32 | 0.11 | OK |
| 11 | PROCEDURE | `executeClassifiedBooleanOp` | fuse-stage3 | booleanCoreExecutor | 31127.20 | 0.66 | OK |
| 12 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | pat-l1-mir-4 | batchBooleanShapes | 30689.28 | 30689.28 | OK |
| 13 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | fuse-stage3 | executeClassifiedBooleanOp | 28692.28 | 28692.28 | OK |
| 14 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-inner-1 | scopedBooleanExecutor | 27192.35 | 1.21 | OK |
| 15 | PROCEDURE | `batchBooleanShapes` | fuse-inner-1 | booleanBatchExecutor | 27118.85 | 5.59 | OK |
| 16 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | fuse-inner-1 | batchBooleanShapes | 26620.13 | 26620.13 | OK |
| 17 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-1mm | batchBooleanShapes | 25734.01 | 25734.01 | OK |
| 18 | PROCEDURE | `executeMultiBodyBooleanFeature` | trim-hex | scopedBooleanExecutor | 21147.24 | 0.12 | OK |
| 19 | PROCEDURE | `executeClassifiedBooleanOp` | trim-hex | booleanCoreExecutor | 21147.13 | 6.42 | OK |
| 20 | OCCT_API | `BRepAlgoAPI_Cut.Build` | trim-hex | executeClassifiedBooleanOp | 20611.19 | 20611.19 | OK |

## 8. Feature 上下游呼叫關係 (Top 20)
| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `shell-1mm` | BOOLEAN | cut-l1-in-mir, mv-l1-in-mir-180, mv-l1-in-mir-270, mv-l1-in-mir-90, shell-a | fuse-wings-3, rev-wing, trim-hex | 46624.87 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Cut.Build(1), BRepAlgoAPI_Common.Build(4) |
| `shell-a` | BOOLEAN | fuse-inner-1, pat-l1-mir-4 | rev-l1-in-mir-wedge, shell-1mm | 38844.14 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(2) |
| `pat-l1-mir-4` | BOOLEAN | cut-l1-mir, mv-l1-mir-180, mv-l1-mir-270, mv-l1-mir-90, pat-l1-4 | rev-l1-in-wedge, shell-a, trim-hex-out | 32095.50 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(5) |
| `fuse-stage3` | BOOLEAN | fuse-wings-3, trim-hex | - | 31932.56 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(4) |
| `fuse-inner-1` | BOOLEAN | cut-l1-in, cut-l2-in, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, mv-l2-in-180, mv-l2-in-270, mv-l2-in-90, pad-in-base | shell-a | 27209.59 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(9) |
| `trim-hex` | BOOLEAN | shell-1mm, trim-hex-out | fuse-stage3 | 21284.42 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(4) |
| `pat-l1-4` | CIRCULAR_PATTERN | cut-l1, pat-l2-3 | mv-l1-mir-90, pat-l1-mir-4 | 12141.76 | executeClassifiedBooleanOp(3), validateGeometry(5) | BRepAlgoAPI_Fuse.Build(3), BRepGProp.VolumeProperties_1(14) |
| `trim-hex-out` | BOOLEAN | pad-hex, pat-l1-mir-4 | trim-hex | 4994.22 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Common.Build(1), BRepGProp.VolumeProperties_1(4) |
| `pat-l2-3` | CIRCULAR_PATTERN | cut-l2, pat-l2-2 | pat-l1-4 | 4508.35 | executeClassifiedBooleanOp(1), validateGeometry(3) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(8) |
| `pat-l2-1` | CIRCULAR_PATTERN | cut-l1-mir, cut-l2 | pat-l2-2 | 4379.97 | executeClassifiedBooleanOp(1), classifySingleBooleanOutcome(1) | BRepAlgoAPI_Fuse.Build(1), BRepAlgoAPI_Common.Build(1) |
| `fuse-wings-3` | BOOLEAN | common-wings, mv-wing-120, mv-wing-240, shell-1mm | fuse-stage3, pad-hex | 3689.67 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(4) |
| `fuse-stage1` | BOOLEAN | cut-l1, cut-l2, pad-base | rev-l1-mir-wedge | 3609.11 | executeMultiBodyBooleanFeature(3), batchBooleanShapes(3) | BRepAlgoAPI_Fuse.Build(3), BRepAlgoAPI_Common.Build(6) |
| `pat-l2-2` | CIRCULAR_PATTERN | cut-l2, pat-l2-1 | pat-l2-3 | 2889.45 | executeClassifiedBooleanOp(1), validateGeometry(3) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(7) |
| `cut-l2` | CUT_WITH_SURFACE | rev-l2-wedge, surf-l2-ext | fuse-stage1, pat-l2-1, pat-l2-2, pat-l2-3 | 2122.57 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(36) |
| `cut-l1` | CUT_WITH_SURFACE | rev-l1-wedge, surf-l1-ext | fuse-stage1, pat-l1-4, rev-l2-wedge | 1902.08 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(33) |
| `cut-l1-in` | CUT_WITH_SURFACE | rev-l1-in-wedge, surf-l1-in | fuse-inner-1, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, rev-l2-in-wedge | 1288.14 | unifySameDomain(1), buildSubShapeIndex(2) | BRepAlgoAPI_Splitter.Build(1), BRepGProp.VolumeProperties_1(10) |
| `cut-l1-in-mir-raw` | CUT_WITH_SURFACE | rev-l1-in-mir-wedge, surf-l1-in-mir | cut-l1-in-mir | 835.32 | unifySameDomain(1), buildSubShapeIndex(2) | BRepGProp.VolumeProperties_1(10), BRepAlgoAPI_Splitter.Build(1) |
| `cut-l2-in` | CUT_WITH_SURFACE | rev-l2-in-wedge, surf-l2-in | fuse-inner-1, mv-l2-in-180, mv-l2-in-270, mv-l2-in-90, pad-in-base | 749.60 | unifySameDomain(1), buildSubShapeIndex(2) | BRepAlgoAPI_Splitter.Build(1), BRepGProp.VolumeProperties_1(12) |
| `surf-l1-fill` | SURFACE_FILL | sk-l1-guide, sk-l1-p0, sk-l1-p45 | surf-l1-ext | 652.54 | - | BRepOffsetAPI_MakeFilling.Build(6), BRepExtrema_DistShapeShape_2(72) |
| `cut-l1-mir-raw` | CUT_WITH_SURFACE | rev-l1-mir-wedge, surf-l1-mir-ext | cut-l1-mir | 634.22 | unifySameDomain(1), buildSubShapeIndex(2) | BRepAlgoAPI_Splitter.Build(1), BRepGProp.VolumeProperties_1(10) |
