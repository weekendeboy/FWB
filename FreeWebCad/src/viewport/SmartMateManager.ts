/**
 * SolidWorks 對稱 8×8 SmartMate 預判矩陣引擎
 * File: FreeWebCad/src/viewport/SmartMateManager.ts
 */

import type {
  AssemblyDatumKind,
  MateAlignment,
  MateType,
  SmartMateCandidate,
  SmartMateRecommendation,
} from '../types/assembly';

type MatrixBucket =
  | 'PLANE'
  | 'CYLINDER'
  | 'CONE'
  | 'SPHERE'
  | 'LINE'
  | 'CIRCLE'
  | 'VERTEX';

function toBucket(kind: AssemblyDatumKind): MatrixBucket {
  switch (kind) {
    case 'PLANE':
    case 'DATUM_PLANE':
      return 'PLANE';
    case 'CYLINDER':
      return 'CYLINDER';
    case 'CONE':
      return 'CONE';
    case 'SPHERE':
      return 'SPHERE';
    case 'LINE':
    case 'DATUM_AXIS':
      return 'LINE';
    case 'CIRCLE':
      return 'CIRCLE';
    case 'VERTEX':
    case 'DATUM_POINT':
      return 'VERTEX';
  }
}

interface MatrixEntry {
  primary: MateType;
  secondary: MateType[];
  isPegInHoleComposite?: boolean;
  useTempAxisForSecondary?: boolean;
}

