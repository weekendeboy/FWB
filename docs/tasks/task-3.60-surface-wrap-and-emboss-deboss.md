# Task 3.60：曲面包覆與浮雕／蝕刻（Emboss / Deboss / Scribe Wrap — 超越原生 FreeCAD）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.54, Task 3.55, Task 3.59 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.60：曲面包覆與浮雕／蝕刻（Emboss / Deboss / Scribe Wrap — 超越原生 FreeCAD）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：實作業界旗艦級特徵——**曲面包覆與浮雕 (`EMBOSS_WRAP`)**（對齊 SolidWorks *Wrap Feature* 三大模式：`EMBOSS` 外浮凸、`DEBOSS` 內凹雕、`SCRIBE` 蝕刻分面），將 2D 草圖輪廓（含 `Task 3.59 SKETCH_TEXT` 草圖向量文字、雙層含孔圖徽與複雜封閉迴路）以**真實等距展開弧長守恆 UV 映射**或 **3D 法向投影**貼合至非平面圓柱面、圓錐面與自由 `B_SPLINE_SURFACE` 曲面（此功能連桌面版原生 FreeCAD 亦無獨立特徵！）。
   - **精準讀檔邊界（GEMINI.md 鐵律一）**：以下 OCCT 類別均已於 `opencascade.wasm` 確認存在：`Geom2d_BSplineCurve_1`/`_2`、`Geom_CylindricalSurface`、`Geom_ConicalSurface`、`Geom_OffsetSurface`、`BRepProj_Projection_1`、`GeomProjLib`、`BRepFeat_SplitShape_2`、`BRepOffsetAPI_ThruSections`、`BRepBuilderAPI_MakeFace`、`BRepLib.BuildCurve3d`。實作時若須確認特定多載參數順序，先查 `FreeWebCad/src/types/occ.ts` / `FreeWebCad/public/occ/opencascade.wasm.js`，僅必要時**點讀**單一 OCCT `.hxx` 指定區段，**嚴禁全庫盲搜 C++ 目錄**。
2. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope 零洩漏規範）
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/tasks/task-3.54`、`task-3.55`、`task-3.59` 規格檔
   - `FreeWebCad/src/types/features.ts` & `occ.ts`
   - `FreeWebCad/src/workers/cad/operations/makeWireFace.ts`、`makeSurfaceOps.ts`、`makeLoft.ts`、`booleanOps.ts`
   - `FreeWebCad/src/workers/cad/TNPEngine.ts`、`DAGEngine.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`cad.worker.ts`
   - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx` & `ui/LeftPanel/PropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **曲面包覆與浮雕資料契約（`FreeWebCad/src/types/features.ts`, `occ.ts`）**：
   - 於 `FeatureType` 新增 `'EMBOSS_WRAP'`。
   - 定義契約：
     ```ts
     export type WrapType = 'ANALYTICAL_SPLINE' | 'SIMPLE_PROJECTION';
     export type WrapMethod = 'EMBOSS' | 'DEBOSS' | 'SCRIBE';

     export interface EmbossWrapFeature extends BaseFeatureNode {
       type: 'EMBOSS_WRAP';
       sourceSketchId: string;           // 來源 2D 草圖 (含幾何輪廓與文字輪廓)
       targetSolidFeatureId?: string;    // 目標實體（或自由曲面本體）
       targetFaces: TopoSubShapeRef[];   // 被包覆貼合的一個或多個圓柱/圓錐/自由曲面
       wrapType: WrapType;               // Analytical 等弧長展開 vs Simple 法向投影
       wrapMethod: WrapMethod;           // EMBOSS(凸起) | DEBOSS(凹陷) | SCRIBE(蝕刻分面)
       depth: number;                    // 浮雕高度 / 雕刻深度 (mm)，SCRIBE 時可為 0
       pullDirectionRef?: string | TopoSubShapeRef; // Simple 投影方向
       isReversed?: boolean;             // 反轉方向或反轉包覆 UV U軸方向
       originOffsetX?: number;           // 貼合基準 U 向微調 (mm)
       originOffsetY?: number;           // 貼合基準 V 向微調 (mm)
       rotationDeg?: number;             // 2D 輪廓在曲面展開座標系的平面內旋轉角 (deg)
       scaleU?: number;                  // 自由曲面正規化包覆覆蓋率 (選填)
     }
     ```
   - 明確分類：`EMBOSS_WRAP` 屬於修改／生成 3D 實體之特徵（若目標為獨立自由曲面並選擇 `EMBOSS`/`DEBOSS` 加厚或浮凸時亦可更新或融合輸出）。

