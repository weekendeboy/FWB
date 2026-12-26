/**
 * Sprint 6A S6A-6 綜合真實 OCCT 驗收測試套件（M01–M03 + WASM 記憶體零洩漏）
 * File: FreeWebCad/src/workers/__tests__/meshWatertightAndBinaryStl.occt.test.ts
 *
 * 涵蓋：
 * 1. M01（共邊與內環）：含內孔薄壁、狹長面、圓柱接縫與銳角試件；
 *    - 驗證原生模型與 STEP 往返、粗 / 細兩種細分精度；
 *    - 驗證遺漏面、非預期開邊、非流形邊、反向三角形、退化三角形皆為 0；
 *    - 驗證內孔保持貫通、銳角法向分離、薄壁兩側位置保留；
 *    - 驗證注入／構造缺陷時品質診斷精確回指原拓撲面索引。
 * 2. M02（整件與單體二進位 STL 獨立解析）：
 *    - 雙實體 A（3000 mm³）、B（4000 mm³）整件與單體匯出；
 *    - 以獨立 DataView 解析 Float32 位元組，驗證 N > 0、byteLength === 84 + 50 * N、
 *      A/B >= 12 片、有號體積誤差 < 1 mm³、minNormalDot > 0.999、整件雙連通實體。
 * 3. M03（損壞／空檔／過期／開放曲面攔截）：
 *    - 84-byte 空檔、缺一片、反繞序、Float32 量化後退化、過期版本、純開放曲面；
 *    - 整件與單體匯出入口皆拒絕並回報明確原因；
 *    - 確認底層 writeBinaryStlFromPayloads([]) 空陣列單元契約仍通過；
 *    - 修正後重新匯出通過完整 M02 結構檢查。
 * 4. WASM 記憶體零洩漏：暖機後連續多輪執行細分、缺陷檢查與 STL 匯出（含正常與拒絕路徑），
 *    斷言 HEAPU8.byteLength 增量 === 0 bytes。
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry, shapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  tesselateShape,
  inspectMeshQuality,
  buildSubShapeIndex,
  countFaceWires,
  type SubShapeIndex,
} from '../cad/operations/tesselate';
import type { FaceMeshData } from '../cad/operations/tessellation/triangulationCleaner';
import {
  exportStlFromDoc,
  exportValidatedStlFromShapes,
  verifyAndTesselateShapeForStl,
  writeBinaryStlFromPayloads,
  StlExportValidationError,
} from '../cad/io/stlWriter';
import {
  validateBinaryStlBuffer,
  hasExportableSolid,
} from '../cad/io/stlValidation';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { readStepStreamWithHealing } from '../cad/io/stepReader';
import { buildMakeShape } from '../cad/occtCompat';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopLoc_Location,
  Handle_Poly_Triangulation,
  Poly_Triangulation,
  Poly_Triangle,
  gp_Pnt,
  gp_Trsf,
} from '../../types/occ';
import type { DocumentTree } from '../../types/document';
import type { FeatureNode, SketchFeature } from '../../types/features';
import type { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

// ============================================================================
// 通用幾何量測、獨立 DataView STL 解析與文件建構工具（100% Strict TS）
// ============================================================================

interface BoxBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

interface ParsedStlShellSummary {
  shellIndex: number;
  triangleCount: number;
  signedVolumeMm3: number;
  bounds: BoxBounds;
}

interface IndependentStlParseResult {
  triangleCount: number;
  byteLength: number;
  expectedByteLength: number;
  signedVolumeMm3: number;
  minNormalDot: number;
  maxNormalDot: number;
  degenerateCount: number;
  nonFiniteCount: number;
  shellCount: number;
  shells: ParsedStlShellSummary[];
  openEdgeCount: number;
  nonManifoldEdgeCount: number;
  sameDirectionEdgeCount: number;
}

function getWasmHeapByteLength(oc: OpenCascadeInstance): number {
  return (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
}

function computeShapeBounds(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): BoxBounds {
  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bnd, false);
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());
  return {
    minX: cMin.X(),
    minY: cMin.Y(),
    minZ: cMin.Z(),
    maxX: cMax.X(),
    maxY: cMax.Y(),
    maxZ: cMax.Z(),
  };
}

function measureExactVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return props.Mass();
}

function checkBRepValid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  const checker = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return checker.IsValid_1(shape);
}

/**
 * 獨立於 stlValidation.ts 之外的 DataView Float32 Binary STL 解析器，
 * 逐面從 raw bytes 讀出法向與 3 個頂點、驗證 byteLength === 84 + 50 * N、
 * 計算散度體積、最小法向點積、流形邊與連通殼層。
 */
function parseBinaryStlIndependently(buffer: ArrayBuffer): IndependentStlParseResult {
  const byteLength = buffer.byteLength;
  expect(byteLength).toBeGreaterThanOrEqual(84);
  const view = new DataView(buffer);
  const triangleCount = view.getUint32(80, true);
  const expectedByteLength = 84 + 50 * triangleCount;
  expect(byteLength).toBe(expectedByteLength);

  const vertKeyMap = new Map<string, number>();
  const vxList: number[] = [];
  const vyList: number[] = [];
  const vzList: number[] = [];

  const getVid = (x: number, y: number, z: number): number => {
    const nx = x === 0 ? 0 : x;
    const ny = y === 0 ? 0 : y;
    const nz = z === 0 ? 0 : z;
    const key = `${nx},${ny},${nz}`;
    const found = vertKeyMap.get(key);
    if (found !== undefined) return found;
    const id = vxList.length;
    vertKeyMap.set(key, id);
    vxList.push(nx);
    vyList.push(ny);
    vzList.push(nz);
    return id;
  };

  const triV0 = new Int32Array(triangleCount);
  const triV1 = new Int32Array(triangleCount);
  const triV2 = new Int32Array(triangleCount);

  let signedVol6 = 0;
  let minNormalDot = 1;
  let maxNormalDot = -1;
  let degenerateCount = 0;
  let nonFiniteCount = 0;
  let offset = 84;

  for (let t = 0; t < triangleCount; t++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);

    const v1x = view.getFloat32(offset + 12, true);
    const v1y = view.getFloat32(offset + 16, true);
    const v1z = view.getFloat32(offset + 20, true);

    const v2x = view.getFloat32(offset + 24, true);
    const v2y = view.getFloat32(offset + 28, true);
    const v2z = view.getFloat32(offset + 32, true);

    const v3x = view.getFloat32(offset + 36, true);
    const v3y = view.getFloat32(offset + 40, true);
    const v3z = view.getFloat32(offset + 44, true);

    offset += 50;

    const coords = [nx, ny, nz, v1x, v1y, v1z, v2x, v2y, v2z, v3x, v3y, v3z];
    for (const c of coords) {
      if (!Number.isFinite(c)) nonFiniteCount++;
    }

    const vid0 = getVid(v1x, v1y, v1z);
    const vid1 = getVid(v2x, v2y, v2z);
    const vid2 = getVid(v3x, v3y, v3z);
    triV0[t] = vid0;
    triV1[t] = vid1;
    triV2[t] = vid2;

    const ax = v2x - v1x;
    const ay = v2y - v1y;
    const az = v2z - v1z;
    const bx = v3x - v1x;
    const by = v3y - v1y;
    const bz = v3z - v1z;
    const fx = ay * bz - az * by;
    const fy = az * bx - ax * bz;
    const fz = ax * by - ay * bx;
    const fLen = Math.hypot(fx, fy, fz);
    const nLen = Math.hypot(nx, ny, nz);

    if (vid0 === vid1 || vid1 === vid2 || vid2 === vid0 || fLen <= 1e-12) {
      degenerateCount++;
    } else if (nLen > 1e-9) {
      const dot = (nx * fx + ny * fy + nz * fz) / (nLen * fLen);
      if (dot < minNormalDot) minNormalDot = dot;
      if (dot > maxNormalDot) maxNormalDot = dot;
    } else {
      minNormalDot = 0;
    }

    const v2xv3x = v2y * v3z - v2z * v3y;
    const v2xv3y = v2z * v3x - v2x * v3z;
    const v2xv3z = v2x * v3y - v2y * v3x;
    signedVol6 += v1x * v2xv3x + v1y * v2xv3y + v1z * v2xv3z;
  }

  // 邊配對與流形統計
  const directedEdgeMap = new Map<string, { fwd: number; bwd: number }>();
  const addDirEdge = (a: number, b: number): void => {
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    const key = `${u}:${v}`;
    let rec = directedEdgeMap.get(key);
    if (!rec) {
      rec = { fwd: 0, bwd: 0 };
      directedEdgeMap.set(key, rec);
    }
    if (a < b) rec.fwd++;
    else rec.bwd++;
  };
  for (let t = 0; t < triangleCount; t++) {
    addDirEdge(triV0[t], triV1[t]);
    addDirEdge(triV1[t], triV2[t]);
    addDirEdge(triV2[t], triV0[t]);
  }
  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let sameDirectionEdgeCount = 0;
  for (const rec of directedEdgeMap.values()) {
    const uses = rec.fwd + rec.bwd;
    if (uses === 1) openEdgeCount++;
    else if (uses > 2) nonManifoldEdgeCount++;
    else if (rec.fwd !== 1 || rec.bwd !== 1) sameDirectionEdgeCount++;
  }

  // Union-Find 獨立計算連通殼層
  const nVerts = vxList.length;
  const parent = new Int32Array(nVerts);
  for (let i = 0; i < nVerts; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (c !== r) {
      const n = parent[c];
      parent[c] = r;
      c = n;
    }
    return r;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let t = 0; t < triangleCount; t++) {
    unite(triV0[t], triV1[t]);
    unite(triV1[t], triV2[t]);
  }

  const rootToShell = new Map<number, number>();
  const shells: ParsedStlShellSummary[] = [];
  const shellVol6: number[] = [];

  for (let t = 0; t < triangleCount; t++) {
    const r = find(triV0[t]);
    let sIdx = rootToShell.get(r);
    if (sIdx === undefined) {
      sIdx = shells.length;
      rootToShell.set(r, sIdx);
      shells.push({
        shellIndex: sIdx,
        triangleCount: 0,
        signedVolumeMm3: 0,
        bounds: {
          minX: Infinity,
          minY: Infinity,
          minZ: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          maxZ: -Infinity,
        },
      });
      shellVol6.push(0);
    }

    const shell = shells[sIdx];
    shell.triangleCount++;
    const ids = [triV0[t], triV1[t], triV2[t]];
    for (const id of ids) {
      const x = vxList[id];
      const y = vyList[id];
      const z = vzList[id];
      if (x < shell.bounds.minX) shell.bounds.minX = x;
      if (y < shell.bounds.minY) shell.bounds.minY = y;
      if (z < shell.bounds.minZ) shell.bounds.minZ = z;
      if (x > shell.bounds.maxX) shell.bounds.maxX = x;
      if (y > shell.bounds.maxY) shell.bounds.maxY = y;
      if (z > shell.bounds.maxZ) shell.bounds.maxZ = z;
    }

    const p0x = vxList[ids[0]];
    const p0y = vyList[ids[0]];
    const p0z = vzList[ids[0]];
    const p1x = vxList[ids[1]];
    const p1y = vyList[ids[1]];
    const p1z = vzList[ids[1]];
    const p2x = vxList[ids[2]];
    const p2y = vyList[ids[2]];
    const p2z = vzList[ids[2]];
    const cX = p1y * p2z - p1z * p2y;
    const cY = p1z * p2x - p1x * p2z;
    const cZ = p1x * p2y - p1y * p2x;
    shellVol6[sIdx] += p0x * cX + p0y * cY + p0z * cZ;
  }

  for (let i = 0; i < shells.length; i++) {
    shells[i].signedVolumeMm3 = shellVol6[i] / 6;
  }

  return {
    triangleCount,
    byteLength,
    expectedByteLength,
    signedVolumeMm3: signedVol6 / 6,
    minNormalDot,
    maxNormalDot,
    degenerateCount,
    nonFiniteCount,
    shellCount: shells.length,
    shells,
    openEdgeCount,
    nonManifoldEdgeCount,
    sameDirectionEdgeCount,
  };
}

