# P0 Stage 1 設計圖：多實體特徵作用域核心（Feature Scope）與單體匯出

> **階段目標**：在不更動 UI、Three.js 視埠與 `cad.worker.ts` RPC 外殼的前提下，於 CAD Worker 核心層建立最小閉環：
> 1. 持久化多實體血統註冊表（`SolidIdentityRegistry`）；
> 2. 剝離—局部運算—重組（Extract-Operate-Recombine）通用作用域管線，並優先接通 `PAD` 與 `POCKET`；
> 3. 單體 STEP / Binary STL 無洩漏匯出核心；
> 4. 以真實 OpenCASCADE WASM 無頭數學考卷驗收（`npm run test:occt -- src/workers/__tests__/p0Stage1SolidScope.occt.test.ts`）。
>
> **後續階段規劃（本關嚴禁越界修改）**：
> - Stage 2：擴充至 `HOLE` / `REVOLVE` / `GROOVE` / `SWEEP` / `LOFT` / `RIB` / 陣列鏡射 / 邊面特徵，並接入 `cad.worker.ts` 與 `src/types/worker-rpc.ts`。
> - Stage 3：前端 Three.js 單體分塊網格 / 單體高亮拾取 / 特徵面板 Scope UI / 右鍵單體匯出。

---

## 一、 填空題介面（TypeScript 型別與函式簽章）

> 嚴格模式（零 `any`），所有 OCCT 呼叫僅限 `src/types/occ.ts` 既定 WASM 綁定（無 `StlAPI_Writer`、無 `STEPCAFControl_Writer`、無 `SetFuzzyValue`）。

### 1.1 契約層型別（新增於 `src/types/features.ts`）

```ts
import type { BoundingBox3D, Placement, Vector3D } from './math';

/** 多實體特徵影響範圍模式 */
export type FeatureScopeMode = 'ALL_BODIES' | 'AUTO_SELECTED' | 'SELECTED_BODIES';

/**
 * 通用特徵影響範圍設定（混入 PadFeature / PocketFeature）
 * 向後相容預設值：
 * - 增料特徵（PAD, mergeSolids !== false）未指定時預設 'AUTO_SELECTED'
 * - 除料特徵（POCKET）未指定時預設 'ALL_BODIES'
 */
export interface FeatureScopeConfig {
  scopeMode?: FeatureScopeMode;
  /** 指定作用目標之持久化實體鍵清單，例如 ['pad_a'] 或 ['pad_a#0'] */
  targetSolidKeys?: string[];
}

/** 供外部查詢、目錄呈現與單體匯出使用之純資料實體指紋項目（不含 WASM 指標） */
export interface SolidCatalogEntry {
  /** 持久化實體鍵，例如 "pad_1"、"pad_1#0" */
  solidKey: string;
  /** 誕生或最後改寫該實體之特徵 ID */
  sourceFeatureId: string;
  name: string;
  volume: number;
  centroid: Vector3D;
  boundingBox: BoundingBox3D;
}
```

並在 `src/types/features.ts` 讓以下兩個既定介面繼承 `FeatureScopeConfig`（不破壞既有欄位）：

```ts
export interface PadFeature extends BaseFeatureNode, FeatureScopeConfig {
  // ...保留所有既有欄位
}

export interface PocketFeature extends BaseFeatureNode, FeatureScopeConfig {
  // ...保留所有既有欄位
}
```

---

### 1.2 核心作用域與單體匯出模組（新增於 `src/workers/cad/solidScopeEngine.ts`）

