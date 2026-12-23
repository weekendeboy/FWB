# Multi-Exam CAD Kernel Profile Aggregate (1 exams)

- Generated: `2026-12-23T06:29:22.557Z`
- Total Wall Duration: **265586.81 ms**
- Total Spans: Features **179**, Procedures **498**, OCCT APIs **2800**
- Duplicate Totals: **112** groups, **126** extra calls, wasted inclusive **649.76 ms** (exclusive **647.46 ms**)

## 1. Per-Exam Summary
| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `exam-304-2-headless` | 265586.81 | 4 | 179 | 2800 | 112 | 126 | 649.76 |

## 2. Aggregated Feature Type Rankings
| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BOOLEAN | 1 | 17 | 5 | 210688.86 | 29.20 | 12393.46 | 46624.87 |
| CIRCULAR_PATTERN | 1 | 8 | 4 | 23919.53 | 13.31 | 2989.94 | 12141.76 |
| CUT_WITH_SURFACE | 1 | 16 | 6 | 7531.93 | 63.76 | 470.75 | 1288.14 |
| SURFACE_FILL | 1 | 11 | 3 | 1068.46 | 24.08 | 97.13 | 231.22 |
| FILLET | 1 | 1 | 0 | 471.75 | 11.86 | 471.75 | 471.75 |
| SURFACE_OFFSET | 1 | 6 | 3 | 444.75 | 21.64 | 74.13 | 201.69 |
| MOVE_BODY | 1 | 30 | 14 | 355.17 | 38.06 | 11.84 | 39.27 |
| REVOLVE | 1 | 17 | 6 | 94.25 | 18.23 | 5.54 | 11.74 |
| SURFACE_EXTEND | 1 | 11 | 3 | 68.19 | 68.19 | 6.20 | 10.54 |
| PAD | 1 | 9 | 2 | 54.89 | 8.66 | 6.10 | 16.25 |
| SKETCH | 1 | 52 | 14 | 54.48 | 33.73 | 1.05 | 11.97 |
| DATUM_PLANE | 1 | 1 | 0 | 0.51 | 0.51 | 0.51 | 0.51 |

## 3. Aggregated OCCT API Stats
| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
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

## 4. Top Recurring Duplicate Candidate Patterns
| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| CROSS_MODULE_DUPLICATE, DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 14 | 24 | 401.22 | 401.22 |
| DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 1 | 4 | 4 | 191.85 | 191.85 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 1 | 4 | 4 | 19.20 | 19.20 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 2 | 2 | 13.73 | 13.73 |
| DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 11 | 15 | 10.29 | 10.29 |
| DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 1 | 33 | 33 | 5.04 | 5.04 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-wedge` | 1 | 1 | 1 | 2.32 | 1.32 |
| DUPLICATE_OCCT_OP | `BRepTools.Clean` | 1 | 16 | 16 | 1.69 | 1.69 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-wedge` | 1 | 1 | 1 | 1.61 | 0.88 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-base` | 1 | 1 | 1 | 1.12 | 0.54 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-p45` | 1 | 1 | 1 | 0.28 | 0.28 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p180` | 1 | 1 | 1 | 0.26 | 0.26 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakeRevol_1` | 1 | 10 | 10 | 0.21 | 0.21 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p0` | 1 | 1 | 1 | 0.19 | 0.19 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakePrism_1` | 1 | 7 | 7 | 0.18 | 0.18 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-guide` | 1 | 1 | 1 | 0.16 | 0.16 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p90` | 1 | 1 | 1 | 0.13 | 0.13 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-guide` | 1 | 1 | 1 | 0.10 | 0.10 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p45` | 1 | 1 | 1 | 0.09 | 0.09 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-guide` | 1 | 1 | 1 | 0.08 | 0.08 |
