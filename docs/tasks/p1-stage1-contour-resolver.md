# P0 Stage 1 設計圖：共用草圖輪廓解析引擎（`ContourResolver` + `selectedContours`）

> 關卡編號：`P0-Stage1`（對應研究筆記 **Phase A：共用輪廓解析**，影響功能 **302-2、305-1、304-1**）
> 核心原則：嚴格遵守研究筆記第 8.2 節——**本關只建立 `ContourResolver` 的資料契約、2D 拓撲切分＋封閉區域解析演算法、OCCT Wire/Face 建構驗證與獨立無頭測試，不修改 Extrude／Revolve UI、`dagFeatureExecutor.ts` 或既有 `makeWireFace.ts`。**

---

## 0. WASM 符號實測核對（已於本專案 `public/occ/opencascade.wasm.*` 驗證）

以下類別與重載均已實測確認存在於現行 WASM 模組中，施工時請直接使用這些精確重載名稱（禁止使用未經確認的 C++ 原生簽章或 `any`）：

| 類別 | 現行 WASM 實測可用建構子／方法 | 本關用途 |
|---|---|---|
| `BRepBuilderAPI_MakeEdge` | `BRepBuilderAPI_MakeEdge_3(p1, p2)`, `_8(gp_Circ)`, `_12(gp_Elips)`, `_24(Handle_Geom_Curve)` | 將切分後的 2D 子線段／圓弧／曲線轉為 3D `TopoDS_Edge` |
| `BRepBuilderAPI_MakeWire` | `BRepBuilderAPI_MakeWire_1()`, `.Add_1(edge)`, `.IsDone()`, `.Wire()` | 組裝單一封閉環 `TopoDS_Wire` |
| `BRepBuilderAPI_MakeFace` | `BRepBuilderAPI_MakeFace_15(wire, onlyPlane)`, `BRepBuilderAPI_MakeFace_16(gp_Pln, wire, inside)`, `.Add(holeWire)`, `.IsDone()`, `.Face()` | 以草圖平面 `gp_Pln` + 外環建立有限面並挖除內孔 |
| `ShapeAnalysis_Wire` | `ShapeAnalysis_Wire_1()`, `ShapeAnalysis_Wire_2(wire, face, precision)`, `.CheckConnected_1()`, `.CheckClosed()`, `.CheckSelfIntersection()` | 檢查 Wire 連接、閉合與自相交狀態 |
| `ShapeFix_Wire` | `ShapeFix_Wire_1()`, `ShapeFix_Wire_2(wire, face, precision)`, `.FixReorder_1()`, `.FixConnected_1()`, `.FixClosed()`, `.Perform()`, `.Wire()` | 修復 Wire 邊序、微間隙連接與閉合性 |
| `BRepCheck_Analyzer` | `new oc.BRepCheck_Analyzer(shape, true)`, `.IsValid_1(shape)` | 驗證最終 `TopoDS_Face` 為合法 2-Manifold |
| `BRepGProp` | `BRepGProp.SurfaceProperties_1(shape, props, false, false)`, `BRepGProp.LinearProperties(shape, props, false, false)` | 數學考卷量測精確解析面積與邊界周長 |

---

## 一、填空題介面（TypeScript 型別與函式契約）

### 1.1 `src/types/sketch.ts` 新增型別