```ts
import type { BoundingBox3D, Vector3D } from '../../types/math';
import type {
  FeatureScopeConfig,
  FeatureScopeMode,
  SolidCatalogEntry,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Solid } from '../../types/occ';
import type { OCCTScope } from './OCCTScope';
import type { BooleanOpOptions } from './operations/booleanOps';

/** 單一持久化實體之內部註冊記錄（持有獨立 BRepBuilderAPI_Copy_2 副本所有權） */
export interface SolidIdentityRecord {
  solidKey: string;
  sourceFeatureId: string;
  name: string;
  /** 獨立深拷貝之 TopoDS_Solid（不受單特徵 OCCTScope 釋放影響，覆寫/刪除時由 Registry 呼叫 .delete()） */
  solid: TopoDS_Solid;
  volume: number;
  centroid: Vector3D;
  boundingBox: BoundingBox3D;
}

/** 作用域解析輸出：嚴格切分為目標實體與未受影響實體 */
export interface ResolvedFeatureScope {
  effectiveMode: FeatureScopeMode;
  targeted: SolidIdentityRecord[];
  untouched: SolidIdentityRecord[];
  /** 若 targetSolidKeys 含已被上游吸收之舊鍵，回傳轉址後的新鍵清單供特徵修復 */
  redirectedTargetKeys?: string[];
}

/** 局部作用域布林運算參數 */
export interface ScopedBooleanParams {
  oc: OpenCascadeInstance;
  bodyId: string;
  featureId: string;
  featureName: string;
  operation: 'FUSE' | 'CUT';
  toolShape: TopoDS_Shape;
  scopeConfig?: FeatureScopeConfig;
  registry: SolidIdentityRegistry;
  scope: OCCTScope;
  booleanOptions?: BooleanOpOptions;
}

/** 局部作用域布林運算輸出 */
export interface ScopedBooleanResult {
  /** 重組後之最終累積形體（未納入 caller scope，供呼叫端寫入 ShapeRegistry） */
  resultShape: TopoDS_Shape;
  /** 本次參與更新或新衍生之 solidKey 清單 */
  updatedSolidKeys: string[];
  /** 若發生多進一出融合，記錄被吸收鍵 -> 主鍵對照 */
  absorbedMap: Record<string, string>;
  /** 若 targetSolidKeys 因上游吸收發生轉址，回傳更新後陣列 */
  redirectedTargetKeys?: string[];
}

/**
 * 持久化多實體血統註冊表（與 ShapeRegistry 平行運作）
 * 鐵律：
 * 1. 寫入之 solid 一律經 BRepBuilderAPI_Copy_2(solid, true, false) 深拷貝並 untrack。
 * 2. 覆寫同 solidKey、deleteBody、clearAll 前必須明確對舊 solid 呼叫 .delete() 防止 WASM 洩漏。
 */
export class SolidIdentityRegistry {
  public setSolid(bodyId: string, record: SolidIdentityRecord): void;
  public getSolid(bodyId: string, solidKey: string): SolidIdentityRecord | undefined;
  public getBodySolids(bodyId: string): SolidIdentityRecord[];
  public hasBody(bodyId: string): boolean;

  /** 記錄某實體鍵被吸收至新主鍵（例如 multi-solid fuse 時 B -> A） */
  public recordAbsorption(bodyId: string, absorbedKey: string, hostKey: string): void;
  /** 遞迴追蹤吸收鏈，回傳最終存活之 solidKey（防循環保護） */
  public resolveAbsorbedKey(bodyId: string, solidKey: string): string;

  /** 清空並釋放指定 Body 之所有 Solid WASM 實例與吸收映射 */
  public clearBody(bodyId: string): void;
  /** 刪除指定 Body 內單一 Solid 並釋放其 WASM 記憶體 */
  public deleteSolid(bodyId: string, solidKey: string): boolean;
  /** 清空全部 Body 並釋放所有 WASM 記憶體 */
  public clearAll(): void;

  /** 輸出純資料目錄（按 solidKey 穩定排序，不含 TopoDS_Shape 指標） */
  public toCatalog(bodyId: string): SolidCatalogEntry[];
}

/** 計算單一 TopoDS_Solid 之體積、質心與 AABB（供註冊表與穩定排序使用） */
export function computeSolidGeometryMetrics(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): { volume: number; centroid: Vector3D; boundingBox: BoundingBox3D };

/** 深拷貝單一實體（BRepBuilderAPI_Copy_2(solid, true, false)），回傳不歸屬 scope 之獨立副本 */
export function deepCopySolid(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Solid;

/** 判斷兩個 AABB 是否重疊（可指定容差 margin，預設 1e-4 mm） */
export function areBoundingBoxesIntersecting(
  a: BoundingBox3D,
  b: BoundingBox3D,
  margin?: number
): boolean;

/**
 * 登記獨立增料實體（例如第一個 PAD 或 mergeSolids === false 之 PAD）至 SolidIdentityRegistry
 * 單塊命名為 featureId；多塊按質心 (x, y, z) 穩定排序命名為 `${featureId}#${idx}`
 */
export function registerStandaloneSolids(
  oc: OpenCascadeInstance,
  bodyId: string,
  featureId: string,
  featureName: string,
  toolShape: TopoDS_Shape,
  registry: SolidIdentityRegistry,
  scope: OCCTScope
): string[];

/**
 * 同步非作用域感知特徵（如舊有未改造特徵或外部匯入）之結果回 Registry（Fallback 幾何配對）
 * 規則：AABB 快篩 -> BRepAlgoAPI_Common_3 最大 IoU 體積比 -> 質心最近距離降級
 */
