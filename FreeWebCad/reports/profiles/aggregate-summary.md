# Multi-Exam CAD Kernel Profile Aggregate (2 exams)

- Generated: `2026-12-24T00:21:23.005Z`
- Total Wall Duration: **408970.51 ms**
- Total Spans: Features **751**, Procedures **1633**, OCCT APIs **12083**
- Duplicate Totals: **377** groups, **453** extra calls, wasted inclusive **4978.17 ms** (exclusive **4976.57 ms**)

## 1. Per-Exam Summary
| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `exam-301-2-headless` | 183564.22 | 6 | 572 | 9851 | 255 | 316 | 4704.83 |
| `exam-304-2-headless` | 225406.29 | 4 | 179 | 2232 | 122 | 137 | 273.34 |

## 2. Aggregated Feature Type Rankings
| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BOOLEAN | 2 | 20 | 6 | 185013.87 | 20.07 | 9250.69 | 51502.78 |
| THICK_SOLID | 1 | 7 | 2 | 72504.89 | 70577.17 | 10357.84 | 21621.27 |
| POCKET | 1 | 19 | 7 | 22064.63 | 3469.89 | 1161.30 | 4625.48 |
| SURFACE_FILL | 2 | 54 | 9 | 21929.44 | 151.75 | 406.10 | 1207.91 |
| FILLET | 2 | 13 | 2 | 20659.14 | 1687.35 | 1589.16 | 5708.84 |
| CIRCULAR_PATTERN | 1 | 8 | 4 | 13643.16 | 6.49 | 1705.40 | 6361.46 |
| SURFACE_TRIM | 1 | 84 | 8 | 10415.48 | 168.70 | 123.99 | 372.40 |
| PAD | 2 | 19 | 5 | 5908.52 | 67.20 | 310.98 | 2469.14 |
| CUT_WITH_SURFACE | 2 | 19 | 7 | 5706.22 | 53.82 | 300.33 | 943.96 |
| SURFACE_SEW | 1 | 13 | 2 | 2203.32 | 113.32 | 169.49 | 257.97 |
| SURFACE_SWEEP | 1 | 42 | 4 | 369.17 | 83.58 | 8.79 | 28.98 |
| SURFACE_OFFSET | 2 | 9 | 4 | 294.34 | 13.86 | 32.70 | 103.75 |
| MOVE_BODY | 1 | 30 | 14 | 243.17 | 28.66 | 8.11 | 23.74 |
| SKETCH | 2 | 270 | 42 | 187.21 | 132.78 | 0.69 | 39.09 |
| REVOLVE | 1 | 17 | 6 | 75.55 | 14.58 | 4.44 | 14.11 |
| SURFACE_EXTEND | 1 | 11 | 3 | 45.06 | 45.06 | 4.10 | 7.66 |
| SURFACE_LOFT | 1 | 17 | 2 | 30.35 | 7.61 | 1.78 | 7.22 |
| DATUM_PLANE | 2 | 99 | 11 | 4.39 | 4.39 | 0.04 | 1.58 |

