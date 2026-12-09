/goal 建立 Three.js 3D 視埠管線、SolidWorks 標準滑鼠導覽、藍綠框選機制、three-mesh-bvh 快速拾取與三層獨立網格渲染管線 (tesselate.ts)
<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 1.2 | 程式碼根目錄：FreeWebCad/ -->

---

## 【第一步：讀取邊界與點讀清單】

- **C++ 讀取限制**：本任務涉及網格細分與視埠渲染，指定模型為 `3.8 High`。
- **字典檔必讀要求**：必須先讀取 `docs/ARCHITECTURE_MAPPING.md` 第 1.3 節（UI 佈局）、第 2.5 節（`TransferableMeshPayload`）與第 4.6 節（`BRepMesh` 細分與三角面提取）。
- **允許精準點讀**：僅允許精準點讀 FreeCAD 參考目錄之 `src/Mod/Part/App/BRepMesh.cpp` 與 `src/Mod/Part/App/TopoShape.cpp` (行號 L3880-L3920)，嚴禁全局檢索。

---

## 【預查 API 簽章與資料契約摘要（直接抄錄區）】

```ts
// FreeWebCad/src/types/worker-rpc.ts
export interface TransferableMeshPayload {
  featureId: string;
  boundingBox: BoundingBox3D;
  facePositions: Float32Array;
  faceNormals: Float32Array;
  faceIndices: Uint32Array;
  faceIdMap: Uint32Array;
  edgePositions: Float32Array;
  edgeIdMap: Uint32Array;
  vertexPositions: Float32Array;
}

// FreeWebCad/src/types/viewport.ts
export interface BVHBufferGeometry extends THREE.BufferGeometry {
  boundsTree?: { dispose?: () => void; };
  disposeBoundsTree?: () => void;
}
```

```ts
// OCCT BRepMesh 細分與 Poly_Triangulation 提取 (依據 ARCHITECTURE_MAPPING 第 4.6 節)
new oc.BRepMesh_IncrementalMesh_2(shape, linDeflection, false, angDeflection, true);
const faceExp = new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
const isReversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
const n1 = tri.Value(1);
let n2 = tri.Value(2);
let n3 = tri.Value(3);
if (isReversed) { const tmp = n2; n2 = n3; n3 = tmp; }
```

---

## 【實作檔案邊界與功能規格】

所有檔案必須置於 `FreeWebCad/` 子目錄內，嚴禁寫在根目錄。

1. **CAD Worker 端網格細分管線**：
   - `[NEW] FreeWebCad/src/workers/cad/operations/tesselate.ts`：
     - 封裝 `tesselateShape(oc: OpenCascadeInstance, shape: oc.TopoDS_Shape, featureId: string, linDeflection = 0.1, angDeflection = 0.4): TransferableMeshPayload`。
     - 呼叫 `BRepMesh_IncrementalMesh_2`，走訪全部 `TopoDS_Face`、`TopoDS_Edge` 與 `TopoDS_Vertex`。
     - 提取頂點座標、法線向量與面/線拓撲識別碼（`faceIdMap`、`edgeIdMap`），打包為 `Float32Array` 與 `Uint32Array`。
     - 透過 `Comlink.transfer(payload, [facePositions.buffer, ...])` 零拷貝傳遞回主執行緒。
     - 過程使用 `OCCTScope` 確保所有走訪器與幾何實例 100% 釋放。

2. **Three.js 視埠導覽與控制器**：
   - `[NEW] FreeWebCad/src/viewport/CADViewport.tsx`：Three.js Canvas 封裝容器，支援 ResizeObserver 自適應螢幕大小。
   - `[NEW] FreeWebCad/src/viewport/ViewportController.ts`：
     - 實現 SolidWorks 標準滑鼠互動：**中鍵拖曳旋轉（Orbit）**、**Ctrl + 中鍵拖曳平移（Pan）**、**滾輪對準滑鼠游標縮放（Zoom to cursor）**。
     - 支援 `F` 鍵聚焦最適大小（Zoom to Fit）、正交投影與透視投影切換。
   - `[NEW] FreeWebCad/src/viewport/CoordinateGizmo.ts`：視埠左下角 SolidWorks 標準 XYZ 座標球指示器，點擊座標軸可切換對應視角。

3. **三層獨立網格渲染管線**：
   - `[NEW] FreeWebCad/src/viewport/RenderPipeline.ts`：
     - 將 Worker 傳回的 `TransferableMeshPayload` 拆分建立三層渲染實體：
       1. **Face Mesh** (`THREE.Mesh`)：專屬材質（預設 SolidWorks 經典鋁合金灰調），支援 Phong / PBR 光照。
       2. **Edge LineSegments** (`THREE.LineSegments`)：黑色深色輪廓邊線（深灰 #2c3e50）。
       3. **Vertex Points** (`THREE.Points`)：選取模式為頂點時顯現之輔助點。
     - 為 Face Mesh 幾何體生成 `three-mesh-bvh` 加速樹（`computeBoundsTree()`）。
     - 實現 `disposeThreeMesh(mesh)`，切換模型時嚴格釋放 BufferGeometry、`boundsTree` 與 Material。

4. **SolidWorks 藍綠框選與 BVH 快速拾取**：
   - `[NEW] FreeWebCad/src/viewport/SelectionRaycaster.ts`：
     - 利用 `three-mesh-bvh` 的 `raycast` 加速求交，精確命中點、邊線與表面。
     - 依據 `faceIdMap` 與 `edgeIdMap` 判定被點擊之拓撲子圖元 ID，並提供即時橙色高亮（Hover / Highlight）。
   - `[NEW] FreeWebCad/src/viewport/BoxSelectionOverlay.tsx`：
     - **左至右拖曳**：藍色實線邊框，完全包含（Window Select）圖元才被選取。
     - **右至左拖曳**：綠色虛線邊框，碰觸即選取（Crossing Select）。

---

## 【強制自我檢查機制（Self-Check Protocol）】

1. 零拷貝傳遞檢查：確認 Worker 回傳網格時使用 `Comlink.transfer`，且傳輸前後主執行緒收到的為 TypedArray 緩衝區。
2. GPU 顯存洩漏檢查：建立切換不同形體測試，確認舊 `BufferGeometry` 與 `boundsTree` 的 `.dispose()` 正常觸發。
3. 進入前端工程目錄執行編譯驗證：
   ```powershell
   cd FreeWebCad
   pnpm exec tsc --noEmit
   pnpm exec vite build
   ```
4. 確認 0 Errors、0 Warnings，且所有 TypeScript 宣告無殘留 `any`。
5. 驗證通過後，將 `docs/MASTER_PLAN.md` 中的 `[ ] Task 1.3` 更新為 `[x] Task 1.3`。
6. **止損機制**：若遇 BVH 構建錯誤或 Three.js 矩陣計算異常連續 2 次未解，立即停手向使用者報告。
