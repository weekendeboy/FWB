/**
 * Gate 4.B: 組合件平行軸慣性張量合成驗證 (對照 1,000+ 離散點雲數值基準，誤差 < 1e-9)
 * File: FreeWebCad/src/utils/__tests__/assemblyMassProperties.test.ts
 */

import { describe, expect, it } from 'vitest';
import type {
  AssemblyComponentInstance,
  AssemblyPartPrototype,
} from '../../types/assembly';
import { placementToMatrix4x4 } from '../assemblyMath';
import {
  computeAssemblyMassProperties,
  jacobiEigenSymmetric3x3,
} from '../assemblyMassProperties';

interface PointMass {
  x: number;
  y: number;
  z: number;
  m: number;
}

function makeRigidPointCloud(
  seed: number,
  count: number,
  spread: [number, number, number],
  totalMass: number
): PointMass[] {
  let s = seed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000 - 0.5;
  };
  const mEach = totalMass / count;
  const pts: PointMass[] = [];
  for (let i = 0; i < count; i++) {
    pts.push({
      x: rand() * spread[0] + (i % 3 === 0 ? 4 : -1.5),
      y: rand() * spread[1] + 2.3,
      z: rand() * spread[2] - 1.1,
      m: mEach,
    });
  }
  return pts;
}

function exactCloudProps(pts: PointMass[]) {
  let M = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of pts) {
    M += p.m;
    cx += p.m * p.x;
    cy += p.m * p.y;
    cz += p.m * p.z;
  }
  cx /= M;
  cy /= M;
  cz /= M;

  let Ixx = 0;
  let Iyy = 0;
  let Izz = 0;
  let Ixy = 0;
  let Ixz = 0;
  let Iyz = 0;
  for (const p of pts) {
    const x = p.x - cx;
    const y = p.y - cy;
    const z = p.z - cz;
    Ixx += p.m * (y * y + z * z);
    Iyy += p.m * (x * x + z * z);
    Izz += p.m * (x * x + y * y);
    Ixy -= p.m * x * y;
    Ixz -= p.m * x * z;
    Iyz -= p.m * y * z;
  }
  return { M, com: { x: cx, y: cy, z: cz }, tensor: [Ixx, Iyy, Izz, Ixy, Ixz, Iyz] as [number, number, number, number, number, number] };
}

function quatFromAxisAngle(ax: [number, number, number], rad: number) {
  const l = Math.hypot(ax[0], ax[1], ax[2]);
  const s = Math.sin(rad / 2) / l;
  return { x: ax[0] * s, y: ax[1] * s, z: ax[2] * s, w: Math.cos(rad / 2) };
}

function transformPoint(m: number[], p: PointMass): PointMass {
  return {
    x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
    m: p.m,
  };
}

