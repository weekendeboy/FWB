/**
 * 跨 Worker 零網格 B-Rep 二進位傳輸輔助層
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/shellBinTransfer.ts
 *
 * 1. 優先使用 OCCT 7.6+ FwcKernelFacade.WriteBinShape / ReadBinShape（BinTools 無網格二進位流 + HEAPU8 零損複製）。
 * 2. 若當前 WASM 尚未包含 WriteBinShape（CI 建置替換前），無縫退回 FwcKernelFacade.WriteBRepToString / ReadBRepFromString
 *    （同為無網格串流），確保雙槽隔離沙盒池立即具備完整端對端功能。
 */

import type {
  FwcBinaryBuffer,
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../../../types/occ';
import type {
  ShellTransferFaceAnchor,
  ShellTransferFormat,
  ShellTransferSolidAnchor,
  ShellTransferThicknessOverride,
} from '../../../../types/worker-rpc';
import { OCCTScope } from '../../OCCTScope';
import { buildSubShapeIndex, getSubShape } from '../tessellation/subShapeIndexer';

type OCWithHeap = OpenCascadeInstance & {
  HEAPU8?: Uint8Array;
  FwcBinaryBuffer?: new () => FwcBinaryBuffer;
  FwcBinaryBuffer_1?: new () => FwcBinaryBuffer;
};

export interface EncodedShapeTransfer {
  buffer: ArrayBuffer;
  format: ShellTransferFormat;
}

function getBinaryBufferCtor(oc: OpenCascadeInstance): (new () => FwcBinaryBuffer) | null {
  const mod = oc as OCWithHeap;
  if (typeof mod.FwcBinaryBuffer_1 === 'function') return mod.FwcBinaryBuffer_1;
  if (typeof mod.FwcBinaryBuffer === 'function') return mod.FwcBinaryBuffer;
  return null;
}

export function extractArrayBufferFromFwcBin(
  oc: OpenCascadeInstance,
  binBuf: FwcBinaryBuffer
): ArrayBuffer {
  const len = binBuf.ByteLength();
  if (len <= 0) {
    return new ArrayBuffer(0);
  }
  const heap = (oc as OCWithHeap).HEAPU8;
  if (!heap) {
    throw new Error('extractArrayBufferFromFwcBin: OCCT HEAPU8 is unavailable');
  }
  const ptr = binBuf.DataPtr() >>> 0;
  const copy = new Uint8Array(len);
  copy.set(heap.subarray(ptr, ptr + len));
  return copy.buffer;
}

export function writeArrayBufferToFwcBin(
  oc: OpenCascadeInstance,
  buffer: ArrayBuffer,
  scope: OCCTScope
): FwcBinaryBuffer {
  const Ctor = getBinaryBufferCtor(oc);
  if (!Ctor) {
    throw new Error('writeArrayBufferToFwcBin: FwcBinaryBuffer constructor is unavailable');
  }
  const heap = (oc as OCWithHeap).HEAPU8;
  if (!heap) {
    throw new Error('writeArrayBufferToFwcBin: OCCT HEAPU8 is unavailable');
  }
  const binBuf = scope.track(new Ctor());
  const u8 = new Uint8Array(buffer);
  binBuf.Resize(u8.byteLength);
  if (u8.byteLength > 0) {
    // Re-fetch HEAPU8 after Resize in case WASM memory grew
    const freshHeap = (oc as OCWithHeap).HEAPU8!;
    const ptr = binBuf.DataPtr() >>> 0;
    freshHeap.set(u8, ptr);
  }
  return binBuf;
}

/**
 * 將 TopoDS_Shape 序列化為無網格二進位 ArrayBuffer（準備以 Transferable 零拷貝跨 Worker 傳遞）
 */
export function encodeShapeForSandboxTransfer(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): EncodedShapeTransfer {
  const facade = oc.FwcKernelFacade;
  if (
    facade &&
    typeof facade.WriteBinShape === 'function' &&
    Boolean((oc as OCWithHeap).HEAPU8)
  ) {
    const binBuf = scope.track(facade.WriteBinShape(shape));
    const buffer = extractArrayBufferFromFwcBin(oc, binBuf);
    if (buffer.byteLength > 0) {
      return { buffer, format: 'BINTOOLS' };
    }
  }

  if (facade && typeof facade.WriteBRepToString === 'function') {
    const brepStr = facade.WriteBRepToString(shape);
    const bytes = new TextEncoder().encode(brepStr);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return { buffer: copy.buffer, format: 'BREP_ASCII' };
  }

  throw new Error('encodeShapeForSandboxTransfer: no mesh-free BRep serializer available on FwcKernelFacade');
}

/**
 * 自跨 Worker 傳入之 ArrayBuffer 還原 TopoDS_Shape（受呼叫端 OCCTScope 管理）
 */
export function decodeShapeFromSandboxTransfer(
  oc: OpenCascadeInstance,
  buffer: ArrayBuffer,
  format: ShellTransferFormat,
  scope: OCCTScope
): TopoDS_Shape {
  const facade = oc.FwcKernelFacade;
  if (
    format === 'BINTOOLS' &&
    facade &&
    typeof facade.ReadBinShape === 'function' &&
    getBinaryBufferCtor(oc) !== null
  ) {
    const binBuf = writeArrayBufferToFwcBin(oc, buffer, scope);
    return scope.track(facade.ReadBinShape(binBuf));
  }

  if (facade && typeof facade.ReadBRepFromString === 'function') {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    return scope.track(facade.ReadBRepFromString(text));
  }

  throw new Error(`decodeShapeFromSandboxTransfer: unable to decode format=${format}`);
}

export interface ShellTransferAnchorSpec {
  openingFaceIndices?: number[];
  openingFaceAnchors?: ShellTransferFaceAnchor[];
  targetSolidAnchor?: ShellTransferSolidAnchor;
  faceThicknessOverrides?: ShellTransferThicknessOverride[];
}

export interface ShellTransferReverifySuccess {
  ok: true;
  targetSolidIndex: number;
  solidCount: number;
  reorderedSolid: boolean;
  openingFaceIndices: number[];
  reorderedOpeningFaces: number[];
  faceThicknessOverrides: ShellTransferThicknessOverride[];
  reorderedOverrideFaces: number[];
  warnings: string[];
}

export interface ShellTransferReverifyFailure {
  ok: false;
  reason: string;
}

export type ShellTransferReverifyResult =
  | ShellTransferReverifySuccess
  | ShellTransferReverifyFailure;

interface SolidMetrics {
  index: number;
  solid: TopoDS_Shape;
  volume: number;
  centroid: [number, number, number];
  faceCount: number;
}

interface FaceAnchorCandidate {
  index: number;
  face: TopoDS_Face;
  anchor: ShellTransferFaceAnchor;
}

const SOLID_VOL_REL_TOL = 0.02;
const SOLID_VOL_ABS_FLOOR = 1e-3;
const SOLID_CENTROID_TOL_MM = 0.25;
const SOLID_AMBIGUITY_SCORE_GAP = 0.15;

const FACE_AREA_REL_TOL = 0.02;
const FACE_AREA_ABS_FLOOR = 1e-3;
const FACE_CENTROID_TOL_MM = 0.25;
const FACE_NORMAL_MIN_DOT = 0.98;
const FACE_BBOX_CORNER_TOL_MM = 0.5;
const FACE_AMBIGUITY_SCORE_GAP = 0.15;
const FACE_AMBIGUITY_SCORE_RATIO = 1.5;

function getEnumValue(enumObj: unknown, key: string): number | undefined {
  if (!enumObj || (typeof enumObj !== 'object' && typeof enumObj !== 'function')) return undefined;
  const entry = (enumObj as Record<string, unknown>)[key];
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object' && entry !== null && 'value' in entry) {
    const val = (entry as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function isShapeReversed(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  const revVal = getEnumValue(oc.TopAbs_Orientation, 'TopAbs_REVERSED');
  const ori =
    typeof shape.Orientation_1 === 'function'
      ? shape.Orientation_1()
      : typeof shape.Orientation === 'function'
        ? shape.Orientation()
        : undefined;
  const oriVal =
    typeof ori === 'number'
      ? ori
      : ori && typeof ori === 'object' && 'value' in ori
        ? ori.value
        : undefined;
  if (oriVal === undefined) return false;
  return revVal !== undefined ? oriVal === revVal : oriVal === 1;
}

function normalizeVec3(x: number, y: number, z: number): [number, number, number] | undefined {
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= 1e-9) return undefined;
  return [x / len, y / len, z / len];
}

function vec3Distance(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function vec3Dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function areAnchorSurfaceTypesCompatible(expected?: string, candidate?: string): boolean {
  if (!expected || !candidate) return true;
  if (expected === candidate) return true;
  if (
    (expected === 'BSPLINE' || expected === 'BSPLINE_SURFACE') &&
    (candidate === 'BSPLINE' || candidate === 'BSPLINE_SURFACE')
  ) {
    return true;
  }
  return false;
}

function collectUniqueSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const solids: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      const exists = solids.some((prev) => (prev.IsSame ? prev.IsSame(cur) : prev === cur));
      if (!exists) {
        solids.push(cur);
      }
    }
    exp.Next();
  }
  if (solids.length === 0) {
    return [shape];
  }
  return solids;
}