export function syncRegistryFromCompoundFallback(
  oc: OpenCascadeInstance,
  bodyId: string,
  featureId: string,
  featureName: string,
  shape: TopoDS_Shape,
  registry: SolidIdentityRegistry,
  scope: OCCTScope
): void;

/**
 * 解析特徵作用目標與未受影響實體集合：
 * - ALL_BODIES：全體納入 targeted
 * - AUTO_SELECTED：AABB 重疊預檢 + BRepExtrema_DistShapeShape_2 距離 <= 1e-4 mm 精確接觸判定
 * - SELECTED_BODIES：先查 resolveAbsorbedKey；若目標鍵不存在，必須明確 throw Error（禁止靜默回退全域！）
 */
export function resolveFeatureScope(
  oc: OpenCascadeInstance,
  bodyId: string,
  operation: 'FUSE' | 'CUT',
  toolShape: TopoDS_Shape,
  scopeConfig: FeatureScopeConfig | undefined,
  registry: SolidIdentityRegistry,
  scope: OCCTScope
): ResolvedFeatureScope;

/**
 * Extract-Operate-Recombine 核心管線：
 * - 僅對 targeted 實體執行 fuseShapes / 逐體 AABB 預檢後之 cutShapes（確保 UnifySameDomain 不波及 untouched）
 * - 自動維護血統演進：1->1 保留原鍵、1->N 依質心排序衍生 `${oldKey}#0..N-1`、N->1 保留主鍵並寫入 absorption
 * - 將新產出實體與 untouched 實體重組為 TopoDS_Compound（若總數為 1 則回傳單一 Solid）
 */
export function executeScopedBoolean(params: ScopedBooleanParams): ScopedBooleanResult;

/**
 * 單體 STEP AP214 匯出：
 * 1. 自 Registry 取出目標 Solid 並 deepCopySolid 隔離；
 * 2. STEPControl_Writer_1 + STEPControl_AsIs + 檢查 IFSelect_RetDone；
 * 3. 寫入唯一定名 MEMFS 路徑，讀出獨立 ArrayBuffer，finally 保證 unlink 與 scope.dispose()。
 */
export function exportSingleSolidSTEP(
  oc: OpenCascadeInstance,
  registry: SolidIdentityRegistry,
  bodyId: string,
  solidKey: string
): ArrayBuffer;

/**
 * 單體 Binary STL 匯出（不依賴 StlAPI_Writer）：
 * 1. 自 Registry 取出目標 Solid 並 deepCopySolid 隔離；
 * 2. BRepMesh_IncrementalMesh_2(copy, linearDeflection, false, 0.5, false)（inParallel 必為 false）；
 * 3. 遍歷 TopAbs_FACE + BRep_Tool.Triangulation，遇 TopAbs_REVERSED 必將 (n1, n2, n3) 翻轉為 (n1, n3, n2)；
 * 4. 以翻轉後頂點外積計算外法向，直接序列化 84 + N * 50 bytes Little-Endian Binary STL ArrayBuffer。
 */
export function exportSingleSolidSTL(
  oc: OpenCascadeInstance,
  registry: SolidIdentityRegistry,
  bodyId: string,
  solidKey: string,
  linearDeflection?: number
): ArrayBuffer;
```

---

### 1.3 `DAGEngine` 與 `dagFeatureExecutor` 擴充簽章

在 `src/workers/cad/dagFeatureExecutor.ts` 的 `FeatureExecutionContext` 擴充兩個選填欄位（100% 向後相容現有單測）：

```ts
export interface FeatureExecutionContext {
  // ...既有欄位
  bodyId?: string;
  solidRegistry?: SolidIdentityRegistry;
}
```

在 `src/workers/cad/DAGEngine.ts` 的 `DAGEngine` 類別新增以下成員與方法：

```ts
export class DAGEngine {
  public solidRegistry = new SolidIdentityRegistry();

  /** 取得指定 Body 當前所有獨立實體目錄（純資料，供查詢與驗收） */
  public getSolidCatalog(bodyId: string): SolidCatalogEntry[];

  /** 匯出指定 Body 內單一 solidKey 為 STEP AP214 ArrayBuffer */
  public exportSolidSTEP(
    bodyId: string,
    solidKey: string,
    oc: OpenCascadeInstance
  ): ArrayBuffer;

