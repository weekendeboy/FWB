# Task 3.8：特徵管理設計樹（`FeatureManagerTree`）3D 實體特徵雙擊再編輯與原位參數回填閉環

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.6, Task 3.7 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.8：特徵管理設計樹 (FeatureManagerTree) 3D 實體特徵雙擊再編輯與原位參數回填閉環

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端參數化特徵二次編輯 UI、FeatureManager 互動與 PropertyManager 狀態回填任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/test-reports/phase3-audit/FAILURE_REGISTER.md`（精確研讀 `P3-FAIL-05` 根因分析）
   - `FreeWebCad/src/store/useUIStore.ts`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`
   - `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/GroovePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Chamfer3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/ShellPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Pattern3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/DatumPlanePropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **徹底解決 `P3-FAIL-05`（P2 參數化工作流中斷：`FeatureManagerTree.tsx` 缺乏已建立 3D 特徵雙擊或按鈕再編輯入口）**：
   - **根因**：`FeatureManagerTree.tsx`（第 146-151 行與第 207-219 行）僅針對 `feature.type === 'SKETCH'` 綁定了雙擊與 `<button title="編輯草圖">`，而對所有已建立的 3D 實體特徵（`PAD`、`POCKET`、`REVOLVE`、`GROOVE`、`FILLET`、`CHAMFER`、`THICK_SOLID`、`LINEAR_PATTERN`、`CIRCULAR_PATTERN`、`MIRRORED`）與自訂基準面，既無雙擊反應也無編輯圖示按鈕；同時各 3D `PropertyManager` 僅實作了 `addFeature` 新建模式，缺乏讀取既有特徵參數並呼叫 `updateFeature` 的原地編輯模式。
   - **目標**：
     - 在 `FeatureManagerTree.tsx` 為所有非預設三基準面（即排除 `'plane-front'`、`'plane-top'`、`'plane-right'`）的特徵節點提供**雙擊再編輯 (`onDoubleClick`)** 與**懸停編輯按鈕 (`title="編輯特徵"` / 草圖維持 `title="編輯草圖"`)**。
     - 升級全部 9 個屬性面板（`Pad`、`Pocket`、`Revolve`、`Groove`、`Fillet3D`、`Chamfer3D`、`Shell`、`Pattern3D`、`DatumPlane`），完整支援 `activePropertyManager.editingFeatureId` 原位回填、即時黃色預覽與 `updateFeature` 原地更新重算閉環！

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
└── ui/LeftPanel/
    ├── FeatureManagerTree.tsx                             # [EDIT] 新增 3D 特徵雙擊與「編輯特徵」按鈕分派
    ├── PadPropertyManager.tsx                             # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    ├── PocketPropertyManager.tsx                          # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    ├── RevolvePropertyManager.tsx                         # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    ├── GroovePropertyManager.tsx                          # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    ├── Fillet3DPropertyManager.tsx                        # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    ├── Chamfer3DPropertyManager.tsx                       # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    ├── ShellPropertyManager.tsx                           # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    ├── Pattern3DPropertyManager.tsx                       # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
    └── DatumPlanePropertyManager.tsx                      # [EDIT] 支援 editingFeatureId 參數回填與 updateFeature 原地更新
```

---

#### 【核心技術規格】

##### 1. `FeatureManagerTree.tsx` 編輯特徵分派器
- 新增統一編輯觸發函式 `handleEditFeature(feature: FeatureNode)`：
  ```tsx
  const DEFAULT_PLANE_IDS = new Set(['plane-front', 'plane-top', 'plane-right']);

  const handleEditFeature = (feature: FeatureNode) => {
    if (feature.type === 'SKETCH') {
      editSketch(feature.id);
      return;
    }
    if (DEFAULT_PLANE_IDS.has(feature.id)) {
      return;
    }
    if (feature.type === 'FILLET' || feature.type === 'CHAMFER') {
      useCadStore.getState().setSelectionMode('EDGE');
      const subEdges = (feature as FilletFeature | ChamferFeature).targetEdges ?? [];
      useCadStore.getState().clearSubShapeSelection();
      subEdges.forEach((edge) => useCadStore.getState().addSubShapeSelection(edge, true));
    } else if (feature.type === 'THICK_SOLID') {
      useCadStore.getState().setSelectionMode('FACE');
      const openFaces = (feature as ThickSolidFeature).openingFaces ?? [];
      useCadStore.getState().clearSubShapeSelection();
      openFaces.forEach((face) => useCadStore.getState().addSubShapeSelection(face, true));
    }
    useUIStore.getState().openPropertyManager({
      title: `編輯 ${feature.name}`,
      featureType: feature.type,
      editingFeatureId: feature.id,
    });
  };
  ```