```ts
/**
 * 分層幾何容差配置（禁止以單一硬編碼常數混用於所有幾何層）
 */
export interface GeometryTolerance {
  /** 2D 頂點合併與閉合判定容差 (mm)，預設 1e-3 (1 μm) */
  vertexTolerance: number;
  /** 2D 曲線求交與 T 型交點切分容差 (mm)，預設 1e-4 */
  intersectionTolerance: number;
  /** 曲線離散近似弦高 / 角度容差 (mm)，預設 1e-3 */
  approximationTolerance: number;
  /** OCCT 拓撲與布林運算預留容差 (mm)，預設 1e-4 */
  fuzzyTolerance: number;
}

export const DEFAULT_GEOMETRY_TOLERANCE: GeometryTolerance = {
  vertexTolerance: 1e-3,
  intersectionTolerance: 1e-4,
  approximationTolerance: 1e-3,
  fuzzyTolerance: 1e-4,
};

/**
 * 切分後的單一 2D 輪廓子邊紀錄（保留來源 Sketch Entity 追蹤資訊）
 */
export interface ContourSegmentRef {
  /** 來源原始草圖圖元 ID（含 SLOT 展開前的父圖元 ID） */
  sourceEntityId: string;
  /** 該子邊於原始圖元上的參數起點（LINE 為 t∈[0,1]，ARC/CIRCLE 為弧度角） */
  paramStart: number;
  /** 該子邊於原始圖元上的參數終點 */
  paramEnd: number;
  /** 走訪該迴路時是否反向取用原始幾何 */
  reversed: boolean;
}

/**
 * 解析後的單一封閉面域（Region），表達一個外輪廓與其直接隸屬之內孔
 */
export interface ContourRegion {
  /** 決定性區域 ID（依正規化外環幾何指紋產生，重算穩定） */
  id: string;
  /** 外輪廓所使用之來源草圖 Entity IDs（有序去重） */
  outerContour: string[];
  /** 內部孔洞清單，每個子陣列為一個內孔的來源草圖 Entity IDs */
  innerContours: string[][];
  /** 此區域（外環＋所有直接內孔）使用到的所有原始草圖 Entity IDs */
  sourceEntityIds: string[];
  /** 外輪廓切分後的有序子邊定義（供 OCCT 精確重建幾何邊） */
  outerSegments: ContourSegmentRef[];
  /** 內孔切分後的有序子邊定義（與 innerContours 一一對應） */
  innerSegments: ContourSegmentRef[][];
  /** 外輪廓 2D 離散多邊形（CCW 逆時針） */
  outerPolygon: Point2D[];
  /** 內孔 2D 離散多邊形（CW 順時針） */
  innerPolygons: Point2D[][];
  /** 區域包圍盒 */
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** 區域內部代表性取樣點（必嚴格位於外環內且在所有內孔外） */
  interiorPoint: Point2D;
  /** 區域淨面積（外環面積 − 所有直接內孔面積，單位 mm²） */
  area: number;
  /** Bullseye 巢狀偶數層級（0=最外層, 2=孔中島嶼, ...） */
  depth: number;
  isClosed: boolean;
  isValid: boolean;
}

/**
 * 應用層「選擇輪廓」資料契約（供未來 Pad / Pocket / Revolve / Groove 共用）
 */
export interface SelectedContours {
  sketchId: string;
  regions: ContourRegion[];
}

/**
 * ContourResolver 執行選項
 */
export interface ContourResolveOptions {
  /** 自訂幾何容差（未提供欄位自動回退至 DEFAULT_GEOMETRY_TOLERANCE） */
  tolerances?: Partial<GeometryTolerance>;
  /** 依區域 ID 篩選要轉為 OCCT Face 的輪廓子集；未提供時輸出全部合法 Region */
  selectedContourIds?: string[];
  /** 依應用層 SelectedContours 篩選（支援以 region.id 或 interiorPoint 匹配） */
  selectedContours?: SelectedContours;
  /** 是否啟用 ShapeFix_Wire 自動修復非嚴格閉合/排序異常之 Wire，預設 true */
  useShapeFix?: boolean;
}

/**
 * 輪廓解析過程之拓撲診斷報告
 */
export interface ContourResolveDiagnostics {
  /** 未參與任何封閉區域之懸掛線段 / 開放鏈來源 Entity IDs */
  danglingEntityIds: string[];
  /** 偵測到的開放端點座標（度數 === 1） */
  openEndpoints: Point2D[];
  /** 2D 幾何求交切分產生的交點座標（含交叉交點與 T 型交點） */
  intersectionPoints: Point2D[];
  /** 被剔除的退化/零面積迴路數量 */
  droppedDegenerateLoopCount: number;
  /** 經 ShapeFix_Wire 修復的 Wire 數量 */
  repairedWireCount: number;
}
```

### 1.2 `src/types/occ.ts` 補充型別（補齊既有 WASM 綁定）

```ts
export interface ShapeAnalysis_Wire extends Deletable {
  Init_1?(wire: TopoDS_Wire, face: TopoDS_Face, precision: number): void;
  Load_1?(wire: TopoDS_Wire): void;
  SetFace?(face: TopoDS_Face): void;
  SetPrecision?(precision: number): void;
  Perform(): boolean;
  CheckOrder_1?(mode3d?: boolean): boolean;
  CheckConnected_1?(prec?: number): boolean;
  CheckClosed?(prec?: number): boolean;
  CheckSelfIntersection?(): boolean;
}

export interface ShapeFix_Wire extends Deletable {
  Init_1?(wire: TopoDS_Wire, face: TopoDS_Face, precision: number): void;
  Load_1?(wire: TopoDS_Wire): void;
  SetFace?(face: TopoDS_Face): void;
  SetPrecision?(precision: number): void;
  Perform(): boolean;
  FixReorder_1?(): boolean;
  FixConnected_1?(prec?: number): boolean;
  FixClosed?(prec?: number): boolean;
  Wire(): TopoDS_Wire;
  WireAPIMake?(): TopoDS_Wire;
}
```