const MATRIX: Record<MatrixBucket, Record<MatrixBucket, MatrixEntry>> = {
  PLANE: {
    PLANE: { primary: 'COINCIDENT', secondary: ['PARALLEL', 'PERPENDICULAR', 'DISTANCE', 'ANGLE'] },
    CYLINDER: { primary: 'TANGENT', secondary: ['PARALLEL', 'PERPENDICULAR'], useTempAxisForSecondary: true },
    CONE: { primary: 'TANGENT', secondary: ['PARALLEL', 'PERPENDICULAR'], useTempAxisForSecondary: true },
    SPHERE: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    LINE: { primary: 'COINCIDENT', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CIRCLE: { primary: 'COINCIDENT', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    VERTEX: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
  },
  CYLINDER: {
    PLANE: { primary: 'TANGENT', secondary: ['PARALLEL', 'PERPENDICULAR'], useTempAxisForSecondary: true },
    CYLINDER: { primary: 'CONCENTRIC', secondary: ['TANGENT', 'PARALLEL', 'DISTANCE'] },
    CONE: { primary: 'CONCENTRIC', secondary: ['TANGENT', 'PARALLEL'] },
    SPHERE: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    LINE: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CIRCLE: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    VERTEX: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
  },
  CONE: {
    PLANE: { primary: 'TANGENT', secondary: ['PARALLEL', 'PERPENDICULAR'], useTempAxisForSecondary: true },
    CYLINDER: { primary: 'CONCENTRIC', secondary: ['TANGENT', 'PARALLEL'] },
    CONE: { primary: 'CONCENTRIC', secondary: ['COINCIDENT', 'TANGENT'] },
    SPHERE: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    LINE: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CIRCLE: { primary: 'CONCENTRIC', secondary: ['COINCIDENT'] },
    VERTEX: { primary: 'COINCIDENT', secondary: [] },
  },
  SPHERE: {
    PLANE: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    CYLINDER: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    CONE: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    SPHERE: { primary: 'CONCENTRIC', secondary: ['TANGENT', 'DISTANCE'] },
    LINE: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    CIRCLE: { primary: 'CONCENTRIC', secondary: ['TANGENT'] },
    VERTEX: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
  },
  LINE: {
    PLANE: { primary: 'COINCIDENT', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CYLINDER: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CONE: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    SPHERE: { primary: 'TANGENT', secondary: ['DISTANCE'] },
    LINE: { primary: 'COINCIDENT', secondary: ['PARALLEL', 'PERPENDICULAR', 'ANGLE', 'DISTANCE'] },
    CIRCLE: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    VERTEX: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
  },
  CIRCLE: {
    PLANE: { primary: 'COINCIDENT', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CYLINDER: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CONE: { primary: 'CONCENTRIC', secondary: ['COINCIDENT'] },
    SPHERE: { primary: 'CONCENTRIC', secondary: ['TANGENT'] },
    LINE: { primary: 'CONCENTRIC', secondary: ['PARALLEL', 'PERPENDICULAR'] },
    CIRCLE: { primary: 'CONCENTRIC', secondary: ['COINCIDENT', 'PARALLEL'], isPegInHoleComposite: true },
    VERTEX: { primary: 'COINCIDENT', secondary: [] },
  },
  VERTEX: {
    PLANE: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
    CYLINDER: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
    CONE: { primary: 'COINCIDENT', secondary: [] },
    SPHERE: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
    LINE: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
    CIRCLE: { primary: 'COINCIDENT', secondary: [] },
    VERTEX: { primary: 'COINCIDENT', secondary: ['DISTANCE'] },
  },
};

function computeSuggestedAlignment(
  a: SmartMateCandidate,
  b: SmartMateCandidate,
  primary: MateType
): MateAlignment {
  if (!a.worldDirection || !b.worldDirection) {
    return 'ALIGNED';
  }
  const dot =
    a.worldDirection.x * b.worldDirection.x +
    a.worldDirection.y * b.worldDirection.y +
    a.worldDirection.z * b.worldDirection.z;
  // 若兩法向/軸向目前夾角 > 90 度，預設 Anti-Aligned 防止翻轉跳變
  if (primary === 'COINCIDENT' || primary === 'CONCENTRIC' || primary === 'PARALLEL') {
    return dot < 0 ? 'ANTI_ALIGNED' : 'ALIGNED';
  }
  return 'ALIGNED';
}

export class SmartMateManager {
  /**
   * 依據 8×8 對稱決策矩陣推薦最佳結合類型、次要選項與預設對齊方向
   */
  public static recommend(
    entityA: SmartMateCandidate,
    entityB: SmartMateCandidate
  ): SmartMateRecommendation {
    const bucketA = toBucket(entityA.datum.kind);
    const bucketB = toBucket(entityB.datum.kind);
    const entry = MATRIX[bucketA][bucketB];

    const hasAdjacentPlanes =
      Boolean(entityA.datum.adjacentPlaneNormal) &&
      Boolean(entityB.datum.adjacentPlaneNormal);

    const isPegInHoleComposite = Boolean(entry.isPegInHoleComposite && hasAdjacentPlanes);
    const suggestedAlignment = computeSuggestedAlignment(entityA, entityB, entry.primary);

    let suggestedDistance: number | undefined;
    let suggestedAngleDeg: number | undefined;

    if (bucketA === 'PLANE' && bucketB === 'PLANE' && entityA.worldDirection && entityB.worldDirection) {
      const nA = entityA.worldDirection;
      const nB = entityB.worldDirection;
      const dx = entityB.worldOrigin.x - entityA.worldOrigin.x;
      const dy = entityB.worldOrigin.y - entityA.worldOrigin.y;
      const dz = entityB.worldOrigin.z - entityA.worldOrigin.z;
      suggestedDistance = Math.abs(dx * nA.x + dy * nA.y + dz * nA.z);
      const dot = Math.max(-1, Math.min(1, Math.abs(nA.x * nB.x + nA.y * nB.y + nA.z * nB.z)));
      suggestedAngleDeg = (Math.acos(dot) * 180) / Math.PI;
    }

    return {
      primary: entry.primary,
      secondary: [...entry.secondary],
      isPegInHoleComposite,
      suggestedAlignment,
      suggestedDistance,
      suggestedAngleDeg,
      useTempAxisForSecondary: entry.useTempAxisForSecondary,
    };
  }
}
