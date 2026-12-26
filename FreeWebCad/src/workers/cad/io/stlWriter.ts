/**
 * CAD Worker 端製造級 STL 檔案輸出器（前後雙重驗證、版本核實與開放曲面守衛）
 * File: FreeWebCad/src/workers/cad/io/stlWriter.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md、task-1.4 與 Sprint 6A S6A-4 規格：
 * 1. 保留底層 writeBinaryStlFromPayloads([]) 回傳合法 84-byte 標頭之既有單元契約；
 * 2. 整份文件 exportSTL 與單體 exportSolidSTL 共用同一套前後雙重驗證管線：
 *    - 序列化前：核實版本 / stale 狀態、實體閉合性（禁止純開放曲面或游離曲面混入）、
 *      B-Rep 拓撲完整性與離散後無缺面／退化／開邊／翻面；
 *    - 序列化後：一律呼叫 validateBinaryStlBuffer 由實際 Float32 位元組回讀驗證；
 * 3. 任一檢查未過時拋出包含 solidKey、缺陷種類、數量與位置資訊之 StlExportValidationError。
 */

import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type {
  StlExportDefectKind,
  StlExportErrorPayload,
  StlExportOptions,
  StlExportPoint3D,
  StlExportStructuredDefect,
  TransferableMeshPayload,
} from '../../../types/worker-rpc';
import type { DocumentTree } from '../../../types/document';
import { OCCTScope } from '../OCCTScope';
import { shapeRegistry } from '../ShapeRegistry';
import { tesselateShape } from '../operations/tesselate';
import {
  validateGeometry,
  type GeometryValidationReason,
} from '../operations/geometryValidation';
import {
  DEFAULT_MIN_NORMAL_DOT_THRESHOLD,
  hasExportableSolid,
  validateBinaryStlBuffer,
  type StlValidationDefect,
} from './stlValidation';

export interface ExportStlFromDocOptions extends StlExportOptions {
  /** 是否要求至少存在可匯出封閉實體（預設 true） */
  requireSolid?: boolean;
  /** Worker 端當前重算版本號（供 expectedRecomputeVersion 核實） */
  currentRecomputeVersion?: number;
  /** 呼叫端傳入之文件 ID */
  documentId?: string;
  /** Worker 最近一次重算之文件 ID */
  lastDocumentId?: string;
  /** 各 Body 當前實體目錄之 solidKey 清單（供補充結構化錯誤歸屬） */
  solidKeysByBodyId?: Record<string, string[]>;
  /** 自訂 80-byte STL ASCII 標頭文字 */
  headerText?: string;
}

export interface ValidatedStlShapeInput {
  shape: TopoDS_Shape;
  solidKey: string | null;
  featureId: string;
}

function formatPositionTag(pos?: StlExportPoint3D): string {
  if (!pos) return '';
  return `, pos=(${pos.x.toFixed(4)}, ${pos.y.toFixed(4)}, ${pos.z.toFixed(4)})`;
}

function formatStructuredErrorMessage(
  solidKey: string | null,
  kind: StlExportDefectKind,
  count: number,
  detail: string,
  position?: StlExportPoint3D
): string {
  return `${detail} [solidKey=${solidKey ?? 'DOCUMENT'}, kind=${kind}, count=${count}${formatPositionTag(position)}]`;
}

/**
 * 製造級 STL 匯出結構化錯誤（攜帶 solidKey、缺陷種類、數量與位置資訊）
 */
export class StlExportValidationError extends Error {
  public readonly code = 'STL_EXPORT_VALIDATION_FAILED' as const;
  public readonly solidKey: string | null;
  public readonly defectKind: StlExportDefectKind;
  public readonly defectCount: number;
  public readonly position?: StlExportPoint3D;
  public readonly defects: StlExportStructuredDefect[];
  public readonly recomputeVersion?: number;
  public readonly expectedRecomputeVersion?: number;

