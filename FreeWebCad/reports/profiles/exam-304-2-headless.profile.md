# CAD Kernel Performance Profile — exam-304-2-headless

- Test File: `src/workers/__tests__/exam-304-2-headless.occt.test.ts`
- Generated: `2026-12-23T05:45:57.915Z`
- Wall Duration: **276658.59 ms** (Stage sum: **276656.16 ms**)
- Spans: total **3518** (Stage 4 / Feature 179 / Procedure 499 / OCCT API 2836)
- Duplicate Candidates: **124** groups, **139** extra calls, wasted inclusive **2356.55 ms** (exclusive **2354.93 ms**)

## 1. Stage 耗時
| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| beforeAll / setup | OK | 3835.81 | 414.52 | 0 (0/0) | 5 | 23 |
| Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | OK | 2533.87 | 6.43 | 19 (19/0) | 43 | 205 |
| Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | OK | 167430.20 | 39.17 | 83 (83/0) | 333 | 1434 |
| Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | OK | 102856.28 | 57.92 | 77 (17/60) | 118 | 1174 |

## 2. Feature 耗時排名 (Top 25)
| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `shell-1mm` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 71299.79 | 1.40 | 1 (0/0/0) | 19 | 117 |
| `trim-hex` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 35370.77 | 2.25 | 1 (0/0/0) | 19 | 52 |
| `fuse-stage3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 34506.73 | 9.74 | 1 (0/0/0) | 15 | 337 |
| `shell-a` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 27011.99 | 1.08 | 1 (0/0/0) | 15 | 80 |
| `pat-l1-mir-4` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 20239.72 | 0.82 | 1 (0/0/0) | 18 | 67 |
| `fuse-inner-1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 17171.41 | 1.95 | 1 (0/0/0) | 22 | 44 |
| `fuse-wings-3` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 8850.83 | 1.58 | 1 (0/0/0) | 17 | 118 |
| `trim-hex-out` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 8636.60 | 3.69 | 1 (0/0/0) | 14 | 47 |
| `pat-l1-4` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 7575.40 | 3.21 | 1 (0/0/0) | 49 | 114 |
| `pat-l2-3` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 3037.32 | 1.65 | 1 (0/0/0) | 21 | 36 |
| `pat-l2-1` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 2859.15 | 3.03 | 1 (0/0/0) | 23 | 35 |
| `pat-l2-2` | CIRCULAR_PATTERN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1867.21 | 1.46 | 1 (0/0/0) | 21 | 33 |
| `fuse-stage1` | BOOLEAN | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 1515.84 | 0.79 | 2 (0/0/0) | 34 | 64 |
| `cut-l2` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 903.64 | 6.13 | 2 (0/0/0) | 6 | 42 |
| `cut-l1-in-mir-raw` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 883.96 | 7.26 | 1 (0/0/0) | 3 | 18 |
| `fillet-r5` | FILLET | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 802.37 | 19.12 | 1 (0/0/0) | 8 | 255 |
| `cut-l1-in` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 790.58 | 5.57 | 1 (0/0/0) | 3 | 18 |
| `cut-l1` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 771.59 | 9.47 | 2 (0/0/0) | 6 | 40 |
| `fuse-stage1` | BOOLEAN | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 771.13 | 0.68 | 1 (0/0/0) | 17 | 32 |
| `common-wings` | BOOLEAN | Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp | 751.60 | 1.93 | 1 (0/0/0) | 15 | 21 |
| `cut-l2` | CUT_WITH_SURFACE | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 464.89 | 3.26 | 1 (0/0/0) | 3 | 21 |
| `cut-l1` | CUT_WITH_SURFACE | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp | 459.33 | 7.79 | 1 (0/0/0) | 3 | 20 |
| `cut-l2-in` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 444.33 | 2.58 | 1 (0/0/0) | 3 | 21 |
| `cut-l1-mir-raw` | CUT_WITH_SURFACE | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 416.70 | 3.37 | 1 (0/0/0) | 3 | 18 |
| `surf-l1-fill` | SURFACE_FILL | Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp | 236.65 | 3.01 | 2 (0/0/0) | 0 | 58 |