- 在特徵樹節點 `onDoubleClick` 綁定 `handleEditFeature(feature)`。
- 在特徵樹節點右側操作按鈕群中：
  - 若 `feature.type === 'SKETCH'`，維持 `<button title="編輯草圖" onClick={...}><Edit3 ... /></button>`。
  - 若 `!DEFAULT_PLANE_IDS.has(feature.id)`（即所有 3D 實體特徵與使用者自訂基準面），顯示 `<button title="編輯特徵" onClick={(e) => { e.stopPropagation(); handleEditFeature(feature); }}><Edit3 className="w-3 h-3 text-amber-400" /></button>`！

##### 2. 9 大屬性面板之 `editingFeatureId` 原位回填與更新規格
在每一個屬性面板中：
1. **讀取既有特徵**：
   ```tsx
   const editingFeatureId = activePropertyManager?.editingFeatureId;
   const editingFeature = useMemo(() => {
     if (!editingFeatureId || !document) return undefined;
     const body = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
     return body?.features.find((f) => f.id === editingFeatureId);
   }, [editingFeatureId, document]);
   ```
2. **初始 State 回填（並在 `editingFeatureId` 切換時同步 `useEffect` 更新）**：
   - `PadPropertyManager`：回填 `sketchId`、`depth`（轉字串）、`isSymmetric`、`isReversed`、`hasDraft`（`draftAngle > 0`）、`draftAngle`、`hasDirection2`（`depth2 !== undefined && depth2 > 0`）、`depth2`。
   - `PocketPropertyManager`：回填 `sketchId`、`endCondition`（`isThroughAll ? 'THROUGH_ALL' : isSymmetric ? 'MID_PLANE' : 'BLIND'`）、`depth`、`isReversed`。
   - `RevolvePropertyManager` & `GroovePropertyManager`：回填 `sketchId`、`axisRef`、`angle`、`isReversed`。
   - `Fillet3DPropertyManager`：回填 `radius`。
   - `Chamfer3DPropertyManager`：回填 `distance`、`isAsymmetric`（`distance2 !== undefined && distance2 !== distance`）、`distance2`。
   - `ShellPropertyManager`：回填 `thickness`（絕對值）與 `isOutward`（`thickness < 0`）。
   - `Pattern3DPropertyManager`：回填對應模式（`LINEAR_PATTERN` / `CIRCULAR_PATTERN` / `MIRRORED`）之 `count`、`spacing`、`direction`、`axisRef`、`totalAngle`、`isEqualSpacing`、`mirrorPlaneRef`、`sourceFeatureIds`。
   - `DatumPlanePropertyManager`：回填 `offset` 與參考面。
3. **預覽 ID 對齊**：
   - 產生 `tempFeature` 呼叫 `generateFeaturePreview(document, tempFeature)` 時，若 `editingFeatureId` 存在，將 `tempFeature.id` 設為 `editingFeatureId`（使 Worker 的 `resolveBaseSolidShape` 精準取得該特徵在特徵樹位置之前的基底實體！）。
4. **確認提交 (`handleConfirm`) 分流**：
   - 若 `editingFeatureId && editingFeature` 存在：
     呼叫 `updateFeature(editingFeatureId, { ...更新欄位 })`（保留原 `id` 與 `name`），接著呼叫 `closePropertyManager()`（`updateFeature` 內部已自動寫入 `useHistoryStore` 快照並觸發 `recomputeDocument()`）。
   - 若無 `editingFeatureId`：維持原本的 `addFeature(newFeature)` 流程。

---

#### 【強制自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 型別錯誤**。
2. `npx vitest run`：**所有單元測試 100% 通過**。
3. `npx vite build`：**正式打包 0 錯誤**。
4. 實測驗證：建立 `Pad1`（深度 20mm）後，於特徵樹雙擊 `Pad1` 或點擊「編輯特徵」按鈕，能開啟 `PadPropertyManager` 且深度預設顯示 `20`，修改為 `35` 點擊綠勾確認後，特徵樹節點數不變且 `Pad1.depth === 35`、3D 網格包圍盒同步更新為 35mm。
```