  constructor(payload: Omit<StlExportErrorPayload, 'code'>) {
    super(payload.message);
    this.name = 'StlExportValidationError';
    Object.setPrototypeOf(this, StlExportValidationError.prototype);
    this.solidKey = payload.solidKey;
    this.defectKind = payload.kind;
    this.defectCount = payload.count;
    this.position = payload.position;
    this.defects = payload.defects;
    this.recomputeVersion = payload.recomputeVersion;
    this.expectedRecomputeVersion = payload.expectedRecomputeVersion;
  }

  public toPayload(): StlExportErrorPayload {
    return {
      code: this.code,
      solidKey: this.solidKey,
      kind: this.defectKind,
      count: this.defectCount,
      ...(this.position ? { position: this.position } : {}),
      defects: this.defects,
      ...(this.recomputeVersion !== undefined
        ? { recomputeVersion: this.recomputeVersion }
        : {}),
      ...(this.expectedRecomputeVersion !== undefined
        ? { expectedRecomputeVersion: this.expectedRecomputeVersion }
        : {}),
      message: this.message,
    };
  }
}

function buildSingleDefectError(params: {
  solidKey: string | null;
  kind: StlExportDefectKind;
  count: number;
  message: string;
  position?: StlExportPoint3D;
  faceIndices?: number[];
  recomputeVersion?: number;
  expectedRecomputeVersion?: number;
}): StlExportValidationError {
  const formatted = formatStructuredErrorMessage(
    params.solidKey,
    params.kind,
    params.count,
    params.message,
    params.position
  );
  const defect: StlExportStructuredDefect = {
    solidKey: params.solidKey,
    kind: params.kind,
    count: params.count,
    ...(params.faceIndices && params.faceIndices.length > 0
      ? { faceIndices: [...params.faceIndices] }
      : {}),
    ...(params.position ? { position: params.position } : {}),
    message: formatted,
  };
  return new StlExportValidationError({
    solidKey: params.solidKey,
    kind: params.kind,
    count: params.count,
    ...(params.position ? { position: params.position } : {}),
    defects: [defect],
    ...(params.recomputeVersion !== undefined
      ? { recomputeVersion: params.recomputeVersion }
      : {}),
    ...(params.expectedRecomputeVersion !== undefined
      ? { expectedRecomputeVersion: params.expectedRecomputeVersion }
      : {}),
    message: formatted,
  });
}

/**
 * 從 TransferableMeshPayload 陣列直接序列化為標準二進位 STL 緩衝區
 * （保留既有契約：空 payload 仍回傳 84-byte 標頭以向下相容 stlWriter.test.ts）
 */
