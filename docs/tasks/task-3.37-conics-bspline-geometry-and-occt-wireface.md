# Task 3.37：2D 圓錐曲線與 B-Spline 圖元資料契約、空間幾何投影與 OCCT WASM 幾何成邊成面核心

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.36 (Gate 3.E) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.37：2D 圓錐曲線與 B-Spline 圖元資料契約、空間幾何投影與 OCCT WASM 幾何成邊成面核心

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：擴充二維草圖基礎圖元契約，納入圓錐曲線（橢圓 `ELLIPSE`、橢圓弧 `ARC_OF_ELLIPSE`、雙曲線 `HYPERBOLA`、雙曲弧 `ARC_OF_HYPERBOLA`、拋物線 `PARABOLA`、拋物弧 `ARC_OF_PARABOLA`）與自由曲線（B-Spline `BSPLINE`），並實作草圖基準面 2D⇄3D 幾何映射、OCCT WASM 拓撲邊建立（`gp_Elips_2`, `gp_Hypr_2`, `gp_Parab_2`, `GC_MakeArcOf*`, `Geom_BSplineCurve_2`, `BRepBuilderAPI_MakeEdge_*`）與 `makeWireFaces` 封閉輪廓成面器相容。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖契約與第 4.2 節 OCCT API 速查）
   - `FreeWebCad/src/types/sketch.ts`（草圖圖元與約束型別）
   - `FreeWebCad/src/types/worker.ts`（CAD Worker API 介面）
   - `FreeWebCad/src/utils/datumPlanes.ts`（2D⇄3D 座標與基底投影）
   - `FreeWebCad/src/workers/cad/makeWireFace.ts`（OCCT WASM Wire 與 Face 成面核心）
   - `FreeWebCad/src/workers/cad/tesselate.ts`（三維幾何細分與線框邊線提取）
   - `FreeWebCad/src/workers/cad/OCCTScope.ts`（RAII 記憶體自動回收器）

---

#### 【核心問題與技術目標】

1. **草圖圖元型別系統擴充（`FreeWebCad/src/types/sketch.ts`）**：
   - 擴充 `SketchEntityType`：加入 `'ELLIPSE' | 'ARC_OF_ELLIPSE' | 'HYPERBOLA' | 'ARC_OF_HYPERBOLA' | 'PARABOLA' | 'ARC_OF_PARABOLA' | 'BSPLINE'`。
   - 新增圓錐曲線圖元介面：
     - `SketchEllipseEntity`: `{ type: 'ELLIPSE', center: Point2D, majorRadius: number, minorRadius: number, rotation: number }`（`rotation` 為長軸相對於草圖 X 軸之旋轉弧度 rad，要求 `majorRadius >= minorRadius > 0`）。
     - `SketchArcOfEllipseEntity`: `{ type: 'ARC_OF_ELLIPSE', center: Point2D, majorRadius: number, minorRadius: number, rotation: number, startAngle: number, endAngle: number }`（參數角 `[startAngle, endAngle]` 逆時針方向）。
     - `SketchHyperbolaEntity`: `{ type: 'HYPERBOLA', center: Point2D, majorRadius: number, minorRadius: number, rotation: number }`。
     - `SketchArcOfHyperbolaEntity`: `{ type: 'ARC_OF_HYPERBOLA', center: Point2D, majorRadius: number, minorRadius: number, rotation: number, startParam: number, endParam: number }`。
     - `SketchParabolaEntity`: `{ type: 'PARABOLA', vertex: Point2D, focalLength: number, rotation: number }`（頂點 `vertex`、焦距 `focalLength > 0`、對稱軸旋轉弧度 `rotation`）。
     - `SketchArcOfParabolaEntity`: `{ type: 'ARC_OF_PARABOLA', vertex: Point2D, focalLength: number, rotation: number, startParam: number, endParam: number }`。
   - 新增 B-Spline 曲線圖元介面：
     - `SketchBSplineEntity`: `{ type: 'BSPLINE', degree: number, poles: Point2D[], weights?: number[], knots?: number[], mults?: number[], periodic: boolean }`（控制點 `poles`、次數 `degree`、節點向量與多重度，支援開放或週期性封閉曲線）。
   - 更新 `SketchEntity` 聯合型別，並確保 `FreeWebCad/src/types/` 與 Store、IO 相關型別相容。

2. **2D 圓錐曲線與 B-Spline 空間投影轉換（`FreeWebCad/src/utils/datumPlanes.ts`）**：
   - 在 `datumPlanes.ts` 擴充輔助函式：
     - `project2DPointTo3D(p: Point2D, plane: SketchPlaneDefinition): Vector3D`：$P_{3D} = Origin + p.x \cdot U + p.y \cdot V$。
     - `project2DDirectionTo3D(dx: number, dy: number, plane: SketchPlaneDefinition): Vector3D`：$D_{3D} = dx \cdot U + dy \cdot V$。
     - 空間軸系建構：給定 2D 中心點與旋轉角度 $\theta$，計算 3D 局部主軸向量 $X_{axis} = \cos(\theta) U + \sin(\theta) V$，法向向量 $N$，計算 3D 座標架 `gp_Ax2`。

