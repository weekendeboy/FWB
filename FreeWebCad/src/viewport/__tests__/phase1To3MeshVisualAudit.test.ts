/**
 * Phase 1～3 維度四「視埠視覺」網格完整性、破面、法向與矩陣正交偏差審計
 * File: FreeWebCad/src/viewport/__tests__/phase1To3MeshVisualAudit.test.ts
 *
 * 審計憲法依據：
 * 1. docs/tasks/task-3.13-audit-viewport-visual-snapshot-mesh.md
 * 2. GEMINI.md 最高開發憲法（五大鐵律、三層網格分離、OCCTScope RAII 零洩漏）
 * 3. TESTING_CONSTITUTION.md（唯讀審計模式，真實取證，嚴禁修改業務代碼掩蓋缺陷）
 *
 * 檢測範圍：
 * - V-AUDIT-2：模型破面（Watertight Manifold / Half-Edge 裂縫）、退化三角形、索引邊界與三層網格對齊
 * - V-AUDIT-3：頂點法向量單位化、三角形繞序一致性（防翻轉黑面）、FreeCAD Z-up ⇄ Three.js Y-up 與草圖基底矩陣正交性
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from '../../workers/__tests__/helpers/loadRealOCCT';
import { tesselateShape } from '../../workers/cad/operations/tesselate';
import { OCCTScope } from '../../workers/cad/OCCTScope';
import { makeWireFaces } from '../../workers/cad/operations/makeWireFace';
import { makePrism } from '../../workers/cad/operations/makePrism';
import { makeFilletChamfer } from '../../workers/cad/operations/makeFilletChamfer';
import { OpenCascadeInstance } from '../../types/occ';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
  createSketchPlane,
} from '../../utils/sketchPlaneMath';
import {
  transformFreeCADToYUpPlacement,
  transformFreeCADToYUpPoint,
  transformFreeCADToYUpPayload,
} from '../../utils/datumPlanes';
import { Placement, Quaternion } from '../../types/math';
import { TopoSubShapeRef } from '../../types/tnp';
import { SketchEntity } from '../../types/sketch';

// =========================================================================
// 網格拓撲與幾何演算法檢測輔助函式
// =========================================================================

export interface HalfEdgeReport {
  isWatertight: boolean;
  totalTriangles: number;
  uniqueWeldedVertices: number;
  totalDirectedEdges: number;
  boundaryEdgeCount: number;
  nonManifoldEdgeCount: number;
  boundaryEdges: Array<{ u: number; v: number; p1: [number, number, number]; p2: [number, number, number] }>;
  nonManifoldEdges: Array<{ edgeKey: string; count: number }>;
}

/**
 * 空間容差頂點焊接與半邊結構水密流形檢測
 */
