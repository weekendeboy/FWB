/**
 * 純 TypeScript 組合件質量特性與平行軸慣性張量合成器 (Huygens-Steiner)
 * File: FreeWebCad/src/utils/assemblyMassProperties.ts
 *
 * I_asm = Σ [ R_i * (ρ_i * I_p(i),0) * R_i^T + m_i * (||d_i||^2 * I_3 - d_i * d_i^T) ]
 * 並以 3x3 對稱 Jacobi 特徵分解輸出主慣性矩與主慣性軸。
 */

import type {
  AssemblyComponentInstance,
  AssemblyMassPropertiesReport,
  AssemblyPartPrototype,
} from '../types/assembly';
import type { Vector3D } from '../types/math';

export const MATERIAL_DENSITY_PRESETS = {
  STEEL: { label: '碳鋼 (Steel)', densityKgPerMm3: 7.85e-6 },
  ALUMINUM_6061: { label: '鋁合金 6061 (Al)', densityKgPerMm3: 2.7e-6 },
  BRASS: { label: '黃銅 (Brass)', densityKgPerMm3: 8.5e-6 },
  ABS: { label: 'ABS 塑膠', densityKgPerMm3: 1.04e-6 },
} as const;

type Mat3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

function extractRotationMat3(m: number[]): Mat3 {
  // Column-major 4x4 -> Row-major 3x3
  return [
    m[0], m[4], m[8],
    m[1], m[5], m[9],
    m[2], m[6], m[10],
  ];
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function transposeMat3(a: Mat3): Mat3 {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}

/**
 * 3x3 對稱矩陣 Jacobi 特徵分解，輸出升冪主慣性矩與正交主軸
 */
export function jacobiEigenSymmetric3x3(mat: Mat3): {
  values: [number, number, number];
  vectors: [Vector3D, Vector3D, Vector3D];
} {
  const A = [
    [mat[0], mat[1], mat[2]],
    [mat[3], mat[4], mat[5]],
    [mat[6], mat[7], mat[8]],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let iter = 0; iter < 50; iter++) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > maxOff) {
      maxOff = Math.abs(A[0][2]);
      p = 0;
      q = 2;
    }
    if (Math.abs(A[1][2]) > maxOff) {
      maxOff = Math.abs(A[1][2]);
      p = 1;
      q = 2;
    }
    if (maxOff < 1e-14) break;

    const diff = A[q][q] - A[p][p];
    const apq = A[p][q];
    const phi =
      Math.abs(diff) < 1e-15
        ? Math.sign(apq) * (Math.PI / 4)
        : 0.5 * Math.atan2(2 * apq, diff);
    const c = Math.cos(phi);
    const s = Math.sin(phi);

    // Rotate A
    for (let k = 0; k < 3; k++) {
      if (k !== p && k !== q) {
        const akp = A[k][p];
        const akq = A[k][q];
        A[k][p] = A[p][k] = c * akp - s * akq;
        A[k][q] = A[q][k] = s * akp + c * akq;
      }
    }
    const app = A[p][p];
    const aqq = A[q][q];
    A[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    A[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    A[p][q] = A[q][p] = 0;

    // Accumulate eigenvectors
    for (let k = 0; k < 3; k++) {
      const vkp = V[k][p];
      const vkq = V[k][q];
      V[k][p] = c * vkp - s * vkq;
      V[k][q] = s * vkp + c * vkq;
    }
  }

  const pairs = [0, 1, 2]
    .map((idx) => ({
      val: A[idx][idx],
      vec: { x: V[0][idx], y: V[1][idx], z: V[2][idx] } as Vector3D,
    }))
    .sort((a, b) => a.val - b.val);

  return {
    values: [pairs[0].val, pairs[1].val, pairs[2].val],
    vectors: [pairs[0].vec, pairs[1].vec, pairs[2].vec],
  };
}

/**
 * 合成組合件總質量、表面積、合成質心、平行軸慣性張量與主慣性矩
 */
export function computeAssemblyMassProperties(
  instances: AssemblyComponentInstance[],
  prototypes: Record<string, AssemblyPartPrototype>,
  defaultDensityKgPerMm3: number = MATERIAL_DENSITY_PRESETS.STEEL.densityKgPerMm3
): AssemblyMassPropertiesReport {
  let totalMass = 0;
  let totalVolume = 0;
  let totalSurfaceArea = 0;
  let weightedComX = 0;
  let weightedComY = 0;
  let weightedComZ = 0;

  interface BodyTerm {
    mass: number;
    worldCom: Vector3D;
    R: Mat3;
    localTensor: Mat3;
  }
  const terms: BodyTerm[] = [];
  const skippedInstanceIds: string[] = [];

  for (const inst of instances) {
    if (inst.isSuppressed) {
      skippedInstanceIds.push(inst.instanceId);
      continue;
    }
    const hash = inst.contentHash ?? inst.partDocumentId;
    const proto = prototypes[hash];
    const lp = proto?.localMassProps;
    if (!lp || lp.volume <= 0) {
      skippedInstanceIds.push(inst.instanceId);
      continue;
    }

    const rho = inst.densityKgPerMm3 ?? defaultDensityKgPerMm3;
    const mass = rho * lp.volume;
    const m = inst.transformMatrix;
    const R = extractRotationMat3(m);
    const c = lp.localCenterOfMass;
    const worldCom: Vector3D = {
      x: R[0] * c.x + R[1] * c.y + R[2] * c.z + m[12],
      y: R[3] * c.x + R[4] * c.y + R[5] * c.z + m[13],
      z: R[6] * c.x + R[7] * c.y + R[8] * c.z + m[14],
    };

    const [ixx, iyy, izz, ixy, ixz, iyz] = lp.unitInertiaTensor;
    const localTensor: Mat3 = [
      rho * ixx, rho * ixy, rho * ixz,
      rho * ixy, rho * iyy, rho * iyz,
      rho * ixz, rho * iyz, rho * izz,
    ];

    totalMass += mass;
    totalVolume += lp.volume;
    totalSurfaceArea += lp.surfaceArea;
    weightedComX += mass * worldCom.x;
    weightedComY += mass * worldCom.y;
    weightedComZ += mass * worldCom.z;
    terms.push({ mass, worldCom, R, localTensor });
  }

  if (totalMass <= 0 || terms.length === 0) {
    return {
      totalMassKg: 0,
      totalVolumeMm3: 0,
      totalSurfaceAreaMm2: 0,
      centerOfMassMm: { x: 0, y: 0, z: 0 },
      inertiaTensorAtCom: [0, 0, 0, 0, 0, 0],
      principalMoments: [0, 0, 0],
      principalAxes: [
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
        { x: 0, y: 0, z: 1 },
      ],
      includedInstanceCount: 0,
      skippedInstanceIds,
    };
  }

  const com: Vector3D = {
    x: weightedComX / totalMass,
    y: weightedComY / totalMass,
    z: weightedComZ / totalMass,
  };

  let Ixx = 0;
  let Iyy = 0;
  let Izz = 0;
  let Ixy = 0;
  let Ixz = 0;
  let Iyz = 0;

  for (const term of terms) {
    // Rotate local inertia tensor into world frame: R * I_local * R^T
    const Irot = mulMat3(mulMat3(term.R, term.localTensor), transposeMat3(term.R));
    // Parallel-axis shift: m * (||d||^2 * I3 - d * d^T)
    const dx = term.worldCom.x - com.x;
    const dy = term.worldCom.y - com.y;
    const dz = term.worldCom.z - com.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    const m = term.mass;

    Ixx += Irot[0] + m * (dSq - dx * dx);
    Iyy += Irot[4] + m * (dSq - dy * dy);
    Izz += Irot[8] + m * (dSq - dz * dz);
    Ixy += Irot[1] - m * dx * dy;
    Ixz += Irot[2] - m * dx * dz;
    Iyz += Irot[5] - m * dy * dz;
  }

  const fullTensor: Mat3 = [
    Ixx, Ixy, Ixz,
    Ixy, Iyy, Iyz,
    Ixz, Iyz, Izz,
  ];
  const eigen = jacobiEigenSymmetric3x3(fullTensor);

  return {
    totalMassKg: totalMass,
    totalVolumeMm3: totalVolume,
    totalSurfaceAreaMm2: totalSurfaceArea,
    centerOfMassMm: com,
    inertiaTensorAtCom: [Ixx, Iyy, Izz, Ixy, Ixz, Iyz],
    principalMoments: eigen.values,
    principalAxes: eigen.vectors,
    includedInstanceCount: terms.length,
    skippedInstanceIds,
  };
}