function measureSolidMetrics(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  index: number,
  scope: OCCTScope
): SolidMetrics {
  const props = scope.track(new oc.GProp_GProps_1());
  let volume = 0;
  let centroid: [number, number, number] = [0, 0, 0];
  if (oc.BRepGProp && typeof oc.BRepGProp.VolumeProperties_1 === 'function') {
    try {
      oc.BRepGProp.VolumeProperties_1(solid, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(solid, props, false, false);
    }
    const rawVol = props.Mass();
    volume = Number.isFinite(rawVol) ? Math.abs(rawVol) : 0;
    const com = scope.track(props.CentreOfMass());
    centroid = [com.X(), com.Y(), com.Z()];
  }
  const subIndex = buildSubShapeIndex(oc, solid, scope);
  return {
    index,
    solid,
    volume,
    centroid,
    faceCount: subIndex.faceCount,
  };
}

function measureFaceAnchorFromFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  faceIndex: number,
  persistentId: string | undefined,
  scope: OCCTScope
): ShellTransferFaceAnchor {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const rawArea = props.Mass();
  const area = Number.isFinite(rawArea) ? Math.abs(rawArea) : 0;
  const com = scope.track(props.CentreOfMass());
  const centroid: [number, number, number] = [com.X(), com.Y(), com.Z()];

  let surfaceType: string | undefined;
  let normal: [number, number, number] | undefined;

  try {
    const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const typeVal = surfAdaptor.GetType().value;
    const surfEnum = oc.GeomAbs_SurfaceType;
    const planeVal = getEnumValue(surfEnum, 'GeomAbs_Plane');
    const cylVal = getEnumValue(surfEnum, 'GeomAbs_Cylinder');
    const coneVal = getEnumValue(surfEnum, 'GeomAbs_Cone');
    const sphereVal = getEnumValue(surfEnum, 'GeomAbs_Sphere');
    const torusVal = getEnumValue(surfEnum, 'GeomAbs_Torus');
    const bezierVal = getEnumValue(surfEnum, 'GeomAbs_BezierSurface');
    const bsplineVal = getEnumValue(surfEnum, 'GeomAbs_BSplineSurface');
    const revVal = getEnumValue(surfEnum, 'GeomAbs_SurfaceOfRevolution');
    const extVal = getEnumValue(surfEnum, 'GeomAbs_SurfaceOfExtrusion');
    const offsetVal = getEnumValue(surfEnum, 'GeomAbs_OffsetSurface');

    if (planeVal !== undefined && typeVal === planeVal) {
      surfaceType = 'PLANE';
      const pln = scope.track(surfAdaptor.Plane());
      const pos = scope.track(pln.Position());
      const dir = scope.track(pos.Direction());
      let nx = dir.X();
      let ny = dir.Y();
      let nz = dir.Z();
      if (typeof pos.Direct === 'function' && !pos.Direct()) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      if (isShapeReversed(oc, face)) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      normal = normalizeVec3(nx, ny, nz);
    } else if (cylVal !== undefined && typeVal === cylVal) {
      surfaceType = 'CYLINDER';
      if (typeof surfAdaptor.Cylinder === 'function') {
        const cyl = scope.track(surfAdaptor.Cylinder());
        const ax = scope.track(cyl.Axis());
        const dir = scope.track(ax.Direction());
        normal = normalizeVec3(dir.X(), dir.Y(), dir.Z());
      }
    } else if (coneVal !== undefined && typeVal === coneVal) {
      surfaceType = 'CONE';
    } else if (sphereVal !== undefined && typeVal === sphereVal) {
      surfaceType = 'SPHERE';
    } else if (torusVal !== undefined && typeVal === torusVal) {
      surfaceType = 'TORUS';
    } else if (
      (bsplineVal !== undefined && typeVal === bsplineVal) ||
      (bezierVal !== undefined && typeVal === bezierVal)
    ) {
      surfaceType = 'BSPLINE_SURFACE';
    } else if (revVal !== undefined && typeVal === revVal) {
      surfaceType = 'REVOLUTION';
    } else if (extVal !== undefined && typeVal === extVal) {
      surfaceType = 'EXTRUSION';
    } else if (offsetVal !== undefined && typeVal === offsetVal) {
      surfaceType = 'OFFSET';
    } else {
      surfaceType = 'OTHER';
    }
  } catch {
    surfaceType = undefined;
    normal = undefined;
  }

  let boundingBox: { min: [number, number, number]; max: [number, number, number] } | undefined;
  if (
    typeof oc.Bnd_Box_1 === 'function' &&
    oc.BRepBndLib &&
    typeof oc.BRepBndLib.Add === 'function'
  ) {
    try {
      const box = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(face, box, false);
      if (!box.IsVoid()) {
        const pMin = scope.track(box.CornerMin());
        const pMax = scope.track(box.CornerMax());
        const minPt: [number, number, number] = [pMin.X(), pMin.Y(), pMin.Z()];
        const maxPt: [number, number, number] = [pMax.X(), pMax.Y(), pMax.Z()];
        if (minPt.every(Number.isFinite) && maxPt.every(Number.isFinite)) {
          boundingBox = { min: minPt, max: maxPt };
        }
      }
    } catch {
      boundingBox = undefined;
    }
  }

  return {
    expectedIndex: faceIndex,
    ...(persistentId !== undefined ? { persistentId } : {}),
    area,
    centroid,
    ...(normal ? { normal } : {}),
    ...(surfaceType ? { surfaceType } : {}),
    ...(boundingBox ? { boundingBox } : {}),
  };
}

