# Multi-Exam CAD Kernel Profile Aggregate (1 exams)

- Generated: `2026-12-23T07:22:41.740Z`
- Total Wall Duration: **225406.29 ms**
- Total Spans: Features **179**, Procedures **463**, OCCT APIs **2232**
- Duplicate Totals: **122** groups, **137** extra calls, wasted inclusive **273.34 ms** (exclusive **271.74 ms**)

## 1. Per-Exam Summary
| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `exam-304-2-headless` | 225406.29 | 4 | 179 | 2232 | 122 | 137 | 273.34 |

## 2. Aggregated Feature Type Rankings
| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BOOLEAN | 1 | 17 | 5 | 183325.48 | 18.02 | 10783.85 | 51502.78 |
| CIRCULAR_PATTERN | 1 | 8 | 4 | 13643.16 | 6.49 | 1705.40 | 6361.46 |
| CUT_WITH_SURFACE | 1 | 16 | 6 | 4992.45 | 45.53 | 312.03 | 943.96 |
| FILLET | 1 | 1 | 0 | 795.62 | 17.22 | 795.62 | 795.62 |
| SURFACE_FILL | 1 | 11 | 3 | 631.96 | 16.47 | 57.45 | 154.65 |
| SURFACE_OFFSET | 1 | 6 | 3 | 284.51 | 12.54 | 47.42 | 103.75 |
| MOVE_BODY | 1 | 30 | 14 | 243.17 | 28.66 | 8.11 | 23.74 |
| REVOLVE | 1 | 17 | 6 | 75.55 | 14.58 | 4.44 | 14.11 |
| PAD | 1 | 9 | 2 | 61.38 | 9.63 | 6.82 | 25.36 |
| SKETCH | 1 | 52 | 14 | 50.53 | 29.20 | 0.97 | 8.66 |
| SURFACE_EXTEND | 1 | 11 | 3 | 45.06 | 45.06 | 4.10 | 7.66 |
| DATUM_PLANE | 1 | 1 | 0 | 0.66 | 0.66 | 0.66 | 0.66 |

## 3. Aggregated OCCT API Stats
| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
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

## 4. Top Recurring Duplicate Candidate Patterns
| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| CROSS_MODULE_DUPLICATE, DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 13 | 23 | 176.69 | 176.69 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 1 | 4 | 5 | 36.63 | 36.63 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 1 | 2 | 2 | 16.05 | 16.05 |
| DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 1 | 1 | 1 | 11.67 | 11.67 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 2 | 2 | 10.51 | 10.51 |
| DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 1 | 11 | 15 | 8.65 | 8.65 |
| DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 1 | 45 | 45 | 7.36 | 7.36 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-wedge` | 1 | 1 | 1 | 1.25 | 0.69 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-wedge` | 1 | 1 | 1 | 1.17 | 0.68 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-base` | 1 | 1 | 1 | 1.11 | 0.57 |
| DUPLICATE_OCCT_OP | `BRepTools.Clean` | 1 | 16 | 16 | 0.93 | 0.93 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-p45` | 1 | 1 | 1 | 0.22 | 0.22 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p180` | 1 | 1 | 1 | 0.20 | 0.20 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakeRevol_1` | 1 | 10 | 10 | 0.19 | 0.19 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakePrism_1` | 1 | 7 | 7 | 0.18 | 0.18 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p0` | 1 | 1 | 1 | 0.14 | 0.14 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-mir-guide` | 1 | 1 | 1 | 0.10 | 0.10 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-p90` | 1 | 1 | 1 | 0.08 | 0.08 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-p45` | 1 | 1 | 1 | 0.08 | 0.08 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l1-guide` | 1 | 1 | 1 | 0.07 | 0.07 |
| UNNECESSARY_DOWNSTREAM_RECOMPUTE | `SKETCH:sk-l2-guide` | 1 | 1 | 1 | 0.06 | 0.06 |
