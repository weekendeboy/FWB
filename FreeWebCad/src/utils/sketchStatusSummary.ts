/**
 * 草圖自由度與約束狀態摘要純函式 (sketchStatusSummary)
 * File: FreeWebCad/src/utils/sketchStatusSummary.ts
 *
 * 避免在空白草圖、尚未完成首次求解或 Worker 僅回傳 dof=0 時
 * 出現矛盾的「欠定義 (DOF: 0 | 0/N 完全約束)」提示。
 */

import type { SketchSolverStatus } from '../types/sketch';

export interface SketchDofSummary {
  kind: 'EMPTY' | 'PENDING' | 'FAILED' | 'OVER_CONSTRAINED' | 'FULLY_CONSTRAINED' | 'UNDER_CONSTRAINED';
  text: string;
  fullyConstrainedCount: number;
  totalEntities: number;
  effectiveDof: number;
}

export function formatSketchDofSummary(params: {
  totalEntities: number;
  solverStatus: SketchSolverStatus;
  dof: number;
  entityDofMap?: Record<string, boolean>;
  entityIds?: string[];
  isSolving?: boolean;
}): SketchDofSummary {
  const { totalEntities, solverStatus, dof, entityDofMap = {}, entityIds, isSolving } = params;

  if (totalEntities === 0) {
    return {
      kind: 'EMPTY',
      text: '空白草圖 (尚未繪製圖元)',
      fullyConstrainedCount: 0,
      totalEntities: 0,
      effectiveDof: 0,
    };
  }

  if (solverStatus === 'FAILED') {
    return {
      kind: 'FAILED',
      text: '約束求解失敗 (請檢查衝突或退化圖元)',
      fullyConstrainedCount: 0,
      totalEntities,
      effectiveDof: dof,
    };
  }

  if (solverStatus === 'OVER_CONSTRAINED') {
    return {
      kind: 'OVER_CONSTRAINED',
      text: '過度定義 (Over Defined)',
      fullyConstrainedCount: 0,
      totalEntities,
      effectiveDof: dof,
    };
  }

  const keysToCount = entityIds ?? Object.keys(entityDofMap);
  const rawFullyCount = keysToCount.filter((id) => entityDofMap[id] === true).length;

  if (solverStatus === 'FULLY_CONSTRAINED') {
    return {
      kind: 'FULLY_CONSTRAINED',
      text: `完全定義 (Fully Defined | ${totalEntities}/${totalEntities} 完全約束)`,
      fullyConstrainedCount: totalEntities,
      totalEntities,
      effectiveDof: 0,
    };
  }

  if (solverStatus === 'EMPTY' || (isSolving && dof === 0 && rawFullyCount === 0)) {
    return {
      kind: 'PENDING',
      text: `求解中… (${totalEntities} 個圖元)`,
      fullyConstrainedCount: rawFullyCount,
      totalEntities,
      effectiveDof: dof,
    };
  }

  // 若求解器回傳 dof === 0 且狀態為 UNDER_CONSTRAINED 但未衝突/失敗，視為完全定義以避免矛盾文案
  if (dof === 0 && !isSolving && Object.keys(entityDofMap).length === 0) {
    return {
      kind: 'FULLY_CONSTRAINED',
      text: `完全定義 (Fully Defined | ${totalEntities}/${totalEntities} 完全約束)`,
      fullyConstrainedCount: totalEntities,
      totalEntities,
      effectiveDof: 0,
    };
  }

  const clampedFullyCount = Math.min(rawFullyCount, totalEntities);
  const ratio = `${clampedFullyCount}/${totalEntities}`;
  return {
    kind: 'UNDER_CONSTRAINED',
    text: `欠定義 (DOF: ${Math.max(0, dof)} | ${ratio} 完全約束)`,
    fullyConstrainedCount: clampedFullyCount,
    totalEntities,
    effectiveDof: Math.max(0, dof),
  };
}
