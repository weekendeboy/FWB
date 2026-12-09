# Task 3.83: P0 Stage 6 — 圓角頂點縮進（Setback Vertex Blend）七階段混合重建核心

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.82（確保 `src/types/features.ts`、`dagFeatureExecutor.ts` 與 `dagFingerprint.ts` 依序演進不衝突）
**執行模型建議**：`Argon`（涉及環狀鄰接圖重建、自然停止距離閉式求解、無 `GeomProjLib` 之純 D1 阻尼 LM UV 反算＋週期接縫解包＋第一基本形式 G1 2D Bézier 橋接邊直建、零奇異原始面外迴路重建、2N 邊 `MakeFilling` 與 2N 四邊形放射備援）
**設計規格藍本**：[p0-stage6.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage6.md)

---

## 一、背景與目標（對應 P0 Stage 6）

在多邊匯聚頂點進行等徑或不等徑圓角時，滾球圓角常在角點收斂成急劇過渡或發生拓撲失效。SolidWorks 式「圓角頂點縮進（Setback Vertex Blend）」需於指定頂點依自訂縮進距離 $d_i$ 提前截斷圓角帶，並以平滑的 2N 邊 G1/G2 補丁銜接各相鄰面。本任務依 [p0-stage6.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage6.md) 在 CAD Worker 層建立七階段重建最小閉環（嚴禁觸動 UI、Three.js 視埠、`DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`makeFilletChamfer.ts`、`filletHybridRecovery.ts`、`occ.ts`）：

1. **契約層向下相容擴充**：於 `src/types/features.ts` 新增 `SetbackPatchContinuity`（`'G1' | 'G2'`）、`SetbackEdgeDistance`、`SetbackVertexSpec` 與 `FilletFeature.setbackVertices?: SetbackVertexSpec[]`（未設定或為空時 100% 走既定 `makeFilletChamfer.ts` 零回歸）。
2. **七階段圓角頂點縮進引擎（`makeSetbackFillet.ts`）**：
   - **階段 1（單體隔離＋TS 環狀鄰接圖）**：鎖定目標單一 `TopoDS_Solid` 執行 `BRepBuilderAPI_Copy_2` 深拷貝（不波及多體 Compound 其餘實體），以 `TopExp_Explorer_2` + `IsSame()` + `HashCode()` 建立逆時針環狀鄰接表；
   - **階段 2（自然停止距離預檢）**：計算 $w_i = R_i\cot(\theta_i/2)$、$s_{i,k} = \frac{w_j + w_i\cos\alpha_{ij}}{\sin\alpha_{ij}}$ 與安全下限 $d_i^{\min}$，檢核單邊與雙端總長重疊防呆；
   - **階段 3（邊圓角條帶截斷）**：以正交平面 `MakeFace_9` + `Splitter_1`/`Section_3` 截斷各圓角帶取得端弧 $C_i$、彈簧點與切向量 $\hat{T}_{i,k}$；
   - **階段 4（無 `GeomProjLib` 之阻尼 LM UV 反算＋G1 橋接邊直建）**：僅用 `BRepAdaptor_Surface_2.D1()` 執行 9×9 + 阻尼 LM UV 反算（$< 10^{-11}\text{ mm}$）、週期面 $\pm 2\pi$ 解包、第一基本形式 $\mathbf{G}^{-1}$ 映射切向量、肩比 $k=0.65$ 三次 Bézier `Geom2d_BSplineCurve_1` 搭配 `MakeEdge_31(0, 1)` + `BRepLib.BuildCurve3d` 產出兼具合法 PCurve 與 3D 曲線之橋接邊；
   - **階段 5（原始面零奇異重建與內孔保留）**：於原始未倒圓面重組乾淨外迴路 `MakeFace_21`/`MakeFace_16` 並補回所有內孔 Wire；
   - **階段 6（2N 邊 `MakeFilling`＋凹凸分類中心導引＋2N 四邊形放射備援）**：正交 `LoadInitSurface`、純凸／純凹注入折衷錨點（`MIXED_SADDLE` 嚴禁注入）、TS 每邊 7 點驗證 G0 $\le 0.01\text{ mm}$／G1 $\le 0.5^\circ$，超標自動切換 2N 四邊形放射細分（$V=4N+1, E=6N, F=2N, \chi=1$）；
   - **階段 7（法向翻正＋階梯縫合＋多體重組）**：中點法向校準、`Sewing(1e-4 → 5e-4)` → `MakeSolid_3` → `OrientClosedSolid` → `BRepCheck_Analyzer`（嚴禁盲呼 `ShapeUpgrade_UnifySameDomain`）與單體換回多體 Compound。
3. **執行器與指紋接線**：`dagFeatureExecutor.ts` 於 `case 'FILLET'` 透過 `resolveRefWithHistoryOrThrow` 解析頂點與邊線並分流至 `makeSetbackFillet`；`dagFingerprint.ts` 納入 `setbackVertices` 依賴與雜湊。

---

## 二、嚴格施工邊界（依 `p0-stage6.md` 第二節）

- **僅允許修改／新增下列 4 個生產檔案＋1 個 OCCT 測試檔**；嚴禁修改 `DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`makeFilletChamfer.ts`、`filletHybridRecovery.ts`、`src/types/occ.ts`、`package.json` 或任何 `src/ui/*`、`src/viewport/*` 檔案。
- **嚴禁呼叫未綁定／禁呼 API**：`GeomProjLib`、`ShapeFix_Edge`、`GeomAPI_ProjectPointOnSurf`、`TopExp.MapShapesAndAncestors`、`BRepFilletAPI_MakeFillet.SetRadius/SetFilletShape/Generated/Modified`、`MakeFilling.G0Error/G1Error/Set*Param`、`BRepTools.UVBounds_1`、`ShapeUpgrade_UnifySameDomain`（對已含縮進補丁單體）等（詳見 `p0-stage6.md` 第一節）。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/features.ts` | 修改 | 新增 `SetbackPatchContinuity`、`SetbackEdgeDistance`、`SetbackVertexSpec`；擴充 `FilletFeature.setbackVertices` |
| `FreeWebCad/src/workers/cad/operations/makeSetbackFillet.ts` | 新增 | 七階段圓角頂點縮進混合重建引擎（環狀鄰接圖、自然停止距離、條帶正交截斷、阻尼 LM UV 反算、PCurve 橋接邊、原始面與內孔重建、2N 邊與四邊形備援、多體無損重組） |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 在 `case 'FILLET'` 解析 `setbackVertices` 並分流至 `makeSetbackFillet`（空時維持原路徑） |
| `FreeWebCad/src/workers/cad/dagFingerprint.ts` | 修改 | 在 `buildDependencyGraph` 與 `computeFingerprint` 的 `case 'FILLET'` 補齊 `setbackVertices` 依賴追蹤與雜湊 |
| `FreeWebCad/src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts` | 新增 | 真實 OCCT WASM 數學考卷（Q1 自然停止距離＋等徑/不等徑正交角、Q2 圓柱跨接縫解包與雙曲鞍面、Q3 混合鞍角與 4 邊金字塔 $V=17, E=24, F=8, \chi=1$、Q4 $60^\circ$ 銳角夾限與貫穿內孔保留、Q5 3 實體無損隔離與 `dagFingerprint` 快取、Q6 25 輪 50 次 `HEAPU8` 零洩漏） |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts`**：Q1～Q6 全數 PASS（且既有 `makeFilletChamferShell`、`variableFillet`、`filletHybridRecovery` 等零回歸）。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：`Geom2d_BSplineCurve_1`/`Geom_BSplineCurve_1` 走 `trackTransient`、頂點/截斷迴圈內建獨立 `OCCTScope`，Q6 `HEAPU8.length` 成長量嚴格為 `0`，零 C++ 目錄污染。