/** 驗證射線是否貫穿任一三角面（Möller-Trumbore） */
function countRayTriangleHitsInPayload(
  payload: TransferableMeshPayload,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number
): number {
  const pos = payload.facePositions;
  const idx = payload.faceIndices;
  const numTris = Math.floor(idx.length / 3);
  let hits = 0;

  for (let t = 0; t < numTris; t++) {
    const i0 = idx[t * 3] * 3;
    const i1 = idx[t * 3 + 1] * 3;
    const i2 = idx[t * 3 + 2] * 3;

    const v0x = pos[i0], v0y = pos[i0 + 1], v0z = pos[i0 + 2];
    const v1x = pos[i1], v1y = pos[i1 + 1], v1z = pos[i1 + 2];
    const v2x = pos[i2], v2y = pos[i2 + 1], v2z = pos[i2 + 2];

    const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
    const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;

    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-10) continue;

    const invDet = 1 / det;
    const tx = ox - v0x, ty = oy - v0y, tz = oz - v0z;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < -1e-5 || u > 1 + 1e-5) continue;

    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * invDet;
    if (v < -1e-5 || u + v > 1 + 1e-5) continue;

    const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (dist > 0) hits++;
  }

  return hits;
}

/**
 * 建構 M01 標準測試試件（由實作 OCCT B-Rep 建構並回傳不進當前 scope 的最終 TopoDS_Shape）：
 * - 40 x 24 x 0.4 mm 薄壁底板 (z ∈ [0, 0.4]，壁厚小於粗細分 0.8 mm)
 * - 中心貫穿圓孔 (x=20, y=12, R=4 mm)，於上下表面產生內環 Wire，並於孔壁產生閉合圓柱接縫邊
 * - 右上長邊 (x=40, z=0.4, y ∈ [0, 24]) 施加 0.15 mm 倒角，產生 0.212 × 24 mm 狹長面與 45°/135°/90° 銳角邊
 * 解析體積 = 40*24*0.4 - π*16*0.4 - 0.5*0.15*0.15*24 ≈ 363.6238 mm³
 */
function buildM01ThinWallHoleSliverSeamSpecimen(oc: OpenCascadeInstance): {
  shape: TopoDS_Shape;
  analyticalVolume: number;
  wallThickness: number;
  holeCenter: { x: number; y: number };
  holeRadius: number;
  chamferSize: number;
} {
  const scope = new OCCTScope();
  try {
    const length = 40;
    const width = 24;
    const wallThickness = 0.4;
    const holeCenter = { x: 20, y: 12 };
    const holeRadius = 4;
    const chamferSize = 0.15;

    const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(length, width, wallThickness));
    buildMakeShape(oc, scope, mkBox);
    const boxShape = scope.track(mkBox.Shape());

    const cylOrigin = scope.track(new oc.gp_Pnt_3(holeCenter.x, holeCenter.y, -1));
    const cylDir = scope.track(new oc.gp_Dir_4(0, 0, 1));
    const cylAx2 = scope.track(new oc.gp_Ax2_3(cylOrigin, cylDir));
    let cylShape: TopoDS_Shape;
    if (typeof oc.BRepPrimAPI_MakeCylinder_3 === 'function') {
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3(cylAx2, holeRadius, 3));
      buildMakeShape(oc, scope, mkCyl);
      cylShape = scope.track(mkCyl.Shape());
    } else {
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(holeRadius, 3));
      buildMakeShape(oc, scope, mkCyl);
      const rawCyl = scope.track(mkCyl.Shape());
      const trsf = scope.track(new oc.gp_Trsf_1());
      const vec = scope.track(new oc.gp_Vec_4(holeCenter.x, holeCenter.y, -1));
      trsf.SetTranslation_1(vec);
      const xf = scope.track(new oc.BRepBuilderAPI_Transform_2(rawCyl, trsf, true));
      cylShape = scope.track(xf.Shape());
    }

    const cutOp = scope.track(new oc.BRepAlgoAPI_Cut_3(boxShape, cylShape));
    buildMakeShape(oc, scope, cutOp);
    expect(cutOp.IsDone()).toBe(true);
    const holedPlate = scope.track(cutOp.Shape());

    // 找出 (x=40, z=0.4, y∈[0,24]) 銳角長邊並執行 0.15 mm 倒角形成狹長面
    const subIdx = buildSubShapeIndex(oc, holedPlate, scope);
    let targetChamferEdgeIdx = -1;
    for (let eIdx = 0; eIdx < subIdx.edgeCount; eIdx++) {
      const eShape = subIdx.edges[eIdx];
      const bounds = computeShapeBounds(oc, eShape, scope);
      if (
        Math.abs(bounds.minX - length) < 0.02 &&
        Math.abs(bounds.maxX - length) < 0.02 &&
        Math.abs(bounds.minZ - wallThickness) < 0.02 &&
        Math.abs(bounds.maxZ - wallThickness) < 0.02 &&
        bounds.maxY - bounds.minY > 20
      ) {
        targetChamferEdgeIdx = eIdx;
        break;
      }
    }
    expect(targetChamferEdgeIdx).toBeGreaterThanOrEqual(0);

    const targetEdge = scope.track(oc.TopoDS.Edge_1(subIdx.edges[targetChamferEdgeIdx]));
    const mkChamfer = scope.track(new oc.BRepFilletAPI_MakeChamfer(holedPlate));
    mkChamfer.Add_2(chamferSize, targetEdge);
    buildMakeShape(oc, scope, mkChamfer);
    expect(mkChamfer.IsDone()).toBe(true);
    const finalShape = mkChamfer.Shape();

    const analyticalVolume =
      length * width * wallThickness -
      Math.PI * holeRadius * holeRadius * wallThickness -
      0.5 * chamferSize * chamferSize * width;

    return {
      shape: finalShape,
      analyticalVolume,
      wallThickness,
      holeCenter,
      holeRadius,
      chamferSize,
    };
  } finally {
    scope.dispose();
  }
}

