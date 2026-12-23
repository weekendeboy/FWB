# CAD Kernel Performance Profile — exam-304-2-headless

- Test File: `src/workers/__tests__/exam-304-2-headless.occt.test.ts`
- Generated: `2026-12-23T04:47:26.883Z`
- Wall Duration: **356434.41 ms** (Stage sum: **356430.89 ms**)
- Spans: total **4007** (Stage 4 / Feature 179 / Procedure 499 / OCCT API 3325)
- Duplicate Candidates: **253** groups, **466** extra calls, wasted inclusive **27801.29 ms** (exclusive **27799.56 ms**)

## 1. Stage 耗時
| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| beforeAll / setup | OK | 6006.63 | 505.65 | 0 (0/0) | 5 | 23 |
| Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | OK | 3863.05 | 9.40 | 19 (19/0) | 43 | 212 |
| Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | OK | 229599.58 | 37.47 | 83 (83/0) | 333 | 1836 |
| Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | OK | 116961.64 | 44.61 | 77 (17/60) | 118 | 1254 |

## 2. Feature 耗時排名 (Top 25)
| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `shell-1mm` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 66780.03 | 1.48 | 1 (0/0/0) | 19 | 123 |
| `shell-a` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 40932.53 | 1.19 | 1 (0/0/0) | 15 | 96 |
| `trim-hex` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 39363.70 | 2.63 | 1 (0/0/0) | 19 | 65 |
| `fuse-stage3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 36743.73 | 9.76 | 1 (0/0/0) | 15 | 343 |
| `pat-l1-mir-4` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 32452.83 | 1.01 | 1 (0/0/0) | 18 | 72 |
| `fuse-inner-1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 27869.72 | 1.89 | 1 (0/0/0) | 22 | 58 |
| `pat-l1-4` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 13549.52 | 4.68 | 1 (0/0/0) | 49 | 125 |
| `trim-hex-out` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 9553.75 | 4.33 | 1 (0/0/0) | 14 | 53 |
| `fuse-wings-3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 9086.66 | 1.17 | 1 (0/0/0) | 17 | 124 |
| `pat-l2-3` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 5103.06 | 2.05 | 1 (0/0/0) | 21 | 39 |
| `pat-l2-1` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 4746.96 | 3.03 | 1 (0/0/0) | 23 | 38 |
| `mv-wing-240` | MOVE_BODY | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 3203.19 | 3.58 | 1 (0/0/0) | 2 | 28 |
| `mv-wing-120` | MOVE_BODY | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 3176.84 | 4.82 | 1 (0/0/0) | 2 | 21 |
| `pat-l2-2` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 3145.17 | 2.06 | 1 (0/0/0) | 21 | 37 |
| `fuse-stage1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 2340.13 | 0.86 | 2 (0/0/0) | 34 | 70 |
| `common-wings` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 1814.72 | 1.55 | 1 (0/0/0) | 15 | 30 |
| `cut-l1-in-mir` | MOVE_BODY | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1564.08 | 3.04 | 1 (0/0/0) | 2 | 12 |
| `cut-l1-in` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1517.54 | 6.45 | 1 (0/0/0) | 3 | 20 |
| `cut-l2` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1445.77 | 7.59 | 2 (0/0/0) | 6 | 50 |
| `cut-l1-in-mir-raw` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1435.32 | 3.98 | 1 (0/0/0) | 3 | 20 |
| `mv-l1-in-mir-90` | MOVE_BODY | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1417.14 | 2.40 | 1 (0/0/0) | 2 | 15 |
| `mv-l1-in-mir-270` | MOVE_BODY | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1399.91 | 2.94 | 1 (0/0/0) | 2 | 29 |
| `mv-l1-in-270` | MOVE_BODY | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1383.38 | 4.10 | 1 (0/0/0) | 2 | 64 |
| `mv-l1-in-mir-180` | MOVE_BODY | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1313.67 | 3.12 | 1 (0/0/0) | 2 | 22 |
| `mv-l1-in-180` | MOVE_BODY | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1274.90 | 3.74 | 1 (0/0/0) | 2 | 57 |

