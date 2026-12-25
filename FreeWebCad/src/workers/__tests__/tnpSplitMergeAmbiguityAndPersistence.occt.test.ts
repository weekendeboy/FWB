/**
 * Sprint 3 / S3-8 真實 OpenCASCADE WASM 整合驗收測試：T01–T04
 *
 * 覆蓋範圍：
 * - T01：10 mm 邊分裂為 5+5 mm 兩段
 *   - edgePickParam = 0.2 / 0.8 單邊模式各自精準選中對應子段
 *   - edgePickParam = 0.5 且無其他證據時必須回傳 AMBIGUOUS（拒絕猜測）
 *   - selectionIntent: 'CHAIN' 模式允許展開返回兩段
 *   - 反轉候選列舉順序後結果完全一致（順序無關）
 * - T02：4 類特徵（不等距倒角基準面、分模線拔模邊/目標面、附著草圖支撐面、退縮圓角頂點）
 *   - 編輯尺寸 → Undo → Redo → 無網格快取 .wcad 存讀檔 → 再改尺寸
 *   - 驗證幾何一致且相同輸入再重算一次，新增修復回寫（repairedFeatures）= 0
 * - T03：對稱孔、面合併、來源刪除、新邊沿用舊索引與獨立實體隔離
 *   - 對稱孔無區分證據時回傳 AMBIGUOUS（零錯接）
 *   - 兩獨立支撐面合併 (MERGE) 為單一面時禁止靜默降級放行
 *   - 來源已刪除 (IsDeleted) 時必須回傳 DELETED（不得吸附最近面）
 *   - 新邊沿用舊索引不得誤接，未受影響之獨立實體完全不變
 * - T04：舊版 1.0.0 純索引 .wcad 升級
 *   - 來源可重建之舊檔經重算後補回完整幾何指紋，再存讀一致且零多餘回寫
 *   - 來源已遺失之舊檔明確標示 MISSING 並要求重選
 *
 * 注意：真實 OCCT 執行、WASM 零洩漏壓測與瀏覽器 E2E 留待本機執行。
 * File: FreeWebCad/src/workers/__tests__/tnpSplitMergeAmbiguityAndPersistence.occt.test.ts
 */

import * as fflate from 'fflate';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { installOCCT76CompatLayer } from '../cad/occtCompat';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry, shapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine, extractPlaneFromSolidFace } from '../cad/DAGEngine';
import {
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
  EvolutionHistorySession,
  recordBuilderEvolution,
  requireResolvedSubShape,
  resolveSubShapeRefDetailed,
  type TopoHistoryProvider,
} from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { combineShapesIntoCompound } from '../cad/operations/makeTransform';
import { WCADReader } from '../../io/wcad/WCADReader';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { useHistoryStore } from '../../store/useHistoryStore';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { project3Dto2D, SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  ChamferFeature,
  DraftFeature,
  FeatureNode,
  FilletFeature,
  PadFeature,
  SketchFeature,
} from '../../types/features';
import type { Vector3D } from '../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { SketchEntity, SketchLineEntity } from '../../types/sketch';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { DAGRepairedFeatureUpdate } from '../../types/worker-rpc';

const SHAPE_HASH_UPPER = 0x3fffffff;

function getEnumNumericValue(enumObj: unknown, key: string): number | undefined {
  if ((typeof enumObj !== 'object' && typeof enumObj !== 'function') || enumObj === null) {
    return undefined;
  }
  const entry = (enumObj as Record<string, unknown>)[key];
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object' && entry !== null && 'value' in entry) {
    const val = (entry as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function getTopAbsShapeEnumEntry(
  oc: OpenCascadeInstance,
  key: 'TopAbs_SOLID' | 'TopAbs_FACE' | 'TopAbs_EDGE' | 'TopAbs_VERTEX' | 'TopAbs_SHAPE'
): typeof oc.TopAbs_ShapeEnum.TopAbs_SHAPE {
  const enumObj = oc.TopAbs_ShapeEnum as unknown;
  if ((typeof enumObj !== 'object' && typeof enumObj !== 'function') || enumObj === null) {
    throw new Error(`TopAbs_ShapeEnum unavailable when reading ${key}`);
  }
  const record = enumObj as Record<string, unknown>;
  if (!(key in record)) {
    throw new Error(`TopAbs_ShapeEnum missing entry ${key}`);
  }
  return record[key] as typeof oc.TopAbs_ShapeEnum.TopAbs_SHAPE;
}

function isSameTopoShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
}

function safeShapeHash(shape: TopoDS_Shape): number {
  if (typeof shape.HashCode !== 'function') return 0;
  try {
    return shape.HashCode(SHAPE_HASH_UPPER);
  } catch {
    return 0;
  }
}

function collectUniqueSubShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  kind: 'TopAbs_SOLID' | 'TopAbs_FACE' | 'TopAbs_EDGE' | 'TopAbs_VERTEX',
  scope: OCCTScope
): TopoDS_Shape[] {
  const targetEnum = getTopAbsShapeEnumEntry(oc, kind);
  const stopEnum = getTopAbsShapeEnumEntry(oc, 'TopAbs_SHAPE');
  const buckets = new Map<number, TopoDS_Shape[]>();
  const unique: TopoDS_Shape[] = [];
  const exp = scope.track(new oc.TopExp_Explorer_2(shape, targetEnum, stopEnum));
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      const h = safeShapeHash(cur);
      const list = buckets.get(h);
      if (list) {
        if (!list.some((existing) => isSameTopoShape(existing, cur))) {
          list.push(cur);
          unique.push(cur);
        }
      } else {
        buckets.set(h, [cur]);
        unique.push(cur);
      }
    }
    exp.Next();
  }
  return unique;
}

function makeBoxAt(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  dx: number,
  dy: number,
  dz: number,
  scope: OCCTScope
): TopoDS_Shape {
  const p = scope.track(new oc.gp_Pnt_3(origin.x, origin.y, origin.z));
  const maker = scope.track(new oc.BRepPrimAPI_MakeBox_2(p, dx, dy, dz));
  maker.Build();
  expect(maker.IsDone()).toBe(true);
  return scope.track(maker.Shape());
}

function makeCylinderAt(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  axisDir: Vector3D,
  radius: number,
  height: number,
  scope: OCCTScope
): TopoDS_Shape {
  if (typeof oc.BRepPrimAPI_MakeCylinder_3 !== 'function') {
    throw new Error('BRepPrimAPI_MakeCylinder_3 is unavailable in this OCCT build');
  }
  const p = scope.track(new oc.gp_Pnt_3(origin.x, origin.y, origin.z));
  const d = scope.track(new oc.gp_Dir_4(axisDir.x, axisDir.y, axisDir.z));
  const ax = scope.track(new oc.gp_Ax2_3(p, d));
  const maker = scope.track(new oc.BRepPrimAPI_MakeCylinder_3(ax, radius, height));
  maker.Build();
  expect(maker.IsDone()).toBe(true);
  return scope.track(maker.Shape());
}

function computeVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return Math.abs(props.Mass());
}

function computeVolumeAndCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { volume: number; centroid: Vector3D } {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  const com = scope.track(props.CentreOfMass());
  return {
    volume: Math.abs(props.Mass()),
    centroid: { x: com.X(), y: com.Y(), z: com.Z() },
  };
}

function measureBoundingBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { min: Vector3D; max: Vector3D } {
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  return {
    min: { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
    max: { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
  };
}

function isShapeValid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_1(shape);
}

function findEdgeIndexByPredicate(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  predicate: (mid: Vector3D, len: number) => boolean,
  scope: OCCTScope
): number {
  const sub = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < sub.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, sub, 'EDGE', i)));
    const lp = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(edge, lp, false, false);
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const uMid = (curve.FirstParameter() + curve.LastParameter()) * 0.5;
    const pt = scope.track(curve.Value(uMid));
    if (predicate({ x: pt.X(), y: pt.Y(), z: pt.Z() }, lp.Mass())) {
      return i;
    }
  }
  throw new Error('Expected edge not found');
}

function findFaceIndexByPredicate(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  predicate: (centroid: Vector3D, area: number, surfaceType: string | undefined) => boolean,
  scope: OCCTScope
): number {
  const sub = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < sub.faceCount; i++) {
    const fp = computeSubShapeFingerprint(
      oc,
      getSubShape(oc, sub, 'FACE', i),
      'FACE',
      scope
    );
    if (predicate(fp.centroid, fp.areaOrLength, fp.surfaceType)) {
      return i;
    }
  }
  throw new Error('Expected face not found');
}

function findVertexIndexNear(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  target: Vector3D,
  tol: number,
  scope: OCCTScope
): number {
  const sub = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < sub.vertexCount; i++) {
    const vtx = scope.track(oc.TopoDS.Vertex_1(getSubShape(oc, sub, 'VERTEX', i)));
    const pt = scope.track(oc.BRep_Tool.Pnt(vtx));
    if (Math.hypot(pt.X() - target.x, pt.Y() - target.y, pt.Z() - target.z) <= tol) {
      return i;
    }
  }
  throw new Error(`Expected vertex near (${target.x}, ${target.y}, ${target.z}) not found`);
}

function findIncidentEdgeIndicesAtVertex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  vertexPt: Vector3D,
  tol: number,
  scope: OCCTScope
): number[] {
  const sub = buildSubShapeIndex(oc, shape, scope);
  const result: number[] = [];
  for (let i = 0; i < sub.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, sub, 'EDGE', i)));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const p1 = scope.track(curve.Value(curve.FirstParameter()));
    const p2 = scope.track(curve.Value(curve.LastParameter()));
    const d1 = Math.hypot(p1.X() - vertexPt.x, p1.Y() - vertexPt.y, p1.Z() - vertexPt.z);
    const d2 = Math.hypot(p2.X() - vertexPt.x, p2.Y() - vertexPt.y, p2.Z() - vertexPt.z);
    if (d1 <= tol || d2 <= tol) {
      result.push(i);
    }
  }
  return result;
}