describe('Gate 4.B — Assembly Parallel-Axis Inertia Tensor', () => {
  it('matches 1,500-point discrete rigid body ground truth within < 1e-9 relative error', () => {
    const rho1 = 7.85e-6;
    const rho2 = 2.7e-6;
    const rho3 = 8.5e-6;
    const vol1 = 1000;
    const vol2 = 2500;
    const vol3 = 750;

    // Generate 3 asymmetric local point clouds (500 pts each = 1,500 total)
    const c1 = makeRigidPointCloud(11, 500, [10, 20, 30], vol1);
    const c2 = makeRigidPointCloud(29, 500, [40, 12, 18], vol2);
    const c3 = makeRigidPointCloud(73, 500, [15, 25, 10], vol3);

    const lp1 = exactCloudProps(c1);
    const lp2 = exactCloudProps(c2);
    const lp3 = exactCloudProps(c3);

    const prototypes: Record<string, AssemblyPartPrototype> = {
      h1: {
        partId: 'p1',
        contentHash: 'h1',
        name: 'P1',
        boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        entityCatalog: [],
        localMassProps: {
          volume: vol1,
          surfaceArea: 600,
          localCenterOfMass: lp1.com,
          unitInertiaTensor: lp1.tensor,
        },
      },
      h2: {
        partId: 'p2',
        contentHash: 'h2',
        name: 'P2',
        boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        entityCatalog: [],
        localMassProps: {
          volume: vol2,
          surfaceArea: 900,
          localCenterOfMass: lp2.com,
          unitInertiaTensor: lp2.tensor,
        },
      },
      h3: {
        partId: 'p3',
        contentHash: 'h3',
        name: 'P3',
        boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        entityCatalog: [],
        localMassProps: {
          volume: vol3,
          surfaceArea: 450,
          localCenterOfMass: lp3.com,
          unitInertiaTensor: lp3.tensor,
        },
      },
    };

    const p1 = { position: { x: 35, y: -12, z: 24 }, rotation: quatFromAxisAngle([1, 2, -1], 0.9) };
    const p2 = { position: { x: -48, y: 27, z: 15 }, rotation: quatFromAxisAngle([0, 1, 3], -1.3) };
    const p3 = { position: { x: 19, y: 41, z: -33 }, rotation: quatFromAxisAngle([-2, 1, 1], 2.1) };

    const m1 = placementToMatrix4x4(p1);
    const m2 = placementToMatrix4x4(p2);
    const m3 = placementToMatrix4x4(p3);

    const instances: AssemblyComponentInstance[] = [
      {
        instanceId: 'i1',
        partDocumentId: 'p1',
        contentHash: 'h1',
        name: 'i1',
        placement: p1,
        transformMatrix: m1,
        isFixed: true,
        densityKgPerMm3: rho1,
      },
      {
        instanceId: 'i2',
        partDocumentId: 'p2',
        contentHash: 'h2',
        name: 'i2',
        placement: p2,
        transformMatrix: m2,
        isFixed: false,
        densityKgPerMm3: rho2,
      },
      {
        instanceId: 'i3',
        partDocumentId: 'p3',
        contentHash: 'h3',
        name: 'i3',
        placement: p3,
        transformMatrix: m3,
        isFixed: false,
        densityKgPerMm3: rho3,
      },
      {
        instanceId: 'i_suppressed',
        partDocumentId: 'p1',
        contentHash: 'h1',
        name: 'sup',
        placement: p1,
        transformMatrix: m1,
        isFixed: false,
        isSuppressed: true,
        densityKgPerMm3: rho1,
      },
    ];

    const worldCloud = [
      ...c1.map((pt) => transformPoint(m1, { ...pt, m: pt.m * rho1 })),
      ...c2.map((pt) => transformPoint(m2, { ...pt, m: pt.m * rho2 })),
      ...c3.map((pt) => transformPoint(m3, { ...pt, m: pt.m * rho3 })),
    ];
    const gt = exactCloudProps(worldCloud);
    const gtEigen = jacobiEigenSymmetric3x3([
      gt.tensor[0], gt.tensor[3], gt.tensor[4],
      gt.tensor[3], gt.tensor[1], gt.tensor[5],
      gt.tensor[4], gt.tensor[5], gt.tensor[2],
    ]);

    const report = computeAssemblyMassProperties(instances, prototypes);
    expect(report.includedInstanceCount).toBe(3);
    expect(report.skippedInstanceIds).toEqual(['i_suppressed']);

    const relErr = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), 1);
    expect(relErr(report.totalMassKg, gt.M)).toBeLessThan(1e-12);
    expect(Math.abs(report.centerOfMassMm.x - gt.com.x)).toBeLessThan(1e-10);
    expect(Math.abs(report.centerOfMassMm.y - gt.com.y)).toBeLessThan(1e-10);
    expect(Math.abs(report.centerOfMassMm.z - gt.com.z)).toBeLessThan(1e-10);

    for (let i = 0; i < 6; i++) {
      expect(relErr(report.inertiaTensorAtCom[i], gt.tensor[i])).toBeLessThan(1e-9);
    }
    for (let i = 0; i < 3; i++) {
      expect(relErr(report.principalMoments[i], gtEigen.values[i])).toBeLessThan(1e-9);
    }
  });
});
