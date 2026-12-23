# Multi-Exam CAD Kernel Profile Aggregate (1 exams)

- Generated: `2026-12-23T05:49:47.274Z`
- Total Wall Duration: **276658.59 ms**
- Total Spans: Features **179**, Procedures **499**, OCCT APIs **2836**
- Duplicate Totals: **124** groups, **139** extra calls, wasted inclusive **2356.55 ms** (exclusive **2354.93 ms**)

## 1. Per-Exam Summary
| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `exam-304-2-headless` | 276658.59 | 4 | 179 | 2836 | 124 | 139 | 2356.55 |

## 2. Aggregated Feature Type Rankings
| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BOOLEAN | 1 | 17 | 5 | 226126.41 | 25.92 | 13301.55 | 71299.79 |
| CIRCULAR_PATTERN | 1 | 8 | 4 | 15339.08 | 9.36 | 1917.38 | 7575.40 |
| CUT_WITH_SURFACE | 1 | 16 | 6 | 5135.04 | 45.44 | 320.94 | 883.96 |
| FILLET | 1 | 1 | 0 | 802.37 | 19.12 | 802.37 | 802.37 |
| SURFACE_FILL | 1 | 11 | 3 | 638.66 | 15.49 | 58.06 | 148.47 |
| MOVE_BODY | 1 | 30 | 14 | 340.56 | 35.76 | 11.35 | 49.41 |
| SURFACE_OFFSET | 1 | 6 | 3 | 239.69 | 10.95 | 39.95 | 99.88 |
| REVOLVE | 1 | 17 | 6 | 79.47 | 15.93 | 4.67 | 20.44 |
| PAD | 1 | 9 | 2 | 70.63 | 8.13 | 7.85 | 28.70 |
| SKETCH | 1 | 52 | 14 | 57.02 | 29.81 | 1.10 | 10.24 |
| SURFACE_EXTEND | 1 | 11 | 3 | 48.04 | 48.04 | 4.37 | 7.98 |
| DATUM_PLANE | 1 | 1 | 0 | 0.63 | 0.63 | 0.63 | 0.63 |

## 3. Aggregated OCCT API Stats
| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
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

## 4. Top Recurring Duplicate Candidate Patterns
| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| CROSS_MODULE_DUPLICATE, DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 20 | 31 | 1674.60 | 1674.60 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 1 | 1 | 1 | 292.89 | 292.89 |
| DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 15 | 19 | 180.03 | 180.03 |
| DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 1 | 4 | 4 | 112.52 | 112.52 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.AddOptimal` | 1 | 1 | 1 | 49.42 | 49.42 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 1 | 4 | 4 | 22.13 | 22.13 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 2 | 2 | 12.13 | 12.13 |
| DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 1 | 33 | 33 | 6.22 | 6.22 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-wedge` | 1 | 1 | 1 | 1.45 | 0.78 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-wedge` | 1 | 1 | 1 | 1.19 | 0.69 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-base` | 1 | 1 | 1 | 1.09 | 0.66 |
| DUPLICATE_OCCT_OP | `BRepTools.Clean` | 1 | 16 | 16 | 0.98 | 0.98 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-guide` | 1 | 1 | 1 | 0.73 | 0.73 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-p45` | 1 | 1 | 1 | 0.21 | 0.21 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p180` | 1 | 1 | 1 | 0.20 | 0.20 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakeRevol_1` | 1 | 10 | 10 | 0.17 | 0.17 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p0` | 1 | 1 | 1 | 0.14 | 0.14 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakePrism_1` | 1 | 7 | 7 | 0.14 | 0.14 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-guide` | 1 | 1 | 1 | 0.11 | 0.11 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p90` | 1 | 1 | 1 | 0.07 | 0.07 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p45` | 1 | 1 | 1 | 0.07 | 0.07 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-guide` | 1 | 1 | 1 | 0.06 | 0.06 |
