# Multi-Exam CAD Kernel Profile Aggregate (2 exams)

- Generated: `2026-12-23T08:11:21.761Z`
- Total Wall Duration: **426429.60 ms**
- Total Spans: Features **751**, Procedures **1633**, OCCT APIs **12072**
- Duplicate Totals: **379** groups, **458** extra calls, wasted inclusive **5767.72 ms** (exclusive **5766.12 ms**)

## 1. Per-Exam Summary
| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `exam-301-2-headless` | 201023.31 | 6 | 572 | 9840 | 257 | 321 | 5494.37 |
| `exam-304-2-headless` | 225406.29 | 4 | 179 | 2232 | 122 | 137 | 273.34 |

## 2. Aggregated Feature Type Rankings
| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BOOLEAN | 2 | 20 | 6 | 185585.20 | 20.68 | 9279.26 | 51502.78 |
| THICK_SOLID | 1 | 7 | 2 | 78881.43 | 76832.53 | 11268.78 | 19976.71 |
| POCKET | 1 | 19 | 7 | 24344.45 | 3840.01 | 1281.29 | 4208.90 |
| SURFACE_FILL | 2 | 54 | 9 | 24016.45 | 177.07 | 444.75 | 1170.26 |
| FILLET | 2 | 13 | 2 | 23852.70 | 1871.73 | 1834.82 | 5728.67 |
| CIRCULAR_PATTERN | 1 | 8 | 4 | 13643.16 | 6.49 | 1705.40 | 6361.46 |
| SURFACE_TRIM | 1 | 84 | 8 | 10812.40 | 172.48 | 128.72 | 331.58 |
| PAD | 2 | 19 | 5 | 7436.88 | 83.96 | 391.41 | 2677.15 |
| CUT_WITH_SURFACE | 2 | 19 | 7 | 5932.84 | 55.94 | 312.25 | 943.96 |
| SURFACE_SEW | 1 | 13 | 2 | 2468.54 | 120.30 | 189.89 | 255.27 |
| SURFACE_SWEEP | 1 | 42 | 4 | 389.12 | 91.88 | 9.27 | 44.62 |
| SURFACE_OFFSET | 2 | 9 | 4 | 294.69 | 14.38 | 32.74 | 103.75 |
| MOVE_BODY | 1 | 30 | 14 | 243.17 | 28.66 | 8.11 | 23.74 |
| SKETCH | 2 | 270 | 42 | 183.80 | 122.14 | 0.68 | 20.19 |
| REVOLVE | 1 | 17 | 6 | 75.55 | 14.58 | 4.44 | 14.11 |
| SURFACE_EXTEND | 1 | 11 | 3 | 45.06 | 45.06 | 4.10 | 7.66 |
| SURFACE_LOFT | 1 | 17 | 2 | 31.71 | 7.59 | 1.86 | 7.41 |
| DATUM_PLANE | 2 | 99 | 11 | 3.76 | 3.76 | 0.04 | 0.98 |