// ============================================================================
// BRep_Tool.Triangulation 缺陷注入代理（100% OCCTScope 零洩漏 + 嚴格無 any）
// ============================================================================

type TriangulationFaultMode =
  | { kind: 'MISSING_FACE' }
  | { kind: 'ZERO_TRIANGLES' }
  | { kind: 'MISSING_ONE_TRIANGLE' }
  | { kind: 'REVERSED_WINDING' }
  | { kind: 'FLOAT32_DEGENERATE' };

interface SyntheticPnt {
  X(): number;
  Y(): number;
  Z(): number;
  Transformed(trsf: gp_Trsf): gp_Pnt;
  delete(): void;
}

function createSyntheticPnt(x: number, y: number, z: number): gp_Pnt {
  const obj: SyntheticPnt = {
    X: () => x,
    Y: () => y,
    Z: () => z,
    Transformed: (trsf: gp_Trsf) => {
      const tx =
        trsf.Value(1, 1) * x + trsf.Value(1, 2) * y + trsf.Value(1, 3) * z + trsf.Value(1, 4);
      const ty =
        trsf.Value(2, 1) * x + trsf.Value(2, 2) * y + trsf.Value(2, 3) * z + trsf.Value(2, 4);
      const tz =
        trsf.Value(3, 1) * x + trsf.Value(3, 2) * y + trsf.Value(3, 3) * z + trsf.Value(3, 4);
      return createSyntheticPnt(tx, ty, tz);
    },
    delete: () => {},
  };
  return obj as unknown as gp_Pnt;
}

function createSyntheticTriangle(a: number, b: number, c: number): Poly_Triangle {
  return {
    Value: (k: number) => (k === 1 ? a : k === 2 ? b : c),
    delete: () => {},
  };
}

function wrapPolyTriangulationHandle(
  origHandle: Handle_Poly_Triangulation,
  fault: Exclude<TriangulationFaultMode, { kind: 'MISSING_FACE' }>
): Handle_Poly_Triangulation {
  const origTri = origHandle.get() as Poly_Triangulation & {
    HasUVNodes?: () => boolean;
    UVNode?: (i: number) => { X: () => number; Y: () => number; delete?: () => void };
  };
  const origNbNodes = origTri.NbNodes();
  const origNbTris = origTri.NbTriangles();

  const extraNodes: Array<[number, number, number]> =
    fault.kind === 'FLOAT32_DEGENERATE'
      ? [
          [100, 0, 0],
          [100 + 1e-7, 0, 0],
          [100, 1, 0],
        ]
      : [];

  const wrappedTri: Poly_Triangulation & {
    HasUVNodes?: () => boolean;
    UVNode?: (i: number) => { X: () => number; Y: () => number; delete?: () => void };
  } = {
    NbNodes: () => origNbNodes + extraNodes.length,
    NbTriangles: () => {
      if (fault.kind === 'ZERO_TRIANGLES') return 0;
      if (fault.kind === 'MISSING_ONE_TRIANGLE') return Math.max(0, origNbTris - 1);
      if (fault.kind === 'FLOAT32_DEGENERATE') return origNbTris + 1;
      return origNbTris;
    },
    Node: (index: number) => {
      if (index > origNbNodes) {
        const pt = extraNodes[index - origNbNodes - 1] ?? [0, 0, 0];
        return createSyntheticPnt(pt[0], pt[1], pt[2]);
      }
      return origTri.Node(index);
    },
    Triangle: (index: number) => {
      if (fault.kind === 'FLOAT32_DEGENERATE' && index === origNbTris + 1) {
        return createSyntheticTriangle(origNbNodes + 1, origNbNodes + 2, origNbNodes + 3);
      }
      const origT = origTri.Triangle(index);
      if (fault.kind === 'REVERSED_WINDING') {
        const n1 = origT.Value(1);
        const n2 = origT.Value(2);
        const n3 = origT.Value(3);
        origT.delete?.();
        return createSyntheticTriangle(n1, n3, n2);
      }
      return origT;
    },
    ...(typeof origTri.HasUVNodes === 'function' && fault.kind !== 'FLOAT32_DEGENERATE'
      ? { HasUVNodes: () => origTri.HasUVNodes!() }
      : {}),
    ...(typeof origTri.UVNode === 'function' && fault.kind !== 'FLOAT32_DEGENERATE'
      ? { UVNode: (i: number) => origTri.UVNode!(i) }
      : {}),
  };

  return {
    IsNull: () => false,
    get: () => wrappedTri,
    delete: () => {
      origHandle.delete();
    },
  };
}

function matchesTargetBounds(a: BoxBounds, b: BoxBounds, tol = 0.05): boolean {
  return (
    Math.abs(a.minX - b.minX) <= tol &&
    Math.abs(a.minY - b.minY) <= tol &&
    Math.abs(a.minZ - b.minZ) <= tol &&
    Math.abs(a.maxX - b.maxX) <= tol &&
    Math.abs(a.maxY - b.maxY) <= tol &&
    Math.abs(a.maxZ - b.maxZ) <= tol
  );
}

/**
 * 暫時攔截指定包圍盒對應拓撲面之 Poly_Triangulation，於 fn 結束時保證還原並無洩漏釋放原 Handle。
 */
function withInjectedFaceTriangulationFault<T>(
  oc: OpenCascadeInstance,
  targetFaceBounds: BoxBounds | 'ALL_FACES',
  fault: TriangulationFaultMode,
  fn: () => T
): T {
  const bTool = oc.BRep_Tool;
  const origTriangulation = bTool.Triangulation;

  bTool.Triangulation = function (
    face: TopoDS_Face,
    loc: TopLoc_Location,
    purpose?: number
  ): Handle_Poly_Triangulation {
    const origHandle = origTriangulation.call(bTool, face, loc, purpose ?? 0);
    if (!origHandle || origHandle.IsNull()) {
      return origHandle;
    }

    let isTarget = targetFaceBounds === 'ALL_FACES';
    if (!isTarget && targetFaceBounds !== 'ALL_FACES') {
      const bndScope = new OCCTScope();
      try {
        const faceBounds = computeShapeBounds(oc, face, bndScope);
        isTarget = matchesTargetBounds(faceBounds, targetFaceBounds);
      } finally {
        bndScope.dispose();
      }
    }

    if (!isTarget) {
      return origHandle;
    }

    if (fault.kind === 'MISSING_FACE') {
      origHandle.delete();
      return {
        IsNull: () => true,
        get: () => {
          throw new Error('Injected null triangulation handle');
        },
        delete: () => {},
      };
    }

    return wrapPolyTriangulationHandle(origHandle, fault);
  };

  try {
    return fn();
  } finally {
    bTool.Triangulation = origTriangulation;
  }
}

// ============================================================================
// M02/M03 雙實體 A (3000 mm³) + B (4000 mm³) 文件工廠
// ============================================================================

const FRONT_PLANE: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function makeRectEntities(
  prefix: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Record<string, SketchEntity> {
  return {
    [`${prefix}_l1`]: { id: `${prefix}_l1`, type: 'LINE', isConstruction: false, start: { x: x0, y: y0 }, end: { x: x1, y: y0 } },
    [`${prefix}_l2`]: { id: `${prefix}_l2`, type: 'LINE', isConstruction: false, start: { x: x1, y: y0 }, end: { x: x1, y: y1 } },
    [`${prefix}_l3`]: { id: `${prefix}_l3`, type: 'LINE', isConstruction: false, start: { x: x1, y: y1 }, end: { x: x0, y: y1 } },
    [`${prefix}_l4`]: { id: `${prefix}_l4`, type: 'LINE', isConstruction: false, start: { x: x0, y: y1 }, end: { x: x0, y: y0 } },
  };
}

function makeRectSketch(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: FRONT_PLANE.id,
    plane: FRONT_PLANE,
    entities: makeRectEntities(id, x0, y0, x1, y1),
    constraints: {},
  };
}

function buildDualSolidDoc(options?: { withFailingFillet?: boolean }): DocumentTree {
  const features: FeatureNode[] = [
    makeRectSketch('sk_a', 0, 0, 20, 20),
    {
      id: 'pad_a',
      name: 'Pad A',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_a',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: true,
    },
    // 與 A 分離不貼合，確保整件 STL 形成兩個水密獨立連通實體且無共面接觸自交
    makeRectSketch('sk_b', 25, 0, 45, 20),
    {
      id: 'pad_b',
      name: 'Pad B',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_b',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    },
    makeRectSketch('sk_cut', 10, 5, 20, 15), // 切除 A 10*10*10 = 1000 -> A 精確 3000 mm³
    {
      id: 'pocket_only_a',
      name: 'Pocket Only A',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_cut',
      depth: 10,
      isThroughAll: true,
      isReversed: false,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_a'],
    },
  ];

  if (options?.withFailingFillet) {
    features.push({
      id: 'fillet_broken',
      name: 'Oversized Failing Fillet',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 9999,
      targetEdges: [
        {
          persistentId: 'pad_a:EDGE:nonexistent',
          sourceFeatureId: 'pad_a',
          subType: 'EDGE',
          localIndex: 0,
          fingerprint: {
            centroid: { x: 0, y: 10, z: 5 },
            areaOrLength: 10,
            curveType: 'LINE',
            adjacentSubShapeHashes: [],
          },
        },
      ],
    });
  }

  return {
    id: 'doc-s6a6-dual-solid',
    name: 'DualSolidPart',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body 1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

function makeOpenPlanarFace(
  oc: OpenCascadeInstance,
  w: number,
  h: number,
  scope: OCCTScope
): TopoDS_Face {
  const pts: Array<[number, number, number]> = [
    [0, 0, 0],
    [w, 0, 0],
    [w, h, 0],
    [0, h, 0],
  ];
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkEdge.Edge()));
  }
  const wire = scope.track(mkWire.Wire());
  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  return mkFace.Face();
}

