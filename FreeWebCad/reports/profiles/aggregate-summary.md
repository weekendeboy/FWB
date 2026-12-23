# Multi-Exam CAD Kernel Profile Aggregate (2 exams)

- Generated: `2026-12-23T07:36:06.517Z`
- Total Wall Duration: **398934.71 ms**
- Total Spans: Features **751**, Procedures **1633**, OCCT APIs **13203**
- Duplicate Totals: **405** groups, **499** extra calls, wasted inclusive **9450.59 ms** (exclusive **9449.00 ms**)

## 1. Per-Exam Summary
| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `exam-301-2-headless` | 173528.41 | 6 | 572 | 10971 | 283 | 362 | 9177.25 |
| `exam-304-2-headless` | 225406.29 | 4 | 179 | 2232 | 122 | 137 | 273.34 |

## 2. Aggregated Feature Type Rankings
| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BOOLEAN | 2 | 20 | 6 | 185673.66 | 20.26 | 9283.68 | 51502.78 |
| THICK_SOLID | 1 | 7 | 2 | 57088.95 | 55406.99 | 8155.56 | 18299.96 |
| FILLET | 2 | 13 | 2 | 28313.56 | 414.65 | 2177.97 | 11249.08 |
| POCKET | 1 | 19 | 7 | 24340.00 | 3743.11 | 1281.05 | 4361.78 |
| SURFACE_FILL | 2 | 54 | 9 | 16177.38 | 118.95 | 299.58 | 741.43 |
| CIRCULAR_PATTERN | 1 | 8 | 4 | 13643.16 | 6.49 | 1705.40 | 6361.46 |
| PAD | 2 | 19 | 5 | 7210.18 | 80.29 | 379.48 | 2770.45 |
| SURFACE_TRIM | 1 | 84 | 8 | 7011.77 | 115.20 | 83.47 | 223.96 |
| CUT_WITH_SURFACE | 2 | 19 | 7 | 5971.14 | 57.59 | 314.27 | 943.96 |
| SURFACE_SEW | 1 | 13 | 2 | 1638.74 | 86.75 | 126.06 | 157.52 |
| SURFACE_OFFSET | 2 | 9 | 4 | 296.07 | 14.12 | 32.90 | 103.75 |
| SURFACE_SWEEP | 1 | 42 | 4 | 260.96 | 58.68 | 6.21 | 24.20 |
| MOVE_BODY | 1 | 30 | 14 | 243.17 | 28.66 | 8.11 | 23.74 |
| SKETCH | 2 | 270 | 42 | 169.74 | 110.23 | 0.63 | 17.94 |
| REVOLVE | 1 | 17 | 6 | 75.55 | 14.58 | 4.44 | 14.11 |
| SURFACE_EXTEND | 1 | 11 | 3 | 45.06 | 45.06 | 4.10 | 7.66 |
| SURFACE_LOFT | 1 | 17 | 2 | 22.37 | 5.73 | 1.32 | 5.79 |
| DATUM_PLANE | 2 | 99 | 11 | 3.00 | 3.00 | 0.03 | 0.92 |