3. **OCCT WASM 幾何成邊引擎擴充（`FreeWebCad/src/workers/cad/makeWireFace.ts`）**：
   - 遵守 `GEMINI.md` 鐵律二，所有建構子與中間幾何物件 100% 透過 `OCCTScope` 納入追蹤與釋放。
   - 精確多載簽章實作：
     - **整橢圓 (`ELLIPSE`)**：
       ```ts
       // 空間座標架: 3 引數版本 gp_Ax2_2(pCenter, nDir, xDir)
       const ax2 = scope.track(new oc.gp_Ax2_2(centerPnt, normalDir, majorDir));
       const elips = scope.track(new oc.gp_Elips_2(ax2, majorRadius, minorRadius));
       const edgeMaker = scope.track(new oc.BRepBuilderAPI_MakeEdge_12(elips));
       const edge = edgeMaker.Edge();
       ```
     - **橢圓弧 (`ARC_OF_ELLIPSE`)**：
       ```ts
       const ax2 = scope.track(new oc.gp_Ax2_2(centerPnt, normalDir, majorDir));
       const elips = scope.track(new oc.gp_Elips_2(ax2, majorRadius, minorRadius));
       const arcMaker = scope.track(new oc.GC_MakeArcOfEllipse_1(elips, startAngle, endAngle, true));
       const geomCurve = arcMaker.Value(); // Handle_Geom_TrimmedCurve
       const edgeMaker = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve));
       const edge = edgeMaker.Edge();
       ```
     - **雙曲弧 (`ARC_OF_HYPERBOLA`)**：
       ```ts
       const ax2 = scope.track(new oc.gp_Ax2_2(centerPnt, normalDir, majorDir));
       const hypr = scope.track(new oc.gp_Hypr_2(ax2, majorRadius, minorRadius));
       const arcMaker = scope.track(new oc.GC_MakeArcOfHyperbola_1(hypr, startParam, endParam, true));
       const geomCurve = arcMaker.Value();
       const edgeMaker = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve));
       const edge = edgeMaker.Edge();
       ```
     - **拋物弧 (`ARC_OF_PARABOLA`)**：
       ```ts
       const ax2 = scope.track(new oc.gp_Ax2_2(vertexPnt, normalDir, axisDir));
       const parab = scope.track(new oc.gp_Parab_2(ax2, focalLength));
       const arcMaker = scope.track(new oc.GC_MakeArcOfParabola_1(parab, startParam, endParam, true));
       const geomCurve = arcMaker.Value();
       const edgeMaker = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve));
       const edge = edgeMaker.Edge();
       ```
     - **B-Spline 曲線 (`BSPLINE`)**：
       - 使用 OCCT `TColgp_Array1OfPnt`、`TColStd_Array1OfReal`、`TColStd_Array1OfInteger` 建立控制點、節點與多重度陣列。
       - 呼叫 `Geom_BSplineCurve_2(poles, weights, knots, mults, degree, periodic, check)`，以 `BRepBuilderAPI_MakeEdge_24` 封裝產出拓撲 Edge。
   - **成面與水密閉合流道相容（`makeWireFaces`）**：
     - 整合整橢圓、封閉 B-Spline、以及由線段、圓弧、圓錐曲線弧段與 B-Spline 段混合組成的複合封閉 Wire。
     - 透過 `BRepBuilderAPI_MakeWire`、`BRepBuilderAPI_MakeFace_15(wire, onlyPlane)` 產出標準流形 `TopoDS_Face`。
     - 支援外框（Outer Wire）與包含圓錐曲線/B-Spline 的內孔（Holes）挖空識別。

4. **單元測試與 WASM 幾何成邊驗證套件**：
   - 新建 `FreeWebCad/src/workers/__tests__/conicsAndBSplineWireFace.occt.test.ts`：
     - 測試 1：單一橢圓成面（計算解析面積 $\pi \cdot a \cdot b$，比對 OCCT `GProp_GProps` 面積誤差 $< 10^{-4}$）。
     - 測試 2：封閉週期性三次 B-Spline 曲線成面。
     - 測試 3：由橢圓弧、雙曲弧、拋物弧與直線段混合拼接之封閉 Wire 成功成面。
     - 測試 4：矩形外框中包含橢圓孔洞與 B-Spline 輪廓之 Even-Odd 挖空成面。
     - 測試 5：連續 500 次呼叫成邊與成面長跑測試，確認 WASM 記憶體 100% 透過 `OCCTScope` 釋放無洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── sketch.ts                                           # [EDIT] 擴充 ELLIPSE, HYPERBOLA, PARABOLA, BSPLINE 圖元資料結構
├── utils/
│   └── datumPlanes.ts                                      # [EDIT] 擴充 2D 圓錐曲線與 B-Spline 空間投影座標輔助轉換
├── workers/
│   ├── cad/
│   │   └── makeWireFace.ts                                 # [EDIT] 實作圓錐曲線與 B-Spline 之 OCCT WASM 幾何邊建立與複合封閉成面
│   └── __tests__/
│       └── conicsAndBSplineWireFace.occt.test.ts           # [NEW] OCCT WASM 圓錐曲線與 B-Spline 成邊成面及記憶體零洩漏測試套件
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt` 通過（含 `conicsAndBSplineWireFace.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