並於 `OpenCascadeInstance` 介面內新增對應建構子（皆已確認存在於 WASM）：

```ts
  ShapeAnalysis_Wire_1?: new () => ShapeAnalysis_Wire;
  ShapeAnalysis_Wire_2?: new (
    wire: TopoDS_Wire,
    face: TopoDS_Face,
    precision: number
  ) => ShapeAnalysis_Wire;
  ShapeFix_Wire_1?: new () => ShapeFix_Wire;
  ShapeFix_Wire_2?: new (
    wire: TopoDS_Wire,
    face: TopoDS_Face,
    precision: number
  ) => ShapeFix_Wire;
```

### 1.3 `src/workers/cad/operations/contourResolver.ts` 必須匯出之函式與介面

```ts
import type { OpenCascadeInstance, TopoDS_Face, TopoDS_Wire } from '../../../types/occ';
import type {
  SketchEntity,
  GeometryTolerance,
  ContourRegion,
  ContourResolveOptions,
  ContourResolveDiagnostics,
} from '../../../types/sketch';
import type { SketchPlaneDefinition } from '../../../utils/sketchPlaneMath';
import type { OCCTScope } from '../OCCTScope';

export interface ResolvedContourFace {
  region: ContourRegion;
  face: TopoDS_Face;
  outerWire: TopoDS_Wire;
  innerWires: TopoDS_Wire[];
  isValid: boolean;
}

export interface ContourResolveResult {
  /** 草圖解析出的所有合法封閉 Region（未經 selectedContours 過濾） */
  regions: ContourRegion[];
  /** 實際被選中並建構為 OCCT Face 的 Region 清單 */
  selectedRegions: ContourRegion[];
  /** 每個被選中 Region 對應的 OCCT Wire/Face 建構結果 */
  resolvedFaces: ResolvedContourFace[];
  /** 快捷存取：所有合法 TopoDS_Face 陣列（均已登記於呼叫端傳入之 scope） */
  faces: TopoDS_Face[];
  /** 拓撲切分、懸掛邊剝離與修復診斷資訊 */
  diagnostics: ContourResolveDiagnostics;
}

/**
 * 純 2D 草圖輪廓拓撲解析（無需 OCCT 實例，可供單元測試與未來 2D 互動高亮共用）：
 * 1. 過濾 isConstruction，展開 SLOT，保留原始 sourceEntityId 映射
 * 2. 計算 LINE/ARC/CIRCLE/ELLIPSE/BSPLINE 間所有交點與 T 型交點並切分為原子子邊
 * 3. 依 vertexTolerance 合併端點建立 Planar Vertex-Edge 圖
 * 4. 迭代剝離度數 === 1 的懸掛邊（Dangling Whiskers）與純開放鏈，記錄至 diagnostics
 * 5. 以 Planar Half-Edge「右轉最小面域（Minimal Face / Elementary Cycle）」提取所有互不重疊的基本封閉環，並合併獨立無交點封閉圓/橢圓
 * 6. 依有號面積與 Point-in-Polygon 計算 Bullseye 巢狀深度（Depth 0/1/2/...）組裝 ContourRegion[]
 * 7. 依決定性幾何指紋（外環面積 + 質心 + 排序後 sourceEntityIds）指派穩定 region.id
 */
export function resolveSketchContours2D(
  entities: SketchEntity[] | Record<string, SketchEntity>,
  options?: Pick<ContourResolveOptions, 'tolerances'>
): {
  regions: ContourRegion[];
  diagnostics: ContourResolveDiagnostics;
};

/**
 * 將單一 ContourRegion 轉為經過驗證的 OCCT TopoDS_Face：
 * 1. 依 region.outerSegments / innerSegments 與草圖平面精確建構 3D TopoDS_Edge 與 TopoDS_Wire
 * 2. 強制統一外環為 CCW、內孔為 CW
 * 3. 以 gp_Pln + BRepBuilderAPI_MakeFace_16(pln, outerWire, true)（或 _15 回退）建構基底面
 * 4. 若 useShapeFix !== false，呼叫 ShapeAnalysis_Wire / ShapeFix_Wire 檢修異常 Wire
 * 5. 逐一呼叫 faceMaker.Add(holeWire) 挖除內孔
 * 6. 以 BRepCheck_Analyzer 驗證 2-Manifold 合法性
 * 7. 僅最終回傳的 face / outerWire / innerWires 登記於外部 scope，其餘中間物件由 internalScope 全數釋放
 */
export function buildRegionFace(
  oc: OpenCascadeInstance,
  region: ContourRegion,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  tolerances?: Partial<GeometryTolerance>,
  useShapeFix?: boolean
): ResolvedContourFace;

/**
 * 共用輪廓解析主入口（Phase A 核心）：
 * 1. 呼叫 resolveSketchContours2D 取得全部 Region 與診斷
 * 2. 若提供 selectedContourIds 或 selectedContours，僅保留匹配之 Region（找不到指定 ID 時拋出明確錯誤）
 * 3. 對篩選後的每個 Region 呼叫 buildRegionFace 產出驗證通過的 TopoDS_Face
 * 4. 嚴格保證 OCCTScope 零記憶體洩漏
 */
export function resolveContours(
  oc: OpenCascadeInstance,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  options?: ContourResolveOptions
): ContourResolveResult;
```