export function writeBinaryStlFromPayloads(
  payloads: TransferableMeshPayload[],
  headerText: string = 'FreeWebCad Binary STL 3D Model Export'
): ArrayBuffer {
  // 1. 計算所有三角網格總面數
  let totalTriangles = 0;
  for (const payload of payloads) {
    totalTriangles += Math.floor(payload.faceIndices.length / 3);
  }

  // 二進位 STL 長度: 80 (Header) + 4 (NbTriangles) + totalTriangles * 50 (Facet)
  const bufferLength = 80 + 4 + totalTriangles * 50;
  const buffer = new ArrayBuffer(bufferLength);
  const view = new DataView(buffer);
  const uint8 = new Uint8Array(buffer);

  // 2. 寫入 80 字元標頭
  for (let i = 0; i < 80; i++) {
    uint8[i] = i < headerText.length ? headerText.charCodeAt(i) : 0;
  }

  // 3. 寫入三角形數量 (Little-Endian Uint32)
  view.setUint32(80, totalTriangles, true);

  // 4. 寫入每個三角形面資料 (50 位元組: 12 bytes Normal + 36 bytes Vertices + 2 bytes Attr)
  let offset = 84;

  for (const payload of payloads) {
    const { facePositions, faceIndices, faceNormals } = payload;
    const numTriangles = Math.floor(faceIndices.length / 3);

    for (let t = 0; t < numTriangles; t++) {
      const i0 = faceIndices[t * 3];
      const i1 = faceIndices[t * 3 + 1];
      const i2 = faceIndices[t * 3 + 2];

      const v1x = facePositions[i0 * 3];
      const v1y = facePositions[i0 * 3 + 1];
      const v1z = facePositions[i0 * 3 + 2];

      const v2x = facePositions[i1 * 3];
      const v2y = facePositions[i1 * 3 + 1];
      const v2z = facePositions[i1 * 3 + 2];

      const v3x = facePositions[i2 * 3];
      const v3y = facePositions[i2 * 3 + 1];
      const v3z = facePositions[i2 * 3 + 2];

      // 計算三角面真實幾何法向量（叉積優先，僅退化三角形才回退頂點法向）
      let nx = 0;
      let ny = 0;
      let nz = 1;

      const ax = v2x - v1x;
      const ay = v2y - v1y;
      const az = v2z - v1z;
      const bx = v3x - v1x;
      const by = v3y - v1y;
      const bz = v3z - v1z;

      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const len = Math.hypot(cx, cy, cz);
      if (len > 1e-9) {
        nx = cx / len;
        ny = cy / len;
        nz = cz / len;
      } else if (faceNormals && faceNormals.length >= (i0 + 1) * 3) {
        nx = faceNormals[i0 * 3];
        ny = faceNormals[i0 * 3 + 1];
        nz = faceNormals[i0 * 3 + 2];
      }

      // Normal
      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);

      // Vertex 1
      view.setFloat32(offset + 12, v1x, true);
      view.setFloat32(offset + 16, v1y, true);
      view.setFloat32(offset + 20, v1z, true);

      // Vertex 2
      view.setFloat32(offset + 24, v2x, true);
      view.setFloat32(offset + 28, v2y, true);
      view.setFloat32(offset + 32, v2z, true);

      // Vertex 3
      view.setFloat32(offset + 36, v3x, true);
      view.setFloat32(offset + 40, v3y, true);
      view.setFloat32(offset + 44, v3z, true);

      // Attribute byte count (0)
      view.setUint16(offset + 48, 0, true);

      offset += 50;
    }
  }

  return buffer;
}

/**
 * 序列化前版本與陳舊狀態核實（整件與單體匯出共用）
 */
export function assertStlExportVersionAndFreshness(
  options: ExportStlFromDocOptions | undefined,
  solidKey: string | null
): void {
  if (options?.isGeometryStale === true) {
    throw buildSingleDefectError({
      solidKey,
      kind: 'STALE_GEOMETRY',
      count: 1,
      recomputeVersion: options.currentRecomputeVersion,
      expectedRecomputeVersion: options.expectedRecomputeVersion,
      message: '模型特徵樹存在錯誤或幾何已陳舊（stale），禁止匯出 STL',
    });
  }

  if (options?.expectedRecomputeVersion !== undefined) {
    const expected = options.expectedRecomputeVersion;
    const current = options.currentRecomputeVersion;
    if (
      !Number.isInteger(expected) ||
      expected < 0 ||
      current === undefined ||
      expected !== current
    ) {
      throw buildSingleDefectError({
        solidKey,
        kind: 'RECOMPUTE_VERSION_MISMATCH',
        count: 1,
        recomputeVersion: current,
        expectedRecomputeVersion: expected,
        message: `文件重算版本已過期或不相符（預期版本=${String(expected)}，Worker 當前版本=${String(current)}），拒絕匯出過期幾何 STL`,
      });
    }
  }

  if (
    options?.lastDocumentId &&
    options?.documentId &&
    options.lastDocumentId !== options.documentId
  ) {
    throw buildSingleDefectError({
      solidKey,
      kind: 'RECOMPUTE_VERSION_MISMATCH',
      count: 1,
      recomputeVersion: options.currentRecomputeVersion,
      expectedRecomputeVersion: options.expectedRecomputeVersion,
      message: `匯出文件 (${options.documentId}) 與 Worker 當前重算文件 (${options.lastDocumentId}) 不一致，拒絕匯出過期幾何 STL`,
    });
  }
}