## 3. Aggregated OCCT API Stats
| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 16 | 82270.30 | 82270.30 | 5141.89 | 30724.13 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 13 | 56231.44 | 56231.44 | 4325.50 | 18612.72 | 0 | 0.00 |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 565 | 41800.02 | 41800.02 | 73.98 | 781.15 | 104 | 5192.39 |
| `BRepAlgoAPI_Common.Build` | OCCT_COMMON | 13 | 38956.39 | 38956.39 | 2996.65 | 7714.23 | 0 | 0.00 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 60 | 17961.38 | 17961.38 | 299.36 | 468.99 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.Build` | OCCT_BOOLEAN | 3 | 17145.10 | 17145.10 | 5715.03 | 16778.01 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 95 | 15027.74 | 15027.74 | 158.19 | 522.38 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 288 | 9151.42 | 9151.42 | 31.78 | 507.39 | 1 | 203.77 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 11 | 8325.30 | 8325.30 | 756.85 | 2456.17 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 6177 | 7006.76 | 7006.76 | 1.13 | 12.53 | 0 | 0.00 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 15 | 6450.74 | 6450.74 | 430.05 | 2047.20 | 0 | 0.00 |
| `BRepBndLib.AddOptimal` | OCCT_BBOX | 10 | 6216.12 | 6216.12 | 621.61 | 2434.02 | 0 | 0.00 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 15 | 5593.05 | 5593.05 | 372.87 | 1402.87 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 248 | 4992.14 | 4992.14 | 20.13 | 333.42 | 12 | 182.43 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 550 | 1962.75 | 1962.75 | 3.57 | 51.08 | 5 | 12.48 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 11 | 1175.85 | 1175.85 | 106.89 | 423.89 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 11 | 1146.55 | 1146.55 | 104.23 | 434.07 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 63 | 852.09 | 852.09 | 13.53 | 280.29 | 0 | 0.00 |
| `BRepBuilderAPI_Sewing.Perform` | OCCT_SEWING | 183 | 762.23 | 762.23 | 4.17 | 71.14 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 698 | 603.68 | 603.68 | 0.86 | 13.12 | 114 | 76.05 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 102 | 435.36 | 435.36 | 4.27 | 36.30 | 0 | 0.00 |
| `BRepBndLib.Add` | OCCT_BBOX | 615 | 377.62 | 377.62 | 0.61 | 15.67 | 29 | 77.67 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 14 | 142.60 | 142.60 | 10.19 | 32.06 | 0 | 0.00 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 5 | 95.81 | 95.81 | 19.16 | 34.14 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 24 | 69.57 | 69.57 | 2.90 | 16.20 | 0 | 0.00 |
| `BRepOffsetAPI_MakePipeShell.Build` | OCCT_SWEEP | 38 | 67.80 | 67.80 | 1.78 | 13.49 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 204 | 40.08 | 40.08 | 0.20 | 2.76 | 102 | 1.96 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 1807 | 37.84 | 37.84 | 0.02 | 0.35 | 0 | 0.00 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 121 | 14.56 | 14.56 | 0.12 | 0.41 | 32 | 2.57 |
| `BRepAlgoAPI_Section_3` | OCCT_SECTION | 76 | 14.46 | 14.46 | 0.19 | 1.24 | 38 | 13.70 |
| `BRepPrimAPI_MakeRevol_1` | OCCT_REVOL | 20 | 9.64 | 9.64 | 0.48 | 2.91 | 10 | 0.19 |
| `BRepPrimAPI_MakeRevol.Build` | OCCT_REVOL | 1 | 0.02 | 0.02 | 0.02 | 0.02 | 0 | 0.00 |

## 4. Top Recurring Duplicate Candidate Patterns
| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| CROSS_MODULE_DUPLICATE, DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 | 41 | 67 | 3972.91 | 3972.91 |
| DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 | 32 | 37 | 1219.48 | 1219.48 |
| DUPLICATE_OCCT_OP | `BRepMesh_IncrementalMesh_2` | 1 | 1 | 1 | 203.77 | 203.77 |
| DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 | 12 | 12 | 182.43 | 182.43 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 2 | 19 | 25 | 74.37 | 74.37 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 2 | 19 | 20 | 48.62 | 48.62 |
| DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 2 | 58 | 94 | 27.43 | 27.43 |
| DUPLICATE_OCCT_OP | `BRepAlgoAPI_Section_3` | 1 | 38 | 38 | 13.70 | 13.70 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 2 | 2 | 10.51 | 10.51 |
| DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 1 | 4 | 4 | 3.31 | 3.31 |
| DUPLICATE_OCCT_OP | `BRepTools.Clean` | 2 | 27 | 32 | 2.57 | 2.57 |
| DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 3 | 3 | 1.97 | 1.97 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakePrism_1` | 2 | 102 | 102 | 1.96 | 1.96 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-wedge` | 1 | 1 | 1 | 1.25 | 0.69 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-wedge` | 1 | 1 | 1 | 1.17 | 0.68 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-base` | 1 | 1 | 1 | 1.11 | 0.57 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-p45` | 1 | 1 | 1 | 0.22 | 0.22 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p180` | 1 | 1 | 1 | 0.20 | 0.20 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakeRevol_1` | 1 | 10 | 10 | 0.19 | 0.19 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p0` | 1 | 1 | 1 | 0.14 | 0.14 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-guide` | 1 | 1 | 1 | 0.10 | 0.10 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p90` | 1 | 1 | 1 | 0.08 | 0.08 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p45` | 1 | 1 | 1 | 0.08 | 0.08 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-guide` | 1 | 1 | 1 | 0.07 | 0.07 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-guide` | 1 | 1 | 1 | 0.06 | 0.06 |
