import type { FeatureNode } from './features';
import type { Placement } from './math';

export interface PartBody {
  id: string;
  name: string;
  placement: Placement;
  tipFeatureId: string | null; // 指向當前實體狀態之頂端特徵 ID
  features: FeatureNode[]; // 特徵序列 (保證拓撲 DAG 順序)
}

export interface GlobalVariable {
  expression: string;
  value: number;
  unit?: 'mm' | 'deg';
  description?: string;
}

export interface DocumentTree {
  id: string;
  name: string;
  unit: 'MMGS' | 'IPS';
  bodies: PartBody[];
  activeBodyId: string;
  rollbackIndex: number; // Rollback 回溯棒位置 (-1 表示無回溯，維持在最底端)
  variables?: Record<
    string,
    {
      expression: string;
      value: number;
      unit?: 'mm' | 'deg';
      description?: string;
    }
  >;
}