function computeShapeCenter(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): StlExportPoint3D | undefined {
  try {
    if (
      !shape ||
      (typeof shape.IsNull === 'function' && shape.IsNull()) ||
      typeof oc.Bnd_Box_1 !== 'function' ||
      typeof oc.BRepBndLib?.Add !== 'function'
    ) {
      return undefined;
    }
    const bnd = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, bnd, false);
    if (bnd.IsVoid()) return undefined;
    const cMin = scope.track(bnd.CornerMin());
    const cMax = scope.track(bnd.CornerMax());
    const x = 0.5 * (cMin.X() + cMax.X());
    const y = 0.5 * (cMin.Y() + cMax.Y());
    const z = 0.5 * (cMin.Z() + cMax.Z());
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return undefined;
    }
    return { x, y, z };
  } catch {
    return undefined;
  }
}

function computeFaceCenterByIndex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetFaceIndex: number,
  scope: OCCTScope
): StlExportPoint3D | undefined {
  try {
    if (targetFaceIndex < 0) return computeShapeCenter(oc, shape, scope);
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    const seen = new Map<number, TopoDS_Shape[]>();
    let idx = 0;
    while (exp.More()) {
      const cur = scope.track(exp.Current());
      const hash = typeof cur.HashCode === 'function' ? cur.HashCode(1_000_003) : 0;
      const bucket = seen.get(hash);
      let duplicate = false;
      if (bucket) {
        for (const existing of bucket) {
          if (typeof existing.IsSame === 'function' && existing.IsSame(cur)) {
            duplicate = true;
            break;
          }
        }
      }
      if (!duplicate) {
        if (bucket) bucket.push(cur);
        else seen.set(hash, [cur]);
        if (idx === targetFaceIndex) {
          return computeShapeCenter(oc, cur, scope) ?? computeShapeCenter(oc, shape, scope);
        }
        idx++;
      }
      exp.Next();
    }
  } catch {
    // fallback below
  }
  return computeShapeCenter(oc, shape, scope);
}

function countSubShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  toFind: unknown,
  toAvoid: unknown,
  scope: OCCTScope
): number {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      toFind as typeof oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      toAvoid as typeof oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let count = 0;
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && (typeof cur.IsNull !== 'function' || !cur.IsNull())) {
      count++;
    }
    exp.Next();
  }
  return count;
}

function mapGeometryReasonToDefectKind(reason: GeometryValidationReason): StlExportDefectKind {
  switch (reason) {
    case 'OPEN_EDGE':
      return 'OPEN_EDGE';
    case 'SAME_ORIENTATION_EDGE':
      return 'SAME_DIRECTION_EDGE';
    case 'NON_MANIFOLD_EDGE':
    case 'CROSS_SOLID_SHARED_EDGE':
      return 'NON_MANIFOLD_EDGE';
    case 'PINCH_VERTEX':
    case 'CROSS_SOLID_SHARED_VERTEX':
      return 'PINCH_VERTEX';
    case 'NON_POSITIVE_VOLUME':
      return 'INVALID_NET_VOLUME';
    case 'NO_FACES':
      return 'EMPTY_DOCUMENT';
    case 'NULL_OR_EMPTY':
      return 'EMPTY_DOCUMENT';
    default:
      return 'TOPOLOGY_NOT_CLOSED';
  }
}