---

## 二、施工名單（Strict File Allowlist：限改 4 個檔案）

本關**嚴格限制**只允許新增或修改以下 **4 個檔案**：

| # | 檔案路徑 | 操作 | 允許修改範圍 |
|---|---|---|---|
| 1 | `src/types/sketch.ts` | 修改 | 僅於檔尾新增第 1.1 節之 `GeometryTolerance`、`DEFAULT_GEOMETRY_TOLERANCE`、`ContourSegmentRef`、`ContourRegion`、`SelectedContours`、`ContourResolveOptions`、`ContourResolveDiagnostics`，不動任何既有型別 |
| 2 | `src/types/occ.ts` | 修改 | 僅新增第 1.2 節之 `ShapeAnalysis_Wire`、`ShapeFix_Wire` 介面與 `OpenCascadeInstance` 建構子欄位，不動任何既有綁定 |
| 3 | `src/workers/cad/operations/contourResolver.ts` | 新增 | 實作 `resolveSketchContours2D`、`buildRegionFace`、`resolveContours` 及其內部 2D 交點切分、Half-Edge 最小封閉面提取、Bullseye 巢狀分類與 OCCT Wire/Face 建構驗證（可重用 `src/utils/curveIntersections.ts` 與 `src/workers/cad/operations/wireFaceNesting.ts` 的既有純函式，但不得修改它們） |
| 4 | `src/workers/__tests__/contourResolver.occt.test.ts` | 新增 | 寫入下方第 三 節完整「數學考卷」測試並全部跑通 |

### 明確禁改名單（本關禁止觸碰）
- **禁止修改** `src/workers/cad/operations/makeWireFace.ts`（保留現有所有回歸測試 100% 穩定，下一關 Stage 2 再對接）
- **禁止修改** `src/workers/cad/dagFeatureExecutor.ts`、`makePrism.ts`、`makeRevol.ts`
- **禁止修改** `src/ui/**`、`src/viewport/**`、`src/store/**` 任何前端介面或狀態管理檔案

---

## 三、數學考卷（無瀏覽器 Vitest + 真實 OCCT WASM 驗證）

執行指令（純 Node.js + 真實 OpenCascade.js WASM，不開瀏覽器）：

```bash
npx vitest run --config vitest.occt.config.ts src/workers/__tests__/contourResolver.occt.test.ts
```

同時必跑既有回歸與型別檢查：

```bash
npm run build
npx vitest run --config vitest.occt.config.ts src/workers/__tests__/makeWireFace.occt.test.ts
```

### 完整考卷程式碼（`src/workers/__tests__/contourResolver.occt.test.ts`）

```ts
import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import {
  resolveSketchContours2D,
  resolveContours,
} from '../cad/operations/contourResolver';
import { OCCTScope } from '../cad/OCCTScope';
import { SKETCH_PLANE_FRONT, createSketchPlane } from '../../utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Face } from '../../types/occ';
import type { SketchEntity } from '../../types/sketch';

/** 以 OCCT BRepGProp 解析計算 Face 精確曲面面積 (mm²) */
function measureExactFaceArea(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

/** 以 OCCT BRepGProp 解析計算 Face 所有拓撲邊總長度 / 周長 (mm) */
function measureExactBoundaryLength(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(shape, props, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

/** 計算 TopoDS_Face 內的 TopoDS_Wire 總數 (外環 + 內孔) */
function countFaceWires(oc: OpenCascadeInstance, face: TopoDS_Face): number {
  const scope = new OCCTScope();
  try {
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_WIRE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    let count = 0;
    while (exp.More()) {
      count++;
      exp.Next();
    }
    return count;
  } finally {
    scope.dispose();
  }
}

/** 驗證 TopoDS_Face 通過 BRepCheck_Analyzer 2-Manifold 校驗 */
function assertFaceValid(oc: OpenCascadeInstance, face: TopoDS_Face): void {
  const scope = new OCCTScope();
  try {
    expect(face.IsNull()).toBe(false);
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(face, true));
    expect(analyzer.IsValid_1(face)).toBe(true);
  } finally {
    scope.dispose();
  }
}

function makeRectLines(
  prefix: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchEntity[] {
  return [
    { id: `${prefix}-b`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${prefix}-r`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${prefix}-t`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${prefix}-l`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

