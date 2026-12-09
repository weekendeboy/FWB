# Task 3.26：3D 實體表面選取與 BVH 索引錯位修復（three-mesh-bvh indirect 索引保護、整面持續天藍亮顯與拓撲共面校正）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.25 (Gate 3.C) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.26：3D 實體表面選取與 BVH 索引錯位修復（three-mesh-bvh indirect 索引保護、整面持續天藍亮顯與拓撲共面校正）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端 Three.js / `three-mesh-bvh` 空間加速索引保護、射線拾取高亮與 B-Rep 子面拓撲對齊修復。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.3 節 3D 視埠渲染與拾取規格）
   - `FreeWebCad/src/types/viewport.ts`
   - `FreeWebCad/src/viewport/RenderPipeline.ts`
   - `FreeWebCad/src/viewport/SelectionRaycaster.ts`
   - `FreeWebCad/src/viewport/CADViewport.tsx`
   - `FreeWebCad/src/utils/sketchPlaneMath.ts`
   - `FreeWebCad/src/viewport/tools/ConvertEntitiesTool.ts`
   - `FreeWebCad/src/viewport/__tests__/viewport.test.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決問題一（點選 3D 模型表面出現大量散落土黃色三角形，而非完整選取整張面）**：
   - **現狀雙重根因**：
     - **根因一（`three-mesh-bvh` 預設就地打亂 `geometry.index` 破壞 `faceIdMap` 1:1 映射）**：
       - Worker 端 `tesselateShape` 輸出的 `payload.faceIndices`（長度 `numTriangles * 3`）與 `payload.faceIdMap`（長度 `numTriangles`）以原始 OCCT 三角形索引 `triIdx` 嚴格一對一對齊。
       - 然而 `RenderPipeline.ts` 的 `createModelMeshGroup()` 將 `payload.faceIndices` 直接傳入 `faceGeometry.setIndex(new THREE.BufferAttribute(payload.faceIndices, 1))` 後，無選項呼叫 `faceGeometry.computeBoundsTree()`。
       - 在 `three-mesh-bvh` 預設 `indirect: false` 模式下，只要網格三角形數超過 `maxLeafTris`（預設僅 `10` 個，即便是 12 個三角形的基本方塊亦會觸發），BVH 建樹呼叫 `partition()` 會 **原地（in-place）重排打亂 `geometry.index.array`（亦即同步污染 `payload.faceIndices`！）**，但 `faceIdMap` 仍維持原始順序。
       - 導致：(a) `castRay` 讀取 `faceIdMap[hit.faceIndex]` 對應到錯誤拓撲面編號；(b) `SelectionRaycaster.highlightFace()`（顏色 `0xf59e0b` 土黃色／琥珀色）依 `faceIdMap[triIdx] === targetFaceIndex` 取 `indexAttr.getX(triIdx * 3 ...)` 時，抓出散落於實體各處的錯位三角形，畫面上出現大量土黃色散落三角形；(c) 連帶污染 `useCadStore.meshPayloads` 中的 `faceIndices`，干擾 `extractSketchPlaneFromMeshFace` 與 `extractFaceBoundaryEdgesFromPayload`！
     - **根因二（缺乏 Hover 預覽與已選取整面天藍色持續高亮分離）**：
       - `SelectionRaycaster.ts` 僅有單一懸停 `highlightFaceMesh`（`#f59e0b`），尚未實作檔案規格規劃的持久天藍色已選取高亮（`#0284c7`），使用者點選實體表面後若滑鼠微移或移至邊緣，選取高亮會消失或只剩 hover 黃框。
2. **技術修復目標**：
   - 啟用 `three-mesh-bvh` 之 **`{ indirect: true }`** 間接索引模式（由 `three-mesh-bvh` 內部 `_indirectBuffer` 管理 BVH 葉節點映射並於求交時還原原始 `hit.faceIndex`），配合 `new Uint32Array(payload.faceIndices)` 獨立緩衝區複本，**100% 消除任何幾何索引重排與別名污染**。
   - 補齊 `SelectionRaycaster.ts` ＋ `CADViewport.tsx` 的 **Hover 預覽（`#f59e0b`）與 Selected 持續整面亮顯（SolidWorks `#0284c7` 天藍色）雙層分離渲染**，且兩者皆嚴格遵守 GPU 資源 `.dispose()` 零洩漏規範。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── viewport.ts                                        # [EDIT] Module augmentation 擴充 MeshBVHOptions.indirect?: boolean (零 any)
└── viewport/
    ├── RenderPipeline.ts                                  # [EDIT] computeBoundsTree({ indirect: true }) + 獨立 faceIndices 複製緩衝區保護
    ├── SelectionRaycaster.ts                              # [EDIT] 補齊 selectedFaceMesh / selectedEdgeLine (#0284c7) 持續整面亮顯與正確 .dispose()
    ├── CADViewport.tsx                                    # [EDIT] 連動 useCadStore.selectedSubShapes 與 SelectionRaycaster 持久選取高亮同步
    └── __tests__/
        └── bvhIndirectFaceSelection.test.ts               # [NEW] 驗證 >10 / >200 三角形模型在 BVH indirect:true 下索引零打亂與整面完整選取
