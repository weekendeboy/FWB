/**
 * 非破壞性爆炸視圖計算引擎 (Exploded View Evaluator)
 * File: FreeWebCad/src/utils/explodedView.ts
 *
 * 核心原則：絕不改寫 AssemblyComponentInstance 的名義矩陣 T_nominal，
 * 僅輸出渲染覆寫矩陣 T_render(t) = T_explode(t) * T_nominal 與虛線軌跡線頂點。
 */

import type { AssemblyComponentInstance, ExplodedView } from '../types/assembly';
import type { Matrix4x4, Vector3D } from '../types/math';
import {
  IDENTITY_MATRIX4X4,
  cloneMatrix4x4,
  multiplyMatrix4x4,
  normalizeVector3,
  transformPointByMatrix,
} from './assemblyMath';

export interface ExplodeTrailSegment {
  instanceId: string;
  points: Vector3D[];
}

export interface ExplodedViewEvaluation {
  renderMatrices: Record<string, Matrix4x4>;
  trails: ExplodeTrailSegment[];
}

function makeTranslation(v: Vector3D): Matrix4x4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    v.x, v.y, v.z, 1,
  ];
}

function makeAxisAngleMatrix(axisRaw: Vector3D, angleRad: number): Matrix4x4 {
  if (Math.abs(angleRad) < 1e-12) return cloneMatrix4x4(IDENTITY_MATRIX4X4);
  const { x: ux, y: uy, z: uz } = normalizeVector3(axisRaw);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const t = 1 - c;
  return [
    t * ux * ux + c, t * ux * uy + s * uz, t * ux * uz - s * uy, 0,
    t * ux * uy - s * uz, t * uy * uy + c, t * uy * uz + s * ux, 0,
    t * ux * uz + s * uy, t * uy * uz - s * ux, t * uz * uz + c, 0,
    0, 0, 0, 1,
  ];
}

function computeRadialOffset(
  pos: Vector3D,
  origin: Vector3D,
  axisRaw: Vector3D | undefined,
  distance: number
): Vector3D {
  const dx = pos.x - origin.x;
  const dy = pos.y - origin.y;
  const dz = pos.z - origin.z;
  let rx = dx;
  let ry = dy;
  let rz = dz;
  if (axisRaw) {
    const a = normalizeVector3(axisRaw);
    const proj = dx * a.x + dy * a.y + dz * a.z;
    rx -= proj * a.x;
    ry -= proj * a.y;
    rz -= proj * a.z;
  }
  const len = Math.hypot(rx, ry, rz);
  if (len < 1e-9) return { x: 0, y: 0, z: 0 };
  const s = distance / len;
  return { x: rx * s, y: ry * s, z: rz * s };
}

export function evaluateExplodedView(
  instancesInput: AssemblyComponentInstance[] | Record<string, AssemblyComponentInstance>,
  view: ExplodedView | null | undefined,
  progressRaw: number
): ExplodedViewEvaluation {
  const progress = Math.max(0, Math.min(1, progressRaw));
  const renderMatrices: Record<string, Matrix4x4> = {};
  const trails: ExplodeTrailSegment[] = [];

  if (!view || view.steps.length === 0 || progress <= 1e-6) {
    return { renderMatrices, trails };
  }

  const instMap: Record<string, AssemblyComponentInstance> = {};
  const instList = Array.isArray(instancesInput) ? instancesInput : Object.values(instancesInput);
  for (const inst of instList) {
    instMap[inst.instanceId] = inst;
  }

  const stepCount = view.steps.length;
  const cumulativeOffsets = new Map<string, Matrix4x4>();
  const trailPointsMap = new Map<string, Vector3D[]>();

  // 初始錨點紀錄於各實例名義原點
  for (const step of view.steps) {
    for (const id of step.instanceIds) {
      const inst = instMap[id];
      if (!inst || trailPointsMap.has(id)) continue;
      trailPointsMap.set(id, [transformPointByMatrix({ x: 0, y: 0, z: 0 }, inst.transformMatrix)]);
      cumulativeOffsets.set(id, cloneMatrix4x4(IDENTITY_MATRIX4X4));
    }
  }

  for (let sIdx = 0; sIdx < stepCount; sIdx++) {
    const step = view.steps[sIdx];
    const segStart = sIdx / stepCount;
    const segEnd = (sIdx + 1) / stepCount;
    const localT = Math.max(0, Math.min(1, (progress - segStart) / Math.max(1e-9, segEnd - segStart)));
    if (localT <= 0) continue;

    for (const id of step.instanceIds) {
      const inst = instMap[id];
      if (!inst) continue;

      let tx = step.translation.x * localT;
      let ty = step.translation.y * localT;
      let tz = step.translation.z * localT;

      if (step.radialOrigin && step.radialDistance) {
        const nomOrigin = transformPointByMatrix({ x: 0, y: 0, z: 0 }, inst.transformMatrix);
        const rad = computeRadialOffset(
          nomOrigin,
          step.radialOrigin,
          step.radialAxis,
          step.radialDistance * localT
        );
        tx += rad.x;
        ty += rad.y;
        tz += rad.z;
      }

      const transMat = makeTranslation({ x: tx, y: ty, z: tz });
      const rotMat =
        step.rotationAxis && step.rotationAngleDeg
          ? makeAxisAngleMatrix(
              step.rotationAxis,
              ((step.rotationAngleDeg * Math.PI) / 180) * localT
            )
          : IDENTITY_MATRIX4X4;

      const stepDelta = multiplyMatrix4x4(transMat, rotMat);
      const prevOffset = cumulativeOffsets.get(id) ?? IDENTITY_MATRIX4X4;
      const nextOffset = multiplyMatrix4x4(stepDelta, prevOffset);
      cumulativeOffsets.set(id, nextOffset);

      const finalMat = multiplyMatrix4x4(nextOffset, inst.transformMatrix);
      renderMatrices[id] = finalMat;

      const pts = trailPointsMap.get(id);
      if (pts) {
        pts.push(transformPointByMatrix({ x: 0, y: 0, z: 0 }, finalMat));
      }
    }
  }

  for (const [instanceId, points] of trailPointsMap.entries()) {
    if (points.length >= 2) {
      trails.push({ instanceId, points });
    }
  }

  return { renderMatrices, trails };
}
