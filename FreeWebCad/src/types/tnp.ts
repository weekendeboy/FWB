import { Vector3D } from './math';

export type TopoShapeType = 'SOLID' | 'SHELL' | 'FACE' | 'WIRE' | 'EDGE' | 'VERTEX';

export type SurfaceType =
  | 'PLANE'
  | 'CYLINDER'
  | 'CONE'
  | 'SPHERE'
  | 'TORUS'
  | 'BSPLINE'
  | 'BSPLINE_SURFACE'
  | 'REVOLUTION'
  | 'EXTRUSION'
  | 'OTHER';

export type CurveType =
  | 'LINE'
  | 'CIRCLE'
  | 'ELLIPSE'
  | 'HYPERBOLA'
  | 'PARABOLA'
  | 'BSPLINE'
  | 'OTHER';

export type TnpSelectionIntent = 'SINGLE' | 'CHAIN';

/**
 * 拓撲參照解析狀態
 * 註：`DANGLING` 僅為相容舊欄位
 */
export type TnpResolutionStatus =
  | 'MATCHED'
  | 'AMBIGUOUS'
  | 'MISSING'
  | 'DELETED'
  | 'DANGLING';

/**
 * 拓撲特徵指紋 (Geometric Fingerprint)
 * 解決拓撲命名問題 (TNP)：即使上游幾何特徵重算造成 OCCT 內部拓撲索引跳號，
 * 仍能藉由幾何不變量（曲面類型、幾何中心、表面積、法向量等）精準重新對齊。
 */
export interface TopoFingerprint {
  surfaceType?: SurfaceType;
  curveType?: CurveType;
  areaOrLength: number;         // 面積 (Face) 或 長度 (Edge)
  centroid: Vector3D;           // 質量重心
  normalOrDirection?: Vector3D; // 平面法向量或直線方向向量
  adjacentSubShapeHashes: string[]; // 鄰接拓撲指紋摘要
  curvatureExtrema?: Vector3D;  // 曲率極值點 (自由曲線/曲面特徵點)
  adjacentSupportFaces?: string[]; // 相鄰支撐面指紋或持久 ID
  incidentEdgeHints?: string[];    // 頂點相連邊之方向/曲率/長度摘要
}

/**
 * 持久化子幾何參照
 * 格式範例：`${featureId}:LateralFace:${entityId}` 或 `${featureId}:CapFace:Start`
 */
export interface TopoSubShapeRef {
  persistentId: string;         // 語意持久化路徑
  sourceFeatureId: string;      // 來源特徵 ID
  subType: TopoShapeType;       // 子圖元類型
  localIndex: number;           // 當前形體內暫存索引 (0-based)
  fingerprint: TopoFingerprint; // 穩健幾何指紋
  sourceSolidKey?: string;      // 來源實體識別鍵
  sketchEntityId?: string;      // 可用之草圖元素 ID
  pickPoint?: Vector3D;         // 拾取世界座標點
  edgePickParam?: number;       // 正規化邊上參數 [0, 1]
  selectionIntent?: TnpSelectionIntent; // 預設 'SINGLE'，區分單邊 vs 整鏈
  adjacentSupportFaces?: string[];      // 相鄰支撐面指紋或持久 ID
  incidentEdgeHints?: string[];         // 頂點相連邊之方向/曲率/長度摘要
  status?: TnpResolutionStatus;         // 拓撲參照解析狀態
}