## 3. Procedure 耗時排名 (Top 25)
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `DAGEngine.recomputeDocument` | DAG_RECOMPUTE | 5 | 335533.30 | 37.75 | 67106.66 | 220355.88 |
| `executeMultiBodyBooleanFeature` | BOOLEAN_PIPELINE | 12 | 262518.60 | 7.54 | 21876.55 | 66256.97 |
| `executeClassifiedBooleanOp` | BOOLEAN_PIPELINE | 11 | 145005.97 | 24.08 | 13182.36 | 39874.65 |
| `batchBooleanShapes` | BOOLEAN_PIPELINE | 7 | 135933.31 | 30.18 | 19419.04 | 65751.36 |
| `precomputeCutCoverageContext` | COVERAGE | 1 | 32793.75 | 15.55 | 32793.75 | 32793.75 |
| `tesselateBodyOutputs` | TESSELLATION | 5 | 8674.12 | 1.04 | 1734.83 | 4977.15 |
| `tesselateShape` | TESSELLATION | 5 | 8673.08 | 595.26 | 1734.62 | 4976.98 |
| `readStepStream` | STEP_IMPORT | 7 | 8235.61 | 155.94 | 1176.52 | 3659.12 |
| `validateGeometry` | VALIDATION | 44 | 6744.86 | 114.71 | 153.29 | 1130.99 |
| `classifySingleBooleanOutcome` | CLASSIFICATION | 11 | 5856.21 | 2.71 | 532.38 | 2183.91 |
| `unifySameDomain` | HEALING | 29 | 5213.65 | 31.53 | 179.78 | 1344.96 |
| `finalizeBooleanResult` | HEALING | 18 | 3674.47 | 1.06 | 204.14 | 696.71 |
| `healDegenerateSliverFaces` | HEALING | 18 | 3647.85 | 10.77 | 202.66 | 691.68 |
| `exportStepFromShapes` | STEP_EXPORT | 7 | 2158.36 | 177.49 | 308.34 | 1153.05 |
| `unifyBooleanShape` | HEALING | 7 | 1978.52 | 3.40 | 282.65 | 919.28 |
| `healInvalidBooleanCut` | HEALING | 3 | 1837.20 | 4.56 | 612.40 | 800.79 |
| `tryLocalizedBooleanFuse` | BOOLEAN_PIPELINE | 7 | 1040.67 | 6.83 | 148.67 | 1039.43 |
| `buildSubShapeIndex` | SUBSHAPE_INDEX | 137 | 74.02 | 74.02 | 0.54 | 3.79 |
| `normalizeInputIfBloated` | HEALING | 54 | 28.96 | 28.96 | 0.54 | 4.21 |
| `sanitizeInflatedBooleanTolerances` | HEALING | 18 | 23.57 | 23.57 | 1.31 | 4.85 |
| `areAllNonManifoldEdgesBalanced` | VALIDATION | 5 | 1.99 | 1.99 | 0.40 | 0.48 |
| `filterDegenerateSliverSolids` | HEALING | 25 | 1.25 | 1.25 | 0.05 | 0.21 |
| `stripStrayOpenInternalShells` | HEALING | 18 | 1.24 | 1.24 | 0.07 | 0.24 |
| `detectCrossSolidContact` | VALIDATION | 44 | 0.84 | 0.84 | 0.02 | 0.12 |
| `verifyBatchCutCoverage` | COVERAGE | 1 | 0.29 | 0.29 | 0.29 | 0.29 |