## 3. Aggregated OCCT API Stats
| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 16 | 81622.88 | 81622.88 | 5101.43 | 30724.13 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 13 | 55098.79 | 55098.79 | 4238.37 | 18612.72 | 0 | 0.00 |
| `BRepAlgoAPI_Common.Build` | OCCT_COMMON | 13 | 38956.39 | 38956.39 | 2996.65 | 7714.23 | 0 | 0.00 |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 560 | 38278.39 | 38278.39 | 68.35 | 781.15 | 99 | 4359.08 |
| `BRepAlgoAPI_BuilderAlgo.Build` | OCCT_BOOLEAN | 3 | 17045.46 | 17045.46 | 5681.82 | 16778.01 | 0 | 0.00 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 60 | 16640.34 | 16640.34 | 277.34 | 488.46 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 95 | 14605.11 | 14605.11 | 153.74 | 567.56 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 296 | 9649.00 | 9649.00 | 32.60 | 497.83 | 1 | 284.15 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 11 | 6538.49 | 6538.49 | 594.41 | 2003.67 | 0 | 0.00 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 15 | 6340.93 | 6340.93 | 422.73 | 2047.20 | 0 | 0.00 |
| `BRepBndLib.AddOptimal` | OCCT_BBOX | 10 | 6216.12 | 6216.12 | 621.61 | 2434.02 | 0 | 0.00 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 6177 | 6167.73 | 6167.73 | 1.00 | 11.10 | 0 | 0.00 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 15 | 5848.14 | 5848.14 | 389.88 | 1402.87 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 248 | 4674.61 | 4674.61 | 18.85 | 333.42 | 12 | 151.99 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 550 | 1929.68 | 1929.68 | 3.51 | 51.08 | 5 | 12.26 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 11 | 1152.31 | 1152.31 | 104.75 | 423.89 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 11 | 1099.95 | 1099.95 | 100.00 | 434.07 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 63 | 837.85 | 837.85 | 13.30 | 297.72 | 0 | 0.00 |
| `BRepBuilderAPI_Sewing.Perform` | OCCT_SEWING | 183 | 697.13 | 697.13 | 3.81 | 73.45 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 706 | 588.05 | 588.05 | 0.83 | 13.12 | 114 | 73.83 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 102 | 423.99 | 423.99 | 4.16 | 39.17 | 0 | 0.00 |
| `BRepBndLib.Add` | OCCT_BBOX | 615 | 355.53 | 355.53 | 0.58 | 15.67 | 29 | 73.64 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 14 | 110.50 | 110.50 | 7.89 | 17.69 | 0 | 0.00 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 5 | 96.06 | 96.06 | 19.21 | 34.14 | 0 | 0.00 |
| `BRepOffsetAPI_MakePipeShell.Build` | OCCT_SWEEP | 38 | 66.78 | 66.78 | 1.76 | 9.37 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 24 | 59.43 | 59.43 | 2.48 | 12.21 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 204 | 37.73 | 37.73 | 0.18 | 3.10 | 102 | 1.99 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 1807 | 35.98 | 35.98 | 0.02 | 0.66 | 0 | 0.00 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 121 | 14.70 | 14.70 | 0.12 | 0.66 | 32 | 3.06 |
| `BRepAlgoAPI_Section_3` | OCCT_SECTION | 76 | 14.19 | 14.19 | 0.19 | 1.41 | 38 | 13.49 |
| `BRepPrimAPI_MakeRevol_1` | OCCT_REVOL | 20 | 9.64 | 9.64 | 0.48 | 2.91 | 10 | 0.19 |
| `BRepPrimAPI_MakeRevol.Build` | OCCT_REVOL | 1 | 0.02 | 0.02 | 0.02 | 0.02 | 0 | 0.00 |

## 4. Top Recurring Duplicate Candidate Patterns
| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| CROSS_MODULE_DUPLICATE, DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 | 40 | 62 | 3532.34 | 3532.34 |
| DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 | 31 | 37 | 826.74 | 826.74 |
| DUPLICATE_OCCT_OP | `BRepMesh_IncrementalMesh_2` | 1 | 1 | 1 | 284.15 | 284.15 |
| DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 | 12 | 12 | 151.99 | 151.99 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 2 | 19 | 25 | 70.96 | 70.96 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 2 | 19 | 20 | 49.94 | 49.94 |
| DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 2 | 58 | 94 | 23.89 | 23.89 |
| DUPLICATE_OCCT_OP | `BRepAlgoAPI_Section_3` | 1 | 38 | 38 | 13.49 | 13.49 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 2 | 2 | 10.51 | 10.51 |
| DUPLICATE_OCCT_OP | `BRepTools.Clean` | 2 | 27 | 32 | 3.06 | 3.06 |
| DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 1 | 4 | 4 | 2.69 | 2.69 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakePrism_1` | 2 | 102 | 102 | 1.99 | 1.99 |
| DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 3 | 3 | 1.75 | 1.75 |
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