export function checkHalfEdgeWatertightness(
  payload: TransferableMeshPayload,
  tolerance = 1e-4
): HalfEdgeReport {
  const pos = payload.facePositions;
  const idx = payload.faceIndices;
  const numVertices = pos.length / 3;
  const numTriangles = idx.length / 3;

  if (numTriangles === 0) {
    return {
      isWatertight: true,
      totalTriangles: 0,
      uniqueWeldedVertices: 0,
      totalDirectedEdges: 0,
      boundaryEdgeCount: 0,
      nonManifoldEdgeCount: 0,
      boundaryEdges: [],
      nonManifoldEdges: [],
    };
  }

  // 1. 空間網格哈希焊接頂點
  const factor = 1 / tolerance;
  const vertexWeldedMap = new Int32Array(numVertices);
  const weldedPoints: [number, number, number][] = [];
  const grid = new Map<string, number[]>();

  const getCellKey = (gx: number, gy: number, gz: number) => `${gx},${gy},${gz}`;

  for (let i = 0; i < numVertices; i++) {
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];

    const gx = Math.floor(x * factor);
    const gy = Math.floor(y * factor);
    const gz = Math.floor(z * factor);

    let foundIndex = -1;

    // 搜尋相鄰 27 個單元格
    for (let dx = -1; dx <= 1 && foundIndex < 0; dx++) {
      for (let dy = -1; dy <= 1 && foundIndex < 0; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const key = getCellKey(gx + dx, gy + dy, gz + dz);
          const cell = grid.get(key);
          if (cell) {
            for (const candIdx of cell) {
              const [cx, cy, cz] = weldedPoints[candIdx];
              const distSq = (x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2;
              if (distSq <= tolerance * tolerance) {
                foundIndex = candIdx;
                break;
              }
            }
          }
          if (foundIndex >= 0) break;
        }
      }
    }

    if (foundIndex >= 0) {
      vertexWeldedMap[i] = foundIndex;
    } else {
      const newIdx = weldedPoints.length;
      weldedPoints.push([x, y, z]);
      vertexWeldedMap[i] = newIdx;

      const key = getCellKey(gx, gy, gz);
      let cell = grid.get(key);
      if (!cell) {
        cell = [];
        grid.set(key, cell);
      }
      cell.push(newIdx);
    }
  }

  // 2. 構建有向半邊與無向共邊計數
  const directedEdgeMap = new Map<string, number>();
  const undirectedEdgeMap = new Map<string, number>();

  const makeDirectedKey = (u: number, v: number) => `${u}->${v}`;
  const makeUndirectedKey = (u: number, v: number) => (u < v ? `${u}--${v}` : `${v}--${u}`);

  let validTriangles = 0;

  for (let t = 0; t < numTriangles; t++) {
    const i1 = idx[t * 3];
    const i2 = idx[t * 3 + 1];
    const i3 = idx[t * 3 + 2];

    const w1 = vertexWeldedMap[i1];
    const w2 = vertexWeldedMap[i2];
    const w3 = vertexWeldedMap[i3];

    // 退化三角形不計入流形拓撲
    if (w1 === w2 || w2 === w3 || w3 === w1) {
      continue;
    }
    validTriangles++;

    const edges: [number, number][] = [
      [w1, w2],
      [w2, w3],
      [w3, w1],
    ];

    for (const [u, v] of edges) {
      const dKey = makeDirectedKey(u, v);
      directedEdgeMap.set(dKey, (directedEdgeMap.get(dKey) ?? 0) + 1);

      const uKey = makeUndirectedKey(u, v);
      undirectedEdgeMap.set(uKey, (undirectedEdgeMap.get(uKey) ?? 0) + 1);
    }
  }

  // 3. 識別 Boundary Cracks (無反向邊) 與 Non-Manifold Edges (>2 個相鄰面或同向重複邊)
  const boundaryEdges: HalfEdgeReport['boundaryEdges'] = [];
  const nonManifoldEdges: HalfEdgeReport['nonManifoldEdges'] = [];

  for (const [dKey, count] of directedEdgeMap.entries()) {
    const [uStr, vStr] = dKey.split('->');
    const u = parseInt(uStr, 10);
    const v = parseInt(vStr, 10);
    const revKey = makeDirectedKey(v, u);
    const revCount = directedEdgeMap.get(revKey) ?? 0;

    if (count > revCount) {
      // 存在未成對的反向半邊（破口邊界裂縫）
      boundaryEdges.push({
        u,
        v,
        p1: weldedPoints[u],
        p2: weldedPoints[v],
      });
    }
  }

  for (const [uKey, count] of undirectedEdgeMap.entries()) {
    if (count > 2) {
      nonManifoldEdges.push({ edgeKey: uKey, count });
    }
  }

  const isWatertight = boundaryEdges.length === 0 && nonManifoldEdges.length === 0;

  return {
    isWatertight,
    totalTriangles: validTriangles,
    uniqueWeldedVertices: weldedPoints.length,
    totalDirectedEdges: directedEdgeMap.size,
    boundaryEdgeCount: boundaryEdges.length,
    nonManifoldEdgeCount: nonManifoldEdges.length,
    boundaryEdges,
    nonManifoldEdges,
  };
}

/**
 * 零退化三角形與頂點索引邊界檢測
 */