  /** 匯出指定 Body 內單一 solidKey 為 Binary STL ArrayBuffer */
  public exportSolidSTL(
    bodyId: string,
    solidKey: string,
    linearDeflection: number,
    oc: OpenCascadeInstance
  ): ArrayBuffer;
}
```

---

## 二、 施工名單（嚴格限制修改範圍：4 個生產檔案）

本關（P0 Stage 1）**只能建立或修改下列 4 個生產檔案**，嚴禁修改 `cad.worker.ts`、`worker-rpc.ts`、`dagFingerprint.ts`、`booleanOps.ts` 或任何 `src/ui/*`、`src/viewport/*` 檔案：

| # | 檔案路徑 | 操作 | 明確職責與改動邊界 |
| :-: | :--- | :-: | :--- |
| 1 | `src/types/features.ts` | 修改 | 新增 `FeatureScopeMode`、`FeatureScopeConfig`、`SolidCatalogEntry`；將 `FeatureScopeConfig` 混入 `PadFeature` 與 `PocketFeature`。 |
| 2 | `src/workers/cad/solidScopeEngine.ts` | **新增** | 實作 `SolidIdentityRegistry`、幾何指紋計算、`deepCopySolid`、`resolveFeatureScope`、`executeScopedBoolean`、`registerStandaloneSolids`、`syncRegistryFromCompoundFallback`、`exportSingleSolidSTEP`、`exportSingleSolidSTL`。 |
| 3 | `src/workers/cad/dagFeatureExecutor.ts` | 修改 | 於 `FeatureExecutionContext` 加入 `bodyId?` 與 `solidRegistry?`；改寫 `case 'PAD'` 與 `case 'POCKET'` 接入 `registerStandaloneSolids` / `executeScopedBoolean`；未傳 `solidRegistry` 時維持原行為。 |
| 4 | `src/workers/cad/DAGEngine.ts` | 修改 | 持有 `solidRegistry`；於 `recomputeDocument` 維護孤兒清理與每 Body 生命週期（包含將 `PAD`/`POCKET` 之 `scopeMode` 與 `targetSolidKeys` 併入 `upstreamRefFp` 確保指紋失效、快取命中時確保血統同步、非 `PAD`/`POCKET` 實體特徵走 `syncRegistryFromCompoundFallback`）；暴露 `getSolidCatalog`、`exportSolidSTEP`、`exportSolidSTL`；於 `clearFingerprints()` 釋放 `solidRegistry.clearAll()`。 |

> **獨立驗證測試檔（不計入生產改動）**：
> - `src/workers/__tests__/p0Stage1SolidScope.occt.test.ts`（新增，見第三節數學考卷）

### 關鍵實作防呆檢查點（施工必讀）
1. **快取與重算一致性（`DAGEngine.ts`）**：當 `body` 中有任何特徵重算（或第一次執行）時，必須確保 `solidRegistry` 反映「當前特徵之前」的精確實體集合。最簡安全策略：若該 Body 本輪有任何特徵未命中快取，先 `this.solidRegistry.clearBody(body.id)` 並從該 Body 第一個有效實體特徵開始重建血統（或在快取命中區段重放 `registerStandaloneSolids` / `syncRegistryFromCompoundFallback`，或當 `PAD`/`POCKET` 快取失效時令其所屬 Body 走血統重建），確保 **Rollback、抑制（Suppress）與修改 `targetSolidKeys` 後絕不殘留過期 Solid 鍵**。
2. **所有權切分（坑 5）**：`TopExp_Explorer_2.Current()` 與 `TopoDS.Solid_1()` 一律進當次 `scope.track()`；寫入 `SolidIdentityRegistry` 的物件一律經過 `deepCopySolid`（內部以 `BRepBuilderAPI_Copy_2(solid, true, false)` 建立並 `scope.untrack()`），且 `executeScopedBoolean` 回傳前，重組進 `TopoDS_Compound` 的未動實體同樣以獨立參考安全組合，絕不將 Registry 持有的實例直接放入單次特徵的 `scope.track()`！
3. **`SELECTED_BODIES` 缺失嚴禁靜默回退（坑 6）**：若 `scopeMode === 'SELECTED_BODIES'` 且 `targetSolidKeys` 為空或其中任一鍵（經 `resolveAbsorbedKey` 查表後）仍找不到對應實體，必須立即 `throw new Error(...)`，由 `DAGEngine` 既有單特徵 `try/catch` 捕獲並寫入 `featureStatuses[id] = 'FAILED'` 與 `featureErrors[id]`，保留 `currentSolid` 原貌不破壞其他實體。
4. **`TopAbs_REVERSED` 數值判定（坑 3A）**：在 `src/types/occ.ts` 中，`face.Orientation()` 與 `oc.TopAbs_Orientation.TopAbs_REVERSED` 可能是 `number` 或 `{ value: number }`，必須先正規化抽取數值再比對，遇 `TopAbs_REVERSED` 時將三角形索引 `(n1, n2, n3)` 翻轉為 `(n1, n3, n2)`，確保 Binary STL 頂點繞序符合右手定則外法向。

---

## 三、 數學考卷（免開瀏覽器之真實 OpenCASCADE WASM 驗收測試）

檔案路徑：`src/workers/__tests__/p0Stage1SolidScope.occt.test.ts`  
執行指令：`npm run test:occt -- src/workers/__tests__/p0Stage1SolidScope.occt.test.ts`

### 驗收標準總覽

| 考題 | 幾何場景 | 必須通過的精確數學斷言 |
| :--- | :--- | :--- |
| **Q1** | 共面貼合雙實體 `pad_a` (`[0,20]×[0,20]×[0,10]`, $4000\text{ mm}^3$) 與 `pad_b` (`[20,40]×[0,20]×[0,10]`, $4000\text{ mm}^3$, `mergeSolids: false`)，跨切 `pocket_only_a` (`[10,30]×[5,15]`, `THROUGH_ALL`, `SELECTED_BODIES: ['pad_a']`) | `solidCatalog.length === 2`；`pad_a` 體積 $= 3000 \pm 0.05\text{ mm}^3$、質心 $= (25/3, 10, 5) \pm 0.02\text{ mm}$；`pad_b` 體積 $= 4000 \pm 0.05\text{ mm}^3$、質心 $= (30, 10, 5) \pm 0.01\text{ mm}$；總體積 $= 7000 \pm 0.1\text{ mm}^3$（若未隔離會錯誤變成 $6000\text{ mm}^3$）。 |
| **Q2** | 共面雙實體上新增跨界凸台 `pad_bridge_a` (`[10,30]×[0,20]` 於 $z=10$ 伸長 $5\text{ mm}$，體積 $2000\text{ mm}^3$)，設定 `mergeSolids: true, scopeMode: 'SELECTED_BODIES', targetSolidKeys: ['pad_a']` | `solidCatalog.length === 2`（絕不可把 `pad_b` 黏合成單體！）；`pad_a` 體積 $= 6000 \pm 0.1\text{ mm}^3$；`pad_b` 體積 $= 4000 \pm 0.05\text{ mm}^3$；兩實體皆通過 `BRepCheck_Analyzer.IsValid_1`。 |
| **Q3** | (A) 一刀貫穿 `pad_a` (`[8,12]×[-5,25]`) 切斷成兩塊；(B) 抑制 `pad_a` 後重算指定 `['pad_a']` 的 Pocket | (A) 衍生 `pad_a#0` ($1600\text{ mm}^3$, 質心 $x=4$) 與 `pad_a#1` ($1600\text{ mm}^3$, 質心 $x=16$)，`pad_b` 維持 $4000\text{ mm}^3$；(B) `featureStatuses['pocket_only_a'] === 'FAILED'` 且 `pad_b` 體積仍為 $4000 \pm 0.05\text{ mm}^3$（禁止靜默回退全域）。 |
| **Q4** | 對 Q1 結果分別呼叫 `exportSolidSTEP` 與 `exportSolidSTL`，並連續 20 次匯出壓測 | (STEP) `readStepStream` 回讀皆僅含 `1` 個合法 Solid，體積分別為 $3000 \pm 0.1$ 與 $4000 \pm 0.1\text{ mm}^3$；(Binary STL) `byteLength === 84 + triCount * 50`、散度定理帶號體積 $V = \frac{1}{6}\sum \mathbf{v}_1 \cdot (\mathbf{v}_2 \times \mathbf{v}_3) = +4000 \pm 1.0\text{ mm}^3$（證明非零且 `TopAbs_REVERSED` 繞序全數外向）、法向與頂點外積同向點積 $> 0.999$；20 輪匯出零例外。 |

### 完整考卷程式碼骨架（可直接落地執行）

```ts
/**
 * P0 Stage 1 數學考卷：多實體 Feature Scope（PAD / POCKET）與單體 STEP / Binary STL 匯出
 * File: FreeWebCad/src/workers/__tests__/p0Stage1SolidScope.occt.test.ts
 * 執行指令: npm run test:occt -- src/workers/__tests__/p0Stage1SolidScope.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { extractSolidsFromShape } from '../cad/operations/booleanOps';
import { readStepStream } from '../cad/io/stepReader';
import type { DocumentTree } from '../../types/document';
import type { FeatureNode, SketchFeature } from '../../types/features';
import type { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

const FRONT_PLANE: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

const TOP_Z10_PLANE: SketchPlaneDefinition = {
  id: 'plane-z10',
  name: 'Offset Z=10 Plane',
  origin: { x: 0, y: 0, z: 10 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function makeRectEntities(
  prefix: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Record<string, SketchEntity> {
  return {
    [`${prefix}_l1`]: { id: `${prefix}_l1`, type: 'LINE', isConstruction: false, start: { x: x0, y: y0 }, end: { x: x1, y: y0 } },
    [`${prefix}_l2`]: { id: `${prefix}_l2`, type: 'LINE', isConstruction: false, start: { x: x1, y: y0 }, end: { x: x1, y: y1 } },
    [`${prefix}_l3`]: { id: `${prefix}_l3`, type: 'LINE', isConstruction: false, start: { x: x1, y: y1 }, end: { x: x0, y: y1 } },
    [`${prefix}_l4`]: { id: `${prefix}_l4`, type: 'LINE', isConstruction: false, start: { x: x0, y: y1 }, end: { x: x0, y: y0 } },
  };
}

function makeRectSketch(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  plane: SketchPlaneDefinition = FRONT_PLANE
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: makeRectEntities(id, x0, y0, x1, y1),
    constraints: {},
  };
}

function makeDoc(features: FeatureNode[]): DocumentTree {
  return {
    id: 'doc-p0-stage1',
    name: 'P0 Stage 1 Scope Test',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body 1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

function measureShapeVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

/**
 * 以散度定理從 Binary STL ArrayBuffer 獨立驗算帶號體積與法向一致性：
 * V = (1/6) * sum(v1 · (v2 × v3))
 * 正值代表所有面頂點繞序符合右手外法向；若 TopAbs_REVERSED 未翻轉將導致負值或體積錯誤。
 */