/**
 * 擷取單一面之跨 Worker 幾何錨點（面積、質心、曲面型別、法向/軸向與包圍盒）。
 * 所有暫存 OCCT 物件均納入呼叫端 OCCTScope 管理。
 */
export function extractShellFaceAnchor(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  faceIndex: number,
  persistentId: string | undefined,
  scope: OCCTScope
): ShellTransferFaceAnchor {
  if (!shape || shape.IsNull()) {
    throw new Error('extractShellFaceAnchor: shape is null or undefined');
  }
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= subIndex.faceCount) {
    throw new Error(
      `extractShellFaceAnchor: faceIndex=${faceIndex} out of bounds [0, ${subIndex.faceCount - 1}]`
    );
  }
  const faceShape = getSubShape(oc, subIndex, 'FACE', faceIndex);
  const face = scope.track(oc.TopoDS.Face_1(faceShape));
  if (!face || face.IsNull()) {
    throw new Error(`extractShellFaceAnchor: faceIndex=${faceIndex} resolved to null face`);
  }
  return measureFaceAnchorFromFace(oc, face, faceIndex, persistentId, scope);
}

/**
 * 擷取目標實體之跨 Worker 幾何錨點（實體數、目標實體體積、質心與面數）。
 * 所有暫存 OCCT 物件均納入呼叫端 OCCTScope 管理。
 */