export function checkTrianglesAndIndices(
  payload: TransferableMeshPayload,
  minAreaTol = 1e-12
): {
  totalTriangles: number;
  degenerateCount: number;
  degenerateIndices: number[];
  minArea: number;
  maxArea: number;
  outOfBoundsCount: number;
  nanOrInfCount: number;
} {
  const pos = payload.facePositions;
  const idx = payload.faceIndices;
  const vertexCount = pos.length / 3;
  const totalTriangles = idx.length / 3;

  let degenerateCount = 0;
  const degenerateIndices: number[] = [];
  let minArea = Infinity;
  let maxArea = -Infinity;
  let outOfBoundsCount = 0;
  let nanOrInfCount = 0;

  for (let t = 0; t < totalTriangles; t++) {
    const i1 = idx[t * 3];
    const i2 = idx[t * 3 + 1];
    const i3 = idx[t * 3 + 2];

    if (
      i1 < 0 || i1 >= vertexCount ||
      i2 < 0 || i2 >= vertexCount ||
      i3 < 0 || i3 >= vertexCount
    ) {
      outOfBoundsCount++;
      continue;
    }

    const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
    const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
    const x3 = pos[i3 * 3], y3 = pos[i3 * 3 + 1], z3 = pos[i3 * 3 + 2];

    if (
      !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
      !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2) ||
      !Number.isFinite(x3) || !Number.isFinite(y3) || !Number.isFinite(z3)
    ) {
      nanOrInfCount++;
      continue;
    }

    // 向量叉積計算三角形面積
    const v12x = x2 - x1, v12y = y2 - y1, v12z = z2 - z1;
    const v13x = x3 - x1, v13y = y3 - y1, v13z = z3 - z1;

    const cx = v12y * v13z - v12z * v13y;
    const cy = v12z * v13x - v12x * v13z;
    const cz = v12x * v13y - v12y * v13x;

    const area = 0.5 * Math.hypot(cx, cy, cz);

    if (area < minArea) minArea = area;
    if (area > maxArea) maxArea = area;

    if (area <= minAreaTol) {
      degenerateCount++;
      degenerateIndices.push(t);
    }
  }

  return {
    totalTriangles,
    degenerateCount,
    degenerateIndices,
    minArea: minArea === Infinity ? 0 : minArea,
    maxArea: maxArea === -Infinity ? 0 : maxArea,
    outOfBoundsCount,
    nanOrInfCount,
  };
}

/**
 * 法向量正規化與三角形幾何繞序一致性檢測
 */
export function checkNormalsAndWindingConsistency(payload: TransferableMeshPayload): {
  totalVertices: number;
  totalTriangles: number;
  nonUnitNormalCount: number;
  nanNormalCount: number;
  invertedTriangleCount: number;
  invertedTriangleRatio: number;
} {
  const pos = payload.facePositions;
  const norm = payload.faceNormals;
  const idx = payload.faceIndices;

  const totalVertices = pos.length / 3;
  const totalTriangles = idx.length / 3;

  let nonUnitNormalCount = 0;
  let nanNormalCount = 0;

  for (let i = 0; i < totalVertices; i++) {
    const nx = norm[i * 3];
    const ny = norm[i * 3 + 1];
    const nz = norm[i * 3 + 2];

    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      nanNormalCount++;
      continue;
    }

    const len = Math.hypot(nx, ny, nz);
    if (Math.abs(len - 1.0) > 1e-3) {
      nonUnitNormalCount++;
    }
  }

  let invertedTriangleCount = 0;

  for (let t = 0; t < totalTriangles; t++) {
    const i1 = idx[t * 3];
    const i2 = idx[t * 3 + 1];
    const i3 = idx[t * 3 + 2];

    const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
    const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
    const x3 = pos[i3 * 3], y3 = pos[i3 * 3 + 1], z3 = pos[i3 * 3 + 2];

    // 幾何法向 n_geom = (v2 - v1) x (v3 - v1)
    const v12x = x2 - x1, v12y = y2 - y1, v12z = z2 - z1;
    const v13x = x3 - x1, v13y = y3 - y1, v13z = z3 - z1;

    const gnx = v12y * v13z - v12z * v13y;
    const gny = v12z * v13x - v12x * v13z;
    const gnz = v12x * v13y - v12y * v13x;

    const gLen = Math.hypot(gnx, gny, gnz);
    if (gLen < 1e-9) continue; // 略過極小退化面

    // 三頂點平均法向量
    const vnx = (norm[i1 * 3] + norm[i2 * 3] + norm[i3 * 3]) / 3;
    const vny = (norm[i1 * 3 + 1] + norm[i2 * 3 + 1] + norm[i3 * 3 + 1]) / 3;
    const vnz = (norm[i1 * 3 + 2] + norm[i2 * 3 + 2] + norm[i3 * 3 + 2]) / 3;

    const dot = gnx * vnx + gny * vny + gnz * vnz;
    if (dot < 0) {
      invertedTriangleCount++;
    }
  }

  return {
    totalVertices,
    totalTriangles,
    nonUnitNormalCount,
    nanNormalCount,
    invertedTriangleCount,
    invertedTriangleRatio: totalTriangles > 0 ? invertedTriangleCount / totalTriangles : 0,
  };
}

