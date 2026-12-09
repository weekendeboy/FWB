# Task 3.24：基準面特徵大升級（表面平移 Offset、繞邊/軸旋轉 Angle、兩面中間面 MidPlane、3D 視埠幾何渲染與即時預覽）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.23 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.24：基準面特徵大升級（表面平移 Offset、繞邊/軸旋轉 Angle、兩面中間面 MidPlane、3D 視埠幾何渲染與即時預覽）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：SolidWorks 參考幾何基準面（Reference Geometry Plane）三大工程模式、四元數空間姿態運算、屬性面板升級與 3D 視埠半透明基準面幾何渲染。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts`
   - `FreeWebCad/src/utils/datumPlanes.ts`
   - `FreeWebCad/src/utils/sketchPlaneMath.ts`
   - `FreeWebCad/src/ui/LeftPanel/DatumPlanePropertyManager.tsx`
   - `FreeWebCad/src/viewport/CADViewport.tsx`
   - `FreeWebCad/src/store/useCadStore.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決問題四（缺少基準面平移某面、或對某軸旋轉夾角等工程核心能力）**：
   - **現狀根因**：既有的 `DatumPlanePropertyManager` 僅具備單一下拉選單，只能針對既有三基準面做簡單數值平移，無法像 SolidWorks 一樣自由選取 3D 實體表面、直邊線（旋轉軸）或第二參考面。
   - **SolidWorks 參考幾何三大核心模式**：
     - **模式一：【等距平移 (OFFSET)】**：
       - 第一參考：選取任意 3D 實體平坦表面或既有基準面。
       - 參數：偏移距離 $D$（支援全域變數與算式解析）與反轉方向開關。
       - 幾何位置：$P = P_{\text{ref}} + D \cdot N_{\text{ref}}$，法向保持一致。
     - **模式二：【夾角旋轉 (ANGLE)】**：
       - 第一參考：選取 3D 平坦表面或既有基準面（提供起始方位）。
       - 第二參考：選取一條線性邊線（Edge）或旋轉軸線（Axis，作為旋轉絞鏈軸）。
       - 參數：旋轉夾角 $\theta$（度數，支援算式）與反向開關。
       - 幾何位置：平面通過該邊線，且法向繞該邊線軸向旋轉 $\theta$ 度。
     - **模式三：【兩面中性面 (MIDPLANE)】**：
       - 第一參考：實體平面 A。
       - 第二參考：實體平面 B。
       - 幾何位置：若兩面平行，取中間等距面；若兩面相交，取兩面夾角之平分角平面。
2. **3D 視埠基準面專屬渲染器（DatumPlaneRenderer）**：
   - **現狀根因**：`CADViewport.tsx` 之前從未渲染過任何基準面幾何！使用者建立基準面後，在視埠中看不見任何平面圖形，無法直觀進行空間參照。
   - **SolidWorks 標準行為**：
     - 視埠中渲染半透明青藍色矩形面片（`#0ea5e9`，透明度 0.15）與深藍色細邊框，角落標記面名稱（如「基準面1」）。
     - 在開啟 `DatumPlanePropertyManager` 時，提供即時黃色/青色動態預覽（Live Preview），隨著輸入距離或角度即時變換方位。
3. **資料契約擴充（`DatumPlaneFeature`）**：
   - 在 `features.ts` 中擴充支援 `referenceMode`、`referenceFace`、`referenceEdge`、`referenceFace2`、`angle` 等欄位，確保儲存至 Document DAG 與歷史 Undo/Redo 完形相容。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── features.ts                                        # [EDIT] 擴充 DatumPlaneFeature 定義 (OFFSET / ANGLE / MIDPLANE)
├── utils/
│   ├── datumPlanes.ts                                     # [EDIT] 新增角度旋轉四元數與中性面空間數學計算函式
│   └── __tests__/
│       └── datumPlanesAdvanced.test.ts                    # [NEW] 驗證平移、夾角旋轉與中性面空間幾何矩陣計算
├── ui/LeftPanel/
│   └── DatumPlanePropertyManager.tsx                      # [EDIT] 全面升級支援三模式切換、雙參考選取槽與即時驗證
└── viewport/
    ├── DatumPlaneRenderer.ts                              # [NEW] Three.js 視埠基準面渲染與即時預覽管線
    └── CADViewport.tsx                                    # [EDIT] 掛載 DatumPlaneRenderer，連動特徵樹基準面可見性
```

---

#### 【核心技術規格與實作步驟】

##### 1. `features.ts` 資料結構升級
```ts
export type DatumPlaneReferenceMode = 'OFFSET' | 'ANGLE' | 'MIDPLANE';

export interface DatumPlaneFeature extends FeatureNode {
  type: 'DATUM_PLANE';
  referenceMode?: DatumPlaneReferenceMode; // 預設 'OFFSET'
  referenceFace?: TopoSubShapeRef;
  referencePlaneId?: string;
  referenceEdge?: TopoSubShapeRef;        // 供 ANGLE 模式指定旋轉軸
  referenceFace2?: TopoSubShapeRef;       // 供 MIDPLANE 模式指定第二面
  referencePlaneId2?: string;
  offsetDistance: number;                 // 平移距離 (mm)
  angle?: number;                         // 旋轉夾角 (deg)
  isReversed?: boolean;                   // 方向反轉
}
```

##### 2. `datumPlanes.ts` 幾何數學推導
- **ANGLE 模式推導**：
  - 給定參考面法向 $N$ 與原點 $P_0$。
  - 第二參考邊線提供旋轉軸方向向量 $A$（正規化）與邊線上任一點 $P_{\text{axis}}$。
  - 將軸向射影到參考面上，建立垂直於軸的切向向量。
  - 繞軸 $A$ 套用羅德里格旋轉公式（Rodrigues' Rotation Formula）旋轉角度 $\theta$：
    $N' = N \cos\theta + (A \times N) \sin\theta + A (A \cdot N)(1 - \cos\theta)$
  - 新平面通過 $P_{\text{axis}}$，法向為 $N'$。
- **MIDPLANE 模式推導**：
  - 平行面：新原點為 $(P_1 + P_2) / 2$，法向沿用 $N_1$。
  - 夾角面：新原點為兩面交線上之點，法向為 $(N_1 + N_2) / |N_1 + N_2|$。

##### 3. `DatumPlaneRenderer.ts` 3D 渲染管線
- 依據當前實體模型包圍盒尺寸自適應調整基準面大小（預設 $100 \times 100$ mm，或隨模型尺寸動態擴展）。
- 使用 `THREE.MeshBasicMaterial`（透明雙面 `#0ea5e9`, opacity: 0.15, depthWrite: false）+ `THREE.LineSegments` 邊框。
- 支援 PropertyManager 編輯期間的動態即時預覽網格。

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤。
- [ ] `npx vitest run FreeWebCad/src/utils/__tests__/datumPlanesAdvanced.test.ts` 全數通過。
- [ ] 支援從任一實體表面設定等距平移基準面，視埠即時顯示該半透明基準面。
- [ ] 支援選取表面與邊線，設定夾角（如 45 度）旋轉生成傾斜基準面，且可在該傾斜基準面上直接建立草圖！
- [ ] 支援選取兩表面生成兩面中間中性面。
```