describe('P0 Stage 1 數學考卷：ContourResolver 共用草圖輪廓解析與 selectedContours', () => {
  it('考題 1：單一矩形與單一圓形之精確面積與邊界周長', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 1A. 100 x 50 矩形 + 一條應被忽略的建構對角線
      const rectEntities: SketchEntity[] = [
        ...makeRectLines('rect', 0, 0, 100, 50),
        { id: 'const-diag', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 100, y: 50 }, isConstruction: true },
      ];
      const rectRes = resolveContours(oc, rectEntities, SKETCH_PLANE_FRONT, scope);
      expect(rectRes.regions).toHaveLength(1);
      expect(rectRes.faces).toHaveLength(1);
      assertFaceValid(oc, rectRes.faces[0]);
      expect(measureExactFaceArea(oc, rectRes.faces[0])).toBeCloseTo(5000, 3);
      expect(measureExactBoundaryLength(oc, rectRes.faces[0])).toBeCloseTo(300, 3);

      // 1B. R = 20 圓形
      const circleEntities: SketchEntity[] = [
        { id: 'c1', type: 'CIRCLE', center: { x: 10, y: -5 }, radius: 20, isConstruction: false },
      ];
      const circRes = resolveContours(oc, circleEntities, SKETCH_PLANE_FRONT, scope);
      expect(circRes.regions).toHaveLength(1);
      expect(circRes.faces).toHaveLength(1);
      assertFaceValid(oc, circRes.faces[0]);
      expect(measureExactFaceArea(oc, circRes.faces[0])).toBeCloseTo(Math.PI * 400, 2);
      expect(measureExactBoundaryLength(oc, circRes.faces[0])).toBeCloseTo(2 * Math.PI * 20, 2);
    } finally {
      scope.dispose();
    }
  });

  it('考題 2：共用草圖 T 型交點與內部橫線切分出 3 個子區，且 selectedContours 精準只取指定單塊', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 100x100 外框 [0,100]x[0,100]
      // 加一條水平中線 (0,50)-(100,50)（兩端為 T 型交點）
      // 加一條下半部垂直中線 (50,0)-(50,50)（兩端皆為 T 型交點）
      // 應解析出 3 個基本封閉區：
      //   上半區: [0,100]x[50,100], 面積 = 5000 mm², 周長 = 300 mm
      //   左下區: [0,50]x[0,50],   面積 = 2500 mm², 周長 = 200 mm
      //   右下區: [50,100]x[0,50], 面積 = 2500 mm², 周長 = 200 mm
      const entities: SketchEntity[] = [
        ...makeRectLines('box', 0, 0, 100, 100),
        { id: 'h-mid', type: 'LINE', start: { x: 0, y: 50 }, end: { x: 100, y: 50 }, isConstruction: false },
        { id: 'v-lower', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 50 }, isConstruction: false },
      ];

      const fullRes = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(fullRes.regions).toHaveLength(3);
      expect(fullRes.faces).toHaveLength(3);
      expect(fullRes.diagnostics.intersectionPoints.length).toBeGreaterThanOrEqual(4);

      const measuredAreas = fullRes.faces
        .map((f) => {
          assertFaceValid(oc, f);
          return measureExactFaceArea(oc, f);
        })
        .sort((a, b) => a - b);

      expect(measuredAreas[0]).toBeCloseTo(2500, 2);
      expect(measuredAreas[1]).toBeCloseTo(2500, 2);
      expect(measuredAreas[2]).toBeCloseTo(5000, 2);
      expect(measuredAreas.reduce((s, v) => s + v, 0)).toBeCloseTo(10000, 2);

      // 驗證 selectedContours：只選左下區（interiorPoint 落在 x<50, y<50）
      const bottomLeft = fullRes.regions.find(
        (r) => r.interiorPoint.x < 50 && r.interiorPoint.y < 50
      );
      expect(bottomLeft).toBeDefined();

      const singleScope = new OCCTScope();
      try {
        const pickedRes = resolveContours(oc, entities, SKETCH_PLANE_FRONT, singleScope, {
          selectedContourIds: [bottomLeft!.id],
        });
        expect(pickedRes.selectedRegions).toHaveLength(1);
        expect(pickedRes.faces).toHaveLength(1);
        assertFaceValid(oc, pickedRes.faces[0]);
        expect(measureExactFaceArea(oc, pickedRes.faces[0])).toBeCloseTo(2500, 2);
        expect(measureExactBoundaryLength(oc, pickedRes.faces[0])).toBeCloseTo(200, 2);
      } finally {
        singleScope.dispose();
      }
    } finally {
      scope.dispose();
    }
  });

  it('考題 3：交叉十字線（X 型穿插）切分出 4 塊等面積區域與精確周長', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 80x80 外框 + 兩條完整貫穿的十字線 (40,0)-(40,80) 與 (0,40)-(80,40)
      const entities: SketchEntity[] = [
        ...makeRectLines('grid', 0, 0, 80, 80),
        { id: 'cross-v', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 80 }, isConstruction: false },
        { id: 'cross-h', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 80, y: 40 }, isConstruction: false },
      ];

      const res = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(4);
      expect(res.faces).toHaveLength(4);

      for (const face of res.faces) {
        assertFaceValid(oc, face);
        expect(measureExactFaceArea(oc, face)).toBeCloseTo(1600, 2);
        expect(measureExactBoundaryLength(oc, face)).toBeCloseTo(160, 2);
      }
    } finally {
      scope.dispose();
    }
  });

  it('考題 4：外輪廓 + 多內孔 + 3 層 Bullseye 巢狀島嶼之區域分離與個別選取', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // Depth 0: 100x100 外框 [0,100]x[0,100]
      // Depth 1: 兩個圓孔：大孔 (50,50) R=30、小孔 (12,12) R=5
      // Depth 2: 位於大孔內之實心島嶼 [40,60]x[40,60] (20x20)
      const entities: SketchEntity[] = [
        ...makeRectLines('outer', 0, 0, 100, 100),
        { id: 'hole-big', type: 'CIRCLE', center: { x: 50, y: 50 }, radius: 30, isConstruction: false },
        { id: 'hole-small', type: 'CIRCLE', center: { x: 12, y: 12 }, radius: 5, isConstruction: false },
        ...makeRectLines('island', 40, 40, 60, 60),
      ];

      const res = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(2);
      expect(res.faces).toHaveLength(2);

      const outerRegion = res.regions.find((r) => r.depth === 0);
      const islandRegion = res.regions.find((r) => r.depth === 2);
      expect(outerRegion).toBeDefined();
      expect(islandRegion).toBeDefined();
      expect(outerRegion!.innerContours).toHaveLength(2);
      expect(islandRegion!.innerContours).toHaveLength(0);

      const expectedOuterArea = 100 * 100 - Math.PI * 30 * 30 - Math.PI * 5 * 5;
      const expectedIslandArea = 20 * 20;

      // 驗證僅選取外環區域（應含 3 個 Wire：1 外環 + 2 內孔）
      const outerScope = new OCCTScope();
      try {
        const onlyOuter = resolveContours(oc, entities, SKETCH_PLANE_FRONT, outerScope, {
          selectedContourIds: [outerRegion!.id],
        });
        expect(onlyOuter.faces).toHaveLength(1);
        assertFaceValid(oc, onlyOuter.faces[0]);
        expect(countFaceWires(oc, onlyOuter.faces[0])).toBe(3);
        expect(measureExactFaceArea(oc, onlyOuter.faces[0])).toBeCloseTo(expectedOuterArea, 1);
      } finally {
        outerScope.dispose();
      }

      // 驗證僅選取中央島嶼（應含 1 個 Wire，面積精確 400 mm²）
      const islandScope = new OCCTScope();
      try {
        const onlyIsland = resolveContours(oc, entities, SKETCH_PLANE_FRONT, islandScope, {
          selectedContourIds: [islandRegion!.id],
        });
        expect(onlyIsland.faces).toHaveLength(1);
        assertFaceValid(oc, onlyIsland.faces[0]);
        expect(countFaceWires(oc, onlyIsland.faces[0])).toBe(1);
        expect(measureExactFaceArea(oc, onlyIsland.faces[0])).toBeCloseTo(expectedIslandArea, 2);
      } finally {
        islandScope.dispose();
      }
    } finally {
      scope.dispose();
    }
  });

  it('考題 5：直線貫穿圓（弦割圓）精確切分出兩個弓形，面積符合解析幾何公式', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 圓心 (0,0), R = 20；割線 y = 10 從 x = -30 貫穿至 x = 30（含兩側外部毛刺）
      // 小弓形面積 A_minor = R² arccos(d/R) - d * sqrt(R² - d²), d = 10, R = 20
      //   = 400 * (π/3) - 10 * sqrt(300) ≈ 245.6739 mm²
      // 大弓形面積 A_major = π * R² - A_minor ≈ 1010.9631 mm²
      const R = 20;
      const d = 10;
      const expectedMinorArea = R * R * Math.acos(d / R) - d * Math.sqrt(R * R - d * d);
      const expectedMajorArea = Math.PI * R * R - expectedMinorArea;
      const chordLen = 2 * Math.sqrt(R * R - d * d);
      const minorArcLen = R * (2 * Math.acos(d / R));
      const expectedMinorPerimeter = chordLen + minorArcLen;

      const entities: SketchEntity[] = [
        { id: 'circ', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: R, isConstruction: false },
        { id: 'secant', type: 'LINE', start: { x: -30, y: d }, end: { x: 30, y: d }, isConstruction: false },
      ];

      const res = resolveContours(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(2);
      expect(res.faces).toHaveLength(2);

      const pairs = res.faces
        .map((f) => {
          assertFaceValid(oc, f);
          return {
            area: measureExactFaceArea(oc, f),
            perimeter: measureExactBoundaryLength(oc, f),
          };
        })
        .sort((a, b) => a.area - b.area);

      expect(pairs[0].area).toBeCloseTo(expectedMinorArea, 1);
      expect(pairs[0].perimeter).toBeCloseTo(expectedMinorPerimeter, 1);
      expect(pairs[1].area).toBeCloseTo(expectedMajorArea, 1);
      expect(pairs[0].area + pairs[1].area).toBeCloseTo(Math.PI * R * R, 1);
    } finally {
      scope.dispose();
    }
  });

  it('考題 6：懸掛毛刺線段自動剝離不破壞封閉面，純開放鏈不誤認成輪廓', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 6A. 100x100 矩形外掛一條從 (100,50) 延伸至 (130,50) 的懸掛線
      const withWhisker: SketchEntity[] = [
        ...makeRectLines('sq', 0, 0, 100, 100),
        { id: 'whisker', type: 'LINE', start: { x: 100, y: 50 }, end: { x: 130, y: 50 }, isConstruction: false },
      ];
      const res = resolveContours(oc, withWhisker, SKETCH_PLANE_FRONT, scope);
      expect(res.regions).toHaveLength(1);
      expect(res.faces).toHaveLength(1);
      expect(res.diagnostics.danglingEntityIds).toContain('whisker');
      assertFaceValid(oc, res.faces[0]);
      expect(measureExactFaceArea(oc, res.faces[0])).toBeCloseTo(10000, 2);
      expect(measureExactBoundaryLength(oc, res.faces[0])).toBeCloseTo(400, 2);

      // 6B. 純開放 L 型折線 -> 不可產生任何封閉區域
      const openOnly: SketchEntity[] = [
        { id: 'o1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        { id: 'o2', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 40 }, isConstruction: false },
      ];
      const open2D = resolveSketchContours2D(openOnly);
      expect(open2D.regions).toHaveLength(0);
      expect(open2D.diagnostics.openEndpoints).toHaveLength(2);
    } finally {
      scope.dispose();
    }
  });

  it('考題 7：微小端點間隙容差癒合（5e-4 mm 癒合成功；0.5 mm 超過容差拒絕成面）', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 7A. 端點間隙 5e-4 mm (< default vertexTolerance 1e-3 mm) -> 應自動合併閉合
      const microGapEntities: SketchEntity[] = [
        { id: 'g1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        { id: 'g2', type: 'LINE', start: { x: 50, y: 0.0005 }, end: { x: 50, y: 40 }, isConstruction: false },
        { id: 'g3', type: 'LINE', start: { x: 50, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
        { id: 'g4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];
      const healed = resolveContours(oc, microGapEntities, SKETCH_PLANE_FRONT, scope);
      expect(healed.regions).toHaveLength(1);
      expect(healed.faces).toHaveLength(1);
      assertFaceValid(oc, healed.faces[0]);
      expect(measureExactFaceArea(oc, healed.faces[0])).toBeCloseTo(2000, 1);

      // 7B. 端點間隙 0.5 mm (> vertexTolerance 1e-3 mm) -> 不得誤判為封閉區域
      const largeGapEntities: SketchEntity[] = [
        { id: 'lg1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false },
        { id: 'lg2', type: 'LINE', start: { x: 50, y: 0.5 }, end: { x: 50, y: 40 }, isConstruction: false },
        { id: 'lg3', type: 'LINE', start: { x: 50, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
        { id: 'lg4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];
      const broken = resolveSketchContours2D(largeGapEntities);
      expect(broken.regions).toHaveLength(0);
      expect(broken.diagnostics.openEndpoints.length).toBeGreaterThanOrEqual(2);
    } finally {
      scope.dispose();
    }
  });

  it('考題 8：多分離輪廓指定選取、傾斜 3D 平面面積不變量與 OCCTScope RAII 零洩漏', async () => {
    const oc = await loadFreshOCCT();
    const invSqrt3 = 1 / Math.sqrt(3);
    const slantedPlane = createSketchPlane(
      { x: 15, y: -20, z: 30 },
      { x: invSqrt3, y: invSqrt3, z: invSqrt3 }
    );

    const entities: SketchEntity[] = [
      ...makeRectLines('rA', 0, 0, 40, 40),   // 面積 1600 mm², 周長 160 mm
      ...makeRectLines('rB', 60, 0, 120, 30), // 面積 1800 mm², 周長 180 mm
    ];

    const preview2D = resolveSketchContours2D(entities);
    expect(preview2D.regions).toHaveLength(2);
    const regionB = preview2D.regions.find((r) => Math.abs(r.area - 1800) < 1e-3);
    expect(regionB).toBeDefined();

    const scope = new OCCTScope();
    const picked = resolveContours(oc, entities, slantedPlane, scope, {
      selectedContours: {
        sketchId: 'sketch-shared-1',
        regions: [regionB!],
      },
    });

    expect(picked.faces).toHaveLength(1);
    assertFaceValid(oc, picked.faces[0]);
    expect(measureExactFaceArea(oc, picked.faces[0])).toBeCloseTo(1800, 2);
    expect(measureExactBoundaryLength(oc, picked.faces[0])).toBeCloseTo(180, 2);

    // 驗證外部 scope 僅保留輸出結果（face + outerWire，不含任何 gp_Pnt / MakeEdge / MakeWire / ShapeFix 暫存）
    const expectedTracked =
      picked.resolvedFaces.reduce((acc, item) => acc + 2 + item.innerWires.length, 0);
    expect(scope.size).toBe(expectedTracked);
    scope.dispose();
    expect(scope.size).toBe(0);
  });
});
```

---

## 四、核心演算法注意事項（給施工人員的實作約束）

1. **禁止破壞現有回傳與記憶體契約**：所有 `gp_Pnt`、`gp_Dir`、`gp_Pln`、`BRepBuilderAPI_MakeEdge`、`BRepBuilderAPI_MakeWire`、`BRepBuilderAPI_MakeFace`、`ShapeAnalysis_Wire`、`ShapeFix_Wire` 暫存物件必須納入函式內部的 `internalScope = new OCCTScope()` 並於 `finally` 釋放；僅最終回傳的 `face`、`outerWire`、`innerWires` 登記於呼叫端傳入的 `scope`。
2. **決定性 Region ID**：`region.id` 必須根據幾何特徵（例如四捨五入至 `1e-3` 的 `bbox`、`area`、`interiorPoint` 與排序後 `outerContour`）雜湊產出，確保兩次呼叫 `resolveSketchContours2D` 或跨重算後 ID 完全一致，供 `selectedContourIds` 穩定比對。
3. **2D Half-Edge 最小面提取（Planar Subdivision）**：切分完所有交叉與 T 型交點並迭代移除度數為 1 的懸掛邊後，對每個頂點依出邊切線極角排序，沿「下一條最小左轉/右轉半邊」追蹤基本閉合環（Elementary Faces）；面積為負（外包圍無界區域 `unbounded face`）者剔除，其餘正面積基本面即為互不重疊的最小封閉輪廓，再執行 Bullseye 偶奇層級包含判定組裝 `ContourRegion`。
4. **圓／圓弧切分精度**：考題 5 的直線割圓情境必須將圓依交點角度排序切成多段精確 `ARC`（不可退化為多邊形折線近似），以確保 `BRepGProp.SurfaceProperties_1` 與 `LinearProperties` 達到解析級精度。
5. **型別安全**：嚴格遵守專案 `strict: true`、零 `any` 規範，所有新增與修改檔案必須通過 `npm run build`（`tsc --noEmit && vite build`）。