/**
 * 3x3 矩陣行列式值與正交性偏差分析
 */
export function analyzeMatrixOrthogonality(matrix: number[][]): {
  determinant: number;
  frobeniusDeviation: number;
  isRightHandedOrthogonal: boolean;
} {
  const m = matrix;
  // 行列式 det(M)
  const det =
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);

  // 計算 M^T * M
  const mt_m: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) {
        sum += m[k][r] * m[k][c]; // m^T[r][k] * m[k][c]
      }
      mt_m[r][c] = sum;
    }
  }

  // 計算 || M^T * M - I ||_F
  let frobSq = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const diff = mt_m[r][c] - (r === c ? 1 : 0);
      frobSq += diff * diff;
    }
  }
  const frobeniusDeviation = Math.sqrt(frobSq);
  const isRightHandedOrthogonal =
    Math.abs(det - 1.0) < 1e-5 && frobeniusDeviation < 1e-5;

  return {
    determinant: det,
    frobeniusDeviation,
    isRightHandedOrthogonal,
  };
}

/**
 * 四元數轉 3x3 旋轉矩陣
 */
export function quaternionToRotationMatrix(q: Quaternion): number[][] {
  const { x, y, z, w } = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;

  return [
    [1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)],
    [2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)],
    [2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)],
  ];
}

// =========================================================================
// 維度四測試套件本體
// =========================================================================