function inspectBRepPreSerialization(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  solidKey: string | null,
  requireSolid: boolean
): void {
  if (!shape || (typeof shape.IsNull === 'function' && shape.IsNull())) {
    throw buildSingleDefectError({
      solidKey,
      kind: 'EMPTY_DOCUMENT',
      count: 1,
      message: '找不到任何可匯出的有效 3D 實體形體（形體為空），拒絕匯出 84-byte 空 STL',
    });
  }

  const scope = new OCCTScope();
  try {
    const center = computeShapeCenter(oc, shape, scope);
    const solidCount = countSubShapes(
      oc,
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      scope
    );
    const shellCount = countSubShapes(
      oc,
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      scope
    );
    const faceCount = countSubShapes(
      oc,
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      scope
    );
    const orphanFaceCount = countSubShapes(
      oc,
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      scope
    );

    if (requireSolid) {
      if (solidCount === 0) {
        if (faceCount > 0 || shellCount > 0) {
          throw buildSingleDefectError({
            solidKey,
            kind: 'OPEN_SURFACE_NOT_SOLID',
            count: faceCount > 0 ? faceCount : shellCount,
            position: center,
            message:
              '未找到可製造封閉實體（模型僅包含開曲面、草圖或無 TopAbs_SOLID 形體），禁止當作水密實體匯出 STL',
          });
        }
        throw buildSingleDefectError({
          solidKey,
          kind: 'EMPTY_DOCUMENT',
          count: 1,
          position: center,
          message:
            '未找到任何可匯出的有效 3D 實體形體（模型為空或尚未產生實體），拒絕匯出 84-byte 空 STL',
        });
      }

      if (orphanFaceCount > 0) {
        throw buildSingleDefectError({
          solidKey,
          kind: 'OPEN_SURFACE_NOT_SOLID',
          count: orphanFaceCount,
          position: center,
          message: `偵測到 ${orphanFaceCount} 個未納入封閉 TopAbs_SOLID 的游離開放曲面，禁止匯出製造級 STL`,
        });
      }

      const geomReport = validateGeometry(oc, shape, scope, {
        expectedKind: 'MULTI_SOLID',
        allowEmpty: false,
        allowMultipleShellsPerSolid: true,
        forbidCrossSolidContact: true,
      });

      if (!geomReport.valid) {
        const primaryReason = geomReport.reasons[0] ?? 'BREP_CHECK_INVALID';
        const kind = mapGeometryReasonToDefectKind(primaryReason);
        let defectCount = 1;
        if (primaryReason === 'OPEN_EDGE') {
          defectCount = Math.max(1, geomReport.edgeSummary.openEdges);
        } else if (primaryReason === 'SAME_ORIENTATION_EDGE') {
          defectCount = Math.max(1, geomReport.edgeSummary.sameOrientationEdges);
        } else if (primaryReason === 'NON_MANIFOLD_EDGE') {
          defectCount = Math.max(1, geomReport.edgeSummary.nonManifoldEdges);
        } else if (primaryReason === 'PINCH_VERTEX') {
          defectCount = Math.max(1, geomReport.vertexSummary.pinchVertices);
        } else if (primaryReason === 'CROSS_SOLID_SHARED_EDGE') {
          defectCount = Math.max(1, geomReport.crossSolidContact.sharedEdgesAcrossSolids);
        } else if (primaryReason === 'CROSS_SOLID_SHARED_VERTEX') {
          defectCount = Math.max(1, geomReport.crossSolidContact.sharedVerticesAcrossSolids);
        }

        throw buildSingleDefectError({
          solidKey,
          kind,
          count: defectCount,
          position: center,
          message: `B-Rep 實體閉合與拓撲前檢失敗：${geomReport.reasons.join(', ')}`,
        });
      }
    }
  } finally {
    scope.dispose();
  }
}

/**
 * 序列化前單形體驗證與安全網格離散（整件與單體匯出共用）：
 * 1. 檢查實體閉合性與純開放曲面守衛；
 * 2. 以 tesselateShape 執行共邊對齊與品質診斷；
 * 3. 檢查面覆蓋完整性（missingFaceIndices）、非有限值、退化面、開邊與翻面。
 */