function assertM02DualSolidPass(
  wholeStl: ArrayBuffer,
  singleAStl: ArrayBuffer,
  singleBStl: ArrayBuffer
): {
  wholeParsed: IndependentStlParseResult;
  aParsed: IndependentStlParseResult;
  bParsed: IndependentStlParseResult;
} {
  const wholeParsed = parseBinaryStlIndependently(wholeStl);
  const aParsed = parseBinaryStlIndependently(singleAStl);
  const bParsed = parseBinaryStlIndependently(singleBStl);

  // 單體 A (3000 mm³)
  expect(aParsed.triangleCount).toBeGreaterThanOrEqual(12);
  expect(aParsed.byteLength).toBe(84 + 50 * aParsed.triangleCount);
  expect(aParsed.shellCount).toBe(1);
  expect(Math.abs(aParsed.signedVolumeMm3 - 3000)).toBeLessThan(1);
  expect(aParsed.minNormalDot).toBeGreaterThan(0.999);
  expect(aParsed.degenerateCount).toBe(0);
  expect(aParsed.nonFiniteCount).toBe(0);
  expect(aParsed.openEdgeCount).toBe(0);
  expect(aParsed.nonManifoldEdgeCount).toBe(0);
  expect(aParsed.sameDirectionEdgeCount).toBe(0);

  // 單體 B (4000 mm³)
  expect(bParsed.triangleCount).toBeGreaterThanOrEqual(12);
  expect(bParsed.byteLength).toBe(84 + 50 * bParsed.triangleCount);
  expect(bParsed.shellCount).toBe(1);
  expect(Math.abs(bParsed.signedVolumeMm3 - 4000)).toBeLessThan(1);
  expect(bParsed.minNormalDot).toBeGreaterThan(0.999);
  expect(bParsed.degenerateCount).toBe(0);
  expect(bParsed.nonFiniteCount).toBe(0);
  expect(bParsed.openEdgeCount).toBe(0);
  expect(bParsed.nonManifoldEdgeCount).toBe(0);
  expect(bParsed.sameDirectionEdgeCount).toBe(0);

  // 整件雙連通實體 (3000 + 4000 = 7000 mm³)
  expect(wholeParsed.triangleCount).toBeGreaterThanOrEqual(24);
  expect(wholeParsed.byteLength).toBe(84 + 50 * wholeParsed.triangleCount);
  expect(wholeParsed.shellCount).toBe(2);
  const sortedShellVols = wholeParsed.shells
    .map((s) => s.signedVolumeMm3)
    .sort((x, y) => x - y);
  expect(Math.abs(sortedShellVols[0] - 3000)).toBeLessThan(1);
  expect(Math.abs(sortedShellVols[1] - 4000)).toBeLessThan(1);
  expect(Math.abs(wholeParsed.signedVolumeMm3 - 7000)).toBeLessThan(1);
  expect(wholeParsed.minNormalDot).toBeGreaterThan(0.999);
  expect(wholeParsed.degenerateCount).toBe(0);
  expect(wholeParsed.nonFiniteCount).toBe(0);
  expect(wholeParsed.openEdgeCount).toBe(0);
  expect(wholeParsed.nonManifoldEdgeCount).toBe(0);
  expect(wholeParsed.sameDirectionEdgeCount).toBe(0);

  // 同步以 validateBinaryStlBuffer 確認零自交、零 pinch vertex 與製造級水密通過
  for (const buf of [wholeStl, singleAStl, singleBStl]) {
    const val = validateBinaryStlBuffer(buf, {
      requirePositiveVolume: true,
      requireNoDegenerateTriangles: true,
      requireWatertightManifold: true,
      checkSelfIntersection: true,
    });
    expect(val.valid).toBe(true);
    expect(val.defects).toEqual([]);
    expect(val.selfIntersectingPairCount).toBe(0);
  }

  return { wholeParsed, aParsed, bParsed };
}

function expectStlValidationRejection(
  fn: () => ArrayBuffer,
  expectedKinds?: ReadonlyArray<string>
): StlExportValidationError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(StlExportValidationError);
  const stlErr = caught as StlExportValidationError;
  expect(stlErr.message.trim().length).toBeGreaterThan(0);
  expect(stlErr.defects.length).toBeGreaterThan(0);
  if (expectedKinds && expectedKinds.length > 0) {
    expect(expectedKinds).toContain(stlErr.defectKind);
  }
  return stlErr;
}

// ============================================================================
// Sprint 6A S6A-6 綜合真實 OCCT 驗收測試 M01–M03 + WASM 零洩漏
// ============================================================================