describe('Phase 1～3 維度四：視埠視覺、水密網格與矩陣偏差深度審計', () => {
  let oc: OpenCascadeInstance;

  // 載入真實 OCCT WASM 核心
  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  // -----------------------------------------------------------------------
  // V-AUDIT-2: 模型破面、Half-Edge Watertightness 與三層網格拓撲審計
  // -----------------------------------------------------------------------
  describe('V-AUDIT-2: 模型破面、Half-Edge Watertightness 與三層網格拓撲審計', () => {

    it('2.1 基礎封閉凸面實體 (10x10x10 Box) 水密半邊檢測：零破面、零非流形邊、零退化三角形', () => {
      const scope = new OCCTScope();
      try {
        const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
        const shape = mkBox.Shape();
        const payload = tesselateShape(oc, shape, 'feat-box');

        const report = checkHalfEdgeWatertightness(payload);
        expect(report.totalTriangles).toBe(12);
        expect(report.boundaryEdgeCount).toBe(0);
        expect(report.nonManifoldEdgeCount).toBe(0);
        expect(report.isWatertight).toBe(true);

        const degReport = checkTrianglesAndIndices(payload);
        expect(degReport.degenerateCount).toBe(0);
        expect(degReport.outOfBoundsCount).toBe(0);
        expect(degReport.nanOrInfCount).toBe(0);
        expect(degReport.minArea).toBeGreaterThan(0);
      } finally {
        scope.dispose();
      }
    });

    it('2.2 圓柱體曲面實體 (Cylinder r=10, h=30) 水密流形檢測：接縫無裂紋且法向無退化', () => {
      const scope = new OCCTScope();
      try {
        const mkCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(10, 30));
        const shape = mkCyl.Shape();
        const payload = tesselateShape(oc, shape, 'feat-cylinder');

        const report = checkHalfEdgeWatertightness(payload, 1e-3);
        expect(report.boundaryEdgeCount).toBe(0);
        expect(report.nonManifoldEdgeCount).toBe(0);
        expect(report.isWatertight).toBe(true);

        const degReport = checkTrianglesAndIndices(payload);
        expect(degReport.degenerateCount).toBe(0);
        expect(degReport.outOfBoundsCount).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('2.3 複合實體（帶貫穿孔立方體 Box with Hole）水密無破洞審計：內外邊界完全閉合', () => {
      const scope = new OCCTScope();
      try {
        const entities: SketchEntity[] = [
          { id: 'l1', type: 'LINE', start: { x: -20, y: -20 }, end: { x: 20, y: -20 }, isConstruction: false },
          { id: 'l2', type: 'LINE', start: { x: 20, y: -20 }, end: { x: 20, y: 20 }, isConstruction: false },
          { id: 'l3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: -20, y: 20 }, isConstruction: false },
          { id: 'l4', type: 'LINE', start: { x: -20, y: 20 }, end: { x: -20, y: -20 }, isConstruction: false },
          { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 8, isConstruction: false },
        ];

        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
        expect(faces.length).toBe(1);

        const solid = makePrism(
          oc,
          {
            profileShape: faces[0],
            normal: SKETCH_PLANE_FRONT.normal,
            depth: 25,
          },
          scope
        );

        const payload = tesselateShape(oc, solid, 'feat-box-with-hole');
        const report = checkHalfEdgeWatertightness(payload, 1e-3);

        // 貫穿孔本體為流形封閉實體，不應存在單向懸空邊界破洞
        expect(report.boundaryEdgeCount).toBe(0);
        expect(report.nonManifoldEdgeCount).toBe(0);
        expect(report.isWatertight).toBe(true);

        const degReport = checkTrianglesAndIndices(payload);
        expect(degReport.outOfBoundsCount).toBe(0);
        expect(degReport.nanOrInfCount).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('2.4 圓角實體 (Filleted Box) 邊界拓撲審計：圓弧過渡面與相鄰平面水密銜接', () => {
      const scope = new OCCTScope();
      try {
        const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(30, 30, 30));
        const boxShape = mkBox.Shape();

        const targetEdgeRef: TopoSubShapeRef = {
          persistentId: 'box:Edge:0',
          sourceFeatureId: 'box',
          subType: 'EDGE',
          localIndex: 0,
          fingerprint: { areaOrLength: 30, centroid: { x: 15, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
        };

        const filletedShape = makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: boxShape,
            radius: 3,
            targetEdges: [targetEdgeRef],
          },
          scope
        );

        expect(filletedShape).toBeDefined();
        expect(filletedShape.IsNull()).toBe(false);

        const payload = tesselateShape(oc, filletedShape, 'feat-fillet');
        const report = checkHalfEdgeWatertightness(payload, 1e-3);
        expect(report.boundaryEdgeCount).toBe(0);
        expect(report.nonManifoldEdgeCount).toBe(0);
        expect(report.isWatertight).toBe(true);
      } finally {
        scope.dispose();
      }
    });

    it('2.5 Face / Edge / Vertex 三層空間對齊審計：邊線端點與曲面邊界偏差小於線性弦高公差', () => {
      const scope = new OCCTScope();
      try {
        // A. 驗證 Box: 所有邊線端點與頂點均精準對齊於 Face 三角頂點
        const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(20, 20, 20));
        const boxPayload = tesselateShape(oc, mkBox.Shape(), 'feat-box-align');

        const boxVertPos = boxPayload.vertexPositions;
        const boxEdgePos = boxPayload.edgePositions;
        const boxFacePos = boxPayload.facePositions;

        for (let v = 0; v < boxVertPos.length / 3; v++) {
          const vx = boxVertPos[v * 3];
          const vy = boxVertPos[v * 3 + 1];
          const vz = boxVertPos[v * 3 + 2];

          let minFaceDist = Infinity;
          for (let f = 0; f < boxFacePos.length / 3; f++) {
            const fx = boxFacePos[f * 3];
            const fy = boxFacePos[f * 3 + 1];
            const fz = boxFacePos[f * 3 + 2];
            const d = Math.hypot(vx - fx, vy - fy, vz - fz);
            if (d < minFaceDist) minFaceDist = d;
          }
          expect(minFaceDist).toBeLessThanOrEqual(1e-4);
        }

        expect(boxEdgePos.length).toBeGreaterThan(0);
        for (let e = 0; e < boxEdgePos.length / 3; e++) {
          const ex = boxEdgePos[e * 3];
          const ey = boxEdgePos[e * 3 + 1];
          const ez = boxEdgePos[e * 3 + 2];
          let minFaceDist = Infinity;
          for (let f = 0; f < boxFacePos.length / 3; f++) {
            const fx = boxFacePos[f * 3];
            const fy = boxFacePos[f * 3 + 1];
            const fz = boxFacePos[f * 3 + 2];
            const d = Math.hypot(ex - fx, ey - fy, ez - fz);
            if (d < minFaceDist) minFaceDist = d;
          }
          expect(minFaceDist).toBeLessThanOrEqual(1e-4);
        }

        // B. 驗證 Cylinder: 所有邊界離散採樣點嚴格座落於底/頂面 (z=0 或 z=h) 且半徑偏差小於 1e-4
        const mkCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(15, 25));
        const cylPayload = tesselateShape(oc, mkCyl.Shape(), 'feat-cyl-align', 0.1);

        const cylEdgePos = cylPayload.edgePositions;
        for (let e = 0; e < cylEdgePos.length / 3; e++) {
          const ex = cylEdgePos[e * 3];
          const ey = cylEdgePos[e * 3 + 1];
          const ez = cylEdgePos[e * 3 + 2];

          // 邊線點必須位於底面 z=0 或頂面 z=25 或圓柱母線
          const r = Math.hypot(ex, ey);
          expect(Math.abs(r - 15)).toBeLessThanOrEqual(1e-4);
          expect(ez >= -1e-4 && ez <= 25 + 1e-4).toBe(true);
        }

        // C. 驗證大半徑圓弧/圓柱體 (R=100) 邊線離散步長依弦高差自我適應提升 (P13-VIS-03)
        // 在 R=100, linDeflection=0.1 時，segments 應自動提升 (71 段 > 24 段)，消除與三角面脫節裂紋
        const mkBigCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(100, 50));
        const bigCylPayload = tesselateShape(oc, mkBigCyl.Shape(), 'feat-big-cyl-adaptive', 0.1);
        const bigEdgePos = bigCylPayload.edgePositions;
        const bigEdgeIdMap = bigCylPayload.edgeIdMap;

        // 計算各邊線的離散線段數
        const edgeSegmentCounts = new Map<number, number>();
        for (let i = 0; i < bigEdgeIdMap.length; i++) {
          const eId = bigEdgeIdMap[i];
          edgeSegmentCounts.set(eId, (edgeSegmentCounts.get(eId) ?? 0) + 1);
        }

        // 圓柱體上下兩個圓形邊線的取樣段數應大於 24 (理論值為 71 段)
        const circularEdgeSegments = Array.from(edgeSegmentCounts.values()).filter((cnt) => cnt > 1);
        expect(circularEdgeSegments.length).toBeGreaterThanOrEqual(2);
        for (const segCount of circularEdgeSegments) {
          expect(segCount).toBeGreaterThan(24);
          expect(segCount).toBeLessThanOrEqual(256);
        }

        // 驗證圓形邊線上所有採樣點半徑誤差小於 1e-4
        for (let e = 0; e < bigEdgePos.length / 3; e++) {
          const bx = bigEdgePos[e * 3];
          const by = bigEdgePos[e * 3 + 1];
          const bz = bigEdgePos[e * 3 + 2];
          const br = Math.hypot(bx, by);
          expect(Math.abs(br - 100)).toBeLessThanOrEqual(1e-4);
          expect(bz >= -1e-4 && bz <= 50 + 1e-4).toBe(true);
        }
      } finally {
        scope.dispose();
      }
    });

    it('2.6 旋轉實體 (Revolve 360° Torus / Revolved Solid) 縫合處水密檢測：360度封閉接縫無縫隙破面', () => {
      const scope = new OCCTScope();
      try {
        const mkTorus = scope.track(new (oc as any).BRepPrimAPI_MakeTorus_1(20, 5));
        const torusShape = mkTorus.Shape();
        const payload = tesselateShape(oc, torusShape, 'feat-torus');

        const report = checkHalfEdgeWatertightness(payload, 1e-3);
        expect(report.boundaryEdgeCount).toBe(0);
        expect(report.nonManifoldEdgeCount).toBe(0);
        expect(report.isWatertight).toBe(true);

        const normReport = checkNormalsAndWindingConsistency(payload);
        expect(normReport.invertedTriangleCount).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('2.7 transformFreeCADToYUpPayload 網格座標轉換後水密性與法向繞序保真審計', () => {
      const scope = new OCCTScope();
      try {
        const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(20, 30, 40));
        const rawPayload = tesselateShape(oc, mkBox.Shape(), 'feat-box-zup');

        // 套用 FreeCAD Z-up -> Y-up 網格轉換
        const yupPayload = transformFreeCADToYUpPayload(rawPayload);

        // 驗證轉換後水密性維持
        const report = checkHalfEdgeWatertightness(yupPayload, 1e-4);
        expect(report.isWatertight).toBe(true);
        expect(report.boundaryEdgeCount).toBe(0);

        // 驗證轉換後法向單位化與繞序維持 (無黑斑)
        const normReport = checkNormalsAndWindingConsistency(yupPayload);
        expect(normReport.nonUnitNormalCount).toBe(0);
        expect(normReport.invertedTriangleCount).toBe(0);

        // 驗證包圍盒 Y-up 轉換：高度由 Z 軸轉移至 Y 軸
        expect(yupPayload.boundingBox.min.x).toBeCloseTo(0, 4);
        expect(yupPayload.boundingBox.max.x).toBeCloseTo(20, 4);
        expect(yupPayload.boundingBox.min.y).toBeCloseTo(0, 4);
        expect(yupPayload.boundingBox.max.y).toBeCloseTo(40, 4);
        expect(yupPayload.boundingBox.min.z).toBeCloseTo(-30, 4);
        expect(yupPayload.boundingBox.max.z).toBeCloseTo(0, 4);
      } finally {
        scope.dispose();
      }
    });

  });
  // -----------------------------------------------------------------------
  describe('V-AUDIT-3: 法向量一致性與 Z-up ⇄ Y-up 矩陣偏差審計', () => {

    it('3.1 法向量單位化與非空檢測：全頂點法向模長為 1.0 且無 NaN/Infinity', () => {
      const scope = new OCCTScope();
      try {
        const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(20, 20, 20));
        const shape = mkBox.Shape();
        const payload = tesselateShape(oc, shape, 'feat-box-normals');

        const normReport = checkNormalsAndWindingConsistency(payload);
        expect(normReport.nanNormalCount).toBe(0);
        expect(normReport.nonUnitNormalCount).toBe(0);
        expect(normReport.totalVertices).toBeGreaterThan(0);
      } finally {
        scope.dispose();
      }
    });

    it('3.2 三角形繞序與頂點法向一致性檢測：零翻轉黑斑 (n_geom · n_vertex > 0)', () => {
      const scope = new OCCTScope();
      try {
        const mkCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(12, 25));
        const shape = mkCyl.Shape();
        const payload = tesselateShape(oc, shape, 'feat-cyl-winding');

        const normReport = checkNormalsAndWindingConsistency(payload);
        expect(normReport.invertedTriangleCount).toBe(0);
        expect(normReport.invertedTriangleRatio).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('3.3 負布林特徵（Pocket 切除凹槽）內表面法向朝向檢測：內凹曲面法向量無逆轉', () => {
      const scope = new OCCTScope();
      try {
        const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(50, 50, 20));
        const box = mkBox.Shape();
        const mkInner = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(20, 20, 15));
        const inner = mkInner.Shape();

        // 平移 inner 至 (15, 15, 10) 形成頂部開口凹槽
        const trsf = scope.track(new oc.gp_Trsf_1());
        trsf.SetTranslation_1(scope.track(new oc.gp_Vec_4(15, 15, 10)));
        const bRepTrsf = scope.track(new oc.BRepBuilderAPI_Transform_2(inner, trsf, true));
        const translatedInner = bRepTrsf.Shape();

        const cut = scope.track(new (oc as any).BRepAlgoAPI_Cut_3(box, translatedInner));
        cut.Build();
        expect(cut.IsDone()).toBe(true);

        const payload = tesselateShape(oc, cut.Shape(), 'feat-pocket-normals');
        const normReport = checkNormalsAndWindingConsistency(payload);
        expect(normReport.invertedTriangleCount).toBe(0);
      } finally {
        scope.dispose();
      }
    });

    it('3.4 FreeCAD Z-up 轉 Three.js Y-up 固定變換矩陣 C 正交性審計：det(C) = +1, ||C^T C - I||_F = 0', () => {
      // 依據 docs/ARCHITECTURE_MAPPING.md 2.82 節：
      // (x, y, z) -> (x, z, -y)
      // C = [ [1, 0, 0], [0, 0, 1], [0, -1, 0] ]
      const C: number[][] = [
        [1, 0, 0],
        [0, 0, 1],
        [0, -1, 0],
      ];

      const report = analyzeMatrixOrthogonality(C);
      expect(report.determinant).toBeCloseTo(1.0, 6);
      expect(report.frobeniusDeviation).toBeCloseTo(0.0, 6);
      expect(report.isRightHandedOrthogonal).toBe(true);

      // 驗證點轉換函式與矩陣運算完全等價
      const p = { x: 12.5, y: -34.2, z: 56.8 };
      const ptTransformed = transformFreeCADToYUpPoint(p);
      expect(ptTransformed.x).toBeCloseTo(12.5, 6);
      expect(ptTransformed.y).toBeCloseTo(56.8, 6);
      expect(ptTransformed.z).toBeCloseTo(34.2, 6);
    });

    it('3.5 預設三大基準面正交基底 [u, v, n] 矩陣審計：det([u, v, n]) = +1 且嚴格右手系', () => {
      const planes = [SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SKETCH_PLANE_RIGHT];

      for (const plane of planes) {
        // 矩陣以 [u, v, n] 為行向量
        const mat = [
          [plane.xDir.x, plane.yDir.x, plane.normal.x],
          [plane.xDir.y, plane.yDir.y, plane.normal.y],
          [plane.xDir.z, plane.yDir.z, plane.normal.z],
        ];

        const report = analyzeMatrixOrthogonality(mat);
        expect(report.determinant).toBeCloseTo(1.0, 6);
        expect(report.frobeniusDeviation).toBeCloseTo(0.0, 6);
        expect(report.isRightHandedOrthogonal).toBe(true);

        // 驗證 u x v = n
        const crossUXV = {
          x: plane.xDir.y * plane.yDir.z - plane.xDir.z * plane.yDir.y,
          y: plane.xDir.z * plane.yDir.x - plane.xDir.x * plane.yDir.z,
          z: plane.xDir.x * plane.yDir.y - plane.xDir.y * plane.yDir.x,
        };
        expect(crossUXV.x).toBeCloseTo(plane.normal.x, 6);
        expect(crossUXV.y).toBeCloseTo(plane.normal.y, 6);
        expect(crossUXV.z).toBeCloseTo(plane.normal.z, 6);
      }
    });

    it('3.6 任意法向自訂基準面 createSketchPlane 正交性審計：隨機法向基底矩陣 det = +1 且正交', () => {
      const testNormals = [
        { x: 1, y: 1, z: 1 },
        { x: -0.5, y: 0.8, z: 0.3 },
        { x: 0, y: 1, z: 0 },
        { x: 0, y: 0, z: -1 },
        { x: 0.7071, y: 0, z: 0.7071 },
      ];

      for (const rawNormal of testNormals) {
        const plane = createSketchPlane({ x: 0, y: 0, z: 0 }, rawNormal);
        const mat = [
          [plane.xDir.x, plane.yDir.x, plane.normal.x],
          [plane.xDir.y, plane.yDir.y, plane.normal.y],
          [plane.xDir.z, plane.yDir.z, plane.normal.z],
        ];

        const report = analyzeMatrixOrthogonality(mat);
        expect(report.determinant).toBeCloseTo(1.0, 5);
        expect(report.frobeniusDeviation).toBeCloseTo(0.0, 5);
        expect(report.isRightHandedOrthogonal).toBe(true);
      }
    });

    it('3.7 FCStd Placement 四元數轉換 transformFreeCADToYUpPlacement 正交性與保距性審計', () => {
      // 測試不同 FreeCAD 原始姿態四元數
      const samplePlacements: Placement[] = [
        { position: { x: 10, y: 20, z: 30 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0.5, y: 0.5, z: 0.5, w: 0.5 } },
        { position: { x: -5, y: 15, z: 25 }, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } },
      ];

      for (const plc of samplePlacements) {
        const converted = transformFreeCADToYUpPlacement(plc);
        const rotMat = quaternionToRotationMatrix(converted.rotation);

        const report = analyzeMatrixOrthogonality(rotMat);
        expect(report.determinant).toBeCloseTo(1.0, 5);
        expect(report.frobeniusDeviation).toBeCloseTo(0.0, 5);
        expect(report.isRightHandedOrthogonal).toBe(true);
      }
    });

  });

});