export function verifyAndTesselateShapeForStl(
  oc: OpenCascadeInstance,
  entry: ValidatedStlShapeInput,
  linearDeflection: number = 0.1,
  options?: ExportStlFromDocOptions
): TransferableMeshPayload {
  const requireSolid = options?.requireSolid !== false;
  inspectBRepPreSerialization(oc, entry.shape, entry.solidKey, requireSolid);

  const hasValidDeflection = Number.isFinite(linearDeflection) && linearDeflection > 0;
  const payload = tesselateShape(oc, entry.shape, entry.solidKey ?? entry.featureId, {
    ...(hasValidDeflection ? { linearDeflection } : {}),
    angularDeflection: 0.35,
    quality: 'QUALITY',
    expectedClosedSolid: requireSolid,
  });

  const posScope = new OCCTScope();
  try {
    const diag = payload.qualityDiagnostics;
    if (diag) {
      if (diag.missingFaceIndices.length > 0) {
        const pos = computeFaceCenterByIndex(oc, entry.shape, diag.missingFaceIndices[0], posScope);
        throw buildSingleDefectError({
          solidKey: entry.solidKey,
          kind: 'INCOMPLETE_FACE_COVERAGE',
          count: diag.missingFaceIndices.length,
          faceIndices: diag.missingFaceIndices,
          position: pos,
          message: `網格面覆蓋不完整：共有 ${diag.missingFaceIndices.length} 個拓撲面缺少三角網格 (faces: ${diag.missingFaceIndices.join(', ')})`,
        });
      }

      if (diag.nonFiniteCount > 0) {
        const faceIdx = diag.nonFiniteFaceIndices[0] ?? -1;
        const pos = computeFaceCenterByIndex(oc, entry.shape, faceIdx, posScope);
        throw buildSingleDefectError({
          solidKey: entry.solidKey,
          kind: 'NON_FINITE_VALUE',
          count: diag.nonFiniteCount,
          faceIndices: diag.nonFiniteFaceIndices,
          position: pos,
          message: `離散網格含 ${diag.nonFiniteCount} 個非有限浮點數 (NaN/Infinity)`,
        });
      }

      if (diag.degenerateTriangleCount > 0) {
        const faceIdx = diag.degenerateFaceIndices[0] ?? -1;
        const pos = computeFaceCenterByIndex(oc, entry.shape, faceIdx, posScope);
        throw buildSingleDefectError({
          solidKey: entry.solidKey,
          kind: 'DEGENERATE_TRIANGLE',
          count: diag.degenerateTriangleCount,
          faceIndices: diag.degenerateFaceIndices,
          position: pos,
          message: `離散網格含 ${diag.degenerateTriangleCount} 個退化三角形`,
        });
      }

      if (requireSolid && diag.openEdgeCount > 0) {
        const faceIdx = diag.openEdgeFaceIndices[0] ?? -1;
        const pos = computeFaceCenterByIndex(oc, entry.shape, faceIdx, posScope);
        throw buildSingleDefectError({
          solidKey: entry.solidKey,
          kind: 'OPEN_EDGE',
          count: diag.openEdgeCount,
          faceIndices: diag.openEdgeFaceIndices,
          position: pos,
          message: `離散網格未水密閉合：存在 ${diag.openEdgeCount} 條開放邊`,
        });
      }

      if (requireSolid && diag.flippedTriangleCount > 0) {
        const faceIdx = diag.flippedFaceIndices[0] ?? -1;
        const pos = computeFaceCenterByIndex(oc, entry.shape, faceIdx, posScope);
        throw buildSingleDefectError({
          solidKey: entry.solidKey,
          kind: 'NORMAL_MISMATCH',
          count: diag.flippedTriangleCount,
          faceIndices: diag.flippedFaceIndices,
          position: pos,
          message: `離散網格存在 ${diag.flippedTriangleCount} 個法向翻轉三角形`,
        });
      }

      if (requireSolid && !diag.sharedEdgeConsistencyVerified) {
        const pos = computeShapeCenter(oc, entry.shape, posScope);
        throw buildSingleDefectError({
          solidKey: entry.solidKey,
          kind: 'TOPOLOGY_NOT_CLOSED',
          count: 1,
          position: pos,
          message: '相鄰拓撲面共邊一致性驗證失敗，無法保證水密閉合',
        });
      }
    }

    const triCount = Math.floor(payload.faceIndices.length / 3);
    if (triCount <= 0) {
      const pos = computeShapeCenter(oc, entry.shape, posScope);
      throw buildSingleDefectError({
        solidKey: entry.solidKey,
        kind: 'ZERO_TRIANGLES',
        count: 1,
        position: pos,
        message: '細分結果未產生任何有效三角面，拒絕匯出 84-byte 空 STL',
      });
    }
  } finally {
    posScope.dispose();
  }

  return payload;
}

