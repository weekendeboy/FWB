# Multi-Exam CAD Kernel Profile Aggregate (1 exams)

- Generated: `2026-12-23T04:47:27.451Z`
- Total Wall Duration: **356434.41 ms**
- Total Spans: Features **179**, Procedures **499**, OCCT APIs **3325**
- Duplicate Totals: **253** groups, **466** extra calls, wasted inclusive **27801.29 ms** (exclusive **27799.56 ms**)

## 1. Per-Exam Summary
| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `exam-304-2-headless` | 356434.41 | 4 | 179 | 3325 | 253 | 466 | 27801.29 |

## 2. Aggregated Feature Type Rankings
| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BOOLEAN | 1 | 17 | 5 | 268197.13 | 27.00 | 15776.30 | 66780.03 |
| CIRCULAR_PATTERN | 1 | 8 | 4 | 26544.72 | 11.82 | 3318.09 | 13549.52 |
| MOVE_BODY | 1 | 30 | 14 | 20981.36 | 51.69 | 699.38 | 3203.19 |
| CUT_WITH_SURFACE | 1 | 16 | 6 | 8600.76 | 59.65 | 537.55 | 1517.54 |
| SURFACE_FILL | 1 | 11 | 3 | 1043.26 | 22.09 | 94.84 | 228.12 |
| FILLET | 1 | 1 | 0 | 760.06 | 15.76 | 760.06 | 760.06 |
| SURFACE_OFFSET | 1 | 6 | 3 | 387.30 | 14.04 | 64.55 | 162.39 |
| REVOLVE | 1 | 17 | 6 | 95.86 | 17.17 | 5.64 | 14.74 |
| SURFACE_EXTEND | 1 | 11 | 3 | 84.26 | 84.26 | 7.66 | 15.06 |
| PAD | 1 | 9 | 2 | 61.08 | 9.34 | 6.79 | 21.35 |
| SKETCH | 1 | 52 | 14 | 56.41 | 33.17 | 1.08 | 10.07 |
| DATUM_PLANE | 1 | 1 | 0 | 0.64 | 0.64 | 0.64 | 0.64 |

## 3. Aggregated OCCT API Stats
| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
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

## 4. Top Recurring Duplicate Candidate Patterns
| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| CROSS_MODULE_DUPLICATE, DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 140 | 347 | 25909.35 | 25909.35 |
| DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 18 | 24 | 1002.10 | 1002.10 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 1 | 3 | 3 | 587.19 | 587.19 |
| DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 1 | 4 | 4 | 173.54 | 173.54 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.AddOptimal` | 1 | 1 | 1 | 76.42 | 76.42 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 1 | 8 | 8 | 23.41 | 23.41 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 2 | 2 | 16.31 | 16.31 |
| DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 1 | 33 | 33 | 6.26 | 6.26 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-wedge` | 1 | 1 | 1 | 1.70 | 0.96 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-wedge` | 1 | 1 | 1 | 1.25 | 0.75 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-base` | 1 | 1 | 1 | 1.11 | 0.62 |
| DUPLICATE_OCCT_OP | `BRepTools.Clean` | 1 | 16 | 16 | 0.89 | 0.89 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-p45` | 1 | 1 | 1 | 0.26 | 0.26 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p180` | 1 | 1 | 1 | 0.23 | 0.23 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakeRevol_1` | 1 | 10 | 10 | 0.23 | 0.23 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p45` | 1 | 1 | 1 | 0.23 | 0.23 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p0` | 1 | 1 | 1 | 0.21 | 0.21 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakePrism_1` | 1 | 7 | 7 | 0.17 | 0.17 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-guide` | 1 | 1 | 1 | 0.14 | 0.14 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p90` | 1 | 1 | 1 | 0.10 | 0.10 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-guide` | 1 | 1 | 1 | 0.10 | 0.10 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-guide` | 1 | 1 | 1 | 0.09 | 0.09 |