export function extractShellSolidAnchor(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  solidIndex: number,
  scope: OCCTScope
): ShellTransferSolidAnchor {
  if (!shape || shape.IsNull()) {
    throw new Error('extractShellSolidAnchor: shape is null or undefined');
  }
  const solids = collectUniqueSolids(oc, shape, scope);
  if (!Number.isInteger(solidIndex) || solidIndex < 0 || solidIndex >= solids.length) {
    throw new Error(
      `extractShellSolidAnchor: solidIndex=${solidIndex} out of bounds [0, ${solids.length - 1}]`
    );
  }
  const metrics = measureSolidMetrics(oc, solids[solidIndex], solidIndex, scope);
  return {
    expectedSolidIndex: solidIndex,
    solidCount: solids.length,
    volume: metrics.volume,
    centroid: metrics.centroid,
    faceCount: metrics.faceCount,
  };
}

function evaluateSolidMatch(
  candidate: SolidMetrics,
  anchor: ShellTransferSolidAnchor
): { matches: boolean; score: number } {
  if (candidate.faceCount !== anchor.faceCount) {
    return { matches: false, score: Number.POSITIVE_INFINITY };
  }
  const volDiff = Math.abs(candidate.volume - anchor.volume);
  const volTol = Math.max(SOLID_VOL_ABS_FLOOR, Math.abs(anchor.volume) * SOLID_VOL_REL_TOL);
  const centroidDist = vec3Distance(candidate.centroid, anchor.centroid);
  const matches = volDiff <= volTol && centroidDist <= SOLID_CENTROID_TOL_MM;
  const score = volDiff / volTol + centroidDist / SOLID_CENTROID_TOL_MM;
  return { matches, score };
}