function mapValidationDefects(
  defects: StlValidationDefect[],
  solidKey: string | null
): StlExportStructuredDefect[] {
  return defects.map((d) => ({
    solidKey,
    kind: d.kind,
    count: d.count,
    shellIndex: d.shellIndex,
    ...(d.position ? { position: d.position } : {}),
    ...(d.edgePositions ? { edgePositions: d.edgePositions } : {}),
    ...(d.intersectionPoints ? { intersectionPoints: d.intersectionPoints } : {}),
    message: formatStructuredErrorMessage(solidKey, d.kind, d.count, d.message, d.position),
  }));
}

/**
 * 統一的製造級 Binary STL 雙重驗證匯出管線（整件 exportSTL 與單體 exportSolidSTL 共用）
 */
export function exportValidatedStlFromShapes(
  oc: OpenCascadeInstance,
  entries: ValidatedStlShapeInput[],
  linearDeflection: number = 0.1,
  options?: ExportStlFromDocOptions
): ArrayBuffer {
  const defaultSolidKey = entries.length === 1 ? entries[0].solidKey : null;
  assertStlExportVersionAndFreshness(options, defaultSolidKey);

  if (entries.length === 0) {
    throw buildSingleDefectError({
      solidKey: defaultSolidKey,
      kind: 'EMPTY_DOCUMENT',
      count: 1,
      message: '未找到任何可匯出的有效 3D 實體形體（模型為空或尚未產生實體），拒絕匯出 84-byte 空 STL',
    });
  }

  const requireSolid = options?.requireSolid !== false;
  const payloads: TransferableMeshPayload[] = [];
  for (const entry of entries) {
    payloads.push(verifyAndTesselateShapeForStl(oc, entry, linearDeflection, options));
  }

  const buffer = writeBinaryStlFromPayloads(payloads, options?.headerText);
  const validation = validateBinaryStlBuffer(buffer, {
    requirePositiveVolume: requireSolid,
    requireNoDegenerateTriangles: true,
    requireWatertightManifold: requireSolid,
    minNormalDotThreshold:
      options?.minNormalDotThreshold ?? DEFAULT_MIN_NORMAL_DOT_THRESHOLD,
    checkSelfIntersection: options?.checkSelfIntersection ?? true,
    allowInternalCavities: true,
  });

  if (!validation.valid) {
    const structuredDefects = mapValidationDefects(validation.defects, defaultSolidKey);
    const firstDefect = structuredDefects[0];
    const kind: StlExportDefectKind = firstDefect?.kind ?? 'INVALID_NET_VOLUME';
    const count = firstDefect?.count ?? 1;
    const position = firstDefect?.position;
    const detail = validation.reason ?? '二進位 STL 內容驗證未通過';
    throw new StlExportValidationError({
      solidKey: defaultSolidKey,
      kind,
      count,
      ...(position ? { position } : {}),
      defects:
        structuredDefects.length > 0
          ? structuredDefects
          : [
              {
                solidKey: defaultSolidKey,
                kind,
                count,
                message: formatStructuredErrorMessage(defaultSolidKey, kind, count, detail),
              },
            ],
      ...(options?.currentRecomputeVersion !== undefined
        ? { recomputeVersion: options.currentRecomputeVersion }
        : {}),
      ...(options?.expectedRecomputeVersion !== undefined
        ? { expectedRecomputeVersion: options.expectedRecomputeVersion }
        : {}),
      message: formatStructuredErrorMessage(
        defaultSolidKey,
        kind,
        count,
        `STL 匯出驗證失敗：${detail}`,
        position
      ),
    });
  }

  return buffer;
}

