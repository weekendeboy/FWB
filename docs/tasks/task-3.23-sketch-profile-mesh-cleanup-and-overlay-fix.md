# Task 3.23：草圖特徵成型後殘留網格/底圖隱藏與視埠渲染樣式清理（消除 Extrude 後藍底殘影、特徵吸收自動隱藏草圖）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.22 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.23：草圖特徵成型後殘留網格/底圖隱藏與視埠渲染樣式清理（消除 Extrude 後藍底殘影、特徵吸收自動隱藏草圖）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：3D 特徵造型後相依草圖生命週期、SolidWorks 草圖特徵吸收（Feature Absorption）與 3D 視埠草圖渲染樣式清理任務。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/viewport/RenderPipeline.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/GroovePropertyManager.tsx`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/workers/__tests__/dagEngine.test.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決問題三（伸長填料後出現不明藍底圖干擾視覺）**：
   - **現狀雙重根因**：
     - **根因一（草圖特徵未被吸收隱藏）**：當使用者繪製草圖並執行「伸長填料 (Pad)」、「伸長除料 (Pocket)」或「旋轉 (Revolve)」後，被該特徵消耗（Consumed）的原始草圖在特徵樹中仍然保留 `isVisible: true`。在 SolidWorks 中，草圖一旦被 3D 特徵消耗成型，會立即成為該特徵的子節點並**自動隱藏（Hide / isVisible = false）**。
     - **根因二（草圖特徵在 3D 視埠中錯誤渲染為半透明天藍色面）**：在 `RenderPipeline.ts` 中，只要 `payload.featureId` 包含 `'sketch'`，就會執行：
       ```ts
       if (payload.facePositions.length > 0) {
         faceMaterial.color.setHex(0x38bdf8); // sky-400 天藍色
         faceMaterial.transparent = true;
         faceMaterial.opacity = 0.25;
         faceMaterial.depthWrite = false;
       }
       ```
       這導致只要草圖可見，視埠就會在實體底部或內部永久蓋上一層天藍色的面（也就是使用者看見的「藍底底圖」）！
2. **SolidWorks 標準草圖顯示規範**：
   - **草圖消耗自動隱藏（Auto-Hide Consumed Sketch）**：在 `Pad`、`Pocket`、`Revolve`、`Groove` 確認建立時，自動將被引用的 `sketchId` 對應草圖節點的 `isVisible` 設為 `false`。
   - **3D 視埠純線框草圖（3D Viewport Pure Wireframe Sketch）**：在 3D 視埠模式下，草圖特徵（即使使用者手動在特徵樹中點擊眼睛圖示開啟顯示）**僅允許渲染輪廓線（Edge LineSegments），絕對不渲染半透明三角面（Face Mesh）**！2D 封閉輪廓著色僅在 2D 草圖編輯模式下提供視覺輔助。
3. **DAG 特徵相依性與隱藏連動加固**：
   - 在 `DAGEngine.ts` 產生 TransferableMeshPayload 時，已隱藏（`!feat.isVisible`）或被消耗的草圖不應產生 Face Mesh 負載，大幅節省 GPU 記憶體與 BVH 樹構建開銷。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── viewport/
│   ├── RenderPipeline.ts                                  # [EDIT] 草圖特徵在 3D 視埠中強制抑制 faceMesh 渲染 (僅顯示輪廓邊線)
│   └── __tests__/
│       └── sketchMeshCleanup.test.ts                      # [NEW] 驗證草圖特徵不含面網格、伸長後草圖自動隱藏單元測試
├── workers/cad/
│   └── DAGEngine.ts                                       # [EDIT] 優化草圖輸出網格負載，已隱藏草圖跳過成面細分
├── ui/LeftPanel/
│   ├── PadPropertyManager.tsx                             # [EDIT] 伸長填料確認時自動將相依草圖 isVisible 設為 false
│   ├── PocketPropertyManager.tsx                          # [EDIT] 伸長除料確認時自動將相依草圖 isVisible 設為 false
│   ├── RevolvePropertyManager.tsx                         # [EDIT] 旋轉填料確認時自動將相依草圖 isVisible 設為 false
│   └── GroovePropertyManager.tsx                          # [EDIT] 旋轉除料確認時自動將相依草圖 isVisible 設為 false
└── store/
    └── useCadStore.ts                                     # [EDIT] 提供 consumeSketchFeature 輔助動作確保原子性更新
```

---

#### 【核心技術規格與實作步驟】

##### 1. `RenderPipeline.ts` 消除草圖天藍色面網格
- 修改 `createModelMeshGroup`：
  ```ts
  const isSketchProfile = payload.featureId.toLowerCase().includes('sketch');
  if (isSketchProfile) {
    // 草圖特徵在 3D 視埠中僅作為參考幾何邊線，強制關閉面網格渲染
    faceMesh.visible = false;
    edgeMaterial.color.setHex(0x0ea5e9); // 清晰天藍色邊線
  }
  ```

##### 2. `useCadStore.ts` 與屬性面板自動隱藏被消耗草圖
- 在 `useCadStore.ts` 新增或於 `addFeature` 內判定：
  若新加入之特徵包含 `sketchId`，且相應之草圖特徵存在於特徵樹中，同步將該草圖之 `isVisible` 設為 `false`。
- 在 `PadPropertyManager.tsx`、`PocketPropertyManager.tsx`、`RevolvePropertyManager.tsx`、`GroovePropertyManager.tsx` 的 `handleConfirm` 中，於 `addFeature(newFeature)` 後明確確保消耗草圖已隱藏。

##### 3. `DAGEngine.ts` 輸出網格精簡
- 在 `DAGEngine.ts` 走訪草圖時：
  ```ts
  for (const feat of effectiveFeatures) {
    if (feat.type === 'SKETCH' && feat.isVisible && !feat.isSuppressed) {
      // 僅在使用者明確開啟草圖眼睛圖示時才產生幾何
      ...
    }
  }
  ```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run FreeWebCad/src/viewport/__tests__/sketchMeshCleanup.test.ts` 全數通過。
- [ ] 執行伸長填料後，實體下方不再有任何殘留之藍色底圖面，視埠模型乾淨純粹，符合 SolidWorks 標準。
- [ ] FeatureManager 特徵樹中，該草圖特徵之可見性圖示正確呈現為隱藏狀態。
```