function inspectBinarySTL(buffer: ArrayBuffer): {
  triCount: number;
  signedVolume: number;
  minNormalDot: number;
} {
  expect(buffer.byteLength).toBeGreaterThanOrEqual(84);
  const view = new DataView(buffer);
  const triCount = view.getUint32(80, true);
  expect(buffer.byteLength).toBe(84 + triCount * 50);

  let signedVol6 = 0;
  let minNormalDot = 1;
  let offset = 84;

  for (let i = 0; i < triCount; i++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);

    const v1x = view.getFloat32(offset + 12, true);
    const v1y = view.getFloat32(offset + 16, true);
    const v1z = view.getFloat32(offset + 20, true);

    const v2x = view.getFloat32(offset + 24, true);
    const v2y = view.getFloat32(offset + 28, true);
    const v2z = view.getFloat32(offset + 32, true);

    const v3x = view.getFloat32(offset + 36, true);
    const v3y = view.getFloat32(offset + 40, true);
    const v3z = view.getFloat32(offset + 44, true);

    // v1 · (v2 × v3)
    const cx = v2y * v3z - v2z * v3y;
    const cy = v2z * v3x - v2x * v3z;
    const cz = v2x * v3y - v2y * v3x;
    signedVol6 += v1x * cx + v1y * cy + v1z * cz;

    // 幾何外積法向 vs 寫入法向點積
    const ax = v2x - v1x;
    const ay = v2y - v1y;
    const az = v2z - v1z;
    const bx = v3x - v1x;
    const by = v3y - v1y;
    const bz = v3z - v1z;
    const fx = ay * bz - az * by;
    const fy = az * bx - ax * bz;
    const fz = ax * by - ay * bx;
    const fLen = Math.hypot(fx, fy, fz);
    if (fLen > 1e-7) {
      const dot = (nx * fx + ny * fy + nz * fz) / fLen;
      if (dot < minNormalDot) minNormalDot = dot;
    }

    offset += 50;
  }

  return {
    triCount,
    signedVolume: signedVol6 / 6,
    minNormalDot,
  };
}