## 4. OCCT API 統計
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 13 | 110999.99 | 110999.99 | 8538.46 | 30228.36 | 0 | 0.00 |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 3 | 102598.44 | 102598.44 | 34199.48 | 36941.44 | 0 | 0.00 |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 734 | 57782.51 | 57782.51 | 78.72 | 846.88 | 371 | 26911.45 |
| `BRepAlgoAPI_Common.Build` | OCCT_COMMON | 19 | 43153.44 | 43153.44 | 2271.23 | 7434.86 | 0 | 0.00 |
| `BRepBndLib.AddOptimal` | OCCT_BBOX | 14 | 12651.72 | 12651.72 | 903.69 | 2763.59 | 1 | 76.42 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 993 | 5356.06 | 5356.06 | 5.39 | 40.71 | 2 | 16.31 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 10 | 5272.94 | 5272.94 | 527.29 | 708.01 | 0 | 0.00 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 7 | 4557.86 | 4557.86 | 651.12 | 2142.36 | 0 | 0.00 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 7 | 3521.80 | 3521.80 | 503.12 | 1457.99 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 66 | 2935.54 | 2935.54 | 44.48 | 365.62 | 7 | 760.73 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 7 | 1072.39 | 1072.39 | 153.20 | 569.71 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 111 | 928.86 | 928.86 | 8.37 | 270.89 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 7 | 881.38 | 881.38 | 125.91 | 476.63 | 0 | 0.00 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 16 | 671.41 | 671.41 | 41.96 | 102.17 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 321 | 513.21 | 513.21 | 1.60 | 15.52 | 0 | 0.00 |
| `BRepBndLib.Add` | OCCT_BBOX | 287 | 361.63 | 361.63 | 1.26 | 18.45 | 8 | 23.41 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 248 | 336.05 | 336.05 | 1.35 | 14.54 | 33 | 6.26 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 3 | 135.80 | 135.80 | 45.27 | 59.19 | 0 | 0.00 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 29 | 115.35 | 115.35 | 3.98 | 19.22 | 0 | 0.00 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 1 | 107.75 | 107.75 | 107.75 | 107.75 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 32 | 76.68 | 76.68 | 2.40 | 7.28 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 3 | 41.05 | 41.05 | 13.68 | 32.08 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 4 | 24.88 | 24.88 | 6.22 | 9.68 | 0 | 0.00 |
| `BRepPrimAPI_MakeRevol_1` | OCCT_REVOL | 20 | 13.82 | 13.82 | 0.69 | 3.51 | 10 | 0.23 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 284 | 10.67 | 10.67 | 0.04 | 0.51 | 0 | 0.00 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 69 | 8.63 | 8.63 | 0.13 | 0.35 | 16 | 0.89 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 14 | 4.46 | 4.46 | 0.32 | 2.11 | 7 | 0.17 |
| `BRepPrimAPI_MakeBox_3` | OCCT_BOX | 2 | 0.23 | 0.23 | 0.11 | 0.21 | 0 | 0.00 |
| `BRepPrimAPI_MakeRevol.Build` | OCCT_REVOL | 1 | 0.02 | 0.02 | 0.02 | 0.02 | 0 | 0.00 |