describe('Sprint 6A S6A-6: 綜合真實 OCCT 驗收測試 (M01–M03 + WASM 零洩漏)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120_000);

  afterEach(() => {
    shapeRegistry.clear();
  });

  // --------------------------------------------------------------------------
  // M01：共邊與內環（含內孔薄壁、狹長面、圓柱接縫與銳角；原生 + STEP；粗/細精度）
  // --------------------------------------------------------------------------
  describe('M01：共邊與內環（原生模型 & STEP 往返 × 粗 / 細兩種細分精度）', () => {
    it('原生模型與 STEP 往返在粗/細兩種精度下皆水密閉合、內孔貫通、銳角法向分離且薄壁兩側保留位置', () => {
      const scope = new OCCTScope();
      try {
        const specimen = buildM01ThinWallHoleSliverSeamSpecimen(oc);
        const nativeShape = scope.track(specimen.shape);

        expect(checkBRepValid(oc, nativeShape, scope)).toBe(true);
        const nativeVol = measureExactVolume(oc, nativeShape, scope);
        expect(Math.abs(nativeVol - specimen.analyticalVolume)).toBeLessThan(0.05);

        // STEP AP214 往返並驗證拓撲完整
        const stepBytes = exportStepFromShapes(oc, [nativeShape]);
        expect(stepBytes.byteLength).toBeGreaterThan(100);
        const healed = readStepStreamWithHealing(oc, stepBytes);
        const stepShape = scope.track(healed.shape);
        expect(healed.health.isValid).toBe(true);
        expect(healed.health.solidCount).toBe(1);
        expect(healed.health.freeEdgeCount).toBe(0);
        const stepVol = measureExactVolume(oc, stepShape, scope);
        expect(Math.abs(stepVol - specimen.analyticalVolume)).toBeLessThan(0.05);

        const scenarios: Array<{
          label: string;
          shape: TopoDS_Shape;
          precision: 'COARSE' | 'FINE';
          linDeflection: number;
          angDeflection: number;
        }> = [
          { label: 'Native-Coarse', shape: nativeShape, precision: 'COARSE', linDeflection: 0.8, angDeflection: 0.55 },
          { label: 'Native-Fine', shape: nativeShape, precision: 'FINE', linDeflection: 0.005, angDeflection: 0.12 },
          { label: 'STEP-Coarse', shape: stepShape, precision: 'COARSE', linDeflection: 0.8, angDeflection: 0.55 },
          { label: 'STEP-Fine', shape: stepShape, precision: 'FINE', linDeflection: 0.005, angDeflection: 0.12 },
        ];

        const metricsSummary: Array<{
          label: string;
          faces: number;
          tris: number;
          openEdges: number;
          nonManifoldEdges: number;
          sameDirEdges: number;
          flippedTris: number;
          degTris: number;
          minNormalDot: number;
          stlVolMm3: number;
        }> = [];

        for (const sc of scenarios) {
          const subIdx = buildSubShapeIndex(oc, sc.shape, scope);

          // 確認包含：上/下面內環 wire (>=2 wires)、圓柱接縫邊 (IsClosed_2)、狹長倒角面
          let multiWireFaces = 0;
          let closedSeamEdges = 0;
          let sliverFaces = 0;
          for (let fIdx = 0; fIdx < subIdx.faceCount; fIdx++) {
            const f = scope.track(oc.TopoDS.Face_1(subIdx.faces[fIdx]));
            if (countFaceWires(oc, f) >= 2) {
              multiWireFaces++;
            }
            const fb = computeShapeBounds(oc, f, scope);
            const dx = fb.maxX - fb.minX;
            const dz = fb.maxZ - fb.minZ;
            const dy = fb.maxY - fb.minY;
            if (dy > 20 && Math.abs(dx - specimen.chamferSize) < 0.05 && Math.abs(dz - specimen.chamferSize) < 0.05) {
              sliverFaces++;
            }
          }
          for (let eIdx = 0; eIdx < subIdx.edgeCount; eIdx++) {
            const edge = scope.track(oc.TopoDS.Edge_1(subIdx.edges[eIdx]));
            // 圓柱面垂直縫合邊或閉合圓緣
            if (typeof oc.BRep_Tool?.IsClosed_2 === 'function') {
              for (let fIdx = 0; fIdx < subIdx.faceCount; fIdx++) {
                const f = scope.track(oc.TopoDS.Face_1(subIdx.faces[fIdx]));
                if (oc.BRep_Tool.IsClosed_2(edge, f)) {
                  closedSeamEdges++;
                  break;
                }
              }
            }
          }
          expect(multiWireFaces).toBe(2); // 頂面 + 底面各 1 內孔環
          expect(sliverFaces).toBe(1); // 0.15 mm 倒角狹長面
          expect(closedSeamEdges).toBeGreaterThanOrEqual(1); // 圓柱面閉合接縫邊

          const payload = tesselateShape(oc, sc.shape, `m01-${sc.label}`, {
            quality: 'QUALITY',
            adaptive: false,
            linearDeflection: sc.linDeflection,
            angularDeflection: sc.angDeflection,
            expectedClosedSolid: true,
          });

          const diag = payload.qualityDiagnostics;
          expect(diag).toBeDefined();
          expect(diag?.totalFaceCount).toBe(subIdx.faceCount);
          expect(diag?.missingFaceIndices).toEqual([]);
          expect(diag?.nonFiniteCount).toBe(0);
          expect(diag?.openEdgeCount).toBe(0);
          expect(diag?.flippedTriangleCount).toBe(0);
          expect(diag?.degenerateTriangleCount).toBe(0);
          expect(diag?.sharedEdgeConsistencyVerified).toBe(true);
          expect(diag?.isIncomplete).toBe(false);

          // 每個拓撲面皆需有三角面覆蓋（含 0.15×24mm 狹長倒角面）
          const coveredFaceIds = new Set(payload.faceIdMap);
          expect(coveredFaceIds.size).toBe(subIdx.faceCount);

          // 驗證轉成 STL 後零開邊、零非流形、零反向、零退化、零自交
          const stlBuf = exportValidatedStlFromShapes(
            oc,
            [{ shape: sc.shape, solidKey: `m01_${sc.label}`, featureId: `m01_${sc.label}` }],
            sc.linDeflection,
            { checkSelfIntersection: true }
          );
          const stlVal = validateBinaryStlBuffer(stlBuf, {
            requirePositiveVolume: true,
            requireNoDegenerateTriangles: true,
            requireWatertightManifold: true,
            checkSelfIntersection: true,
          });
          expect(stlVal.valid).toBe(true);
          expect(stlVal.openEdgeCount).toBe(0);
          expect(stlVal.nonManifoldEdgeCount).toBe(0);
          expect(stlVal.sameDirectionEdgeCount).toBe(0);
          expect(stlVal.normalMismatchCount).toBe(0);
          expect(stlVal.degenerateTriangleCount).toBe(0);
          expect(stlVal.selfIntersectingPairCount).toBe(0);
          expect(stlVal.minNormalDot).toBeGreaterThan(0.999);

          const parsed = parseBinaryStlIndependently(stlBuf);
          expect(parsed.shellCount).toBe(1);
          // 細分誤差：粗細分圓柱弦差允許合理多邊形誤差 (< 2.5 mm³)，細細分 < 0.25 mm³
          const maxVolDiff = sc.precision === 'FINE' ? 0.25 : 2.5;
          expect(Math.abs(parsed.signedVolumeMm3 - specimen.analyticalVolume)).toBeLessThan(maxVolDiff);

          // 1) 內孔保持貫通：沿孔心與偏心半徑 R<2.5mm 垂直射線不得命中任何三角形
          for (const [rx, ry] of [
            [specimen.holeCenter.x, specimen.holeCenter.y],
            [specimen.holeCenter.x + 2, specimen.holeCenter.y],
            [specimen.holeCenter.x, specimen.holeCenter.y - 2],
          ]) {
            expect(countRayTriangleHitsInPayload(payload, rx, ry, -5, 0, 0, 1)).toBe(0);
          }

          // 2) 銳角法向分離 + 3) 薄壁兩側位置保留（即使粗精度 0.8 mm > 壁厚 0.4 mm）
          const nbTris = Math.floor(payload.faceIndices.length / 3);
          const sharpEdgeNormals = new Map<string, Array<[number, number, number]>>();
          let bottomFaceTriCount = 0;
          let topFaceTriCount = 0;

          for (let t = 0; t < nbTris; t++) {
            const i0 = payload.faceIndices[t * 3];
            const i1 = payload.faceIndices[t * 3 + 1];
            const i2 = payload.faceIndices[t * 3 + 2];

            const z0 = payload.facePositions[i0 * 3 + 2];
            const z1 = payload.facePositions[i1 * 3 + 2];
            const z2 = payload.facePositions[i2 * 3 + 2];
            const nzAvg =
              (payload.faceNormals[i0 * 3 + 2] +
                payload.faceNormals[i1 * 3 + 2] +
                payload.faceNormals[i2 * 3 + 2]) /
              3;

            if (Math.abs(z0) < 1e-4 && Math.abs(z1) < 1e-4 && Math.abs(z2) < 1e-4) {
              bottomFaceTriCount++;
              expect(nzAvg).toBeLessThan(-0.99); // -Z 外法向，無跨薄壁融合
            }
            if (
              Math.abs(z0 - specimen.wallThickness) < 1e-4 &&
              Math.abs(z1 - specimen.wallThickness) < 1e-4 &&
              Math.abs(z2 - specimen.wallThickness) < 1e-4
            ) {
              topFaceTriCount++;
              expect(nzAvg).toBeGreaterThan(0.99); // +Z 外法向，未塌陷到 Z=0
            }

            for (const vi of [i0, i1, i2]) {
              const vx = payload.facePositions[vi * 3];
              const vy = payload.facePositions[vi * 3 + 1];
              const vz = payload.facePositions[vi * 3 + 2];
              // 挑選位於底面 y=0, z=0 之銳角邊線頂點（含端角 x=0 與 x=40）
              if (Math.abs(vy) < 1e-4 && Math.abs(vz) < 1e-4 && vx >= -1e-4 && vx <= 40 + 1e-4) {
                const vKey = `${vx.toFixed(4)},${vy.toFixed(4)},${vz.toFixed(4)}`;
                const list = sharpEdgeNormals.get(vKey) ?? [];
                list.push([
                  payload.faceNormals[vi * 3],
                  payload.faceNormals[vi * 3 + 1],
                  payload.faceNormals[vi * 3 + 2],
                ]);
                sharpEdgeNormals.set(vKey, list);
              }
            }
          }

          expect(bottomFaceTriCount).toBeGreaterThan(0);
          expect(topFaceTriCount).toBeGreaterThan(0);
          expect(sharpEdgeNormals.size).toBeGreaterThanOrEqual(2);
          for (const normsAtCorner of sharpEdgeNormals.values()) {
            const hasZNeg = normsAtCorner.some((n) => n[2] < -0.99 && Math.abs(n[1]) < 0.01);
            const hasYNeg = normsAtCorner.some((n) => n[1] < -0.99 && Math.abs(n[2]) < 0.01);
            expect(hasZNeg).toBe(true);
            expect(hasYNeg).toBe(true);
            // 絕不平滑平均出斜向法線 (e.g. (0, -0.707, -0.707))
            for (const n of normsAtCorner) {
              expect(Math.abs(n[1] * n[2])).toBeLessThan(1e-4);
            }
          }

          metricsSummary.push({
            label: sc.label,
            faces: subIdx.faceCount,
            tris: parsed.triangleCount,
            openEdges: stlVal.openEdgeCount,
            nonManifoldEdges: stlVal.nonManifoldEdgeCount,
            sameDirEdges: stlVal.sameDirectionEdgeCount,
            flippedTris: diag?.flippedTriangleCount ?? -1,
            degTris: stlVal.degenerateTriangleCount,
            minNormalDot: stlVal.minNormalDot,
            stlVolMm3: Number(parsed.signedVolumeMm3.toFixed(4)),
          });
        }

        // 確認細細分 (0.005 mm) 確實產生比粗細分 (0.8 mm) 更高密度的網格且體積更貼近解析解
        expect(metricsSummary[1].tris).toBeGreaterThan(metricsSummary[0].tris);
        expect(metricsSummary[3].tris).toBeGreaterThan(metricsSummary[2].tris);

        console.info('[S6A-6 M01 實測統計]', JSON.stringify(metricsSummary));
      } finally {
        scope.dispose();
      }
    });

    it('注入或構造五類缺陷時，品質診斷與 STL 驗證能精確回指原拓撲面索引', () => {
      const scope = new OCCTScope();
      try {
        const specimen = buildM01ThinWallHoleSliverSeamSpecimen(oc);
        const shape = scope.track(specimen.shape);
        const subIdx = buildSubShapeIndex(oc, shape, scope);

        // 找出狹長倒角面與底面之真實 0-based 拓撲面索引
        let sliverFaceIdx = -1;
        let bottomFaceIdx = -1;
        let sideBoxFaceIdx = -1;
        for (let fIdx = 0; fIdx < subIdx.faceCount; fIdx++) {
          const fb = computeShapeBounds(oc, subIdx.faces[fIdx], scope);
          if (
            fb.maxY - fb.minY > 20 &&
            Math.abs(fb.maxX - fb.minX - specimen.chamferSize) < 0.05 &&
            Math.abs(fb.maxZ - fb.minZ - specimen.chamferSize) < 0.05
          ) {
            sliverFaceIdx = fIdx;
          } else if (Math.abs(fb.minZ) < 1e-4 && Math.abs(fb.maxZ) < 1e-4) {
            bottomFaceIdx = fIdx;
          } else if (
            Math.abs(fb.minY) < 1e-4 &&
            Math.abs(fb.maxY) < 1e-4 &&
            fb.maxX - fb.minX > 30
          ) {
            sideBoxFaceIdx = fIdx;
          }
        }
        expect(sliverFaceIdx).toBeGreaterThanOrEqual(0);
        expect(bottomFaceIdx).toBeGreaterThanOrEqual(0);
        expect(sideBoxFaceIdx).toBeGreaterThanOrEqual(0);

        const sliverBounds = computeShapeBounds(oc, subIdx.faces[sliverFaceIdx], scope);
        const sideBounds = computeShapeBounds(oc, subIdx.faces[sideBoxFaceIdx], scope);

        // 1. 真實 OCCT 管線注入缺面（狹長面） -> missingFaceIndices 精確回指 [sliverFaceIdx]
        withInjectedFaceTriangulationFault(oc, sliverBounds, { kind: 'MISSING_FACE' }, () => {
          const payload = tesselateShape(oc, shape, 'm01-missing-face', {
            quality: 'QUALITY',
            adaptive: false,
            linearDeflection: 0.2,
            angularDeflection: 0.35,
            expectedClosedSolid: true,
          });
          expect(payload.qualityDiagnostics?.missingFaceIndices).toEqual([sliverFaceIdx]);
          expect(payload.qualityDiagnostics?.isIncomplete).toBe(true);

          const err = expectStlValidationRejection(
            () =>
              verifyAndTesselateShapeForStl(
                oc,
                { shape, solidKey: 'm01-missing', featureId: 'm01-missing' },
                0.2
              ) as unknown as ArrayBuffer,
            ['INCOMPLETE_FACE_COVERAGE']
          );
          expect(err.defects[0].faceIndices).toEqual([sliverFaceIdx]);
        });

        // 2. 真實 OCCT 管線注入法向翻面（側面 y=0） -> flippedFaceIndices 精確回指 [sideBoxFaceIdx]，STL 驗證必含 sideBoxFaceIdx
        withInjectedFaceTriangulationFault(oc, sideBounds, { kind: 'REVERSED_WINDING' }, () => {
          const revPayload = tesselateShape(oc, shape, 'm01-flipped-diag', {
            quality: 'QUALITY',
            adaptive: false,
            linearDeflection: 0.2,
            angularDeflection: 0.35,
            expectedClosedSolid: true,
          });
          expect(revPayload.qualityDiagnostics?.flippedFaceIndices).toEqual([sideBoxFaceIdx]);
          expect(revPayload.qualityDiagnostics?.openEdgeFaceIndices).toContain(sideBoxFaceIdx);

          const err = expectStlValidationRejection(
            () =>
              verifyAndTesselateShapeForStl(
                oc,
                { shape, solidKey: 'm01-flipped', featureId: 'm01-flipped' },
                0.2
              ) as unknown as ArrayBuffer,
            ['OPEN_EDGE', 'NORMAL_MISMATCH']
          );
          expect(err.defects[0].faceIndices).toContain(sideBoxFaceIdx);
        });

        // 3. 真實 OCCT 管線注入缺一片（側面 y=0） -> openEdgeFaceIndices 精確回指含 sideBoxFaceIdx
        withInjectedFaceTriangulationFault(oc, sideBounds, { kind: 'MISSING_ONE_TRIANGLE' }, () => {
          const err = expectStlValidationRejection(
            () =>
              verifyAndTesselateShapeForStl(
                oc,
                { shape, solidKey: 'm01-open', featureId: 'm01-open' },
                0.2
              ) as unknown as ArrayBuffer,
            ['OPEN_EDGE']
          );
          expect(err.defects[0].faceIndices).toContain(sideBoxFaceIdx);
        });

        // 4. 在真實 M01 細分面資料上針對指定拓撲面構造 NaN 與退化三角形，驗證 inspectMeshQuality 精確回指
        const cleanPayload = tesselateShape(oc, shape, 'm01-base-for-diag', {
          quality: 'QUALITY',
          adaptive: false,
          linearDeflection: 0.2,
          angularDeflection: 0.35,
          expectedClosedSolid: true,
        });
        const baseFaceMeshes: FaceMeshData[] = Array.from({ length: subIdx.faceCount }, (_, fIdx) => ({
          faceIndex: fIdx,
          solidGroup: 0,
          ownerSolidIdx: 0,
          positions: [],
          normals: [],
          triangles: [],
          uvs: [],
          wasRecovered: false,
        }));
        const triCount = Math.floor(cleanPayload.faceIndices.length / 3);
        const vertexRemaps = Array.from({ length: subIdx.faceCount }, () => new Map<number, number>());
        for (let t = 0; t < triCount; t++) {
          const fIdx = cleanPayload.faceIdMap[t];
          const fm = baseFaceMeshes[fIdx];
          const remap = vertexRemaps[fIdx];
          const localTri: number[] = [];
          for (let k = 0; k < 3; k++) {
            const gVi = cleanPayload.faceIndices[t * 3 + k];
            let lVi = remap.get(gVi);
            if (lVi === undefined) {
              lVi = Math.floor(fm.positions.length / 3);
              remap.set(gVi, lVi);
              fm.positions.push(
                cleanPayload.facePositions[gVi * 3],
                cleanPayload.facePositions[gVi * 3 + 1],
                cleanPayload.facePositions[gVi * 3 + 2]
              );
              fm.normals.push(
                cleanPayload.faceNormals[gVi * 3],
                cleanPayload.faceNormals[gVi * 3 + 1],
                cleanPayload.faceNormals[gVi * 3 + 2]
              );
            }
            localTri.push(lVi);
          }
          fm.triangles.push(localTri[0], localTri[1], localTri[2]);
        }

        // 對 bottomFaceIdx 的法線注入 NaN，對 sliverFaceIdx 注入退化零面積三角形（互不重疊且精確回指）
        baseFaceMeshes[bottomFaceIdx].normals[2] = Number.NaN;
        const sliverFm = baseFaceMeshes[sliverFaceIdx];
        const baseVertIdx = Math.floor(sliverFm.positions.length / 3);
        sliverFm.positions.push(40, 0, 0.4, 40, 0, 0.4, 40, 5, 0.4);
        sliverFm.normals.push(1, 0, 1, 1, 0, 1, 1, 0, 1);
        sliverFm.triangles.push(baseVertIdx, baseVertIdx + 1, baseVertIdx + 2);

        const injectedDiag = inspectMeshQuality({
          faceMeshes: baseFaceMeshes,
          faceUsedAnalyticalNormals: new Array<boolean>(subIdx.faceCount).fill(true),
          faceBrepFlippedCounts: new Array<number>(subIdx.faceCount).fill(0),
          expectedClosedSolid: true,
          localRefinementAttempted: false,
          refinedFaceIndices: [],
        });

        expect(injectedDiag.nonFiniteFaceIndices).toEqual([bottomFaceIdx]);
        expect(injectedDiag.degenerateFaceIndices).toEqual([sliverFaceIdx]);
        expect(injectedDiag.openEdgeCount).toBe(0);
        expect(injectedDiag.isIncomplete).toBe(true);
      } finally {
        scope.dispose();
      }
    });
  });

  // --------------------------------------------------------------------------
  // M02：整件與單體二進位 STL 獨立解析（A = 3000 mm³, B = 4000 mm³）
  // --------------------------------------------------------------------------
  describe('M02：整件與單體 Binary STL 獨立 DataView Float32 解析（A=3000 mm³, B=4000 mm³）', () => {
    it('A/B 各自 >= 12 片且體積誤差 < 1 mm³、minNormalDot > 0.999、整件包含雙預期連通實體', () => {
      const engine = new DAGEngine(shapeRegistry);
      const doc = buildDualSolidDoc();
      engine.recomputeDocument(doc, oc);

      const meta = engine.getLastRecomputeMetadata();
      expect(meta?.isGeometryStale).toBe(false);
      const catalog = engine.getSolidCatalog('body-1');
      expect(catalog).toHaveLength(2);
      const solidA = catalog.find((s) => s.solidKey === 'pad_a');
      const solidB = catalog.find((s) => s.solidKey === 'pad_b');
      expect(solidA).toBeDefined();
      expect(solidB).toBeDefined();
      expect(Math.abs(solidA!.volume - 3000)).toBeLessThan(0.05);
      expect(Math.abs(solidB!.volume - 4000)).toBeLessThan(0.05);

      const wholeStl = exportStlFromDoc(oc, doc, 0.1, {
        isGeometryStale: false,
        currentRecomputeVersion: meta?.recomputeVersion,
        expectedRecomputeVersion: meta?.recomputeVersion,
      });
      const singleAStl = engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc, {
        expectedRecomputeVersion: meta?.recomputeVersion,
      });
      const singleBStl = engine.exportSolidSTL('body-1', 'pad_b', 0.1, oc, {
        expectedRecomputeVersion: meta?.recomputeVersion,
      });

      const { wholeParsed, aParsed, bParsed } = assertM02DualSolidPass(
        wholeStl,
        singleAStl,
        singleBStl
      );

      console.info(
        '[S6A-6 M02 實測統計]',
        JSON.stringify({
          whole: {
            tris: wholeParsed.triangleCount,
            bytes: wholeParsed.byteLength,
            shells: wholeParsed.shellCount,
            shellVols: wholeParsed.shells.map((s) => Number(s.signedVolumeMm3.toFixed(6))),
            minNormalDot: wholeParsed.minNormalDot,
          },
          solidA: {
            tris: aParsed.triangleCount,
            bytes: aParsed.byteLength,
            vol: Number(aParsed.signedVolumeMm3.toFixed(6)),
            minNormalDot: aParsed.minNormalDot,
          },
          solidB: {
            tris: bParsed.triangleCount,
            bytes: bParsed.byteLength,
            vol: Number(bParsed.signedVolumeMm3.toFixed(6)),
            minNormalDot: bParsed.minNormalDot,
          },
        })
      );
    });
  });

  // --------------------------------------------------------------------------
  // M03：損壞／空檔／過期／開放曲面六種情境攔截 + 修正後重匯出復驗
  // --------------------------------------------------------------------------
  describe('M03：六種異常情境雙入口攔截、底層空陣列契約保留與修正後重匯出驗收', () => {
    it('確認底層 writeBinaryStlFromPayloads([]) 空陣列 84-byte 標頭單元契約仍通過', () => {
      const emptyBuf = writeBinaryStlFromPayloads([]);
      expect(emptyBuf.byteLength).toBe(84);
      expect(new DataView(emptyBuf).getUint32(80, true)).toBe(0);

      const val = validateBinaryStlBuffer(emptyBuf);
      expect(val.valid).toBe(false);
      expect(val.defects[0].kind).toBe('ZERO_TRIANGLES');
    });

    it('整件與單體兩匯出入口皆拒絕：84-byte 空檔、缺一片、反繞序、Float32 退化、過期版本、純開放曲面，且修正後通過 M02', () => {
      const engine = new DAGEngine(shapeRegistry);
      const healthyDoc = buildDualSolidDoc();
      engine.recomputeDocument(healthyDoc, oc);
      const healthyVer = engine.getLastRecomputeMetadata()?.recomputeVersion ?? 1;

      const padAShape = shapeRegistry.get('pad_a');
      expect(padAShape).toBeDefined();
      const scope = new OCCTScope();
      let targetFaceBounds: BoxBounds;
      try {
        const subA = buildSubShapeIndex(oc, padAShape!, scope);
        // 選取 pad_a 最外側 x=0 平面作為注入故障面（面積 20x10，不會誤傷其他面）
        let found: BoxBounds | null = null;
        for (let fIdx = 0; fIdx < subA.faceCount; fIdx++) {
          const b = computeShapeBounds(oc, subA.faces[fIdx], scope);
          if (Math.abs(b.minX) < 1e-4 && Math.abs(b.maxX) < 1e-4) {
            found = b;
            break;
          }
        }
        expect(found).not.toBeNull();
        targetFaceBounds = found!;
      } finally {
        scope.dispose();
      }

      // 情境 1：84-byte 空檔 / 零三角形
      const emptyDoc: DocumentTree = {
        id: 'doc-m03-empty',
        name: 'Empty',
        unit: 'MMGS',
        activeBodyId: 'body-empty',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-empty',
            name: 'EmptyBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [],
          },
        ],
      };
      expectStlValidationRejection(() => exportStlFromDoc(oc, emptyDoc, 0.1), ['EMPTY_DOCUMENT']);
      expectStlValidationRejection(
        () => engine.exportSolidSTL('body-1', 'nonexistent_solid', 0.1, oc),
        ['SOLID_NOT_FOUND']
      );
      withInjectedFaceTriangulationFault(oc, 'ALL_FACES', { kind: 'ZERO_TRIANGLES' }, () => {
        expectStlValidationRejection(
          () => exportStlFromDoc(oc, healthyDoc, 0.1),
          ['INCOMPLETE_FACE_COVERAGE', 'ZERO_TRIANGLES']
        );
        expectStlValidationRejection(
          () => engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc),
          ['INCOMPLETE_FACE_COVERAGE', 'ZERO_TRIANGLES']
        );
      });

      // 情境 2：缺一片
      withInjectedFaceTriangulationFault(oc, targetFaceBounds, { kind: 'MISSING_ONE_TRIANGLE' }, () => {
        expectStlValidationRejection(
          () => exportStlFromDoc(oc, healthyDoc, 0.1),
          ['OPEN_EDGE']
        );
        expectStlValidationRejection(
          () => engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc),
          ['OPEN_EDGE']
        );
      });

      // 情境 3：反繞序（單面反繞序造成同向共邊開邊 + 全體反繞序造成 NORMAL_MISMATCH + 二進位反繞序驗證）
      withInjectedFaceTriangulationFault(oc, targetFaceBounds, { kind: 'REVERSED_WINDING' }, () => {
        expectStlValidationRejection(
          () => exportStlFromDoc(oc, healthyDoc, 0.1),
          ['OPEN_EDGE', 'NORMAL_MISMATCH']
        );
        expectStlValidationRejection(
          () => engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc),
          ['OPEN_EDGE', 'NORMAL_MISMATCH']
        );
      });
      withInjectedFaceTriangulationFault(oc, 'ALL_FACES', { kind: 'REVERSED_WINDING' }, () => {
        expectStlValidationRejection(
          () => exportStlFromDoc(oc, healthyDoc, 0.1),
          ['NORMAL_MISMATCH']
        );
        expectStlValidationRejection(
          () => engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc),
          ['NORMAL_MISMATCH']
        );
      });

      // 額外確認已序列化 STL 若在寫檔後遭竄改反繞序，validateBinaryStlBuffer 亦以 SAME_DIRECTION_EDGE 攔截
      const validSingleA = engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc);
      const flippedFacetStl = validSingleA.slice(0);
      const fv = new DataView(flippedFacetStl);
      const n0x = -fv.getFloat32(84, true);
      const n0y = -fv.getFloat32(88, true);
      const n0z = -fv.getFloat32(92, true);
      fv.setFloat32(84, n0x, true);
      fv.setFloat32(88, n0y, true);
      fv.setFloat32(92, n0z, true);
      const v2 = [fv.getFloat32(108, true), fv.getFloat32(112, true), fv.getFloat32(116, true)];
      const v3 = [fv.getFloat32(120, true), fv.getFloat32(124, true), fv.getFloat32(128, true)];
      fv.setFloat32(108, v3[0], true);
      fv.setFloat32(112, v3[1], true);
      fv.setFloat32(116, v3[2], true);
      fv.setFloat32(120, v2[0], true);
      fv.setFloat32(124, v2[1], true);
      fv.setFloat32(128, v2[2], true);
      const revCheck = validateBinaryStlBuffer(flippedFacetStl);
      expect(revCheck.valid).toBe(false);
      expect(revCheck.sameDirectionEdgeCount).toBeGreaterThan(0);

      // 情境 4：Float32 量化後退化（(100,0,0), (100+1e-7,0,0), (100,1,0) 於 Float64 有效，寫成 Float32 後重合退化）
      withInjectedFaceTriangulationFault(oc, targetFaceBounds, { kind: 'FLOAT32_DEGENERATE' }, () => {
        expectStlValidationRejection(
          () => exportStlFromDoc(oc, healthyDoc, 0.1),
          ['DEGENERATE_TRIANGLE']
        );
        expectStlValidationRejection(
          () => engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc),
          ['DEGENERATE_TRIANGLE']
        );
      });

      // 情境 5：過期版本（expectedRecomputeVersion 不符 + 特徵錯誤進入 stale 狀態）
      expectStlValidationRejection(
        () =>
          exportStlFromDoc(oc, healthyDoc, 0.1, {
            currentRecomputeVersion: healthyVer,
            expectedRecomputeVersion: healthyVer - 1,
          }),
        ['RECOMPUTE_VERSION_MISMATCH']
      );
      expectStlValidationRejection(
        () =>
          engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc, {
            expectedRecomputeVersion: healthyVer - 1,
          }),
        ['RECOMPUTE_VERSION_MISMATCH']
      );

      const brokenDoc = buildDualSolidDoc({ withFailingFillet: true });
      engine.recomputeDocument(brokenDoc, oc);
      const brokenMeta = engine.getLastRecomputeMetadata();
      expect(brokenMeta?.isGeometryStale).toBe(true);
      expectStlValidationRejection(
        () =>
          exportStlFromDoc(oc, brokenDoc, 0.1, {
            isGeometryStale: true,
            currentRecomputeVersion: brokenMeta?.recomputeVersion,
          }),
        ['STALE_GEOMETRY']
      );
      expectStlValidationRejection(
        () => engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc),
        ['STALE_GEOMETRY']
      );

      // 情境 6：純開放曲面（0 個 TopAbs_SOLID）
      const surfScope = new OCCTScope();
      try {
        const openFace = makeOpenPlanarFace(oc, 20, 20, surfScope);
        expect(hasExportableSolid(oc, openFace)).toBe(false);
        shapeRegistry.set('surf_open_m03', openFace);
        const openSurfDoc: DocumentTree = {
          id: 'doc-open-surf-m03',
          name: 'OpenSurfaceDoc',
          unit: 'MMGS',
          activeBodyId: 'body-surf',
          rollbackIndex: -1,
          bodies: [
            {
              id: 'body-surf',
              name: 'SurfaceBody',
              placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
              tipFeatureId: 'surf_open_m03',
              features: [
                {
                  id: 'surf_open_m03',
                  name: 'OpenSurface',
                  type: 'SURFACE_EXTRUDE',
                  sketchId: 'sk-none',
                  depth: 10,
                  depth2: 0,
                  isSymmetric: false,
                  isReversed: false,
                  isVisible: true,
                  isSuppressed: false,
                },
              ],
            },
          ],
        };
        const surfEngine = new DAGEngine(new ShapeRegistry());
        expectStlValidationRejection(
          () => exportStlFromDoc(oc, openSurfDoc, 0.1),
          ['OPEN_SURFACE_NOT_SOLID']
        );
        expectStlValidationRejection(
          () => surfEngine.exportSolidSTL('body-surf', 'surf_open_m03', 0.1, oc),
          ['SOLID_NOT_FOUND']
        );
        expectStlValidationRejection(
          () =>
            exportValidatedStlFromShapes(
              oc,
              [{ shape: openFace, solidKey: 'surf_open_m03', featureId: 'surf_open_m03' }],
              0.1
            ),
          ['OPEN_SURFACE_NOT_SOLID']
        );
      } finally {
        surfScope.dispose();
      }

      // 修正狀態（移除失效圓角並重新計算）後重新匯出，必須完整通過 M02 結構檢查
      const fixedDoc = buildDualSolidDoc({ withFailingFillet: false });
      engine.recomputeDocument(fixedDoc, oc);
      const fixedMeta = engine.getLastRecomputeMetadata();
      expect(fixedMeta?.isGeometryStale).toBe(false);

      const reWhole = exportStlFromDoc(oc, fixedDoc, 0.1, {
        isGeometryStale: false,
        currentRecomputeVersion: fixedMeta?.recomputeVersion,
        expectedRecomputeVersion: fixedMeta?.recomputeVersion,
      });
      const reA = engine.exportSolidSTL('body-1', 'pad_a', 0.1, oc, {
        expectedRecomputeVersion: fixedMeta?.recomputeVersion,
      });
      const reB = engine.exportSolidSTL('body-1', 'pad_b', 0.1, oc, {
        expectedRecomputeVersion: fixedMeta?.recomputeVersion,
      });

      assertM02DualSolidPass(reWhole, reA, reB);
    });
  });

  // --------------------------------------------------------------------------
  // WASM 記憶體零洩漏：暖機後連續多輪細分、品質檢查與 STL 匯出（含正常與拒絕路徑）
  // --------------------------------------------------------------------------
  describe('WASM 記憶體零洩漏檢查', () => {
    it('暖機後連續 20 輪執行 M01 粗細細分、缺陷檢查、正常與拒絕 STL 匯出，HEAPU8 增量 === 0 bytes', async () => {
      const freshOc = await loadFreshOCCT();
      const leakShapeReg = new ShapeRegistry();
      const engine = new DAGEngine(leakShapeReg);
      const doc = buildDualSolidDoc();
      engine.recomputeDocument(doc, freshOc);

      const scope = new OCCTScope();
      try {
        const specimen = buildM01ThinWallHoleSliverSeamSpecimen(freshOc);
        const m01Shape = scope.track(specimen.shape);
        const m01SubIdx: SubShapeIndex = buildSubShapeIndex(freshOc, m01Shape, scope);
        const openFace = makeOpenPlanarFace(freshOc, 15, 15, scope);

        let targetFaceBounds: BoxBounds | null = null;
        for (let fIdx = 0; fIdx < m01SubIdx.faceCount; fIdx++) {
          const b = computeShapeBounds(freshOc, m01SubIdx.faces[fIdx], scope);
          if (Math.abs(b.minZ) < 1e-4 && Math.abs(b.maxZ) < 1e-4) {
            targetFaceBounds = b;
            break;
          }
        }
        expect(targetFaceBounds).not.toBeNull();

        const runOneFullCycle = (iter: number): void => {
          // 1. M01 細分（粗 / 細）
          const coarsePayload = tesselateShape(freshOc, m01Shape, `leak-c-${iter}`, {
            quality: 'QUALITY',
            adaptive: false,
            linearDeflection: 0.8,
            angularDeflection: 0.55,
            expectedClosedSolid: true,
          });
          expect(coarsePayload.qualityDiagnostics?.isIncomplete).toBe(false);

          const finePayload = tesselateShape(freshOc, m01Shape, `leak-f-${iter}`, {
            quality: 'QUALITY',
            adaptive: false,
            linearDeflection: 0.1,
            angularDeflection: 0.25,
            expectedClosedSolid: true,
          });
          expect(finePayload.qualityDiagnostics?.isIncomplete).toBe(false);

          // 2. 正常 STL 匯出（M01 + 單體 A/B）與驗證
          const m01Stl = exportValidatedStlFromShapes(
            freshOc,
            [{ shape: m01Shape, solidKey: 'm01', featureId: 'm01' }],
            0.2
          );
          expect(validateBinaryStlBuffer(m01Stl).valid).toBe(true);

          const meta = engine.getLastRecomputeMetadata();
          const stlA = engine.exportSolidSTL('body-1', 'pad_a', 0.2, freshOc, {
            expectedRecomputeVersion: meta?.recomputeVersion,
          });
          const stlB = engine.exportSolidSTL('body-1', 'pad_b', 0.2, freshOc, {
            expectedRecomputeVersion: meta?.recomputeVersion,
          });
          expect(validateBinaryStlBuffer(stlA).valid).toBe(true);
          expect(validateBinaryStlBuffer(stlB).valid).toBe(true);

          // 3. 缺陷檢查 + 拒絕路徑（缺面 / 開放曲面 / 過期版本）
          withInjectedFaceTriangulationFault(
            freshOc,
            targetFaceBounds!,
            { kind: 'MISSING_ONE_TRIANGLE' },
            () => {
              let rejected = false;
              try {
                verifyAndTesselateShapeForStl(
                  freshOc,
                  { shape: m01Shape, solidKey: 'm01-rej', featureId: 'm01-rej' },
                  0.2
                );
              } catch (err) {
                rejected = err instanceof StlExportValidationError;
              }
              expect(rejected).toBe(true);
            }
          );

          let openRejected = false;
          try {
            exportValidatedStlFromShapes(
              freshOc,
              [{ shape: openFace, solidKey: 'open-rej', featureId: 'open-rej' }],
              0.2
            );
          } catch (err) {
            openRejected = err instanceof StlExportValidationError;
          }
          expect(openRejected).toBe(true);

          let staleRejected = false;
          try {
            engine.exportSolidSTL('body-1', 'pad_a', 0.2, freshOc, {
              expectedRecomputeVersion: -999,
            });
          } catch (err) {
            staleRejected = err instanceof StlExportValidationError;
          }
          expect(staleRejected).toBe(true);
        };

        // Warmup 2 輪，消化一次性 pool / allocator 初始化配置
        for (let w = 0; w < 2; w++) {
          runOneFullCycle(w);
        }

        const heapStart = getWasmHeapByteLength(freshOc);
        const rounds = 20;
        for (let r = 0; r < rounds; r++) {
          runOneFullCycle(r + 10);
        }
        const heapEnd = getWasmHeapByteLength(freshOc);
        const heapDelta = heapEnd - heapStart;

        console.info(
          '[S6A-6 WASM 記憶體量測]',
          JSON.stringify({ rounds, heapStartBytes: heapStart, heapEndBytes: heapEnd, heapDeltaBytes: heapDelta })
        );

        expect(heapStart).toBeGreaterThanOrEqual(67_108_864);
        expect(heapDelta).toBe(0);
      } finally {
        leakShapeReg.clear();
        scope.dispose();
      }
    }, 120_000);
  });
});