## 3. Procedure 耗時排名 (Top 25)
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `DAGEngine.recomputeDocument` | DAG_RECOMPUTE | 5 | 257881.90 | 52.21 | 51576.38 | 159528.35 |
| `executeMultiBodyBooleanFeature` | BOOLEAN_PIPELINE | 12 | 222916.41 | 3.85 | 18576.37 | 70650.21 |
| `executeClassifiedBooleanOp` | BOOLEAN_PIPELINE | 11 | 118631.79 | 19.21 | 10784.71 | 35140.31 |
| `batchBooleanShapes` | BOOLEAN_PIPELINE | 7 | 118052.79 | 25.45 | 16864.68 | 70629.90 |
| `precomputeCutCoverageContext` | COVERAGE | 1 | 35796.66 | 14.09 | 35796.66 | 35796.66 |
| `tesselateBodyOutputs` | TESSELLATION | 5 | 8939.25 | 0.93 | 1787.85 | 5189.11 |
| `tesselateShape` | TESSELLATION | 5 | 8938.31 | 612.88 | 1787.66 | 5188.87 |
| `readStepStream` | STEP_IMPORT | 7 | 7548.09 | 142.32 | 1078.30 | 3617.62 |
| `validateGeometry` | VALIDATION | 44 | 3884.22 | 89.61 | 88.28 | 925.76 |
| `unifySameDomain` | HEALING | 29 | 3286.10 | 27.11 | 113.31 | 1365.75 |
| `finalizeBooleanResult` | HEALING | 18 | 3228.13 | 0.86 | 179.34 | 700.94 |
| `healDegenerateSliverFaces` | HEALING | 18 | 3192.38 | 8.86 | 177.35 | 686.84 |
| `classifySingleBooleanOutcome` | CLASSIFICATION | 11 | 2243.01 | 1.85 | 203.91 | 1347.65 |
| `exportStepFromShapes` | STEP_EXPORT | 7 | 1941.73 | 191.51 | 277.39 | 1068.86 |
| `healInvalidBooleanCut` | HEALING | 3 | 1123.31 | 4.88 | 374.44 | 863.97 |
| `tryLocalizedBooleanFuse` | BOOLEAN_PIPELINE | 7 | 1032.49 | 7.20 | 147.50 | 1031.74 |
| `unifyBooleanShape` | HEALING | 7 | 730.73 | 1.37 | 104.39 | 408.87 |
| `buildSubShapeIndex` | SUBSHAPE_INDEX | 137 | 57.82 | 57.82 | 0.42 | 4.52 |
| `sanitizeInflatedBooleanTolerances` | HEALING | 18 | 33.19 | 33.19 | 1.84 | 13.75 |
| `normalizeInputIfBloated` | HEALING | 54 | 24.41 | 24.41 | 0.45 | 3.35 |
| `areAllNonManifoldEdgesBalanced` | VALIDATION | 5 | 1.30 | 1.30 | 0.26 | 0.66 |
| `stripStrayOpenInternalShells` | HEALING | 18 | 1.17 | 1.17 | 0.07 | 0.23 |
| `filterDegenerateSliverSolids` | HEALING | 25 | 0.92 | 0.92 | 0.04 | 0.15 |
| `detectCrossSolidContact` | VALIDATION | 44 | 0.52 | 0.52 | 0.01 | 0.08 |
| `verifyBatchCutCoverage` | COVERAGE | 1 | 0.29 | 0.29 | 0.29 | 0.29 |