## 5. 重複運算候選清單 (Top 30)
| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| DUP-208 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 5 (4) | 2421.83 | 2421.83 | feat:common-wings/solid[1]@1 | BOOLEAN:common-wings, MOVE_BODY:mv-wing-120, MOVE_BODY:mv-wing-240 |
| DUP-205 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 4 (3) | 1774.63 | 1774.63 | feat:fillet-r5/solid[1]@1 | FILLET:fillet-r5, MOVE_BODY:mv-wing-120, MOVE_BODY:mv-wing-240 |
| DUP-210 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 1253.09 | 1253.09 | feat:mv-wing-120/solid[1]@1 | MOVE_BODY:mv-wing-120, MOVE_BODY:mv-wing-240 |
| DUP-147 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 973.68 | 973.68 | feat:cut-l1-in-mir-raw/solid[0]@1 | CUT_WITH_SURFACE:cut-l1-in-mir-raw, MOVE_BODY:cut-l1-in-mir |
| DUP-151 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 933.72 | 933.72 | feat:cut-l1-in-mir/solid[1]@1 | MOVE_BODY:cut-l1-in-mir, MOVE_BODY:mv-l1-in-mir-90 |
| DUP-157 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 835.92 | 835.92 | feat:mv-l1-in-mir-180/solid[1]@1 | MOVE_BODY:mv-l1-in-mir-180, MOVE_BODY:mv-l1-in-mir-270 |
| DUP-154 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 820.87 | 820.87 | feat:mv-l1-in-mir-90/solid[1]@1 | MOVE_BODY:mv-l1-in-mir-180, MOVE_BODY:mv-l1-in-mir-90 |
| DUP-220 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 717.01 | 717.01 | feat:trim-hex-out/solid[1]@1 | BOOLEAN:trim-hex-out, executeMultiBodyBooleanFeature |
| DUP-219 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 5 (4) | 665.65 | 665.65 | feat:trim-hex-out/solid[0]@1 | BOOLEAN:trim-hex-out, classifySingleBooleanOutcome, executeClassifiedBooleanOp |
| DUP-217 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 651.32 | 651.32 | feat:pad-hex/solid[0]@1 | executeMultiBodyBooleanFeature |
| DUP-215 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 649.90 | 649.90 | feat:fuse-wings-3@1 | batchBooleanShapes, unifySameDomain |
| DUP-224 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 4 (3) | 641.35 | 641.35 | feat:trim-hex/solid[0]@1 | BOOLEAN:trim-hex, executeClassifiedBooleanOp, executeMultiBodyBooleanFeature |
| DUP-225 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 639.36 | 639.36 | feat:trim-hex/solid[1]@1 | BOOLEAN:trim-hex, executeClassifiedBooleanOp |
| DUP-91 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 634.23 | 634.23 | feat:mv-l2-in-90/solid[0]@1 | MOVE_BODY:mv-l2-in-180, MOVE_BODY:mv-l2-in-90 |
| DUP-102 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 633.06 | 633.06 | feat:mv-l2-in-270/solid[0]@1 | MOVE_BODY:mv-l1-in-90, MOVE_BODY:mv-l2-in-270 |
| DUP-118 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 631.09 | 631.09 | feat:mv-l1-in-180/solid[0]@1 | MOVE_BODY:mv-l1-in-180, MOVE_BODY:mv-l1-in-270 |
| DUP-96 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 620.52 | 620.52 | feat:mv-l2-in-180/solid[0]@1 | MOVE_BODY:mv-l2-in-180, MOVE_BODY:mv-l2-in-270 |
| DUP-127 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 595.69 | 595.69 | feat:mv-l1-in-270/solid[0]@1 | MOVE_BODY:mv-l1-in-270, executeMultiBodyBooleanFeature |
| DUP-168 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 590.22 | 590.22 | feat:shell-1mm/solid[0]@1 | BOOLEAN:shell-1mm, executeMultiBodyBooleanFeature |
| DUP-139 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 582.49 | 582.49 | feat:fuse-inner-1/solid[1]@1 | BOOLEAN:fuse-inner-1, classifySingleBooleanOutcome, executeClassifiedBooleanOp |
| DUP-110 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 578.80 | 578.80 | feat:mv-l1-in-90/solid[0]@1 | MOVE_BODY:mv-l1-in-180, MOVE_BODY:mv-l1-in-90 |
| DUP-212 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 558.20 | 558.20 | feat:mv-wing-240/solid[1]@1 | MOVE_BODY:mv-wing-240, batchBooleanShapes |
| DUP-222 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 522.58 | 522.58 | out:OCCT_UNIFY_SAME_DOMAIN#3285@1 | healInvalidBooleanCut, unifySameDomain |
| DUP-140 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 495.31 | 495.31 | feat:shell-a@1 | executeClassifiedBooleanOp, healInvalidBooleanCut |
| DUP-65 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 4 (3) | 458.10 | 458.10 | feat:pat-l1-4/solid[0]@1 | CIRCULAR_PATTERN:pat-l1-4, MOVE_BODY:mv-l1-mir-90, executeMultiBodyBooleanFeature |
| DUP-142 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 444.10 | 444.10 | feat:shell-a/solid[0]@1 | BOOLEAN:shell-a, executeMultiBodyBooleanFeature |
| DUP-161 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 441.75 | 441.75 | feat:mv-l1-in-mir-270/solid[1]@1 | MOVE_BODY:mv-l1-in-mir-270, precomputeCutCoverageContext |
| DUP-69 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 317.36 | 317.36 | feat:mv-l1-mir-180/solid[0]@1 | MOVE_BODY:mv-l1-mir-180, MOVE_BODY:mv-l1-mir-270 |
| DUP-76 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 315.12 | 315.12 | feat:pat-l1-mir-4@1 | batchBooleanShapes, unifySameDomain |
| DUP-63 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 304.89 | 304.89 | out:OCCT_UNIFY_SAME_DOMAIN#1192@1 | executeClassifiedBooleanOp, unifySameDomain |