function evaluateFaceMatch(
  candidate: ShellTransferFaceAnchor,
  anchor: ShellTransferFaceAnchor
): { matches: boolean; score: number } {
  if (!areAnchorSurfaceTypesCompatible(anchor.surfaceType, candidate.surfaceType)) {
    return { matches: false, score: Number.POSITIVE_INFINITY };
  }

  const areaDiff = Math.abs(candidate.area - anchor.area);
  const areaTol = Math.max(FACE_AREA_ABS_FLOOR, Math.abs(anchor.area) * FACE_AREA_REL_TOL);
  const relAreaErr = areaDiff / areaTol;
  const centroidDist = vec3Distance(candidate.centroid, anchor.centroid);
  const centroidNorm = centroidDist / FACE_CENTROID_TOL_MM;

  let normalPenalty = 0;
  let normalOk = true;
  if (anchor.normal && candidate.normal) {
    const aNorm = normalizeVec3(anchor.normal[0], anchor.normal[1], anchor.normal[2]);
    const cNorm = normalizeVec3(candidate.normal[0], candidate.normal[1], candidate.normal[2]);
    if (aNorm && cNorm) {
      const dot = vec3Dot(aNorm, cNorm);
      const isPlane = anchor.surfaceType === 'PLANE' || candidate.surfaceType === 'PLANE';
      const aligned = isPlane ? dot : Math.abs(dot);
      if (aligned < FACE_NORMAL_MIN_DOT) {
        normalOk = false;
      }
      normalPenalty = Math.max(0, (1 - aligned) / (1 - FACE_NORMAL_MIN_DOT));
    }
  }

  let bboxPenalty = 0;
  let bboxOk = true;
  if (anchor.boundingBox && candidate.boundingBox) {
    const maxCornerErr = Math.max(
      Math.abs(anchor.boundingBox.min[0] - candidate.boundingBox.min[0]),
      Math.abs(anchor.boundingBox.min[1] - candidate.boundingBox.min[1]),
      Math.abs(anchor.boundingBox.min[2] - candidate.boundingBox.min[2]),
      Math.abs(anchor.boundingBox.max[0] - candidate.boundingBox.max[0]),
      Math.abs(anchor.boundingBox.max[1] - candidate.boundingBox.max[1]),
      Math.abs(anchor.boundingBox.max[2] - candidate.boundingBox.max[2])
    );
    if (maxCornerErr > FACE_BBOX_CORNER_TOL_MM) {
      bboxOk = false;
    }
    bboxPenalty = maxCornerErr / FACE_BBOX_CORNER_TOL_MM;
  }

  const matches = areaDiff <= areaTol && centroidDist <= FACE_CENTROID_TOL_MM && normalOk && bboxOk;
  const score = relAreaErr + centroidNorm + normalPenalty + bboxPenalty;
  return { matches, score };
}

function isUniqueBestScore(bestScore: number, secondScore: number): boolean {
  const gap = secondScore - bestScore;
  if (bestScore <= 0.05) {
    return gap >= FACE_AMBIGUITY_SCORE_GAP;
  }
  return gap >= FACE_AMBIGUITY_SCORE_GAP && secondScore >= bestScore * FACE_AMBIGUITY_SCORE_RATIO;
}

