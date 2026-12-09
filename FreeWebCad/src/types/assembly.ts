import { Placement, Matrix4x4 } from './math';
import { TopoSubShapeRef } from './tnp';

export interface AssemblyComponentInstance {
  instanceId: string;
  partDocumentId: string; // 參照之零件檔案 ID (共用同一個 Shape 記憶體)
  name: string;
  placement: Placement; // 實例當前於組裝世界之變換
  transformMatrix: Matrix4x4; // 4x4 矩陣
  isFixed: boolean; // 是否固定本體 (Ground/Fix)
  color?: [number, number, number];
}

export type MateType =
  | 'COINCIDENT' // 重合 (面-面共面、軸-軸重合)
  | 'CONCENTRIC' // 同軸心 (圓柱面-圓柱面)
  | 'PARALLEL' // 平行
  | 'PERPENDICULAR' // 垂直
  | 'DISTANCE' // 距離約束
  | 'ANGLE' // 角度約束
  | 'LOCK'; // 相對鎖定

export interface MateTarget {
  instanceId: string;
  subShapeRef: TopoSubShapeRef; // 選定之幾何面、邊、軸或頂點
}

export interface AssemblyMate {
  id: string;
  name: string;
  type: MateType;
  entity1: MateTarget;
  entity2: MateTarget;
  value?: number; // 針對距離或角度結合之尺寸值
  isFlipped: boolean; // 反轉法線對齊方向 (Aligned / Anti-Aligned)
  isSuppressed: boolean;
}

export interface InterferenceResult {
  instance1Id: string;
  instance2Id: string;
  hasCollision: boolean;
  interferenceVolume: number; // 干涉體積 (mm³)
  interferenceMeshBuffer?: ArrayBuffer; // 紅色干涉重疊實體之網格
}