## 3. Aggregated OCCT API Stats
| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `BRepAlgoAPI_Cut.Build` | OCCT_CUT | 16 | 82201.04 | 82201.04 | 5137.56 | 30724.13 | 0 | 0.00 |
| `BRepAlgoAPI_Fuse.Build` | OCCT_FUSE | 13 | 56097.33 | 56097.33 | 4315.18 | 18612.72 | 0 | 0.00 |
| `BRepGProp.VolumeProperties_1` | OCCT_VOLUME_PROPERTIES | 622 | 47531.44 | 47531.44 | 76.42 | 847.35 | 129 | 8484.57 |
| `BRepAlgoAPI_Common.Build` | OCCT_COMMON | 13 | 38956.39 | 38956.39 | 2996.65 | 7714.23 | 0 | 0.00 |
| `BRepAlgoAPI_BuilderAlgo.Build` | OCCT_BOOLEAN | 3 | 17213.10 | 17213.10 | 5737.70 | 16778.01 | 0 | 0.00 |
| `BRepOffsetAPI_MakeFilling.Build` | OCCT_SURFACE_FILL | 60 | 12198.52 | 12198.52 | 203.31 | 287.40 | 0 | 0.00 |
| `BRepAlgoAPI_Splitter.Build` | OCCT_SPLITTER | 95 | 11619.33 | 11619.33 | 122.31 | 456.07 | 0 | 0.00 |
| `BRepMesh_IncrementalMesh_2` | OCCT_TESSELLATION | 288 | 9147.48 | 9147.48 | 31.76 | 746.82 | 1 | 146.58 |
| `BRepGProp.SurfaceProperties_1` | OCCT_SURFACE_PROPERTIES | 1608 | 7778.38 | 7778.38 | 4.84 | 60.33 | 5 | 13.10 |
| `STEPControl_Reader.ReadFile` | OCCT_STEP_READ | 15 | 6406.62 | 6406.62 | 427.11 | 2047.20 | 0 | 0.00 |
| `BRepFilletAPI_MakeFillet.Build` | OCCT_FILLET | 11 | 6269.32 | 6269.32 | 569.94 | 2312.53 | 0 | 0.00 |
| `BRepBndLib.AddOptimal` | OCCT_BBOX | 10 | 6216.12 | 6216.12 | 621.61 | 2434.02 | 0 | 0.00 |
| `STEPControl_Reader.TransferRoots` | OCCT_STEP_READ | 15 | 5341.87 | 5341.87 | 356.13 | 1402.87 | 0 | 0.00 |
| `BRepCheck_Analyzer` | OCCT_BREP_CHECK | 264 | 5308.68 | 5308.68 | 20.11 | 333.42 | 28 | 624.88 |
| `BRepExtrema_DistShapeShape_2` | OCCT_DIST_SHAPE_SHAPE | 6177 | 4570.04 | 4570.04 | 0.74 | 6.27 | 0 | 0.00 |
| `STEPControl_Writer.Write` | OCCT_STEP_WRITE | 11 | 1116.38 | 1116.38 | 101.49 | 423.89 | 0 | 0.00 |
| `STEPControl_Writer.Transfer` | OCCT_STEP_WRITE | 11 | 1048.31 | 1048.31 | 95.30 | 434.07 | 0 | 0.00 |
| `ShapeFix_Shape.Perform` | OCCT_SHAPE_FIX | 63 | 800.16 | 800.16 | 12.70 | 368.95 | 0 | 0.00 |
| `BRepBuilderAPI_Copy_2` | OCCT_SHAPE_COPY | 698 | 590.40 | 590.40 | 0.85 | 13.12 | 114 | 85.98 |
| `BRepBuilderAPI_Sewing.Perform` | OCCT_SEWING | 183 | 523.22 | 523.22 | 2.86 | 42.57 | 0 | 0.00 |
| `ShapeUpgrade_UnifySameDomain.Build` | OCCT_UNIFY_SAME_DOMAIN | 102 | 448.45 | 448.45 | 4.40 | 49.18 | 0 | 0.00 |
| `BRepBndLib.Add` | OCCT_BBOX | 615 | 357.30 | 357.30 | 0.58 | 15.67 | 29 | 76.18 |
| `BRepAlgoAPI_BuilderAlgo.SimplifyResult` | OCCT_SIMPLIFY_RESULT | 14 | 129.81 | 129.81 | 9.27 | 18.90 | 0 | 0.00 |
| `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` | OCCT_OFFSET_SHAPE | 5 | 96.55 | 96.55 | 19.31 | 34.14 | 0 | 0.00 |
| `BRepAlgoAPI_Section.Build` | OCCT_SECTION | 24 | 54.06 | 54.06 | 2.25 | 12.49 | 0 | 0.00 |
| `BRepOffsetAPI_MakePipeShell.Build` | OCCT_SWEEP | 38 | 49.97 | 49.97 | 1.31 | 7.97 | 0 | 0.00 |
| `BRepGProp.LinearProperties` | OCCT_LINEAR_PROPERTIES | 1807 | 30.73 | 30.73 | 0.02 | 0.30 | 0 | 0.00 |
| `BRepPrimAPI_MakePrism_1` | OCCT_PRISM | 204 | 30.33 | 30.33 | 0.15 | 2.38 | 102 | 1.45 |
| `BRepTools.Clean` | OCCT_CLEAN_TRIANGULATION | 121 | 14.97 | 14.97 | 0.12 | 0.36 | 32 | 2.62 |
| `BRepAlgoAPI_Section_3` | OCCT_SECTION | 76 | 11.08 | 11.08 | 0.15 | 0.85 | 38 | 10.56 |
| `BRepPrimAPI_MakeRevol_1` | OCCT_REVOL | 20 | 9.64 | 9.64 | 0.48 | 2.91 | 10 | 0.19 |
| `BRepPrimAPI_MakeRevol.Build` | OCCT_REVOL | 1 | 0.02 | 0.02 | 0.02 | 0.02 | 0 | 0.00 |

## 4. Top Recurring Duplicate Candidate Patterns
| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| CROSS_MODULE_DUPLICATE, DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 | 42 | 69 | 5529.09 | 5529.09 |
| DUPLICATE_VOLUME_CALC | `BRepGProp.VolumeProperties_1` | 2 | 41 | 60 | 2955.47 | 2955.47 |
| DUPLICATE_BREP_CHECK | `BRepCheck_Analyzer` | 2 | 28 | 28 | 624.88 | 624.88 |
| DUPLICATE_OCCT_OP | `BRepMesh_IncrementalMesh_2` | 1 | 1 | 1 | 146.58 | 146.58 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 2 | 19 | 25 | 74.47 | 74.47 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 2 | 19 | 20 | 59.51 | 59.51 |
| DUPLICATE_OCCT_OP | `BRepBuilderAPI_Copy_2` | 2 | 58 | 94 | 26.48 | 26.48 |
| DUPLICATE_OCCT_OP | `BRepAlgoAPI_Section_3` | 1 | 38 | 38 | 10.56 | 10.56 |
| CROSS_MODULE_DUPLICATE, DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 2 | 2 | 10.51 | 10.51 |
| DUPLICATE_OCCT_OP | `BRepTools.Clean` | 2 | 27 | 32 | 2.62 | 2.62 |
| DUPLICATE_OCCT_OP | `BRepGProp.SurfaceProperties_1` | 1 | 3 | 3 | 2.58 | 2.58 |
| DUPLICATE_OCCT_OP | `BRepBndLib.Add` | 1 | 4 | 4 | 1.71 | 1.71 |
| DUPLICATE_OCCT_OP | `BRepPrimAPI_MakePrism_1` | 2 | 102 | 102 | 1.45 | 1.45 |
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