```

---

#### 【核心技術規格與實作步驟】

##### 1. `types/viewport.ts` TypeScript Strict 型別宣告擴充（禁用 `any`）
- `three-mesh-bvh` 公開的 `index.d.ts` 中 `MeshBVHOptions` 未列出實際已編譯支援的 `indirect` 屬性，因此在 `FreeWebCad/src/types/viewport.ts` 補齊標準型別擴充：
  ```ts
  declare module 'three-mesh-bvh' {
    interface MeshBVHOptions {
      indirect?: boolean;
    }
  }
  ```

##### 2. `RenderPipeline.ts` BVH `indirect: true` 與不可變索引保護
- 修改 `createModelMeshGroup`（約第 142-158 行）：
  ```ts
  if (payload.faceIndices.length > 0) {
    // 建立獨立 Uint32Array 複本，杜絕與 store payload / sketchPlaneMath 發生可變記憶體別名衝突
    faceGeometry.setIndex(new THREE.BufferAttribute(new Uint32Array(payload.faceIndices), 1));
  }
  ...
  faceGeometry.userData.faceIdMap = payload.faceIdMap;

  // 建立 three-mesh-bvh 空間加速樹：強制啟用 indirect: true
  // 嚴禁預設 partition() 原地重排 geometry.index，確保與 faceIdMap 永遠維持 1:1 原始拓撲對齊
  if (typeof faceGeometry.computeBoundsTree === 'function') {
    try {
      faceGeometry.computeBoundsTree({ indirect: true });
    } catch (err) {
      console.warn('three-mesh-bvh computeBoundsTree error:', err);
    }
  }
  ```

##### 3. `SelectionRaycaster.ts` 雙層亮顯架構與完整拓撲面覆蓋
- 保留 `highlightFaceMesh`（`0xf59e0b` 半透明橙黃，`renderOrder: 998`）專門作為 **游標懸停預覽（Hover Highlight）**；當游標命中某 `subIndex` 時只渲染該完整 B-Rep 面的全部三角形，若游標已離開實體或在進行拖曳導覽則關閉 hover 網格。
- 新增 **已選取子圖元持久亮顯層（Selected Highlight）**（`selectedFaceMesh` 使用 SolidWorks 經典天藍色 `0x0284c7`、`opacity: 0.48`、`polygonOffset` 防 Z-Fighting、`renderOrder: 999`；同步擴充 `selectedEdgeLines` 與 `selectedPoints`）：
  - 新增公開方法 `syncSelectedSubShapes(selectedSubShapes: TopoSubShapeRef[], modelGroups: ModelMeshGroup[]): void`：
    - 依據傳入的 `selectedSubShapes` 從對應 `modelGroups` 查找 `featureId` 與 `localIndex`，合併生成對應 `FACE` 全部三角形 / `EDGE` 全部線段 / `VERTEX` 頂點高亮幾何體。
    - 每次重建前後皆對舊 `BufferGeometry` 明確呼叫 `.dispose()`；在 `SelectionRaycaster.dispose()` 一併釋放所有幾何體與材質。
- 強化 `highlightFace` 與選取面三角形萃取輔助函式（抽取共用 helper，禁止重複邏輯）：
  - 若偵測到極端防禦情境下 `indexAttr` 已無或 `faceIdMap` 越界，安全 early return。
  - 在 `polygonOffset` 參數校準上確保高亮面乾淨貼齊原 3D 實體表面，不穿透背面，整張點擊面完整呈現清晰均勻的高亮色塊。

##### 4. `CADViewport.tsx` 狀態連動與記憶體生命週期
- 透過 `useCadStore((s) => s.selectedSubShapes)` 搭配 `meshPayloads` 更新效果（`useEffect`），呼叫 `raycasterRef.current?.syncSelectedSubShapes(selectedSubShapes, modelGroups)`，確保：
  - 使用者點擊 3D 表面後，即使滑鼠移開至空白處或開啟 `FaceContextToolbar`，所選整張 3D 表面仍保持清晰完整的天藍色（`#0284c7`）整面亮顯；
  - 當回溯棒切換、刪除特徵、完成建模確認或點擊空白處取消選取時，天藍亮顯立即更新或清空並釋放舊 GPU Geometry。

##### 5. 單元測試（`bvhIndirectFaceSelection.test.ts`）
- 建構一個含 6 個平坦面且經細分超過 120 個三角形的多面體測試網格（確保遠超 `three-mesh-bvh` `maxLeafTris = 10` 門檻）：
  1. 呼叫 `createModelMeshGroup(payload)` 前保存原始 `payload.faceIndices` 快照，驗證建置 `computeBoundsTree({ indirect: true })` 後 `payload.faceIndices` 與 `faceGeometry.getIndex()!.array` 的每一個元素 **100% 位元一致零打亂**。
  2. 對 6 個面分別沿法向射出射線呼叫 `SelectionRaycaster.castRay(..., 'FACE')`，驗證無論命中該面內部哪一個細分三角形，回傳的 `subIndex` 皆 100% 等於該面真實 `faceId`。
  3. 驗證選中面觸發的亮顯幾何體包含 **該 `targetFaceIndex` 全數三角形（100% 覆蓋整面面積）且零摻雜其他面三角形（所有高亮三角形法向點積皆 `> 0.999`）**。
  4. 驗證 BVH 建樹後呼叫 `extractSketchPlaneFromMeshFace(payload, faceId, 'pad-1')` 仍 100% 回傳正確平面（不再因索引打亂被誤判為非平面）。

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（嚴禁使用 `any`）。
- [ ] `npx vitest run src/viewport/__tests__/bvhIndirectFaceSelection.test.ts src/viewport/__tests__/viewport.test.ts src/viewport/__tests__/faceSketchSelection.test.ts` 全數通過。
- [ ] 確認 `RenderPipeline.ts` 與 `SelectionRaycaster.ts` 所有新建／替換之 Three.js `BufferGeometry` 與 `Material` 皆有 `.dispose()` 釋放路徑。
- [ ] `npm run build` 正式打包零錯誤。
```
