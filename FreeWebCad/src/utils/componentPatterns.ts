/**
 * 組件陣列引擎 (Linear / Circular / Feature-Driven)
 * File: FreeWebCad/src/utils/componentPatterns.ts
 *
 * 從屬實例 (isDrivenPatternInstance = true) 不進入 6-DOF 求解器變數，
 * 而是由種子矩陣直接派生：T_driven,k = T_pattern(k) * T_seed。
 */

import type {
  AssemblyComponentInstance,
  AssemblyPoseUpdate,
  ComponentPatternNode,
} from '../types/assembly';
import type { Matrix4x4, Vector3D } from '../types/math';
import {
  IDENTITY_MATRIX4X4,
  cloneMatrix4x4,
  matrix4x4ToPlacement,
  multiplyMatrix4x4,
  normalizeVector3,
} from './assemblyMath';

export interface PatternInstanceDescriptor {
  patternId: string;
  patternIndex: number;
  seedInstanceId: string;
  transform: Matrix4x4;
}

function makeTranslationMatrix(tx: number, ty: number, tz: number): Matrix4x4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ];
}

function makeRotationAroundAxisAtPoint(
  origin: Vector3D,
  axisRaw: Vector3D,
  angleRad: number
): Matrix4x4 {
  const axis = normalizeVector3(axisRaw);
  const { x: ux, y: uy, z: uz } = axis;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const t = 1 - c;

  const r00 = t * ux * ux + c;
  const r01 = t * ux * uy - s * uz;
  const r02 = t * ux * uz + s * uy;
  const r10 = t * ux * uy + s * uz;
  const r11 = t * uy * uy + c;
  const r12 = t * uy * uz - s * ux;
  const r20 = t * ux * uz - s * uy;
  const r21 = t * uy * uz + s * ux;
  const r22 = t * uz * uz + c;

  const rot: Matrix4x4 = [
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    0, 0, 0, 1,
  ];
  const toOrigin = makeTranslationMatrix(-origin.x, -origin.y, -origin.z);
  const back = makeTranslationMatrix(origin.x, origin.y, origin.z);
  return multiplyMatrix4x4(back, multiplyMatrix4x4(rot, toOrigin));
}

export function getPatternTotalSlotCount(pattern: ComponentPatternNode): number {
  if (pattern.type === 'LINEAR') {
    const c1 = Math.max(1, Math.floor(pattern.count ?? 1));
    const c2 = Math.max(1, Math.floor(pattern.count2 ?? 1));
    return c1 * c2;
  }
  if (pattern.type === 'CIRCULAR') {
    return Math.max(1, Math.floor(pattern.count ?? 1));
  }
  return (pattern.featureTransforms?.length ?? 0) + 1;
}

export function computePatternStepMatrix(
  pattern: ComponentPatternNode,
  index: number
): Matrix4x4 {
  if (index <= 0) {
    return cloneMatrix4x4(IDENTITY_MATRIX4X4);
  }

  if (pattern.type === 'LINEAR') {
    const c1 = Math.max(1, Math.floor(pattern.count ?? 1));
    const d1 = normalizeVector3(pattern.direction ?? { x: 1, y: 0, z: 0 });
    const s1 = pattern.spacing ?? 10;
    const i1 = index % c1;
    const i2 = Math.floor(index / c1);
    const d2 = normalizeVector3(pattern.direction2 ?? { x: 0, y: 0, z: 1 });
    const s2 = pattern.spacing2 ?? 0;

    return makeTranslationMatrix(
      d1.x * s1 * i1 + d2.x * s2 * i2,
      d1.y * s1 * i1 + d2.y * s2 * i2,
      d1.z * s1 * i1 + d2.z * s2 * i2
    );
  }

  if (pattern.type === 'CIRCULAR') {
    const count = Math.max(1, Math.floor(pattern.count ?? 1));
    const stepDeg =
      pattern.equalSpacing === false
        ? (pattern.angleStepDeg ?? 360 / count)
        : 360 / count;
    const angleRad = (stepDeg * index * Math.PI) / 180;
    return makeRotationAroundAxisAtPoint(
      pattern.axisOrigin ?? { x: 0, y: 0, z: 0 },
      pattern.axisDirection ?? { x: 0, y: 1, z: 0 },
      angleRad
    );
  }

  // FEATURE_DRIVEN: index >= 1 maps to featureTransforms[index - 1]
  const ft = pattern.featureTransforms?.[index - 1];
  return ft ? cloneMatrix4x4(ft) : cloneMatrix4x4(IDENTITY_MATRIX4X4);
}

/**
 * 依據種子實例當前位姿計算所有陣列從屬實例的新矩陣：T_driven,k = T_pattern(k) * T_seed
 */
export function evaluateDrivenPatternPoses(
  pattern: ComponentPatternNode,
  instances: Record<string, AssemblyComponentInstance>
): Record<string, AssemblyPoseUpdate> {
  const updates: Record<string, AssemblyPoseUpdate> = {};
  if (pattern.isSuppressed) return updates;

  const skipped = new Set(pattern.skippedIndices);
  const seeds = pattern.seedInstanceIds
    .map((id) => instances[id])
    .filter((i): i is AssemblyComponentInstance => Boolean(i));
  if (seeds.length === 0) return updates;

  const allInstances = Object.values(instances);
  for (const inst of allInstances) {
    if (!inst.isDrivenPatternInstance || inst.patternId !== pattern.patternId) continue;
    const idx = inst.patternIndex ?? 0;
    if (idx <= 0 || skipped.has(idx)) continue;

    // 多種子對應：依實例名稱/前綴或單一種子退回 seeds[0]
    const seed =
      seeds.find((s) => inst.partDocumentId === s.partDocumentId) ?? seeds[0];
    const stepMat = computePatternStepMatrix(pattern, idx);
    const drivenMat = multiplyMatrix4x4(stepMat, seed.transformMatrix);
    updates[inst.instanceId] = {
      transformMatrix: drivenMat,
      placement: matrix4x4ToPlacement(drivenMat),
    };
  }

  return updates;
}

/**
 * 建立指定組件陣列的從屬實例清單 (供建立陣列時一次性插入 Store)
 */
export function generateDrivenPatternInstances(
  pattern: ComponentPatternNode,
  seedInstances: AssemblyComponentInstance[]
): AssemblyComponentInstance[] {
  const created: AssemblyComponentInstance[] = [];
  const totalSlots = getPatternTotalSlotCount(pattern);
  const skipped = new Set(pattern.skippedIndices);

  for (let idx = 1; idx < totalSlots; idx++) {
    if (skipped.has(idx)) continue;
    const stepMat = computePatternStepMatrix(pattern, idx);
    for (const seed of seedInstances) {
      const drivenMat = multiplyMatrix4x4(stepMat, seed.transformMatrix);
      const drivenId = `${seed.instanceId}__pat_${pattern.patternId}_${idx}`;
      created.push({
        ...seed,
        instanceId: drivenId,
        name: `${seed.name} [${pattern.name}#${idx}]`,
        transformMatrix: drivenMat,
        placement: matrix4x4ToPlacement(drivenMat),
        isFixed: false,
        dofStatus: 'FULLY_DEFINED',
        remainingDof: 0,
        patternId: pattern.patternId,
        patternIndex: idx,
        isDrivenPatternInstance: true,
      });
    }
  }
  return created;
}