## 4. OCCT API 統計
| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 3 | 92620.58 | 92620.58 | 30873.53 | 34243.06 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 13 | 82838.73 | 82838.73 | 6372.21 | 30622.62 | 0 | 0.00 |
| `BRepAlgoAPI_Common.Build` | OCCT_COMMON | 19 | 45449.26 | 45449.26 | 2392.07 | 8280.93 | 0 | 0.00 |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 324 | 19417.66 | 19417.66 | 59.93 | 963.44 | 50 | 1854.62 |
| `BRepBndLib.AddOptimal` | OCCT_BBOX | 14 | 11962.55 | 11962.55 | 854.47 | 3080.32 | 1 | 49.42 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 993 | 4683.97 | 4683.97 | 4.72 | 41.12 | 2 | 12.13 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 7 | 4444.22 | 4444.22 | 634.89 | 2267.82 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 10 | 3491.72 | 3491.72 | 349.17 | 434.46 | 0 | 0.00 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 7 | 2961.55 | 2961.55 | 423.08 | 1284.88 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 64 | 2349.64 | 2349.64 | 36.71 | 416.75 | 5 | 405.41 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 7 | 875.83 | 875.83 | 125.12 | 460.98 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 7 | 843.59 | 843.59 | 120.51 | 467.30 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 111 | 827.15 | 827.15 | 7.45 | 261.85 | 0 | 0.00 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 16 | 401.22 | 401.22 | 25.08 | 57.80 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 321 | 380.35 | 380.35 | 1.19 | 14.74 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 248 | 316.58 | 316.58 | 1.28 | 20.63 | 33 | 6.22 |
| `BRepBndLib.Add` | OCCT_BBOX | 210 | 198.51 | 198.51 | 0.94 | 18.35 | 4 | 22.13 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 1 | 119.45 | 119.45 | 119.45 | 119.45 | 0 | 0.00 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 29 | 92.33 | 92.33 | 3.18 | 27.19 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 32 | 91.25 | 91.25 | 2.85 | 10.21 | 0 | 0.00 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 3 | 77.13 | 77.13 | 25.71 | 31.77 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 3 | 46.37 | 46.37 | 15.46 | 34.54 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 4 | 20.86 | 20.86 | 5.22 | 8.23 | 0 | 0.00 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 69 | 12.87 | 12.87 | 0.19 | 1.29 | 16 | 0.98 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 284 | 12.40 | 12.40 | 0.04 | 0.48 | 0 | 0.00 |
| `BRepPrimAPI_MakeRevol_1` | OCCT_REVOL | 20 | 9.82 | 9.82 | 0.49 | 2.62 | 10 | 0.17 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 14 | 3.88 | 3.88 | 0.28 | 2.04 | 7 | 0.14 |
| `BRepPrimAPI_MakeBox_3` | OCCT_BOX | 2 | 0.29 | 0.29 | 0.14 | 0.28 | 0 | 0.00 |
| `BRepPrimAPI_MakeRevol.Build` | OCCT_REVOL | 1 | 0.04 | 0.04 | 0.04 | 0.04 | 0 | 0.00 |