## 6. Cache 命中統計
| Bucket | Hits | Misses | Total | Hit Rate (%) |
| :--- | ---: | ---: | ---: | ---: |
| `dagFeatureCache` | 60 | 119 | 179 | 33.52% |
| `tipMeshCache` | 0 | 5 | 5 | 0.00% |
| `solidMassCache` | 345 | 89 | 434 | 79.49% |
| `fusePairCheckCache` | 8 | 1 | 9 | 88.89% |

## 7. 最耗時前 20 個程序 (Single Span)
| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |
| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| 1 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 220355.88 | 11.70 | OK |
| 2 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 108758.33 | 19.42 | OK |
| 3 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-1mm | scopedBooleanExecutor | 66256.97 | 0.65 | OK |
| 4 | PROCEDURE | `batchBooleanShapes` | shell-1mm | booleanBatchExecutor | 65751.36 | 7.26 | OK |
| 5 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-a | scopedBooleanExecutor | 40438.57 | 1.01 | OK |
| 6 | PROCEDURE | `executeClassifiedBooleanOp` | shell-a | booleanCoreExecutor | 39874.65 | 4.32 | OK |
| 7 | PROCEDURE | `executeMultiBodyBooleanFeature` | trim-hex | scopedBooleanExecutor | 38481.76 | 0.39 | OK |
| 8 | PROCEDURE | `executeClassifiedBooleanOp` | trim-hex | booleanCoreExecutor | 37079.33 | 10.77 | OK |
| 9 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-a | executeClassifiedBooleanOp | 36941.44 | 36941.44 | OK |
| 10 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-stage3 | scopedBooleanExecutor | 35890.95 | 0.45 | OK |
| 11 | PROCEDURE | `executeClassifiedBooleanOp` | fuse-stage3 | booleanCoreExecutor | 34826.39 | 0.85 | OK |
| 12 | OCCT_API | `BRepAlgoAPI_Cut.Build` | trim-hex | executeClassifiedBooleanOp | 34779.22 | 34779.22 | OK |
| 13 | PROCEDURE | `precomputeCutCoverageContext` | shell-1mm | booleanBatchExecutor | 32793.75 | 15.55 | OK |
| 14 | PROCEDURE | `executeMultiBodyBooleanFeature` | pat-l1-mir-4 | scopedBooleanExecutor | 32128.62 | 0.72 | OK |
| 15 | PROCEDURE | `batchBooleanShapes` | pat-l1-mir-4 | booleanBatchExecutor | 31921.74 | 8.52 | OK |
| 16 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-1mm | batchBooleanShapes | 30877.78 | 30877.78 | OK |
| 17 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | fuse-stage3 | executeClassifiedBooleanOp | 30228.36 | 30228.36 | OK |
| 18 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | pat-l1-mir-4 | batchBooleanShapes | 29980.27 | 29980.27 | OK |
| 19 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-inner-1 | scopedBooleanExecutor | 27404.45 | 1.23 | OK |
| 20 | PROCEDURE | `batchBooleanShapes` | fuse-inner-1 | booleanBatchExecutor | 26969.47 | 3.79 | OK |

