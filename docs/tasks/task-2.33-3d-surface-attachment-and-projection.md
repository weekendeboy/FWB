# Task 2.33：3D 實體表面草圖附著偏移、更改支撐面與跨草圖外部幾何投影（2D/3D 互動銜接）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.32 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.33：3D 實體表面草圖附著偏移、更改支撐面與跨草圖外部幾何投影（2D/3D 互動銜接）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：2D 草圖與 3D 實體表面/基準面之空間附著（Attachment Offset & Flip Normal）、更改草圖支撐平面（Reorient Sketch Support）、以及跨草圖/3D 邊線之外部參照幾何投影（External Geometry / Convert Entities 深化）。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務為前端 3D/2D 平面投影數學、Zustand 狀態與視埠互動銜接，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與 SolidWorks UX 一致性規範）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（重點查閱 `A11` 跨草圖外部幾何、`F1` 草圖附著偏移與反向、`F2` 變更既有草圖支撐平面、`F5` 以其他草圖作為參照）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.4 節座標系契約、第 2.3 節 `SketchFeature` 與 `DatumPlaneFeature`）
   - `FreeWebCad/src/utils/sketchPlaneMath.ts`（全檔閱讀，重點檢查 `getSketchPlaneFromId`、`extractSketchPlaneFromMeshFace`、`project3Dto2D`、`project2Dto3D`）
   - `FreeWebCad/src/viewport/tools/ConvertEntitiesTool.ts`（全檔閱讀）
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/store/useSketchStore.ts`
   - `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx` & `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`

---

#### 【核心問題與技術目標（2D/3D 互動無縫銜接）】

對照 `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md` 的 F 區與 A 區，目前草圖與 3D 空間的銜接尚有以下 3 項關鍵能力待補齊，補齊後可讓 Phase 3 的多特徵建模如虎添翼：
1. **草圖附著偏移與法向反轉（`F1` Attachment Offset & Map Reversed）**：在基準面或 3D 實體表面建立草圖時，支援沿法向設定偏移距離 `attachmentOffset`（mm）與法向翻轉 `isPlaneReversed`，無須每次額外建立基準面。
2. **變更既有草圖的支撐平面（`F2` Edit Sketch Plane / Reorient Support）**：當 3D 特徵變更或使用者想將既有草圖從「前基準面」改掛載到「上基準面」或某個「3D 實體頂面」時，支援在特徵樹重新指定支撐平面並即時重算草圖 3D 網格。
3. **跨草圖外部幾何投影與 3D 表面迴路一鍵轉換（`A11` & `F5` Cross-Sketch & Face Loop Convert Entities）**：在 `ConvertEntitiesTool.ts` 中，除了支援轉換已選取的 3D `EDGE` 外，補齊「選取 3D 實體平坦 `FACE` 時一鍵將該面所有外圍與內孔邊界投影為草圖圖元」，以及「選取特徵樹中另一張可見 `SKETCH` 的圖元跨平面正交投影至當前草圖平面」！

##### 1. 草圖附著偏移（`attachmentOffset`）與法向反轉（`isPlaneReversed`）
- 在 `FreeWebCad/src/types/features.ts` 的 `SketchFeature` 新增選填欄位：
  - `attachmentOffset?: number;`（預設 `0`，沿平面法向平移之距離 mm）
  - `isPlaneReversed?: boolean;`（預設 `false`，反轉平面法向 $N \to -N$ 與對應局部軸 $U \to -U$ 以維持右手系）
- 在 `FreeWebCad/src/utils/sketchPlaneMath.ts` 新增並匯出純函式：
  - `applySketchPlaneAttachment(basePlane: SketchPlaneDefinition, offsetDistance = 0, isReversed = false): SketchPlaneDefinition`：
    - 若 `isReversed === true`，將 `normal` 與 `xDir` 反向（`yDir` 維持不變，確保 $N' \times U' = (-N) \times (-U) = N \times U = V$ 嚴格遵守右手正交座標系！）。
    - 將 `origin` 沿著有效法向平移 `offsetDistance`。

##### 2. 變更既有草圖支撐平面（`reattachSketchPlane`）
- 在 `useSketchStore.ts`（或 `useCadStore.ts`）新增 Action：
  - `reattachSketchPlane(sketchFeatureId: string, newSupportPlaneId: string, newPlaneDef: SketchPlaneDefinition, newSupportFaceRef?: TopoSubShapeRef, offset?: number, isReversed?: boolean): Promise<boolean>`：
    - 先向 `useHistoryStore` 壓入文件快照（支援 Undo）。
    - 更新目標 `SketchFeature` 的 `supportPlaneId`、`plane`、`supportFaceRef`、`attachmentOffset` 與 `isPlaneReversed`。
    - 若在 Worker 環境中，自動呼叫 `cadWorker.tessellateSketchProfile` 更新視埠中的草圖 3D 線框/平面網格。
- 在 `FeatureManagerTree.tsx` 的 `SKETCH` 節點操作列新增「重新附著平面 / 偏移設定」互動入口（或於草圖編輯時在 `SketchRibbon.tsx` / 左側面板支援調整當前草圖的 `attachmentOffset` 與 `反轉法向`）。

##### 3. 擴充 `ConvertEntitiesTool.ts` 支援 3D 表面整面邊界（Face Boundary）與跨草圖投影（Cross-Sketch Projection）
- 在 `FreeWebCad/src/viewport/tools/ConvertEntitiesTool.ts`：
  1. **支援選取 3D `FACE` 自動提取周界所有邊線**：
     - 新增 `extractFaceBoundaryEdgesFromPayload(payload: TransferableMeshPayload, faceLocalIndex: number): Edge3DData[]`：找出屬於該 `faceLocalIndex` 三角網格的外圍邊界（只出現一次的有向半邊 Half-Edge）或與 `edgePositions` 匹配的空間邊線，使點選一個 3D 表面並點擊「轉換實體圖元」即可一鍵將整張面的輪廓轉入草圖！
  2. **支援跨草圖投影（Cross-Sketch Entity Projection）**：
     - 新增 `projectOtherSketchEntitiesToPlane(sourceSketch: SketchFeature, targetPlane: SketchPlaneDefinition, targetEntityIds?: string[]): { entities: SketchEntity[]; constraints: SketchConstraint[] }`：
       - 將來源草圖的 2D 圖元先透過 `project2Dto3D(pt2D, sourceSketch.plane)` 轉至 3D 世界座標，再透過 `project3Dto2D(pt3D, targetPlane)` 正交投影至當前目標草圖平面，自動生成帶 `FIXED` 約束的投影圖元！

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── types/
│   │   └── features.ts                                    # SketchFeature 新增 attachmentOffset 與 isPlaneReversed
│   ├── utils/
│   │   └── sketchPlaneMath.ts                             # 新增 applySketchPlaneAttachment 右手系偏移與反向計算
│   ├── viewport/
│   │   └── tools/
│   │       └── ConvertEntitiesTool.ts                     # 新增 3D Face 邊界提取與 projectOtherSketchEntitiesToPlane
│   ├── store/
│   │   └── useSketchStore.ts                              # 新增 setSketchAttachment 與 reattachSketchPlane
│   └── ui/
│       ├── CommandManager/
│       │   └── SketchRibbon.tsx                           # Convert Entities 支援 3D Face 與跨草圖投影觸發
│       └── LeftPanel/
│           └── FeatureManagerTree.tsx                     # 支援草圖變更支撐平面與偏移控制
└── src/viewport/__tests__/
    └── sketch3DSurfaceAttachment.test.ts                  # [NEW] 驗證平面偏移、右手系法向翻轉、重新附著與跨草圖/3D面投影
```

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】
宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any`）。
2. `npx vitest run src/viewport/__tests__/sketch3DSurfaceAttachment.test.ts`：**100% PASS**。
3. `npx vitest run`：全專案所有單元測試 **100% PASS**。
4. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
5. `npx vite build`：正式環境打包 **0 errors**。
```