describe('P0 Stage 1 數學考卷：多實體 Feature Scope 與單體匯出', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('Q1: 共面貼合雙實體 + SELECTED_BODIES 局部除料，必須精準只切到 pad_a 且 pad_b 毫髮無傷', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
      },
      makeRectSketch('sk_b', 20, 0, 40, 20), // 與 pad_a 在 x=20 完全共面貼合
      {
        id: 'pad_b',
        name: 'Pad B',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_b',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      },
      makeRectSketch('sk_cut', 10, 5, 30, 15), // 同時橫跨 A ([10,20]) 與 B ([20,30])
      {
        id: 'pocket_only_a',
        name: 'Pocket Only A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_cut',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(doc, oc);
    const catalog = engine.getSolidCatalog('body-1');
    expect(catalog).toHaveLength(2);

    const entryA = catalog.find((c) => c.solidKey === 'pad_a');
    const entryB = catalog.find((c) => c.solidKey === 'pad_b');
    expect(entryA).toBeDefined();
    expect(entryB).toBeDefined();

    // pad_a 被切除 [10,20]x[5,15]x[0,10] = 1000 mm³ -> 剩 3000 mm³，質心 x = 25/3
    expect(Math.abs(entryA!.volume - 3000)).toBeLessThan(0.05);
    expect(Math.abs(entryA!.centroid.x - 25 / 3)).toBeLessThan(0.02);
    expect(Math.abs(entryA!.centroid.y - 10)).toBeLessThan(0.02);
    expect(Math.abs(entryA!.centroid.z - 5)).toBeLessThan(0.02);

    // pad_b 完全不受影響 -> 維持 4000 mm³，質心 (30, 10, 5)
    expect(Math.abs(entryB!.volume - 4000)).toBeLessThan(0.05);
    expect(Math.abs(entryB!.centroid.x - 30)).toBeLessThan(0.01);
    expect(Math.abs(entryB!.centroid.y - 10)).toBeLessThan(0.01);
    expect(Math.abs(entryB!.centroid.z - 5)).toBeLessThan(0.01);

    // 總形體體積必為 7000 mm³ 且含 2 個獨立 Solid
    const scope = new OCCTScope();
    try {
      const tipShape = registry.get('pocket_only_a')!;
      expect(extractSolidsFromShape(oc, tipShape, scope)).toHaveLength(2);
      expect(Math.abs(measureShapeVolume(oc, tipShape, scope) - 7000)).toBeLessThan(0.1);
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });

  it('Q2: 共面雙實體上跨界增料 PAD 僅指定 pad_a，絕不可把接觸到的 pad_b 串連黏合', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
      },
      makeRectSketch('sk_b', 20, 0, 40, 20),
      {
        id: 'pad_b',
        name: 'Pad B',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_b',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      },
      makeRectSketch('sk_bridge', 10, 0, 30, 20, TOP_Z10_PLANE), // z=10 往上伸長 5mm，頂面同時壓在 A 與 B 上
      {
        id: 'pad_bridge_a',
        name: 'Pad Bridge Only A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_bridge',
        depth: 5,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(doc, oc);
    const catalog = engine.getSolidCatalog('body-1');
    expect(catalog).toHaveLength(2);

    const entryA = catalog.find((c) => c.solidKey === 'pad_a')!;
    const entryB = catalog.find((c) => c.solidKey === 'pad_b')!;
    expect(Math.abs(entryA.volume - 6000)).toBeLessThan(0.1);
    expect(Math.abs(entryB.volume - 4000)).toBeLessThan(0.05);

    const scope = new OCCTScope();
    try {
      const tipShape = registry.get('pad_bridge_a')!;
      const solids = extractSolidsFromShape(oc, tipShape, scope);
      expect(solids).toHaveLength(2);
      for (const s of solids) {
        const chk = scope.track(new oc.BRepCheck_Analyzer(s, true));
        expect(chk.IsValid_1(s)).toBe(true);
      }
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });

  it('Q3: (A) 單實體一刀兩斷衍生 #0/#1 血統；(B) 目標實體被抑制時明確報錯 FAILED，嚴禁靜默回退切到 pad_b', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 3A: 一刀切斷 pad_a ([8,12] x [-5,25]) -> 左塊 [0,8] (1600) + 右塊 [12,20] (1600)
    const docSplit = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      },
      makeRectSketch('sk_b', 25, 0, 45, 20),
      {
        id: 'pad_b',
        name: 'Pad B',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_b',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      },
      makeRectSketch('sk_bisect', 8, -5, 12, 25),
      {
        id: 'pocket_bisect',
        name: 'Bisect A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_bisect',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(docSplit, oc);
    const splitCatalog = engine.getSolidCatalog('body-1');
    expect(splitCatalog).toHaveLength(3);

    const chunk0 = splitCatalog.find((c) => c.solidKey === 'pad_a#0');
    const chunk1 = splitCatalog.find((c) => c.solidKey === 'pad_a#1');
    const intactB = splitCatalog.find((c) => c.solidKey === 'pad_b');
    expect(chunk0).toBeDefined();
    expect(chunk1).toBeDefined();
    expect(intactB).toBeDefined();

    expect(Math.abs(chunk0!.volume - 1600)).toBeLessThan(0.05);
    expect(Math.abs(chunk0!.centroid.x - 4)).toBeLessThan(0.02);
    expect(Math.abs(chunk1!.volume - 1600)).toBeLessThan(0.05);
    expect(Math.abs(chunk1!.centroid.x - 16)).toBeLessThan(0.02);
    expect(Math.abs(intactB!.volume - 4000)).toBeLessThan(0.05);

    // 3B: 抑制 pad_a，讓 pocket_only_a 指向已消失之 ['pad_a']，但草圖空間覆蓋 pad_b
    const docOrphan = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: true, // 被抑制！
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      },
      makeRectSketch('sk_b', 20, 0, 40, 20),
      {
        id: 'pad_b',
        name: 'Pad B',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_b',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      },
      makeRectSketch('sk_cut', 10, 5, 30, 15),
      {
        id: 'pocket_only_a',
        name: 'Pocket Only A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_cut',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(docOrphan, oc);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta?.featureStatuses?.['pocket_only_a']).toBe('FAILED');
    expect(meta?.featureErrors?.['pocket_only_a']).toBeTruthy();

    // pad_b 必須保持完整 4000 mm³，絕未被靜默切除
    const orphanCatalog = engine.getSolidCatalog('body-1');
    expect(orphanCatalog).toHaveLength(1);
    expect(orphanCatalog[0].solidKey).toBe('pad_b');
    expect(Math.abs(orphanCatalog[0].volume - 4000)).toBeLessThan(0.05);

    engine.clearFingerprints();
    engine.clearFeatureTools();
    registry.clear();
  });

  it('Q4: 單體 STEP / Binary STL 獨立匯出：回讀體積精準、散度定理帶號體積為正、20 次壓測無洩漏', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      },
      makeRectSketch('sk_b', 20, 0, 40, 20),
      {
        id: 'pad_b',
        name: 'Pad B',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_b',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      },
      makeRectSketch('sk_cut', 10, 5, 30, 15),
      {
        id: 'pocket_only_a',
        name: 'Pocket Only A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_cut',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(doc, oc);

    const scope = new OCCTScope();
    try {
      // 1. 單體 STEP 匯出與重讀驗證（僅各含 1 個 Solid，體積精準對齊）
      const stepA = engine.exportSolidSTEP('body-1', 'pad_a', oc);
      const stepB = engine.exportSolidSTEP('body-1', 'pad_b', oc);
      expect(stepA.byteLength).toBeGreaterThan(200);
      expect(stepB.byteLength).toBeGreaterThan(200);

      const reloadedA = scope.track(readStepStream(oc, stepA));
      const reloadedB = scope.track(readStepStream(oc, stepB));
      expect(extractSolidsFromShape(oc, reloadedA, scope)).toHaveLength(1);
      expect(extractSolidsFromShape(oc, reloadedB, scope)).toHaveLength(1);
      expect(Math.abs(measureShapeVolume(oc, reloadedA, scope) - 3000)).toBeLessThan(0.1);
      expect(Math.abs(measureShapeVolume(oc, reloadedB, scope) - 4000)).toBeLessThan(0.1);

      // 2. 單體 Binary STL 匯出與散度定理帶號體積 + 外法向繞序檢驗
      const stlA = engine.exportSolidSTL('body-1', 'pad_a', 0.2, oc);
      const stlB = engine.exportSolidSTL('body-1', 'pad_b', 0.2, oc);

      const statA = inspectBinarySTL(stlA);
      const statB = inspectBinarySTL(stlB);

      expect(statA.triCount).toBeGreaterThanOrEqual(12);
      expect(statB.triCount).toBeGreaterThanOrEqual(12);
      // 帶號體積必為正且精準等於真實實體體積（證實 TopAbs_REVERSED 面繞序翻轉正確）
      expect(statA.signedVolume).toBeGreaterThan(0);
      expect(Math.abs(statA.signedVolume - 3000)).toBeLessThan(1.0);
      expect(statA.minNormalDot).toBeGreaterThan(0.999);

      expect(statB.signedVolume).toBeGreaterThan(0);
      expect(Math.abs(statB.signedVolume - 4000)).toBeLessThan(1.0);
      expect(statB.minNormalDot).toBeGreaterThan(0.999);

      // 3. 連續 20 次單體匯出壓測（驗證無 MEMFS 檔名衝突與 WASM Heap 損毀）
      for (let i = 0; i < 20; i++) {
        const sBuf = engine.exportSolidSTEP('body-1', i % 2 === 0 ? 'pad_a' : 'pad_b', oc);
        const mBuf = engine.exportSolidSTL('body-1', i % 2 === 0 ? 'pad_a' : 'pad_b', 0.2, oc);
        expect(sBuf.byteLength).toBeGreaterThan(200);
        expect(mBuf.byteLength).toBeGreaterThanOrEqual(84 + 12 * 50);
      }
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });
});
```