## 5. 重複運算候選清單 (Top 30)
| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |
| DUP-94 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 674.54 | 674.54 | feat:fuse-wings-3@1 | batchBooleanShapes, unifySameDomain |
| DUP-43 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 310.85 | 310.85 | feat:pat-l1-mir-4/solid[0]@1 | BOOLEAN:pat-l1-mir-4, executeMultiBodyBooleanFeature |
| DUP-57 | DUPLICATE_BREP_CHECK, CROSS_MODULE_DUPLICATE | `BRepCheck_Analyzer` | 2 (1) | 292.89 | 292.89 | feat:shell-1mm@1 | healInvalidBooleanCut, validateGeometry |
| DUP-42 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 194.95 | 194.95 | feat:pat-l1-mir-4@1 | batchBooleanShapes, unifySameDomain |
| DUP-96 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 184.18 | 184.18 | feat:trim-hex/solid[0]@1 | BOOLEAN:trim-hex, tryLocalizedBooleanFuse |
| DUP-52 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 103.73 | 103.73 | out:OCCT_UNIFY_SAME_DOMAIN#1557@1 | batchBooleanShapes, unifySameDomain |
| DUP-40 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 94.98 | 94.98 | out:OCCT_UNIFY_SAME_DOMAIN#1143@1 | unifySameDomain |
| DUP-41 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 57.70 | 57.70 | feat:pat-l1-4@1 | validateGeometry |
| DUP-10 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBndLib.AddOptimal` | 2 (1) | 49.42 | 49.42 | feat:fuse-stage1@1 | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp, tesselateShape |
| DUP-37 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 38.70 | 38.70 | out:OCCT_UNIFY_SAME_DOMAIN#994@1 | unifySameDomain |
| DUP-38 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 36.78 | 36.78 | feat:pat-l2-3@1 | executeClassifiedBooleanOp, unifySameDomain |
| DUP-35 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 24.88 | 24.88 | feat:pat-l2-2@1 | executeClassifiedBooleanOp, unifySameDomain |
| DUP-34 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 24.46 | 24.46 | out:OCCT_UNIFY_SAME_DOMAIN#938@1 | unifySameDomain |
| DUP-39 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 24.41 | 24.41 | feat:pat-l2-3@1 | validateGeometry |
| DUP-8 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 18.30 | 18.30 | feat:fuse-stage1@1 | Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp, batchBooleanShapes, unifySameDomain |
| DUP-55 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 17.68 | 17.68 | ephem#716@1 | CUT_WITH_SURFACE:cut-l1-in-mir-raw, unifySameDomain |
| DUP-36 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 17.05 | 17.05 | feat:pat-l2-2@1 | validateGeometry |
| DUP-45 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 14.68 | 14.68 | ephem#552@1 | CUT_WITH_SURFACE:cut-l1-in, unifySameDomain |
| DUP-32 | DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 (1) | 14.15 | 14.15 | feat:pat-l2-1@1 | unifySameDomain |
| DUP-97 | DUPLICATE_OCCT_OP, CROSS_MODULE_DUPLICATE | `BRepBndLib.Add` | 2 (1) | 14.10 | 14.10 | feat:fuse-stage3@1 | healDegenerateSliverFaces, tesselateShape |
| DUP-33 | DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 (1) | 13.35 | 13.35 | feat:pat-l2-1@1 | validateGeometry |
| DUP-26 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 10.12 | 10.12 | ephem#294@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-3 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.88 | 9.88 | ephem#46@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-28 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 9.73 | 9.73 | feat:fuse-stage1@3 | batchBooleanShapes, unifySameDomain |
| DUP-19 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 2 (1) | 9.49 | 9.49 | feat:fuse-stage1@2 | batchBooleanShapes, unifySameDomain |
| DUP-49 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.45 | 9.45 | ephem#584@1 | CUT_WITH_SURFACE:cut-l2-in, unifySameDomain |
| DUP-14 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.40 | 9.40 | ephem#134@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |
| DUP-6 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.06 | 9.06 | ephem#77@1 | CUT_WITH_SURFACE:cut-l2, unifySameDomain |
| DUP-30 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.04 | 9.04 | ephem#337@1 | CUT_WITH_SURFACE:cut-l1-mir-raw, unifySameDomain |
| DUP-23 | DUPLICATE_VOLUME_CALC, CROSS_MODULE_DUPLICATE | `BRepGProp.VolumeProperties_1` | 3 (2) | 9.00 | 9.00 | ephem#263@1 | CUT_WITH_SURFACE:cut-l1, unifySameDomain |

## 6. Cache 命中統計
| Bucket | Hits | Misses | Total | Hit Rate (%) |
| :--- | ---: | ---: | ---: | ---: |
| `dagFeatureCache` | 60 | 119 | 179 | 33.52% |
| `tipMeshCache` | 0 | 5 | 5 | 0.00% |
| `solidMassCache` | 719 | 98 | 817 | 88.00% |
| `fusePairCheckCache` | 12 | 1 | 13 | 92.31% |

## 7. 最耗時前 20 個程序 (Single Span)
| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |
| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| 1 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 159528.35 | 10.46 | OK |
| 2 | PROCEDURE | `DAGEngine.recomputeDocument` | - | DAGEngine | 94311.76 | 36.47 | OK |
| 3 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-1mm | scopedBooleanExecutor | 70650.21 | 0.26 | OK |
| 4 | PROCEDURE | `batchBooleanShapes` | shell-1mm | booleanBatchExecutor | 70629.90 | 6.58 | OK |
| 5 | PROCEDURE | `precomputeCutCoverageContext` | shell-1mm | booleanBatchExecutor | 35796.66 | 14.09 | OK |
| 6 | PROCEDURE | `executeMultiBodyBooleanFeature` | trim-hex | scopedBooleanExecutor | 35140.45 | 0.14 | OK |
| 7 | PROCEDURE | `executeClassifiedBooleanOp` | trim-hex | booleanCoreExecutor | 35140.31 | 8.49 | OK |
| 8 | OCCT_API | `BRepAlgoAPI_Cut.Build` | trim-hex | executeClassifiedBooleanOp | 34243.06 | 34243.06 | OK |
| 9 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-stage3 | scopedBooleanExecutor | 33675.06 | 0.14 | OK |
| 10 | PROCEDURE | `executeClassifiedBooleanOp` | fuse-stage3 | booleanCoreExecutor | 33674.92 | 1.00 | OK |
| 11 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-1mm | batchBooleanShapes | 32462.95 | 32462.95 | OK |
| 12 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | fuse-stage3 | executeClassifiedBooleanOp | 30622.62 | 30622.62 | OK |
| 13 | PROCEDURE | `executeMultiBodyBooleanFeature` | shell-a | scopedBooleanExecutor | 26710.22 | 0.36 | OK |
| 14 | PROCEDURE | `executeClassifiedBooleanOp` | shell-a | booleanCoreExecutor | 26709.86 | 3.56 | OK |
| 15 | OCCT_API | `BRepAlgoAPI_Cut.Build` | shell-a | executeClassifiedBooleanOp | 25914.57 | 25914.57 | OK |
| 16 | PROCEDURE | `executeMultiBodyBooleanFeature` | pat-l1-mir-4 | scopedBooleanExecutor | 20040.49 | 0.22 | OK |
| 17 | PROCEDURE | `batchBooleanShapes` | pat-l1-mir-4 | booleanBatchExecutor | 20026.45 | 7.12 | OK |
| 18 | OCCT_API | `BRepAlgoAPI_Fuse.Build` | pat-l1-mir-4 | batchBooleanShapes | 18785.13 | 18785.13 | OK |
| 19 | PROCEDURE | `executeMultiBodyBooleanFeature` | fuse-inner-1 | scopedBooleanExecutor | 17066.62 | 0.61 | OK |
| 20 | PROCEDURE | `batchBooleanShapes` | fuse-inner-1 | booleanBatchExecutor | 17028.50 | 3.31 | OK |

## 8. Feature 上下游呼叫關係 (Top 20)
| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |
| :--- | :--- | :--- | :--- | ---: | :--- | :--- |
| `shell-1mm` | BOOLEAN | cut-l1-in-mir, mv-l1-in-mir-180, mv-l1-in-mir-270, mv-l1-in-mir-90, shell-a | fuse-wings-3, rev-wing, trim-hex | 71299.79 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Common.Build(10), BRepAlgoAPI_Cut.Build(1) |
| `trim-hex` | BOOLEAN | shell-1mm, trim-hex-out | fuse-stage3 | 35370.77 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(4) |
| `fuse-stage3` | BOOLEAN | fuse-wings-3, trim-hex | - | 34506.73 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(4) |
| `shell-a` | BOOLEAN | fuse-inner-1, pat-l1-mir-4 | rev-l1-in-mir-wedge, shell-1mm | 27011.99 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Cut.Build(1), BRepGProp.VolumeProperties_1(2) |
| `pat-l1-mir-4` | BOOLEAN | cut-l1-mir, mv-l1-mir-180, mv-l1-mir-270, mv-l1-mir-90, pat-l1-4 | rev-l1-in-wedge, shell-a, trim-hex-out | 20239.72 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(9) |
| `fuse-inner-1` | BOOLEAN | cut-l1-in, cut-l2-in, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, mv-l2-in-180, mv-l2-in-270, mv-l2-in-90, pad-in-base | shell-a | 17171.41 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(13) |
| `fuse-wings-3` | BOOLEAN | common-wings, mv-wing-120, mv-wing-240, shell-1mm | fuse-stage3, pad-hex | 8850.83 | executeMultiBodyBooleanFeature(1), batchBooleanShapes(1) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(8) |
| `trim-hex-out` | BOOLEAN | pad-hex, pat-l1-mir-4 | trim-hex | 8636.60 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Common.Build(1), BRepGProp.VolumeProperties_1(4) |
| `pat-l1-4` | CIRCULAR_PATTERN | cut-l1, pat-l2-3 | mv-l1-mir-90, pat-l1-mir-4 | 7575.40 | executeClassifiedBooleanOp(3), validateGeometry(5) | BRepAlgoAPI_Fuse.Build(3), BRepGProp.VolumeProperties_1(15) |
| `pat-l2-3` | CIRCULAR_PATTERN | cut-l2, pat-l2-2 | pat-l1-4 | 3037.32 | executeClassifiedBooleanOp(1), validateGeometry(3) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(9) |
| `pat-l2-1` | CIRCULAR_PATTERN | cut-l1-mir, cut-l2 | pat-l2-2 | 2859.15 | executeClassifiedBooleanOp(1), classifySingleBooleanOutcome(1) | BRepAlgoAPI_Fuse.Build(1), BRepAlgoAPI_Common.Build(1) |
| `fuse-stage1` | BOOLEAN | cut-l1, cut-l2, pad-base | rev-l1-mir-wedge | 2286.97 | executeMultiBodyBooleanFeature(3), batchBooleanShapes(3) | BRepAlgoAPI_Fuse.Build(3), BRepAlgoAPI_Common.Build(6) |
| `pat-l2-2` | CIRCULAR_PATTERN | cut-l2, pat-l2-1 | pat-l2-3 | 1867.21 | executeClassifiedBooleanOp(1), validateGeometry(3) | BRepAlgoAPI_Fuse.Build(1), BRepGProp.VolumeProperties_1(8) |
| `cut-l2` | CUT_WITH_SURFACE | rev-l2-wedge, surf-l2-ext | fuse-stage1, pat-l2-1, pat-l2-2, pat-l2-3 | 1368.54 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(36) |
| `cut-l1` | CUT_WITH_SURFACE | rev-l1-wedge, surf-l1-ext | fuse-stage1, pat-l1-4, rev-l2-wedge | 1230.92 | unifySameDomain(3), buildSubShapeIndex(6) | BRepAlgoAPI_Splitter.Build(3), BRepGProp.VolumeProperties_1(33) |
| `cut-l1-in-mir-raw` | CUT_WITH_SURFACE | rev-l1-in-mir-wedge, surf-l1-in-mir | cut-l1-in-mir | 883.96 | unifySameDomain(1), buildSubShapeIndex(2) | BRepGProp.VolumeProperties_1(10), BRepAlgoAPI_Splitter.Build(1) |
| `fillet-r5` | FILLET | pad-wing | common-wings | 802.37 | buildSubShapeIndex(8) | BRepGProp.VolumeProperties_1(5), BRepFilletAPI_MakeFillet.Build(1) |
| `cut-l1-in` | CUT_WITH_SURFACE | rev-l1-in-wedge, surf-l1-in | fuse-inner-1, mv-l1-in-180, mv-l1-in-270, mv-l1-in-90, rev-l2-in-wedge | 790.58 | unifySameDomain(1), buildSubShapeIndex(2) | BRepAlgoAPI_Splitter.Build(1), BRepGProp.VolumeProperties_1(10) |
| `common-wings` | BOOLEAN | fillet-r5, rev-wing | fuse-wings-3, mv-wing-120, mv-wing-240 | 751.60 | executeMultiBodyBooleanFeature(1), executeClassifiedBooleanOp(1) | BRepAlgoAPI_Common.Build(1), BRepGProp.VolumeProperties_1(4) |
| `cut-l2-in` | CUT_WITH_SURFACE | rev-l2-in-wedge, surf-l2-in | fuse-inner-1, mv-l2-in-180, mv-l2-in-270, mv-l2-in-90, pad-in-base | 444.33 | unifySameDomain(1), buildSubShapeIndex(2) | BRepGProp.VolumeProperties_1(12), BRepAlgoAPI_Splitter.Build(1) |