/**
 * 依據 DocumentTree DAG 與指定細分精度匯出製造級二進位 STL
 */
export function exportStlFromDoc(
  oc: OpenCascadeInstance,
  doc: DocumentTree,
  linearDeflection: number = 0.1,
  options?: ExportStlFromDocOptions
): ArrayBuffer {
  const docFallbackKey = doc.activeBodyId || doc.id || null;
  assertStlExportVersionAndFreshness(options, docFallbackKey);

  const requireSolid = options?.requireSolid !== false;
  const solidEntries: ValidatedStlShapeInput[] = [];
  const nonSolidEntries: ValidatedStlShapeInput[] = [];

  for (const body of doc.bodies) {
    const catalogKeys = options?.solidKeysByBodyId?.[body.id];
    const resolveBodySolidKey = (featId: string): string =>
      catalogKeys && catalogKeys.length === 1 ? catalogKeys[0] : featId;

    if (body.tipFeatureId) {
      const shape = shapeRegistry.get(body.tipFeatureId);
      if (shape && (typeof shape.IsNull !== 'function' || !shape.IsNull())) {
        const entry: ValidatedStlShapeInput = {
          shape,
          solidKey: resolveBodySolidKey(body.tipFeatureId),
          featureId: body.tipFeatureId,
        };
        if (requireSolid && !hasExportableSolid(oc, shape)) {
          nonSolidEntries.push(entry);
        } else {
          solidEntries.push(entry);
        }
        continue;
      }
    }

    for (let i = body.features.length - 1; i >= 0; i--) {
      const feat = body.features[i];
      const shape = shapeRegistry.get(feat.id);
      if (shape && (typeof shape.IsNull !== 'function' || !shape.IsNull())) {
        const entry: ValidatedStlShapeInput = {
          shape,
          solidKey: resolveBodySolidKey(feat.id),
          featureId: feat.id,
        };
        if (requireSolid && !hasExportableSolid(oc, shape)) {
          nonSolidEntries.push(entry);
        } else {
          solidEntries.push(entry);
        }
        break;
      }
    }
  }

  if (solidEntries.length === 0) {
    if (nonSolidEntries.length > 0) {
      // 由共用 B-Rep 前檢拋出含 solidKey、位置與缺陷數量之結構化 OPEN_SURFACE_NOT_SOLID 錯誤
      inspectBRepPreSerialization(
        oc,
        nonSolidEntries[0].shape,
        nonSolidEntries[0].solidKey,
        true
      );
    }
    throw buildSingleDefectError({
      solidKey: docFallbackKey,
      kind: 'EMPTY_DOCUMENT',
      count: 1,
      recomputeVersion: options?.currentRecomputeVersion,
      expectedRecomputeVersion: options?.expectedRecomputeVersion,
      message:
        '未找到任何可匯出的有效 3D 實體形體（模型為空或尚未產生實體），拒絕匯出 84-byte 空 STL',
    });
  }

  return exportValidatedStlFromShapes(oc, solidEntries, linearDeflection, options);
}