2. **等弧長 UV 展開＋自由曲面投影＋徑向浮雕核心（`FreeWebCad/src/workers/cad/operations/makeEmbossWrap.ts` [NEW]）**：
   - **步驟一：擷取並規範化 2D 草圖所有閉合外環與孔島迴路**：
     - 復用 `wireFaceNesting`（`nestLoopsBullseye`）將草圖圖元離散並依奇偶嵌套 profundidade 分群為「每一筆畫／圖徽的外環 + 關聯孔洞集」（確保文字 `'O'`, `'8'`, `'B'` 與中空徽章不會變成實心塊！），計算草圖局部包圍盒中心 $(x_c, y_c)$ 並套用使用者偏移 `(originOffsetX, originOffsetY)` 與旋轉 `rotationDeg`。
   - **步驟二：曲面解析分類與兩種包覆策略**：
     - 透過 `BRepAdaptor_Surface` 讀取 `targetFaces[0]` 的真實曲面型態 (`GetType()`)：
     - **路徑 A：解析回轉面等弧長包覆 (`ANALYTICAL_SPLINE` 針對 `GeomAbs_Cylinder` / `GeomAbs_Cone`) — 本任務核心亮點！**：
       - 若為 **`GeomAbs_Cylinder`**：讀取 `Cylinder()` 軸心位置、基準 X/Y/Z 正交系及半徑 $R$：
         - 建立精確 **無弦高畸變之等距離柱面展開映射** $\Phi(x, y) \mapsto (u, v)$：
           $$u = u_{\text{anchor}} + \frac{x - x_c}{R}, \quad v = v_{\text{anchor}} + (y - y_c)$$
         - 保證橫向距離每 $1\text{ mm}$ 嚴格繞圓柱滾過 $1/R$ 弧度（即圓弧真實弧長 $s = R \cdot \Delta u \equiv \Delta x$ **誤差為零**），即便輪廓寬達 $180^\circ$ 或環繞圓柱一整圈 $360^\circ$（$\approx 2\pi R$）亦絕不產生投影邊緣拉長變形！
       - 若為 **`GeomAbs_Cone`**：讀取 `Cone()` 半錐角 $\alpha$ 與參考半徑 $R_0$，進行圓錐展開扇形角變換將 2D 迴路精確映射至 $(u, v)$ 參數域。
       - 利用 `Geom2d_BSplineCurve` 與曲面將封閉 2D UV 邊界線生成嚴格貼附目標曲面的 `TopoDS_Wire`（`BRepBuilderAPI_MakeEdge` on `Handle_Geom_Surface` + 呼叫 **`oc.BRepLib.BuildCurve3d`** 強制補齊 3D 空間邊界曲線！）。
     - **路徑 B：自由曲面 / 任意平面 (`GeomAbs_BSplineSurface` / `GeomAbs_BezierSurface` / 任意面) 與 `SIMPLE_PROJECTION`**：
       - **法向投影 mode (`SIMPLE_PROJECTION`)**：將 2D 草圖輪廓線建立於投影基準面上（距離目標面外側包絡 1.2 倍深度處），呼叫 **`BRepProj_Projection_1`**（或 `GeomProjLib`）沿 `pullDirection`（預設目標面幾何中心法向 $-\vec{N}$）投影至所有 `targetFaces`，抽取貼合在曲面上的 3D 邊界環並修復極小端點縫隙。
       - **自由曲面 UV 展開映射 (`ANALYTICAL_SPLINE` on `BSplineSurface`)**：讀取目標 `TopoDS_Face` 的 `(uMin..uMax, vMin..vMax)`，於中心錨點以表面一階偏導數 $\|\partial S/\partial u\|, \|\partial S/\partial v\|$ 估算局部弧長尺度，將草圖座標等距換算為曲面 UV 座標並進行數值重採樣擬合，產出貼合曲面起伏的 3D `Geom2d_BSplineCurve` 邊界！
   - **步驟三：三大包覆成形輸出演算（100% 納入 `OCCTScope` + `OrientClosedSolid` + `BRepCheck_Analyzer`）**：
     - **`'SCRIBE'`（蝕刻分面）**：
       - 使用 `BRepFeat_SplitShape_2`（或 `BRepAlgoAPI_Splitter_1` 加上微小法向延伸薄殼）沿著包覆至曲面的閉合邊線切割目標 `TopoDS_Face`，將原本單一面分割為可獨立選取、局部上色或後接拔模的新曲面面塊（`volume` 維持 $100\%$ 不變，`facesCount` 顯著增加！）。
     - **`'EMBOSS'`（向外徑向凸起浮雕） & `'DEBOSS'`（向內徑向凹陷雕槽）**：
       - 對於每一組經 Bullseye 分群的「外環＋內孔」閉合曲面輪廓：
         - 分別於目標曲面「穿入端 ($-\epsilon$, 預設 $0.05\text{ mm}$ 確保與主體無接縫過渡)」與「終止高度端 ($+\text{depth}$ 或 $-\text{depth}$)」建立同軸/等距偏置曲面（解析柱面使用精確同心圓柱面 `R ± offset`，自由曲面使用 **`Geom_OffsetSurface` / `BRepOffsetAPI_MakeOffsetShape`**）：
         - 從內外兩層偏置曲面各自擷取受該 2D UV 邊界截出的精確帶孔曲面 `innerFace` 與 `outerFace` (`BRepBuilderAPI_MakeFace` + UV Wire trim + `BRepLib.BuildCurve3d`)；
         - 以 `BRepOffsetAPI_ThruSections` (直線直紋放樣模式 `isSolid=true, ruled=true`) 或側牆直紋曲面連接 `innerFace` 與 `outerFace` 所有外環與內孔邊緣，再以 `BRepBuilderAPI_Sewing` + `BRepBuilderAPI_MakeSolid_3` + `BRepLib.OrientClosedSolid` 組裝為**嚴格徑向等高、具備內孔島嶼的獨立工具實心 `ToolSolid`**（註：當單純自由曲面無法 ThruSections 時，保留以 `Geom_OffsetSurface` 分區縫合成盒或沿各頂點法向掃成薄殼之容錯備援！）；
         - 最終於 `'EMBOSS'` 時對主實體與所有 `ToolSolid` 執行 `fuseShapes` + `unifySameDomain`；於 `'DEBOSS'` 時執行 `cutShapes` + `unifySameDomain`，使圓柱凸字每筆劃在曲面上「頂面仍是精確同心圓柱面，兩側壁 строго沿徑向垂直表面」！