function formatFaceLabel(anchor: ShellTransferFaceAnchor, role: string): string {
  return anchor.persistentId
    ? `${role} "${anchor.persistentId}" (expectedIndex=${anchor.expectedIndex})`
    : `${role} (expectedIndex=${anchor.expectedIndex})`;
}

/**
 * 跨 Worker 反序列化後重核目標實體、開口面與逐面厚度覆寫面之幾何錨點。
 * 若找不到唯一匹配或出現歧義候選，立即回傳 { ok: false, reason } 停止運算，嚴禁靜默猜測。
 * NOTE (Sprint 3): 與統一 TNP 解析器共用此幾何錨點重核與歧義拒絕邏輯。
 */
export function reverifyTransferredShellTargets(
  oc: OpenCascadeInstance,
  decodedShape: TopoDS_Shape,
  spec: ShellTransferAnchorSpec,
  scope: OCCTScope
): ShellTransferReverifyResult {
  if (!decodedShape || decodedShape.IsNull()) {
    return { ok: false, reason: 'Decoded shape is null or undefined.' };
  }

  const warnings: string[] = [];
  const solids = collectUniqueSolids(oc, decodedShape, scope);
  const solidCount = solids.length;
  let targetSolidIndex = 0;
  let reorderedSolid = false;

  // a. 重核目標實體（若 targetSolidAnchor 存在）
  if (spec.targetSolidAnchor) {
    const anchor = spec.targetSolidAnchor;
    if (solidCount !== anchor.solidCount) {
      return {
        ok: false,
        reason: `Solid count mismatch after transfer: expected=${anchor.solidCount}, actual=${solidCount}.`,
      };
    }

    const solidMetrics = solids.map((s, idx) => measureSolidMetrics(oc, s, idx, scope));
    const expectedOk =
      Number.isInteger(anchor.expectedSolidIndex) &&
      anchor.expectedSolidIndex >= 0 &&
      anchor.expectedSolidIndex < solidCount;
    const expectedEval = expectedOk
      ? evaluateSolidMatch(solidMetrics[anchor.expectedSolidIndex], anchor)
      : { matches: false, score: Number.POSITIVE_INFINITY };

    if (expectedOk && expectedEval.matches) {
      targetSolidIndex = anchor.expectedSolidIndex;
    } else {
      const ranked = solidMetrics
        .map((m) => ({ index: m.index, ...evaluateSolidMatch(m, anchor) }))
        .filter((r) => r.matches)
        .sort((a, b) => a.score - b.score);

      if (ranked.length === 0) {
        return {
          ok: false,
          reason: `Target solid anchor mismatch (expectedIndex=${anchor.expectedSolidIndex}, volume=${anchor.volume.toFixed(4)}, faceCount=${anchor.faceCount}): no matching solid found.`,
        };
      }
      if (ranked.length >= 2) {
        const gap = ranked[1].score - ranked[0].score;
        if (gap < SOLID_AMBIGUITY_SCORE_GAP) {
          return {
            ok: false,
            reason: `Ambiguous target solid match (expectedIndex=${anchor.expectedSolidIndex}): candidates [${ranked[0].index}, ${ranked[1].index}] have nearly equal geometric scores (${ranked[0].score.toFixed(4)} vs ${ranked[1].score.toFixed(4)}).`,
          };
        }
      }
      targetSolidIndex = ranked[0].index;
      reorderedSolid = targetSolidIndex !== anchor.expectedSolidIndex;
      warnings.push(
        `Target solid reordered from index ${anchor.expectedSolidIndex} to ${targetSolidIndex}.`
      );
    }
  }

  // b. 建立全形體 0-based 面索引與（多實體時之）目標實體所屬面集合
  const subIndex = buildSubShapeIndex(oc, decodedShape, scope);
  const faceCount = subIndex.faceCount;
  if (faceCount === 0) {
    return { ok: false, reason: 'Decoded shape contains 0 faces.' };
  }

  let allowedFaceIndices: Set<number> | null = null;
  if (spec.targetSolidAnchor && solidCount > 1) {
    const targetSub = buildSubShapeIndex(oc, solids[targetSolidIndex], scope);
    allowedFaceIndices = new Set<number>();
    for (let i = 0; i < faceCount; i++) {
      const f = subIndex.faces[i];
      if (targetSub.faces.some((tf) => (tf.IsSame ? tf.IsSame(f) : tf === f))) {
        allowedFaceIndices.add(i);
      }
    }
  }

  const faceAnchorCache = new Map<number, FaceAnchorCandidate>();
  const getCandidate = (idx: number): FaceAnchorCandidate => {
    const cached = faceAnchorCache.get(idx);
    if (cached) return cached;
    const face = scope.track(oc.TopoDS.Face_1(subIndex.faces[idx]));
    const anchor = measureFaceAnchorFromFace(oc, face, idx, undefined, scope);
    const entry: FaceAnchorCandidate = { index: idx, face, anchor };
    faceAnchorCache.set(idx, entry);
    return entry;
  };

  const resolveFaceAnchor = (
    anchor: ShellTransferFaceAnchor,
    role: string
  ): { ok: true; index: number; reordered: boolean } | { ok: false; reason: string } => {
    const expIdx = anchor.expectedIndex;
    const expInBounds = Number.isInteger(expIdx) && expIdx >= 0 && expIdx < faceCount;
    const expAllowed = expInBounds && (allowedFaceIndices === null || allowedFaceIndices.has(expIdx));
    if (expAllowed) {
      const expCandidate = getCandidate(expIdx);
      const expEval = evaluateFaceMatch(expCandidate.anchor, anchor);
      if (expEval.matches) {
        return { ok: true, index: expIdx, reordered: false };
      }
    }

    // 索引偏移或不符合預期位置：掃描候選面寻找唯一最佳匹配（須明顯優於次佳候選，防止對稱面誤配）
    const ranked: Array<{ index: number; score: number }> = [];
    for (let i = 0; i < faceCount; i++) {
      if (allowedFaceIndices !== null && !allowedFaceIndices.has(i)) continue;
      const cand = getCandidate(i);
      const evalRes = evaluateFaceMatch(cand.anchor, anchor);
      if (evalRes.matches) {
        ranked.push({ index: i, score: evalRes.score });
      }
    }
    ranked.sort((a, b) => a.score - b.score);

    if (ranked.length === 0) {
      return {
        ok: false,
        reason: `${formatFaceLabel(anchor, role)} could not be matched on decoded shape (faceCount=${faceCount}, area=${anchor.area.toFixed(4)}, surfaceType=${anchor.surfaceType ?? 'UNKNOWN'}).`,
      };
    }

    if (ranked.length >= 2 && !isUniqueBestScore(ranked[0].score, ranked[1].score)) {
      return {
        ok: false,
        reason: `Ambiguous match for ${formatFaceLabel(anchor, role)}: candidates [${ranked[0].index}, ${ranked[1].index}] have indistinct scores (${ranked[0].score.toFixed(4)} vs ${ranked[1].score.toFixed(4)}).`,
      };
    }

    const matchedIdx = ranked[0].index;
    warnings.push(`${formatFaceLabel(anchor, role)} reordered to index ${matchedIdx}.`);
    return { ok: true, index: matchedIdx, reordered: matchedIdx !== expIdx };
  };

  // 重核開口面
  const rawOpeningIndices = spec.openingFaceIndices ?? [];
  const rawOpeningAnchors = spec.openingFaceAnchors ?? [];
  if (
    rawOpeningAnchors.length > 0 &&
    rawOpeningIndices.length > 0 &&
    rawOpeningAnchors.length !== rawOpeningIndices.length
  ) {
    return {
      ok: false,
      reason: `Opening face anchor count mismatch: indices=${rawOpeningIndices.length}, anchors=${rawOpeningAnchors.length}.`,
    };
  }

  const verifiedOpeningIndices: number[] = [];
  const reorderedOpeningFaces: number[] = [];
  if (rawOpeningAnchors.length > 0) {
    const usedOpeningIndices = new Map<number, number>();
    for (let i = 0; i < rawOpeningAnchors.length; i++) {
      const res = resolveFaceAnchor(rawOpeningAnchors[i], `openingFace[${i}]`);
      if (!res.ok) return res;
      const priorIdx = usedOpeningIndices.get(res.index);
      if (priorIdx !== undefined) {
        return {
          ok: false,
          reason: `Opening face anchor collision: openingFace[${priorIdx}] and openingFace[${i}] both mapped to face index ${res.index}.`,
        };
      }
      usedOpeningIndices.set(res.index, i);
      verifiedOpeningIndices.push(res.index);
      if (res.reordered) reorderedOpeningFaces.push(res.index);
    }
  } else {
    for (let i = 0; i < rawOpeningIndices.length; i++) {
      const idx = rawOpeningIndices[i];
      if (!Number.isInteger(idx) || idx < 0 || idx >= faceCount) {
        return {
          ok: false,
          reason: `Opening face index ${idx} out of bounds [0, ${faceCount - 1}].`,
        };
      }
      if (allowedFaceIndices !== null && !allowedFaceIndices.has(idx)) {
        return {
          ok: false,
          reason: `Opening face index ${idx} does not belong to verified target solid ${targetSolidIndex}.`,
        };
      }
      verifiedOpeningIndices.push(idx);
    }
  }

  // 重核逐面厚度覆寫面
  const openingIndexSet = new Set<number>(verifiedOpeningIndices);
  const rawOverrides = spec.faceThicknessOverrides ?? [];
  const verifiedOverrides: ShellTransferThicknessOverride[] = [];
  const reorderedOverrideFaces: number[] = [];

  for (let ovIdx = 0; ovIdx < rawOverrides.length; ovIdx++) {
    const ov = rawOverrides[ovIdx];
    const hasOvAnchors = ov.faceAnchors && ov.faceAnchors.length > 0;
    if (
      hasOvAnchors &&
      ov.faceIndices.length > 0 &&
      ov.faceAnchors.length !== ov.faceIndices.length
    ) {
      return {
        ok: false,
        reason: `Override[${ovIdx}] face anchor count mismatch: indices=${ov.faceIndices.length}, anchors=${ov.faceAnchors.length}.`,
      };
    }

    const nextIndices: number[] = [];
    const nextAnchors: ShellTransferFaceAnchor[] = [];
    if (hasOvAnchors) {
      const usedOvIndices = new Map<number, number>();
      for (let i = 0; i < ov.faceAnchors.length; i++) {
        const anchor = ov.faceAnchors[i];
        const res = resolveFaceAnchor(anchor, `override[${ovIdx}].face[${i}]`);
        if (!res.ok) return res;
        const priorIdx = usedOvIndices.get(res.index);
        if (priorIdx !== undefined) {
          return {
            ok: false,
            reason: `Override[${ovIdx}] face anchor collision: face[${priorIdx}] and face[${i}] both mapped to face index ${res.index}.`,
          };
        }
        if (openingIndexSet.has(res.index)) {
          return {
            ok: false,
            reason: `Override[${ovIdx}].face[${i}] mapped to face index ${res.index}, which is also marked as an opening face.`,
          };
        }
        usedOvIndices.set(res.index, i);
        nextIndices.push(res.index);
        nextAnchors.push({ ...anchor, expectedIndex: res.index });
        if (res.reordered) reorderedOverrideFaces.push(res.index);
      }
    } else {
      for (let i = 0; i < ov.faceIndices.length; i++) {
        const idx = ov.faceIndices[i];
        if (!Number.isInteger(idx) || idx < 0 || idx >= faceCount) {
          return {
            ok: false,
            reason: `Override[${ovIdx}] face index ${idx} out of bounds [0, ${faceCount - 1}].`,
          };
        }
        if (allowedFaceIndices !== null && !allowedFaceIndices.has(idx)) {
          return {
            ok: false,
            reason: `Override[${ovIdx}] face index ${idx} does not belong to verified target solid ${targetSolidIndex}.`,
          };
        }
        if (openingIndexSet.has(idx)) {
          return {
            ok: false,
            reason: `Override[${ovIdx}] face index ${idx} conflicts with an opening face.`,
          };
        }
        nextIndices.push(idx);
      }
    }

    verifiedOverrides.push({
      thickness: ov.thickness,
      faceIndices: nextIndices,
      faceAnchors: nextAnchors,
    });
  }

  return {
    ok: true,
    targetSolidIndex,
    solidCount,
    reorderedSolid,
    openingFaceIndices: verifiedOpeningIndices,
    reorderedOpeningFaces,
    faceThicknessOverrides: verifiedOverrides,
    reorderedOverrideFaces,
    warnings,
  };
}