## 8. Feature 上下游呼叫關係 (Top 20)
| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `shell-1mm` | BOOLEAN | cut-l1-in-mir, mv-l1-in-mir-180, mv-l1-in-mir-270, mv-l1-in-mir-90, shell-a | fuse-wings-3, rev-wing, trim-hex | 66780.03 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Common.Build(10), BRepAlgoAPI_Cut.Build(1) |
| `shell-a` | BOOLEAN | fuse-inner-1, pat-l1-mir-4 | rev-l1-in-mir-wedge, shell-1mm | 40932.53 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(17) |
| `trim-hex` | BOOLEAN | shell-1mm, trim-hex-out | fuse-stage3 | 39363.70 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(15) |
| `fuse-stage3` | BOOLEAN | fuse-wings-3, trim-hex | - | 36743.73 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(10) |
| `pat-l1-mir-4` | BOOLEAN | cut-l1-mir, mv-l1-mir-180, mv-l1-mir-270, mv-l1-mir-90, pat-l1-4 | rev-l1-in-wedge, shell-a, trim-hex-out | 32452.83 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(14) |
| `fuse-inner-1` | BOOLEAN | cut-l1-in, cut-l2-in, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, mv-l2-in-180, mv-l2-in-270, mv-l2-in-90, pad-in-base | shell-a | 27869.72 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(26) |
| `pat-l1-4` | CIRCULAR_PATTERN | cut-l1, pat-l2-3 | mv-l1-mir-90, pat-l1-mir-4 | 13549.53 | executeClassifiedBooleanOp(3), unifySameDomain(4) | BRepAlgoAPI_Fuse.Build(3), BRepGProp.VolumeProperties_1(26) |
| `trim-hex-out` | BOOLEAN | pad-hex, pat-l1-mir-4 | trim-hex | 9553.75 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Common.Build(1), BRepGProp.VolumeProperties_1(9) |
| `fuse-wings-3` | BOOLEAN | common-wings, mv-wing-120, mv-wing-240, shell-1mm | fuse-stage3, pad-hex | 9086.66 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepGProp.VolumeProperties_1(14), BRepAlgoAPI_Fuse.Build(1) |
| `pat-l2-3` | CIRCULAR_PATTERN | cut-l2, pat-l2-2 | pat-l1-4 | 5103.06 | executeClassifiedBooleanOp(1), validateGeometry(3) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(12) |
| `pat-l2-1` | CIRCULAR_PATTERN | cut-l1-mir, cut-l2 | pat-l2-2 | 4746.96 | executeClassifiedBooleanOp(1), classifySingleBooleanOutcome(1) | BRepAlgoAPI_Fuse.Build(1), BRepAlgoAPI_Common.Build(1) |
| `fuse-stage1` | BOOLEAN | cut-l1, cut-l2, pad-base | rev-l1-mir-wedge | 3599.47 | executeMultiBodyBooleanFeature(3), batchBooleanShapes(3) | BRepAlgoAPI_Fuse.Build(3), BRepAlgoAPI_Common.Build(6) |
| `mv-wing-240` | MOVE_BODY | common-wings, mv-wing-120 | fuse-wings-3 | 3203.19 | buildSubShapeIndex(2) | BRepGProp.VolumeProperties_1(20), BRepBndLib.Add(4) |
| `mv-wing-120` | MOVE_BODY | common-wings | fuse-wings-3, mv-wing-240 | 3176.84 | buildSubShapeIndex(2) | BRepGProp.VolumeProperties_1(15), BRepBuilderAPI_Copy_2(3) |
| `pat-l2-2` | CIRCULAR_PATTERN | cut-l2, pat-l2-1 | pat-l2-3 | 3145.17 | executeClassifiedBooleanOp(1), unifySameDomain(2) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(12) |
| `cut-l2` | CUT_WITH_SURFACE | rev-l2-wedge, surf-l2-ext | fuse-stage1, pat-l2-1, pat-l2-2, pat-l2-3 | 2167.59 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(42) |
| `cut-l1` | CUT_WITH_SURFACE | rev-l1-wedge, surf-l1-ext | fuse-stage1, pat-l1-4, rev-l2-wedge | 1898.02 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(33) |
| `common-wings` | BOOLEAN | fillet-r5, rev-wing | fuse-wings-3, mv-wing-120, mv-wing-240 | 1814.72 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepGProp.VolumeProperties_1(12), BRepAlgoAPI_Common.Build(1) |
| `cut-l1-in-mir` | MOVE_BODY | cut-l1-in-mir-raw | mv-l1-in-mir-180, mv-l1-in-mir-270, mv-l1-in-mir-90, shell-1mm | 1564.08 | buildSubShapeIndex(2) | BRepGProp.VolumeProperties_1(8), BRepBndLib.Add(2) |
| `cut-l1-in` | CUT_WITH_SURFACE | rev-l1-in-wedge, surf-l1-in | fuse-inner-1, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, rev-l2-in-wedge | 1517.54 | unifySameDomain(1), buildSubShapeIndex(2) | BRepAlgoAPI_Splitter.Build(1), BRepGProp.VolumeProperties_1(11) |