3. **DAG 執行、UI 面板與預覽整合**：
   - **`dagFeatureExecutor.ts` / `dagFingerprint.ts` / `cad.worker.ts`**：掛載 `EMBOSS_WRAP` 執行與即時預覽。
   - **`EmbossWrapPropertyManager.tsx` [NEW] / `CommandManager.tsx` / `PropertyManager.tsx`**：
     - 於 `FEATURES` 工具列新增 **「包覆 (Wrap)」** 指令（同時於 `SURFACE` 分頁亦提供捷徑入口）。
     - 屬性面板提供來源草圖下拉/點選、目標曲面多選插槽、模式三段按鈕（`浮雕 Emboss` / `蝕刻凹雕 Deboss` / `表面蝕刻線 Scribe`）、方式選擇（`解析包覆 Analytical` vs `單向投影 Projection`）、深度輸入（含算式）、平面偏移 X/Y/旋轉角微調控制、反轉開關與琥珀色半透明預覽。

4. **真實 OCCT WASM 整合與弧長守恆驗證測試（`FreeWebCad/src/workers/__tests__/embossWrap.occt.test.ts` [NEW]）**：
   - **關鍵非變形數學實證（180° 半圓柱面等弧長驗證）**：
     - 建構半徑 $R = 10\text{ mm}$、高 $H = 30\text{ mm}$ 之圓柱體（半圓周長 $\pi R \approx 31.4159\text{ mm}$）；在 XY 草圖繪製寬 $W = 31.4159\text{ mm}$、高 $h = 10\text{ mm}$ 之矩形並執行 **`EMBOSS_WRAP (EMBOSS, depth=2mm)`**：
     - 硬斷言：① 輸出為單一合法閉合實體（`solids === 1`, `BRepCheck_Analyzer.IsValid_1 === true`）；② 體積增量精確匹配圓柱環扇區解析體積公式：
       $$\Delta V_{\text{exact}} = \frac{\pi}{2}\left((10+2)^2 - 10^2\right) \times 10 \approx 691.15\text{ mm}^3$$
       （實測誤差 `< 2%`！證實真正做到繞圓柱 $180^\circ$ 等弧長包覆且兩側壁為真正徑向收斂曲面，而非平面硬擠出導致邊緣崩壞）；③ 對應 `DEBOSS (depth=2mm)` 體積扣減精確匹配 $\frac{\pi}{2}(10^2 - 8^2)\times 10 \approx 565.49\text{ mm}^3$！
   - **文字 ＋ 徽章圓柱凸字/凹雕與自由曲面 `SCRIBE` 驗證**：
     - 結合 `Task 3.59` 字型產生器於 $Ø30\times 40\text{ mm}$ 圓柱包覆 `"CAD-08"` 進行 `EMBOSS` 與 `DEBOSS`，驗證含孔島 `'0'`/`'8'` 的文字成功凸出/切入柱面且 STEP AP214 匯出包含 `CYLINDRICAL_SURFACE` 與閉合 `MANIFOLD_SOLID_BREP`。
     - 對 `MakeFilling` 翹曲自由曲面測試 `SCRIBE` 蝕刻，驗證面數嚴格增加且體積不變；連續執行 `100` 次運算驗證 `OCCTScope` 零洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                    # [EDIT] 新增 EMBOSS_WRAP、WrapType、WrapMethod 型別契約