function makeRectLines(
  prefix: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchLineEntity[] {
  return [
    { id: `${prefix}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${prefix}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${prefix}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${prefix}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

function makeSketchFeature(
  id: string,
  name: string,
  plane: SketchFeature['plane'],
  supportPlaneId: string,
  lines: SketchLineEntity[],
  supportFaceRef?: TopoSubShapeRef
): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const line of lines) {
    entities[line.id] = line;
  }
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId,
    ...(supportFaceRef ? { supportFaceRef } : {}),
    plane,
    entities,
    constraints: {},
  };
}

function cloneDoc(doc: DocumentTree): DocumentTree {
  return JSON.parse(JSON.stringify(doc)) as DocumentTree;
}

function findFeatureInDoc<T extends FeatureNode>(doc: DocumentTree, featureId: string): T {
  for (const body of doc.bodies) {
    const found = body.features.find((f) => f.id === featureId);
    if (found) return found as T;
  }
  throw new Error(`Feature "${featureId}" not found in document`);
}

function applyRepairedFeaturesToDoc(
  doc: DocumentTree,
  repairedFeatures: readonly DAGRepairedFeatureUpdate[]
): DocumentTree {
  const next = cloneDoc(doc);
  for (const upd of repairedFeatures) {
    for (const body of next.bodies) {
      const idx = body.features.findIndex((f) => f.id === upd.featureId);
      if (idx === -1) continue;
      const target = body.features[idx] as unknown as Record<string, unknown>;
      const updRecord = upd as unknown as Record<string, unknown>;
      for (const key of Object.keys(updRecord)) {
        if (key === 'featureId' || key === 'repairVersion') continue;
        if (updRecord[key] !== undefined) {
          target[key] = JSON.parse(JSON.stringify(updRecord[key])) as unknown;
        }
      }
    }
  }
  return next;
}

function cloneRefWithoutEvidence(ref: TopoSubShapeRef): TopoSubShapeRef {
  return {
    persistentId: ref.persistentId,
    sourceFeatureId: ref.sourceFeatureId,
    subType: ref.subType,
    localIndex: ref.localIndex,
    fingerprint: {
      curveType: ref.fingerprint.curveType,
      surfaceType: ref.fingerprint.surfaceType,
      areaOrLength: ref.fingerprint.areaOrLength,
      centroid: { ...ref.fingerprint.centroid },
      ...(ref.fingerprint.normalOrDirection
        ? { normalOrDirection: { ...ref.fingerprint.normalOrDirection } }
        : {}),
      adjacentSubShapeHashes: [],
    },
  };
}

function buildLegacyV1WcadBuffer(doc: DocumentTree): Uint8Array {
  const legacyMeta = {
    version: '1.0.0',
    createdAt: '2026-01-01T00:00:00.000Z',
    application: 'FreeWebCad',
    unit: doc.unit,
  };
  return fflate.zipSync(
    {
      'doc.json': fflate.strToU8(JSON.stringify(doc, null, 2)),
      'meta.json': fflate.strToU8(JSON.stringify(legacyMeta, null, 2)),
    },
    { level: 6 }
  );
}

describe('S3-8 Real OCCT: T01–T04 Split/Merge, Ambiguity Guard & Persistence', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    installOCCT76CompatLayer(oc);
  }, 120_000);

  afterEach(() => {
    shapeRegistry.clear();
    useHistoryStore.getState().clearHistory();
  });

  it('T01: 10 mm 邊分裂為 5+5 時支援 0.2/0.8 精準選段、0.5 無證據回傳 AMBIGUOUS、CHAIN 展開與順序無關', () => {
    const scope = new OCCTScope();
    try {
      // 確認 Embind 列舉相容檢查可正確讀取 OCCT 7.6.2 列舉數值
      expect(getEnumNumericValue(oc.TopAbs_ShapeEnum, 'TopAbs_EDGE')).toBeDefined();
      expect(getEnumNumericValue(oc.TopAbs_ShapeEnum, 'TopAbs_FACE')).toBeDefined();

      // 原始 10x20x10 長方體，頂前邊 (y=0, z=10, x∈[0,10]) 長度精確為 10 mm
      const origBox = makeBoxAt(oc, { x: 0, y: 0, z: 0 }, 10, 20, 10, scope);
      const origEdgeIdx = findEdgeIndexByPredicate(
        oc,
        origBox,
        (mid, len) =>
          Math.abs(mid.y) < 1e-3 &&
          Math.abs(mid.z - 10) < 1e-3 &&
          Math.abs(len - 10) < 1e-2,
        scope
      );
      const origEdgeRef = createTopoSubShapeRef(
        oc,
        origBox,
        'EDGE',
        origEdgeIdx,
        'pad_orig',
        'pad_orig:Edge',
        scope
      );
      const origAxisX = origEdgeRef.fingerprint.normalOrDirection?.x ?? 1;

      // 透過兩個相鄰 5x20x10 方塊聯集（不做 UnifySameDomain）將該 10 mm 邊分裂為兩段各 5 mm
      const leftHalf = makeBoxAt(oc, { x: 0, y: 0, z: 0 }, 5, 20, 10, scope);
      const rightHalf = makeBoxAt(oc, { x: 5, y: 0, z: 0 }, 5, 20, 10, scope);
      const mkFuse = scope.track(new oc.BRepAlgoAPI_Fuse_3(leftHalf, rightHalf));
      mkFuse.Build();
      expect(mkFuse.IsDone()).toBe(true);
      const splitSolid = scope.track(mkFuse.Shape());
      expect(isShapeValid(oc, splitSolid, scope)).toBe(true);

      // 以 TopExp_Explorer 去重確認分裂後頂前邊確為 2 段 5 mm 子邊
      const uniqueEdges = collectUniqueSubShapes(oc, splitSolid, 'TopAbs_EDGE', scope);
      expect(uniqueEdges.length).toBeGreaterThan(12);

      const segLeftIdx = findEdgeIndexByPredicate(
        oc,
        splitSolid,
        (mid, len) =>
          Math.abs(mid.y) < 1e-3 &&
          Math.abs(mid.z - 10) < 1e-3 &&
          Math.abs(mid.x - 2.5) < 1e-2 &&
          Math.abs(len - 5) < 1e-2,
        scope
      );
      const segRightIdx = findEdgeIndexByPredicate(
        oc,
        splitSolid,
        (mid, len) =>
          Math.abs(mid.y) < 1e-3 &&
          Math.abs(mid.z - 10) < 1e-3 &&
          Math.abs(mid.x - 7.5) < 1e-2 &&
          Math.abs(len - 5) < 1e-2,
        scope
      );
      expect(segLeftIdx).not.toBe(segRightIdx);

      const expectedAt02 = origAxisX >= 0 ? segLeftIdx : segRightIdx;
      const expectedAt08 = origAxisX >= 0 ? segRightIdx : segLeftIdx;

      const buildSplitSession = (order: [number, number]): EvolutionHistorySession => {
        const session = new EvolutionHistorySession();
        session.addOrComposeStep({
          featureId: 'split_op',
          inputSourceFeatureId: 'pad_orig',
          faceMap: new Map(),
          edgeMap: new Map([[origEdgeIdx, order]]),
          modifiedEdgeMap: new Map([[origEdgeIdx, order]]),
          deletedFaces: new Set(),
          deletedEdges: new Set(),
        });
        return session;
      };

      const sessionForward = buildSplitSession([segLeftIdx, segRightIdx]);
      const sessionReversed = buildSplitSession([segRightIdx, segLeftIdx]);

      // 1) edgePickParam = 0.2 與 0.8 單邊模式各自精準命中正確分段
      const ref02Fwd: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.2,
        selectionIntent: 'SINGLE',
      };
      const ref02Rev: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.2,
        selectionIntent: 'SINGLE',
      };
      const diag02Fwd = resolveSubShapeRefDetailed(oc, splitSolid, ref02Fwd, scope, sessionForward);
      const diag02Rev = resolveSubShapeRefDetailed(oc, splitSolid, ref02Rev, scope, sessionReversed);
      expect(diag02Fwd.status).toBe('MATCHED');
      expect(diag02Fwd.result?.resolvedIndex).toBe(expectedAt02);
      expect(diag02Rev.status).toBe('MATCHED');
      expect(diag02Rev.result?.resolvedIndex).toBe(expectedAt02);
      expect(diag02Fwd.candidates.map((c) => c.index)).toEqual(
        diag02Rev.candidates.map((c) => c.index)
      );

      const ref08Fwd: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.8,
        selectionIntent: 'SINGLE',
      };
      const ref08Rev: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.8,
        selectionIntent: 'SINGLE',
      };
      const diag08Fwd = resolveSubShapeRefDetailed(oc, splitSolid, ref08Fwd, scope, sessionForward);
      const diag08Rev = resolveSubShapeRefDetailed(oc, splitSolid, ref08Rev, scope, sessionReversed);
      expect(diag08Fwd.status).toBe('MATCHED');
      expect(diag08Fwd.result?.resolvedIndex).toBe(expectedAt08);
      expect(diag08Rev.status).toBe('MATCHED');
      expect(diag08Rev.result?.resolvedIndex).toBe(expectedAt08);
      expect(diag08Fwd.candidates.map((c) => c.index)).toEqual(
        diag08Rev.candidates.map((c) => c.index)
      );

      // 2) edgePickParam = 0.5 且無其他證據時必須回傳 AMBIGUOUS（拒絕猜測）
      const ref05Fwd: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.5,
        selectionIntent: 'SINGLE',
      };
      const ref05Rev: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.5,
        selectionIntent: 'SINGLE',
      };
      const diag05Fwd = resolveSubShapeRefDetailed(oc, splitSolid, ref05Fwd, scope, sessionForward);
      const diag05Rev = resolveSubShapeRefDetailed(oc, splitSolid, ref05Rev, scope, sessionReversed);
      expect(diag05Fwd.status).toBe('AMBIGUOUS');
      expect(diag05Fwd.result).toBeNull();
      expect(diag05Fwd.candidates.length).toBe(2);
      expect(diag05Rev.status).toBe('AMBIGUOUS');
      expect(diag05Rev.result).toBeNull();
      expect(diag05Fwd.candidates.map((c) => c.index)).toEqual(
        diag05Rev.candidates.map((c) => c.index)
      );

      // 3) selectionIntent = 'CHAIN' 允許展開返回兩段，且順序與候選列舉順序無關
      const refChainFwd: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.5,
        selectionIntent: 'CHAIN',
      };
      const refChainRev: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(origEdgeRef),
        edgePickParam: 0.5,
        selectionIntent: 'CHAIN',
      };
      const diagChainFwd = resolveSubShapeRefDetailed(
        oc,
        splitSolid,
        refChainFwd,
        scope,
        sessionForward
      );
      const diagChainRev = resolveSubShapeRefDetailed(
        oc,
        splitSolid,
        refChainRev,
        scope,
        sessionReversed
      );
      expect(diagChainFwd.status).toBe('MATCHED');
      expect(diagChainFwd.result?.resolvedIndices).toHaveLength(2);
      expect(new Set(diagChainFwd.result?.resolvedIndices)).toEqual(
        new Set([segLeftIdx, segRightIdx])
      );
      expect(diagChainRev.status).toBe('MATCHED');
      expect(diagChainFwd.result?.resolvedIndices).toEqual(diagChainRev.result?.resolvedIndices);
      expect(diagChainFwd.candidates.map((c) => c.index)).toEqual(
        diagChainRev.candidates.map((c) => c.index)
      );
    } finally {
      scope.dispose();
    }
  });

  it('T02: 4 類特徵（附著草圖支撐面、不等距倒角基準面、分模線拔模邊/目標面、退縮圓角頂點）編輯→復原→重做→無快取存讀檔→再改尺寸且零額外回寫', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      // Body 1: 底座 60x40x20 + 附著草圖凸台 20x16x10 + 凸台頂前邊不等距倒角 (2 x 1 mm, 基準面為凸台頂面)
      const skBase = makeSketchFeature(
        'sk-base',
        'BaseSketch',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('base', 0, 0, 60, 40)
      );
      const padBase: PadFeature = {
        id: 'pad-base',
        name: 'BasePad',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      // Body 2: 40x30x20 實體 + 分模線拔模 (PARTING_LINE, 單側 6°, 後側面與頂後邊)
      const skDraft = makeSketchFeature(
        'sk-draft',
        'DraftSketch',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('dr', 100, 0, 140, 30)
      );
      const padDraft: PadFeature = {
        id: 'pad-draft',
        name: 'DraftPad',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skDraft.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      // Body 3: 40x40x40 實體 + 退縮圓角頂點 (R=4 mm, corner setback d=10 mm)
      const skSetback = makeSketchFeature(
        'sk-setback',
        'SetbackSketch',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('sb', 200, 0, 240, 40)
      );
      const padSetback: PadFeature = {
        id: 'pad-setback',
        name: 'SetbackPad',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skSetback.id,
        depth: 40,
        isSymmetric: false,
        isReversed: false,
      };

      let doc: DocumentTree = {
        id: 'doc-t02',
        name: 'S38_T02_Lifecycle',
        unit: 'MMGS',
        activeBodyId: 'body-chamfer',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-chamfer',
            name: 'ChamferAndAttachedBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase],
          },
          {
            id: 'body-draft',
            name: 'PartingDraftBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skDraft, padDraft],
          },
          {
            id: 'body-setback',
            name: 'SetbackFilletBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skSetback, padSetback],
          },
        ],
      };

      // 先建構基礎實體以擷取 4 類特徵之精準拓撲參照
      dag.recomputeDocument(doc, oc);

      // (1) Body 1: 附著草圖支撐面 -> 凸台 -> 不等距倒角
      const baseSolid = registry.get(padBase.id)!;
      const baseTopIdx = findFaceIndexByPredicate(
        oc,
        baseSolid,
        (c, _a, st) => st === 'PLANE' && Math.abs(c.z - 20) < 1e-3,
        scope
      );
      const baseTopRef = createTopoSubShapeRef(
        oc,
        baseSolid,
        'FACE',
        baseTopIdx,
        padBase.id,
        'pad-base:Face',
        scope
      );
      const baseTopPlane = extractPlaneFromSolidFace(oc, baseSolid, baseTopIdx, scope)!;
      const bossCenter2d = project3Dto2D({ x: 30, y: 20, z: 20 }, baseTopPlane);
      const skBoss = makeSketchFeature(
        'sk-boss',
        'AttachedBossSketch',
        baseTopPlane,
        baseTopRef.persistentId,
        makeRectLines(
          'boss',
          bossCenter2d.x - 10,
          bossCenter2d.y - 8,
          bossCenter2d.x + 10,
          bossCenter2d.y + 8
        ),
        baseTopRef
      );
      const padBoss: PadFeature = {
        id: 'pad-boss',
        name: 'BossPad',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBoss.id,
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };
      doc.bodies[0].features.push(skBoss, padBoss);
      dag.recomputeDocument(doc, oc);

      const bossSolid = registry.get(padBoss.id)!;
      const bossTopIdx = findFaceIndexByPredicate(
        oc,
        bossSolid,
        (c, _a, st) => st === 'PLANE' && Math.abs(c.z - 30) < 1e-3,
        scope
      );
      const bossTopRef = createTopoSubShapeRef(
        oc,
        bossSolid,
        'FACE',
        bossTopIdx,
        padBoss.id,
        'pad-boss:Face',
        scope
      );
      const bossFrontTopEdgeIdx = findEdgeIndexByPredicate(
        oc,
        bossSolid,
        (mid, len) =>
          Math.abs(mid.z - 30) < 1e-3 &&
          Math.abs(mid.y - 12) < 1e-3 &&
          Math.abs(len - 20) < 1e-2,
        scope
      );
      const bossFrontTopEdgeRef = createTopoSubShapeRef(
        oc,
        bossSolid,
        'EDGE',
        bossFrontTopEdgeIdx,
        padBoss.id,
        'pad-boss:Edge',
        scope
      );
      const chAsym: ChamferFeature = {
        id: 'ch-asym',
        name: 'AsymChamfer',
        type: 'CHAMFER',
        isVisible: true,
        isSuppressed: false,
        distance: 2,
        distance2: 1,
        targetEdges: [bossFrontTopEdgeRef],
        refFaceSubShapeRef: bossTopRef,
      };
      doc.bodies[0].features.push(chAsym);

      // (2) Body 2: 分模線拔模（後側面 + 頂後邊分模線）
      const draftBaseSolid = registry.get(padDraft.id)!;
      const rearFaceIdx = findFaceIndexByPredicate(
        oc,
        draftBaseSolid,
        (c, _a, st) => st === 'PLANE' && Math.abs(c.y - 30) < 1e-3 && Math.abs(c.z - 10) < 1e-2,
        scope
      );
      const rearFaceRef = createTopoSubShapeRef(
        oc,
        draftBaseSolid,
        'FACE',
        rearFaceIdx,
        padDraft.id,
        'pad-draft:Face',
        scope
      );
      const rearTopEdgeIdx = findEdgeIndexByPredicate(
        oc,
        draftBaseSolid,
        (mid, len) =>
          Math.abs(mid.y - 30) < 1e-3 &&
          Math.abs(mid.z - 20) < 1e-3 &&
          Math.abs(len - 40) < 1e-2,
        scope
      );
      const rearTopEdgeRef = createTopoSubShapeRef(
        oc,
        draftBaseSolid,
        'EDGE',
        rearTopEdgeIdx,
        padDraft.id,
        'pad-draft:Edge',
        scope
      );
      const draftParting: DraftFeature = {
        id: 'draft-parting',
        name: 'PartingLineDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [rearFaceRef],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 6,
        draftMode: 'PARTING_LINE',
        partingEdges: [rearTopEdgeRef],
        allowFaceSplit: false,
        bothSidesMode: 'SINGLE_SIDE',
      };
      doc.bodies[1].features.push(draftParting);

      // (3) Body 3: 退縮圓角頂點
      const sbBaseSolid = registry.get(padSetback.id)!;
      const sbCorner: Vector3D = { x: 240, y: 40, z: 40 };
      const sbVertexIdx = findVertexIndexNear(oc, sbBaseSolid, sbCorner, 1e-3, scope);
      const sbVertexRef = createTopoSubShapeRef(
        oc,
        sbBaseSolid,
        'VERTEX',
        sbVertexIdx,
        padSetback.id,
        'pad-setback:Vertex',
        scope
      );
      const sbEdgeIndices = findIncidentEdgeIndicesAtVertex(oc, sbBaseSolid, sbCorner, 1e-3, scope);
      expect(sbEdgeIndices.length).toBe(3);
      const sbEdgeRefs = sbEdgeIndices.map((idx) =>
        createTopoSubShapeRef(oc, sbBaseSolid, 'EDGE', idx, padSetback.id, 'pad-setback:Edge', scope)
      );
      const filletSetback: FilletFeature = {
        id: 'fillet-setback',
        name: 'SetbackFillet',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'CONSTANT',
        radius: 4,
        targetEdges: sbEdgeRefs,
        setbackVertices: [
          {
            vertexRef: sbVertexRef,
            edgeDistances: sbEdgeRefs.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 10,
            })),
          },
        ],
      };
      doc.bodies[2].features.push(filletSetback);

      const measureBodyVolumes = (reg: ShapeRegistry): [number, number, number] => [
        computeVolume(oc, reg.get('ch-asym')!, scope),
        computeVolume(oc, reg.get('draft-parting')!, scope),
        computeVolume(oc, reg.get('fillet-setback')!, scope),
      ];

      // 步驟 1：基準全重算
      dag.recomputeDocument(doc, oc);
      const metaBase = dag.getLastRecomputeMetadata()!;
      expect(metaBase.featureStatuses?.['sk-boss']).toBe('SUCCESS');
      expect(metaBase.featureStatuses?.['ch-asym']).toBe('SUCCESS');
      expect(metaBase.featureStatuses?.['draft-parting']).toBe('SUCCESS');
      expect(metaBase.featureStatuses?.['fillet-setback']).toBe('SUCCESS');
      if (metaBase.repairedFeatures.length > 0) {
        doc = applyRepairedFeaturesToDoc(doc, metaBase.repairedFeatures);
      }
      const baselineVols = measureBodyVolumes(registry);
      const history = useHistoryStore.getState();
      history.pushSnapshot(doc);

      // 步驟 2：編輯 4 類特徵關聯尺寸
      const editedDoc = cloneDoc(doc);
      findFeatureInDoc<PadFeature>(editedDoc, 'pad-base').depth = 26;
      findFeatureInDoc<ChamferFeature>(editedDoc, 'ch-asym').distance = 3;
      findFeatureInDoc<DraftFeature>(editedDoc, 'draft-parting').angle = 8;
      findFeatureInDoc<FilletFeature>(editedDoc, 'fillet-setback').radius = 5;
      doc = editedDoc;

      dag.recomputeDocument(doc, oc);
      const metaEdited = dag.getLastRecomputeMetadata()!;
      expect(metaEdited.featureStatuses?.['ch-asym']).toBe('SUCCESS');
      expect(metaEdited.featureStatuses?.['draft-parting']).toBe('SUCCESS');
      expect(metaEdited.featureStatuses?.['fillet-setback']).toBe('SUCCESS');
      doc = applyRepairedFeaturesToDoc(doc, metaEdited.repairedFeatures);
      const editedVols = measureBodyVolumes(registry);
      expect(Math.abs(editedVols[0] - baselineVols[0])).toBeGreaterThan(100);
      expect(Math.abs(editedVols[1] - baselineVols[1])).toBeGreaterThan(10);
      expect(Math.abs(editedVols[2] - baselineVols[2])).toBeGreaterThan(10);

      // 步驟 3：復原 (Undo) → 幾何回歸基準
      const undoneDoc = useHistoryStore.getState().undo(doc);
      expect(undoneDoc).not.toBeNull();
      doc = undoneDoc!;
      dag.recomputeDocument(doc, oc);
      const metaUndo = dag.getLastRecomputeMetadata()!;
      expect(metaUndo.featureStatuses?.['ch-asym']).toBe('SUCCESS');
      expect(metaUndo.featureStatuses?.['draft-parting']).toBe('SUCCESS');
      expect(metaUndo.featureStatuses?.['fillet-setback']).toBe('SUCCESS');
      const undoVols = measureBodyVolumes(registry);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(undoVols[i] - baselineVols[i])).toBeLessThan(0.5);
      }

      // 步驟 4：重做 (Redo) → 幾何回到編輯狀態
      const redoneDoc = useHistoryStore.getState().redo(doc);
      expect(redoneDoc).not.toBeNull();
      doc = redoneDoc!;
      dag.recomputeDocument(doc, oc);
      const metaRedo = dag.getLastRecomputeMetadata()!;
      expect(metaRedo.featureStatuses?.['ch-asym']).toBe('SUCCESS');
      expect(metaRedo.featureStatuses?.['draft-parting']).toBe('SUCCESS');
      expect(metaRedo.featureStatuses?.['fillet-setback']).toBe('SUCCESS');
      const redoVols = measureBodyVolumes(registry);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(redoVols[i] - editedVols[i])).toBeLessThan(0.5);
      }

      // 步驟 5：無網格快取 .wcad 存讀檔，並於全新 ShapeRegistry / DAGEngine 重算
      const savedBytes = WCADWriter.serialize(doc, [], undefined, { includeMeshCache: false });
      const reloadedPkg = WCADReader.deserialize(savedBytes);
      expect(reloadedPkg.meshes).toHaveLength(0);
      expect(reloadedPkg.legacyUpgradeSummary).toBeUndefined();

      const freshRegistry = new ShapeRegistry();
      const freshDag = new DAGEngine(freshRegistry);
      try {
        freshDag.recomputeDocument(reloadedPkg.document, oc);
        const metaReopen1 = freshDag.getLastRecomputeMetadata()!;
        expect(metaReopen1.featureStatuses?.['sk-boss']).toBe('SUCCESS');
        expect(metaReopen1.featureStatuses?.['ch-asym']).toBe('SUCCESS');
        expect(metaReopen1.featureStatuses?.['draft-parting']).toBe('SUCCESS');
        expect(metaReopen1.featureStatuses?.['fillet-setback']).toBe('SUCCESS');
        // 相同輸入重算（無快取冷啟動）：新增修復回寫必須 = 0
        expect(metaReopen1.repairedFeatures).toHaveLength(0);

        const reopenVols = measureBodyVolumes(freshRegistry);
        for (let i = 0; i < 3; i++) {
          expect(Math.abs(reopenVols[i] - editedVols[i])).toBeLessThan(0.5);
        }

        // 步驟 6：相同輸入再重算一次，新增修復回寫仍必須 = 0
        freshDag.clearFingerprints();
        freshDag.recomputeDocument(reloadedPkg.document, oc);
        const metaReopen2 = freshDag.getLastRecomputeMetadata()!;
        expect(metaReopen2.repairedFeatures).toHaveLength(0);

        // 步驟 7：讀檔後再改尺寸
        const resizedDoc = cloneDoc(reloadedPkg.document);
        findFeatureInDoc<PadFeature>(resizedDoc, 'pad-base').depth = 30;
        findFeatureInDoc<PadFeature>(resizedDoc, 'pad-draft').depth = 24;
        findFeatureInDoc<PadFeature>(resizedDoc, 'pad-setback').depth = 44;
        freshDag.recomputeDocument(resizedDoc, oc);
        const metaResized = freshDag.getLastRecomputeMetadata()!;
        expect(metaResized.featureStatuses?.['sk-boss']).toBe('SUCCESS');
        expect(metaResized.featureStatuses?.['ch-asym']).toBe('SUCCESS');
        expect(metaResized.featureStatuses?.['draft-parting']).toBe('SUCCESS');
        expect(metaResized.featureStatuses?.['fillet-setback']).toBe('SUCCESS');
        const resizedVols = measureBodyVolumes(freshRegistry);
        expect(resizedVols[0]).toBeGreaterThan(editedVols[0]);
        expect(resizedVols[1]).toBeGreaterThan(editedVols[1]);
        expect(resizedVols[2]).toBeGreaterThan(editedVols[2]);

        const stabilizedDoc = applyRepairedFeaturesToDoc(resizedDoc, metaResized.repairedFeatures);
        freshDag.clearFingerprints();
        freshDag.recomputeDocument(stabilizedDoc, oc);
        expect(freshDag.getLastRecomputeMetadata()!.repairedFeatures).toHaveLength(0);
      } finally {
        freshRegistry.clear();
      }
    } finally {
      registry.clear();
      scope.dispose();
    }
  });

  it('T03: 對稱孔歧義零錯接、兩支撐面 MERGE 禁止靜默降級、來源刪除回傳 DELETED、新邊沿用舊索引且獨立實體不變', () => {
    const scope = new OCCTScope();
    try {
      // (A) 對稱孔無區分證據 -> AMBIGUOUS（拒絕猜測且與候選列舉順序無關）
      const plate = makeBoxAt(oc, { x: 0, y: 0, z: 0 }, 60, 30, 10, scope);
      const holeToolA = makeCylinderAt(oc, { x: 15, y: 15, z: -2 }, { x: 0, y: 0, z: 1 }, 5, 14, scope);
      const holeToolB = makeCylinderAt(oc, { x: 45, y: 15, z: -2 }, { x: 0, y: 0, z: 1 }, 5, 14, scope);

      const cutA = scope.track(new oc.BRepAlgoAPI_Cut_3(plate, holeToolA));
      cutA.Build();
      expect(cutA.IsDone()).toBe(true);
      const plateOneHole = scope.track(cutA.Shape());

      const cutB = scope.track(new oc.BRepAlgoAPI_Cut_3(plateOneHole, holeToolB));
      cutB.Build();
      expect(cutB.IsDone()).toBe(true);
      const plateTwoHoles = scope.track(cutB.Shape());

      const cylLeftIdx = findFaceIndexByPredicate(
        oc,
        plateTwoHoles,
        (c, _a, st) => st === 'CYLINDER' && Math.abs(c.x - 15) < 0.5,
        scope
      );
      const cylRightIdx = findFaceIndexByPredicate(
        oc,
        plateTwoHoles,
        (c, _a, st) => st === 'CYLINDER' && Math.abs(c.x - 45) < 0.5,
        scope
      );
      const holeSampleRef = createTopoSubShapeRef(
        oc,
        plateTwoHoles,
        'FACE',
        cylLeftIdx,
        'hole_sym',
        'hole_sym:Face',
        scope
      );

      // 質心落在兩對稱孔正中央 (30, 15, 5)，無 pickPoint 與支撐面證據
      const symAmbiguousRef: TopoSubShapeRef = {
        persistentId: 'hole_sym:Face:symmetric',
        sourceFeatureId: 'hole_sym',
        subType: 'FACE',
        localIndex: cylLeftIdx,
        fingerprint: {
          surfaceType: 'CYLINDER',
          areaOrLength: holeSampleRef.fingerprint.areaOrLength,
          centroid: { x: 30, y: 15, z: 5 },
          adjacentSubShapeHashes: [],
        },
      };

      const symSessionFwd = new EvolutionHistorySession();
      symSessionFwd.addOrComposeStep({
        featureId: 'mirror_holes',
        inputSourceFeatureId: 'hole_sym',
        faceMap: new Map([[cylLeftIdx, [cylLeftIdx, cylRightIdx]]]),
        modifiedFaceMap: new Map([[cylLeftIdx, [cylLeftIdx, cylRightIdx]]]),
        edgeMap: new Map(),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
      });
      const symSessionRev = new EvolutionHistorySession();
      symSessionRev.addOrComposeStep({
        featureId: 'mirror_holes',
        inputSourceFeatureId: 'hole_sym',
        faceMap: new Map([[cylLeftIdx, [cylRightIdx, cylLeftIdx]]]),
        modifiedFaceMap: new Map([[cylLeftIdx, [cylRightIdx, cylLeftIdx]]]),
        edgeMap: new Map(),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
      });

      const symDiagFwd = resolveSubShapeRefDetailed(
        oc,
        plateTwoHoles,
        { ...symAmbiguousRef },
        scope,
        symSessionFwd
      );
      const symDiagRev = resolveSubShapeRefDetailed(
        oc,
        plateTwoHoles,
        { ...symAmbiguousRef },
        scope,
        symSessionRev
      );
      expect(symDiagFwd.status).toBe('AMBIGUOUS');
      expect(symDiagFwd.result).toBeNull();
      expect(symDiagFwd.candidates.length).toBeGreaterThanOrEqual(2);
      expect(symDiagRev.status).toBe('AMBIGUOUS');
      expect(symDiagFwd.candidates.map((c) => c.index)).toEqual(
        symDiagRev.candidates.map((c) => c.index)
      );

      // 提供明確 pickPoint 時可唯一鎖定左側孔
      const disambiguated = resolveSubShapeRefDetailed(
        oc,
        plateTwoHoles,
        {
          ...symAmbiguousRef,
          pickPoint: { x: 15, y: 15, z: 5 },
        },
        scope,
        symSessionFwd
      );
      expect(disambiguated.status).toBe('MATCHED');
      expect(disambiguated.result?.resolvedIndex).toBe(cylLeftIdx);

      // (B) 兩獨立支撐面 MERGE 為單一面時不得靜默降級放行
      const mergedBox = makeBoxAt(oc, { x: 0, y: 0, z: 0 }, 20, 20, 10, scope);
      const mergedTopIdx = findFaceIndexByPredicate(
        oc,
        mergedBox,
        (c, _a, st) => st === 'PLANE' && Math.abs(c.z - 10) < 1e-3,
        scope
      );
      const mergeSession = new EvolutionHistorySession();
      mergeSession.addOrComposeStep({
        featureId: 'unify_top',
        inputSourceFeatureId: 'dual_pad',
        faceMap: new Map([
          [10, [mergedTopIdx]],
          [11, [mergedTopIdx]],
        ]),
        modifiedFaceMap: new Map([
          [10, [mergedTopIdx]],
          [11, [mergedTopIdx]],
        ]),
        edgeMap: new Map(),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
      });
      const mergeDualRef: TopoSubShapeRef = {
        ...createTopoSubShapeRef(oc, mergedBox, 'FACE', mergedTopIdx, 'dual_pad', 'dual_pad:Face', scope),
        localIndex: 10,
        adjacentSupportFaces: ['feat_left:Face:10', 'feat_right:Face:11'],
      };
      const mergeDiag = resolveSubShapeRefDetailed(
        oc,
        mergedBox,
        mergeDualRef,
        scope,
        mergeSession,
        { requireDistinctParents: true }
      );
      expect(mergeDiag.status).toBe('AMBIGUOUS');
      expect(mergeDiag.result).toBeNull();
      expect(mergeDiag.reason).toContain('MERGE');
      expect(() =>
        requireResolvedSubShape(
          oc,
          mergedBox,
          { ...mergeDualRef },
          '雙支撐面合併檢查',
          scope,
          mergeSession,
          { requireDistinctParents: true }
        )
      ).toThrow(/\[TNP:AMBIGUOUS\]/);

      // (C) 來源已刪除 (IsDeleted) -> DELETED（即使正下方有鄰近面也不得吸附）
      const baseForDel = makeBoxAt(oc, { x: 0, y: 0, z: 0 }, 60, 60, 10, scope);
      const bossForDel = makeBoxAt(oc, { x: 24, y: 24, z: 10 }, 12, 12, 15, scope);
      const mkFuseBoss = scope.track(new oc.BRepAlgoAPI_Fuse_3(baseForDel, bossForDel));
      mkFuseBoss.Build();
      expect(mkFuseBoss.IsDone()).toBe(true);
      const withBoss = scope.track(mkFuseBoss.Shape());

      const bossTopIdx = findFaceIndexByPredicate(
        oc,
        withBoss,
        (c, _a, st) => st === 'PLANE' && Math.abs(c.z - 25) < 1e-3,
        scope
      );
      const bossTopRef: TopoSubShapeRef = {
        ...createTopoSubShapeRef(oc, withBoss, 'FACE', bossTopIdx, 'pad_boss', 'pad_boss:Face', scope),
        pickPoint: { x: 30, y: 30, z: 10 },
      };

      const wipeTool = makeBoxAt(oc, { x: 20, y: 20, z: 10 }, 20, 20, 20, scope);
      const mkCutBoss = scope.track(new oc.BRepAlgoAPI_Cut_3(withBoss, wipeTool));
      mkCutBoss.Build();
      expect(mkCutBoss.IsDone()).toBe(true);
      const wipedSolid = scope.track(mkCutBoss.Shape());

      const delSession = new EvolutionHistorySession();
      recordBuilderEvolution(
        oc,
        delSession,
        'cut_wipe_boss',
        'pad_boss',
        withBoss,
        wipedSolid,
        mkCutBoss as unknown as TopoHistoryProvider,
        scope
      );
      const delDiag = resolveSubShapeRefDetailed(oc, wipedSolid, bossTopRef, scope, delSession);
      expect(delDiag.status).toBe('DELETED');
      expect(delDiag.result).toBeNull();

      // (D) 新邊沿用舊索引不得誤接 + 未受影響獨立實體完全不變
      const solidA = makeBoxAt(oc, { x: 0, y: 0, z: 0 }, 20, 20, 10, scope);
      const solidB = makeBoxAt(oc, { x: 100, y: 0, z: 0 }, 20, 20, 10, scope);
      const solidBStatsBefore = computeVolumeAndCentroid(oc, solidB, scope);
      const solidBBBoxBefore = measureBoundingBox(oc, solidB, scope);
      const solidBFaceCountBefore = collectUniqueSubShapes(oc, solidB, 'TopAbs_FACE', scope).length;
      const solidBEdgeCountBefore = collectUniqueSubShapes(oc, solidB, 'TopAbs_EDGE', scope).length;

      const compBefore = scope.track(combineShapesIntoCompound(oc, [solidA, solidB], scope));
      const edgeOnAIdx = findEdgeIndexByPredicate(
        oc,
        compBefore,
        (mid, len) =>
          Math.abs(mid.x - 10) < 1e-2 &&
          Math.abs(mid.y) < 1e-3 &&
          Math.abs(mid.z - 10) < 1e-3 &&
          Math.abs(len - 20) < 1e-2,
        scope
      );
      const refOnA = createTopoSubShapeRef(
        oc,
        compBefore,
        'EDGE',
        edgeOnAIdx,
        'body_a',
        'body_a:Edge',
        scope,
        { sourceSolidKey: 'solid#0' }
      );

      // 切除 solidA 右前側讓該頂前邊被截短/替換，同時以相同 solidB 組成新 Compound
      const notchTool = makeBoxAt(oc, { x: 0, y: -1, z: 5 }, 20, 6, 8, scope);
      const mkCutA = scope.track(new oc.BRepAlgoAPI_Cut_3(solidA, notchTool));
      mkCutA.Build();
      expect(mkCutA.IsDone()).toBe(true);
      const solidAMod = scope.track(mkCutA.Shape());
      const compAfter = scope.track(combineShapesIntoCompound(oc, [solidAMod, solidB], scope));

      // 即使新邊沿用舊索引且跨實體存在同名索引，也不得靜默錯配到 solid#1 (solidB)
      const crossSolidRef: TopoSubShapeRef = {
        ...cloneRefWithoutEvidence(refOnA),
        sourceSolidKey: 'solid#1',
        localIndex: 0,
      };
      const crossSolidDiag = resolveSubShapeRefDetailed(oc, compAfter, crossSolidRef, scope);
      expect(crossSolidDiag.status).not.toBe('MATCHED');
      expect(crossSolidDiag.result).toBeNull();

      const reuseIndexSession = new EvolutionHistorySession();
      reuseIndexSession.addOrComposeStep({
        featureId: 'notch_a',
        inputSourceFeatureId: 'body_a',
        faceMap: new Map(),
        edgeMap: new Map(),
        deletedFaces: new Set(),
        deletedEdges: new Set([edgeOnAIdx]),
      });
      const reusedIdxDiag = resolveSubShapeRefDetailed(
        oc,
        compAfter,
        { ...refOnA },
        scope,
        reuseIndexSession
      );
      expect(reusedIdxDiag.status).toBe('DELETED');
      expect(reusedIdxDiag.result).toBeNull();

      // 驗證獨立實體 solidB 完全未受影響
      const solidsAfter = collectUniqueSubShapes(oc, compAfter, 'TopAbs_SOLID', scope);
      expect(solidsAfter).toHaveLength(2);
      const solidBAfter = solidsAfter.find(
        (s) => computeVolumeAndCentroid(oc, s, scope).centroid.x > 50
      );
      expect(solidBAfter).toBeDefined();
      const solidBStatsAfter = computeVolumeAndCentroid(oc, solidBAfter!, scope);
      const solidBBBoxAfter = measureBoundingBox(oc, solidBAfter!, scope);
      expect(Math.abs(solidBStatsAfter.volume - solidBStatsBefore.volume)).toBeLessThan(1e-6);
      expect(Math.abs(solidBStatsAfter.centroid.x - solidBStatsBefore.centroid.x)).toBeLessThan(1e-6);
      expect(Math.abs(solidBStatsAfter.centroid.y - solidBStatsBefore.centroid.y)).toBeLessThan(1e-6);
      expect(Math.abs(solidBStatsAfter.centroid.z - solidBStatsBefore.centroid.z)).toBeLessThan(1e-6);
      expect(Math.abs(solidBBBoxAfter.min.x - solidBBBoxBefore.min.x)).toBeLessThan(1e-6);
      expect(Math.abs(solidBBBoxAfter.max.z - solidBBBoxBefore.max.z)).toBeLessThan(1e-6);
      expect(collectUniqueSubShapes(oc, solidBAfter!, 'TopAbs_FACE', scope).length).toBe(
        solidBFaceCountBefore
      );
      expect(collectUniqueSubShapes(oc, solidBAfter!, 'TopAbs_EDGE', scope).length).toBe(
        solidBEdgeCountBefore
      );
    } finally {
      scope.dispose();
    }
  });

  it('T04: 舊版 1.0.0 純索引 .wcad 升級——可重建來源補回指紋且再存讀零回寫，遺失來源明確標示 MISSING', () => {
    const scope = new OCCTScope();
    try {
      // 1. 來源可重建的舊版 1.0.0 純索引 .wcad（缺少 tnpSchemaVersion 與幾何指紋）
      const skBase = makeSketchFeature(
        'sk-legacy',
        'LegacySketch',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('leg', 0, 0, 40, 40)
      );
      const padBase: PadFeature = {
        id: 'pad-legacy',
        name: 'LegacyPad',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };
      const filletLegacy: FilletFeature = {
        id: 'fillet-legacy',
        name: 'LegacyFillet',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 2,
        targetEdges: [
          {
            persistentId: 'pad-legacy:Edge:0',
            sourceFeatureId: 'pad-legacy',
            subType: 'EDGE',
            localIndex: 0,
            fingerprint: {
              areaOrLength: 0,
              centroid: { x: 0, y: 0, z: 0 },
              adjacentSubShapeHashes: [],
            },
          },
        ],
      };

      const legacyRecoverableDoc: DocumentTree = {
        id: 'doc-legacy-ok',
        name: 'LegacyRecoverable',
        unit: 'MMGS',
        activeBodyId: 'body-legacy',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-legacy',
            name: 'LegacyBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase, filletLegacy],
          },
        ],
      };

      const legacyBytes = buildLegacyV1WcadBuffer(legacyRecoverableDoc);
      const legacyPkg = WCADReader.deserialize(legacyBytes);
      expect(legacyPkg.meshes).toHaveLength(0);
      expect(legacyPkg.legacyUpgradeSummary).toBeDefined();
      expect(legacyPkg.legacyUpgradeSummary?.isLegacyIndexOnly).toBe(true);
      expect(legacyPkg.legacyUpgradeSummary?.sourceVersion).toBe('1.0.0');
      expect(legacyPkg.legacyUpgradeSummary?.refsNeedingBackfill).toBe(1);
      expect(legacyPkg.legacyUpgradeSummary?.refsWithoutVerifiableSource).toBe(0);

      const reg1 = new ShapeRegistry();
      const dag1 = new DAGEngine(reg1);
      try {
        dag1.recomputeDocument(legacyPkg.document, oc);
        const meta1 = dag1.getLastRecomputeMetadata()!;
        expect(meta1.featureStatuses?.['pad-legacy']).toBe('SUCCESS');
        expect(meta1.featureStatuses?.['fillet-legacy']).toBe('SUCCESS');
        expect(meta1.repairedFeatures.length).toBeGreaterThan(0);

        const repairedVol = computeVolume(oc, reg1.get('fillet-legacy')!, scope);
        expect(repairedVol).toBeLessThan(40 * 40 * 20);

        const upgradedDoc = applyRepairedFeaturesToDoc(legacyPkg.document, meta1.repairedFeatures);
        const upgradedRef = findFeatureInDoc<FilletFeature>(upgradedDoc, 'fillet-legacy')
          .targetEdges[0];
        expect(upgradedRef.fingerprint.areaOrLength).toBeGreaterThan(0);
        expect(upgradedRef.fingerprint.curveType).toBeDefined();
        expect(upgradedRef.status).toBe('MATCHED');

        // 升級後重新儲存為新版 .wcad（含 tnpSchemaVersion: 2，無快取）並重讀驗證一致與零回寫
        const v2Bytes = WCADWriter.serialize(upgradedDoc, [], undefined, {
          includeMeshCache: false,
        });
        const v2Pkg = WCADReader.deserialize(v2Bytes);
        expect(v2Pkg.legacyUpgradeSummary).toBeUndefined();
        expect(v2Pkg.metadata.tnpSchemaVersion).toBe(2);

        const reg2 = new ShapeRegistry();
        const dag2 = new DAGEngine(reg2);
        try {
          dag2.recomputeDocument(v2Pkg.document, oc);
          const meta2 = dag2.getLastRecomputeMetadata()!;
          expect(meta2.featureStatuses?.['fillet-legacy']).toBe('SUCCESS');
          expect(meta2.repairedFeatures).toHaveLength(0);
          const v2Vol = computeVolume(oc, reg2.get('fillet-legacy')!, scope);
          expect(Math.abs(v2Vol - repairedVol)).toBeLessThan(1e-3);
        } finally {
          reg2.clear();
        }
      } finally {
        reg1.clear();
      }

      // 2. 來源已遺失的舊版 1.0.0 純索引 .wcad -> 明確標示 MISSING 並要求重選
      const filletMissing: FilletFeature = {
        id: 'fillet-missing-source',
        name: 'MissingSourceFillet',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 2,
        targetEdges: [
          {
            persistentId: 'deleted-pad:Edge:99',
            sourceFeatureId: 'deleted-pad',
            subType: 'EDGE',
            localIndex: 99,
            fingerprint: {
              areaOrLength: 0,
              centroid: { x: 0, y: 0, z: 0 },
              adjacentSubShapeHashes: [],
            },
          },
        ],
      };

      const legacyMissingDoc: DocumentTree = {
        id: 'doc-legacy-missing',
        name: 'LegacyMissingSource',
        unit: 'MMGS',
        activeBodyId: 'body-missing',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-missing',
            name: 'MissingBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase, filletMissing],
          },
        ],
      };

      const missingBytes = buildLegacyV1WcadBuffer(legacyMissingDoc);
      const missingPkg = WCADReader.deserialize(missingBytes);
      expect(missingPkg.legacyUpgradeSummary?.isLegacyIndexOnly).toBe(true);
      expect(missingPkg.legacyUpgradeSummary?.refsWithoutVerifiableSource).toBe(1);
      const parsedMissingRef = findFeatureInDoc<FilletFeature>(
        missingPkg.document,
        'fillet-missing-source'
      ).targetEdges[0];
      expect(parsedMissingRef.status).toBe('MISSING');

      const regMissing = new ShapeRegistry();
      const dagMissing = new DAGEngine(regMissing);
      try {
        dagMissing.recomputeDocument(missingPkg.document, oc);
        const metaMissing = dagMissing.getLastRecomputeMetadata()!;
        expect(metaMissing.featureStatuses?.['pad-legacy']).toBe('SUCCESS');
        expect(metaMissing.featureStatuses?.['fillet-missing-source']).toBe('FAILED');
        expect(metaMissing.featureErrors?.['fillet-missing-source']).toMatch(/\[TNP:MISSING\]/);
        expect(metaMissing.tipFeatureId).toBe('pad-legacy');
      } finally {
        regMissing.clear();
      }
    } finally {
      scope.dispose();
    }
  });
});