│   └── occ.ts                                         # [EDIT] 補齊 Geom2d_BSplineCurve、Geom_CylindricalSurface/Cone/OffsetSurface 等宣告
├── workers/cad/
│   ├── operations/
│   │   └── makeEmbossWrap.ts                          # [NEW] 等弧長解析 UV 包覆 + 自由曲面投影 + EMBOSS/DEBOSS/SCRIBE
│   ├── dagFeatureExecutor.ts                          # [EDIT] 掛載 EMBOSS_WRAP 分支
│   ├── dagFingerprint.ts                              # [EDIT] EMBOSS_WRAP 參數指紋計算
│   └── cad.worker.ts                                  # [EDIT] EMBOSS_WRAP 即時預覽
├── ui/
│   ├── CommandManager/
│   │   ├── CommandManager.tsx                         # [EDIT] FEATURES 分頁新增「包覆 (Wrap)」指令
│   │   └── SurfaceRibbon.tsx                          # [EDIT] SURFACE 分頁補充「包覆 / 浮雕」捷徑
│   └── LeftPanel/
│       ├── EmbossWrapPropertyManager.tsx              # [NEW] 包覆屬性面板 (Emboss / Deboss / Scribe + XY偏移/旋轉)
│       └── PropertyManager.tsx                        # [EDIT] 路由分派 EMBOSS_WRAP
└── workers/__tests__/
    └── embossWrap.occt.test.ts                        # [NEW] 180° 半柱面體積公式實證 + 文字包覆 + Scribe + 零洩漏
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全數通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism` 含 `embossWrap.occt.test.ts` 全數通過。
- [ ] `vite build` 正式打包零錯誤。
- [ ] `STEP` 匯出支援包覆後生成之複合圓柱面／Offset NURBS 曲面。
````
