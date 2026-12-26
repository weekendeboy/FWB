import {
  type CadSlice,
  type CadActions,
  canExportFormatInCurrentState,
  notifyScopeSolidPickListeners,
  triggerBrowserDownload,
} from './cadStoreHelpers';
import type { DocumentTree } from '../../types/document';
import type { SolidCatalogEntry } from '../../types/features';
import type {
  StlExportDefectKind,
  StlExportOptions,
  StlExportPoint3D,
  StlExportStructuredDefect,
  TnpFeatureDiagnostic,
} from '../../types/worker-rpc';
import { workerPool } from '../../workers/workerPool';
import {
  DEFAULT_MIN_NORMAL_DOT_THRESHOLD,
  validateBinaryStlBuffer,
  type BinaryStlValidationOptions,
  type BinaryStlValidationResult,
  type StlValidationDefect,
} from '../../workers/cad/io/stlValidation';

export type CadSelectionScopeSlice = Pick<
  CadActions,
  | 'setPreviewMeshPayload'
  | 'setFeatureErrors'
  | 'setSolidCatalog'
  | 'setHighlightedSolidKey'
  | 'setIsPickingScopeSolid'
  | 'notifyScopeSolidPicked'
  | 'refreshSolidCatalog'
  | 'exportSolidSTEP'
  | 'exportSolidSTL'
  | 'setSelectionMode'
  | 'setContourPickingSession'
  | 'setContourPickingActive'
  | 'setHoveredContourId'
  | 'setHoveredSubShape'
  | 'setSelectedContourIds'
  | 'toggleSelectedContourId'
  | 'clearContourPickingSession'
  | 'select'
  | 'setSelectedSubShapes'
  | 'addSubShapeSelection'
  | 'clearSelection'
>;

export const MANUFACTURING_STL_VALIDATION_OPTIONS: Readonly<BinaryStlValidationOptions> = {
  requirePositiveVolume: true,
  minVolumeMm3: 1e-9,
  requireNoDegenerateTriangles: true,
  requireWatertightManifold: true,
  minNormalDotThreshold: DEFAULT_MIN_NORMAL_DOT_THRESHOLD,
  checkSelfIntersection: true,
  allowInternalCavities: true,
  vertexQuantizeEps: 0,
};

const UNRESOLVED_TNP_STATUSES: ReadonlySet<TnpFeatureDiagnostic['status']> = new Set([
  'AMBIGUOUS',
  'MISSING',
  'DELETED',
]);

export const TNP_STATUS_LABELS: Record<TnpFeatureDiagnostic['status'], string> = {
  AMBIGUOUS: '參照歧義',
  MISSING: '參照遺失',
  DELETED: '來源已刪除',
};

export const STL_DEFECT_KIND_LABELS: Record<StlExportDefectKind, string> = {
  STALE_GEOMETRY: '過期幾何（模型含失敗特徵或尚未重算）',
  RECOMPUTE_VERSION_MISMATCH: '過期版本（recomputeVersion 不符）',
  EMPTY_DOCUMENT: '無有效 3D 實體（84-byte 空檔 / 0 三角形）',
  SOLID_NOT_FOUND: '找不到指定實體',
  OPEN_SURFACE_NOT_SOLID: '純開放曲面或游離曲面（非封閉實體）',
  INCOMPLETE_FACE_COVERAGE: '網格修復失敗（拓撲面覆蓋不完整／缺面）',
  TOPOLOGY_NOT_CLOSED: '網格修復失敗（拓撲未水密閉合）',
  EMPTY_BUFFER: '84-byte 空檔 / 空緩衝區 (0 bytes)',
  INVALID_HEADER_SIZE: 'STL 標頭長度不足 84-byte',
  ZERO_TRIANGLES: '84-byte 空檔 / 0 三角形',
  BYTE_LENGTH_MISMATCH: 'Binary STL 位元組長度與三角形數不符',
  NON_FINITE_VALUE: '非有限浮點數 (NaN / Infinity)',
  DEGENERATE_TRIANGLE: 'Float32 量化後出現退化三角形',
  OPEN_EDGE: '缺一片 / 開放邊（非水密閉合）',
  NON_MANIFOLD_EDGE: '非流形共邊（邊共享超過 2 個三角形）',
  SAME_DIRECTION_EDGE: '反繞序 / 同向共邊衝突',
  PINCH_VERTEX: '非流形奇異頂點 (Pinch Vertex)',
  NORMAL_MISMATCH: '法向與繞序不一致（法向翻轉）',
  INVALID_SHELL_VOLUME: '反繞序 / 負有號體積殼層',
  INVALID_NET_VOLUME: '反繞序 / 負有號體積或零淨體積',
  SELF_INTERSECTING_TRIANGLES: '非相鄰三角形穿透自交',
};

export interface StlTargetIdentity {
  solidKey: string;
  entityName?: string;
}

export function getUnresolvedTnpEntries(
  tnpDiagnostics: Record<string, TnpFeatureDiagnostic[]> | undefined
): Array<[string, TnpFeatureDiagnostic[]]> {
  if (!tnpDiagnostics) return [];
  const entries: Array<[string, TnpFeatureDiagnostic[]]> = [];
  for (const [featId, diags] of Object.entries(tnpDiagnostics)) {
    const unresolved = diags.filter((d) => UNRESOLVED_TNP_STATUSES.has(d.status));
    if (unresolved.length > 0) {
      entries.push([featId, unresolved]);
    }
  }
  return entries;
}

export function resolveSolidTargetIdentity(params: {
  document: DocumentTree | null;
  solidCatalog: Record<string, SolidCatalogEntry[]>;
  bodyId?: string;
  solidKey?: string | null;
  fileName?: string;
}): StlTargetIdentity {
  const { document, solidCatalog, bodyId, solidKey, fileName } = params;
  const trimmedFileName = fileName?.trim() ? fileName.trim() : undefined;

  const findEntryByKey = (key: string): SolidCatalogEntry | undefined => {
    if (bodyId && solidCatalog[bodyId]) {
      const hit = solidCatalog[bodyId].find(
        (entry) => entry.solidKey === key || entry.sourceFeatureId === key
      );
      if (hit) return hit;
    }
    for (const entries of Object.values(solidCatalog)) {
      const hit = entries.find(
        (entry) => entry.solidKey === key || entry.sourceFeatureId === key
      );
      if (hit) return hit;
    }
    return undefined;
  };

  const findFeatureName = (key: string): string | undefined => {
    if (!document) return undefined;
    for (const body of document.bodies) {
      const feat = body.features.find((f) => f.id === key);
      if (feat) return feat.name;
    }
    return undefined;
  };

  if (solidKey && solidKey !== 'DOCUMENT') {
    const entry = findEntryByKey(solidKey);
    const featureName = findFeatureName(solidKey);
    return {
      solidKey,
      entityName: trimmedFileName ?? entry?.name ?? featureName ?? solidKey,
    };
  }

  const allEntries: SolidCatalogEntry[] = [];
  if (bodyId && solidCatalog[bodyId]) {
    allEntries.push(...solidCatalog[bodyId]);
  } else {
    for (const entries of Object.values(solidCatalog)) {
      allEntries.push(...entries);
    }
  }

  if (allEntries.length === 1) {
    const only = allEntries[0];
    return {
      solidKey: only.solidKey,
      entityName: document?.name ? `${document.name} / ${only.name}` : only.name,
    };
  }

  if (allEntries.length > 1) {
    const joinedKeys = allEntries.map((e) => e.solidKey).join(', ');
    return {
      solidKey: joinedKeys,
      entityName: document?.name ? `${document.name} (整件文件)` : '整件文件',
    };
  }

  const fallbackKey = document?.activeBodyId || document?.id || 'DOCUMENT';
  return {
    solidKey: fallbackKey,
    entityName: document?.name ? `${document.name} (整件文件)` : '整件文件',
  };
}

function formatTargetIdentityLabel(target: StlTargetIdentity): string {
  if (target.entityName && target.entityName !== target.solidKey) {
    return `實體「${target.entityName}」(solidKey: ${target.solidKey})`;
  }
  return `實體「${target.solidKey}」(solidKey: ${target.solidKey})`;
}

function formatStlPoint3D(pt: StlExportPoint3D): string {
  return `(${pt.x.toFixed(3)}, ${pt.y.toFixed(3)}, ${pt.z.toFixed(3)})`;
}

function formatSingleStlDefectDetail(
  defect: Pick<
    StlValidationDefect,
    'shellIndex' | 'count' | 'position' | 'edgePositions' | 'intersectionPoints' | 'message'
  > & { kind: StlExportDefectKind; faceIndices?: number[] }
): string {
  const kindLabel = STL_DEFECT_KIND_LABELS[defect.kind] ?? defect.kind;
  const parts: string[] = [`${kindLabel} (${defect.kind})`, `數量: ${defect.count}`];

  if (defect.shellIndex !== null && defect.shellIndex !== undefined) {
    parts.push(`殼層 #${defect.shellIndex}`);
  }
  if (defect.faceIndices && defect.faceIndices.length > 0) {
    parts.push(`面索引: [${defect.faceIndices.join(', ')}]`);
  }
  if (defect.edgePositions && defect.edgePositions.length === 2) {
    parts.push(
      `邊位置: ${formatStlPoint3D(defect.edgePositions[0])} → ${formatStlPoint3D(defect.edgePositions[1])}`
    );
  } else if (defect.position) {
    parts.push(`位置: ${formatStlPoint3D(defect.position)}`);
  } else if (defect.intersectionPoints && defect.intersectionPoints.length > 0) {
    parts.push(`碰撞位置: ${formatStlPoint3D(defect.intersectionPoints[0])}`);
  }

  return `[${parts.join('｜')}] ${defect.message}`;
}

export function evaluateStlExportPreflightGuard(params: {
  document: DocumentTree | null;
  isRecomputing: boolean;
  isGeometryStale: boolean;
  recomputeVersion: number;
  tnpDiagnostics: Record<string, TnpFeatureDiagnostic[]> | undefined;
  target: StlTargetIdentity;
}): { allowed: boolean; reason: string | null; badge: string | null } {
  const { document, isRecomputing, isGeometryStale, recomputeVersion, tnpDiagnostics, target } =
    params;
  const targetLabel = formatTargetIdentityLabel(target);

  if (!document) {
    return {
      allowed: false,
      reason: `STL 匯出已阻止：${targetLabel} [${STL_DEFECT_KIND_LABELS.EMPTY_DOCUMENT} (EMPTY_DOCUMENT)｜數量: 1] 當前無有效開啟的文件模型。`,
      badge: '無有效模型',
    };
  }

  if (isRecomputing) {
    const baseGuard = canExportFormatInCurrentState('STL', {
      isGeometryStale,
      isRecomputing,
    });
    return {
      allowed: false,
      reason: `STL 匯出已阻止：${targetLabel} [重算尚未完成 (RECOMPUTE_VERSION_MISMATCH)｜目前版本: ${recomputeVersion}] ${baseGuard.reason ?? '模型正在重新計算中，禁止匯出未重算完成之過期結果。'}`,
      badge: '重算中停用',
    };
  }

  if (isGeometryStale) {
    const baseGuard = canExportFormatInCurrentState('STL', {
      isGeometryStale,
      isRecomputing,
    });
    return {
      allowed: false,
      reason: `STL 匯出已阻止：${targetLabel} [${STL_DEFECT_KIND_LABELS.STALE_GEOMETRY} (STALE_GEOMETRY)｜數量: 1｜目前版本: ${recomputeVersion}] ${baseGuard.reason ?? '當前為過期幾何，禁止匯出 STL。'}`,
      badge: '幾何過期已停用',
    };
  }

  if (!Number.isInteger(recomputeVersion) || recomputeVersion < 0) {
    return {
      allowed: false,
      reason: `STL 匯出已阻止：${targetLabel} [${STL_DEFECT_KIND_LABELS.RECOMPUTE_VERSION_MISMATCH} (RECOMPUTE_VERSION_MISMATCH)｜數量: 1｜目前版本: ${String(recomputeVersion)}] 重算版本號無效，請先重新計算模型後再匯出。`,
      badge: '版本異常已停用',
    };
  }

  const unresolvedTnp = getUnresolvedTnpEntries(tnpDiagnostics);
  if (unresolvedTnp.length > 0) {
    const unresolvedCount = unresolvedTnp.reduce((sum, [, diags]) => sum + diags.length, 0);
    return {
      allowed: false,
      reason: `STL 匯出已阻止：${targetLabel} [拓撲參照未解除 (TOPOLOGY_NOT_CLOSED)｜數量: ${unresolvedCount}] 模型尚有 ${unresolvedCount} 處未解除的拓撲參照問題（AMBIGUOUS / MISSING / DELETED），請先返回特徵樹重選修復後再匯出。`,
      badge: '拓撲參照異常已停用',
    };
  }

  return { allowed: true, reason: null, badge: null };
}

export function verifyPostAwaitStlExportState(params: {
  latestDocument: DocumentTree | null;
  expectedDocumentId: string;
  latestIsRecomputing: boolean;
  latestIsGeometryStale: boolean;
  latestRecomputeVersion: number;
  expectedRecomputeVersion: number;
  latestTnpDiagnostics: Record<string, TnpFeatureDiagnostic[]> | undefined;
  target: StlTargetIdentity;
}): { ok: true } | { ok: false; errorMessage: string } {
  const {
    latestDocument,
    expectedDocumentId,
    latestIsRecomputing,
    latestIsGeometryStale,
    latestRecomputeVersion,
    expectedRecomputeVersion,
    latestTnpDiagnostics,
    target,
  } = params;
  const targetLabel = formatTargetIdentityLabel(target);

  if (!latestDocument || latestDocument.id !== expectedDocumentId) {
    return {
      ok: false,
      errorMessage: `STL 匯出已阻止：${targetLabel} [${STL_DEFECT_KIND_LABELS.RECOMPUTE_VERSION_MISMATCH} (RECOMPUTE_VERSION_MISMATCH)｜數量: 1] 匯出期間文件已切換，已攔截下載過期結果。`,
    };
  }
  if (latestIsRecomputing) {
    return {
      ok: false,
      errorMessage: `STL 匯出已阻止：${targetLabel} [重算尚未完成 (RECOMPUTE_VERSION_MISMATCH)｜數量: 1｜預期版本: ${expectedRecomputeVersion}] 匯出期間模型進入重算狀態，已攔截下載未重算完成之結果。`,
    };
  }
  if (latestIsGeometryStale) {
    return {
      ok: false,
      errorMessage: `STL 匯出已阻止：${targetLabel} [${STL_DEFECT_KIND_LABELS.STALE_GEOMETRY} (STALE_GEOMETRY)｜數量: 1] 匯出期間模型幾何轉為過期狀態，已攔截下載。`,
    };
  }
  if (latestRecomputeVersion !== expectedRecomputeVersion) {
    return {
      ok: false,
      errorMessage: `STL 匯出已阻止：${targetLabel} [${STL_DEFECT_KIND_LABELS.RECOMPUTE_VERSION_MISMATCH} (RECOMPUTE_VERSION_MISMATCH)｜數量: 1｜預期版本: ${expectedRecomputeVersion}，當前版本: ${latestRecomputeVersion}] 幾何重算版本已更新，請重新匯出最新版本。`,
    };
  }
  const unresolvedTnp = getUnresolvedTnpEntries(latestTnpDiagnostics);
  if (unresolvedTnp.length > 0) {
    const unresolvedCount = unresolvedTnp.reduce((sum, [, diags]) => sum + diags.length, 0);
    return {
      ok: false,
      errorMessage: `STL 匯出已阻止：${targetLabel} [拓撲參照未解除 (TOPOLOGY_NOT_CLOSED)｜數量: ${unresolvedCount}] 模型存在未解除的拓撲參照異常，已攔截下載。`,
    };
  }
  return { ok: true };
}

export function validateStlBufferForDownload(
  buffer: ArrayBuffer | null | undefined,
  target: StlTargetIdentity
):
  | { valid: true; validation: BinaryStlValidationResult }
  | { valid: false; errorMessage: string; validation: BinaryStlValidationResult | null } {
  const targetLabel = formatTargetIdentityLabel(target);

  if (!buffer) {
    return {
      valid: false,
      validation: null,
      errorMessage: `STL 匯出已阻止：${targetLabel} [${STL_DEFECT_KIND_LABELS.EMPTY_BUFFER} (EMPTY_BUFFER)｜數量: 1] CAD 核心未回傳有效的 STL 二進位資料。`,
    };
  }

  const validation = validateBinaryStlBuffer(buffer, MANUFACTURING_STL_VALIDATION_OPTIONS);
  if (validation.valid) {
    return { valid: true, validation };
  }

  const defectDetails =
    validation.defects.length > 0
      ? validation.defects.map((d) => formatSingleStlDefectDetail(d)).join('；')
      : `[Binary STL 驗證失敗｜數量: 1] ${validation.reason ?? '二進位網格內容無效'}`;

  return {
    valid: false,
    validation,
    errorMessage: `STL 網格匯出驗證失敗（已攔截下載）：${targetLabel} ${defectDetails}`,
  };
}

interface WorkerErrorLike {
  code?: unknown;
  solidKey?: unknown;
  defectKind?: unknown;
  kind?: unknown;
  defectCount?: unknown;
  count?: unknown;
  position?: unknown;
  defects?: unknown;
  recomputeVersion?: unknown;
  expectedRecomputeVersion?: unknown;
  message?: unknown;
}

function isStlExportPoint3D(value: unknown): value is StlExportPoint3D {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { x?: unknown; y?: unknown; z?: unknown };
  return (
    typeof candidate.x === 'number' &&
    Number.isFinite(candidate.x) &&
    typeof candidate.y === 'number' &&
    Number.isFinite(candidate.y) &&
    typeof candidate.z === 'number' &&
    Number.isFinite(candidate.z)
  );
}

function isStlDefectKind(value: unknown): value is StlExportDefectKind {
  return typeof value === 'string' && value in STL_DEFECT_KIND_LABELS;
}

function inferDefectKindFromMessage(message: string): StlExportDefectKind {
  const lower = message.toLowerCase();
  if (lower.includes('recomputeversion') || message.includes('版本')) {
    return 'RECOMPUTE_VERSION_MISMATCH';
  }
  if (lower.includes('stale') || message.includes('過期') || message.includes('陳舊')) {
    return 'STALE_GEOMETRY';
  }
  if (
    message.includes('開放曲面') ||
    message.includes('游離') ||
    lower.includes('open_surface') ||
    lower.includes('topabs_solid')
  ) {
    return 'OPEN_SURFACE_NOT_SOLID';
  }
  if (message.includes('面覆蓋') || message.includes('缺面')) {
    return 'INCOMPLETE_FACE_COVERAGE';
  }
  if (
    message.includes('網格修復') ||
    message.includes('重網格') ||
    lower.includes('mesh repair') ||
    lower.includes('refinement')
  ) {
    return 'TOPOLOGY_NOT_CLOSED';
  }
  if (message.includes('84-byte') || message.includes('0 三角形') || message.includes('空 STL')) {
    return 'ZERO_TRIANGLES';
  }
  if (message.includes('開放邊') || message.includes('缺一片')) {
    return 'OPEN_EDGE';
  }
  if (message.includes('非流形')) {
    return 'NON_MANIFOLD_EDGE';
  }
  if (message.includes('反繞序') || message.includes('同向共邊') || message.includes('有號體積')) {
    return 'INVALID_NET_VOLUME';
  }
  if (message.includes('退化')) {
    return 'DEGENERATE_TRIANGLE';
  }
  return 'TOPOLOGY_NOT_CLOSED';
}

export function formatWorkerStlExportError(params: {
  error: unknown;
  document: DocumentTree | null;
  solidCatalog: Record<string, SolidCatalogEntry[]>;
  bodyId?: string;
  fallbackTarget: StlTargetIdentity;
}): string {
  const { error, document, solidCatalog, bodyId, fallbackTarget } = params;
  const rawMessage = error instanceof Error ? error.message : String(error);

  // 1. 優先讀取結構化 StlExportValidationError / StlExportErrorPayload
  if (typeof error === 'object' && error !== null) {
    const errObj = error as WorkerErrorLike;
    const structuredDefects = Array.isArray(errObj.defects)
      ? (errObj.defects as StlExportStructuredDefect[]).filter(
          (d) =>
            typeof d === 'object' &&
            d !== null &&
            isStlDefectKind(d.kind) &&
            typeof d.count === 'number' &&
            typeof d.message === 'string'
        )
      : [];

    if (errObj.code === 'STL_EXPORT_VALIDATION_FAILED' || structuredDefects.length > 0) {
      const errorSolidKey =
        typeof errObj.solidKey === 'string' && errObj.solidKey.trim().length > 0
          ? errObj.solidKey
          : fallbackTarget.solidKey;
      const target = resolveSolidTargetIdentity({
        document,
        solidCatalog,
        bodyId,
        solidKey: errorSolidKey,
        fileName:
          errorSolidKey === fallbackTarget.solidKey ? fallbackTarget.entityName : undefined,
      });
      const targetLabel = formatTargetIdentityLabel(target);

      if (structuredDefects.length > 0) {
        const formattedDefects = structuredDefects
          .map((d) =>
            formatSingleStlDefectDetail({
              kind: d.kind,
              shellIndex: d.shellIndex ?? null,
              count: d.count,
              position: isStlExportPoint3D(d.position) ? d.position : undefined,
              edgePositions: d.edgePositions,
              intersectionPoints: d.intersectionPoints,
              faceIndices: d.faceIndices,
              message: d.message,
            })
          )
          .join('；');
        return `STL 匯出驗證失敗（已攔截下載）：${targetLabel} ${formattedDefects}`;
      }

      const kind = isStlDefectKind(errObj.defectKind)
        ? errObj.defectKind
        : isStlDefectKind(errObj.kind)
          ? errObj.kind
          : inferDefectKindFromMessage(rawMessage);
      const count =
        typeof errObj.defectCount === 'number'
          ? errObj.defectCount
          : typeof errObj.count === 'number'
            ? errObj.count
            : 1;
      const position = isStlExportPoint3D(errObj.position) ? errObj.position : undefined;
      const detail = formatSingleStlDefectDetail({
        kind,
        shellIndex: null,
        count,
        position,
        message: rawMessage,
      });
      return `STL 匯出驗證失敗（已攔截下載）：${targetLabel} ${detail}`;
    }
  }

  // 2. 解析 Comlink 序列化後保留之 [solidKey=..., kind=..., count=..., pos=(...)] 標籤
  const tagMatch = rawMessage.match(
    /\[solidKey=([^,\]]+),\s*kind=([A-Z0-9_]+),\s*count=(\d+)(?:,\s*pos=\(([^)]+)\))?\]/
  );
  if (tagMatch) {
    const [, parsedSolidKeyRaw, parsedKindRaw, parsedCountRaw, parsedPosRaw] = tagMatch;
    const parsedSolidKey =
      parsedSolidKeyRaw && parsedSolidKeyRaw !== 'DOCUMENT'
        ? parsedSolidKeyRaw
        : fallbackTarget.solidKey;
    const target = resolveSolidTargetIdentity({
      document,
      solidCatalog,
      bodyId,
      solidKey: parsedSolidKey,
      fileName:
        parsedSolidKey === fallbackTarget.solidKey ? fallbackTarget.entityName : undefined,
    });
    const targetLabel = formatTargetIdentityLabel(target);
    const kind = isStlDefectKind(parsedKindRaw)
      ? parsedKindRaw
      : inferDefectKindFromMessage(rawMessage);
    const count = Number.parseInt(parsedCountRaw, 10) || 1;
    let parsedPos: StlExportPoint3D | undefined;
    if (parsedPosRaw) {
      const coords = parsedPosRaw.split(',').map((s) => Number.parseFloat(s.trim()));
      if (coords.length === 3 && coords.every((n) => Number.isFinite(n))) {
        parsedPos = { x: coords[0], y: coords[1], z: coords[2] };
      }
    }
    const cleanDetail = rawMessage.replace(/\s*\[solidKey=[^\]]+\]\s*$/, '').trim();
    const formatted = formatSingleStlDefectDetail({
      kind,
      shellIndex: null,
      count,
      position: parsedPos,
      message: cleanDetail || rawMessage,
    });
    return `STL 匯出驗證失敗（已攔截下載）：${targetLabel} ${formatted}`;
  }

  // 3. 一般錯誤保底格式化（網格修復失敗 / 版本異常 / 其他 Worker 例外）
  const inferredKind = inferDefectKindFromMessage(rawMessage);
  const targetLabel = formatTargetIdentityLabel(fallbackTarget);
  const detail = formatSingleStlDefectDetail({
    kind: inferredKind,
    shellIndex: null,
    count: 1,
    message: rawMessage,
  });
  return `STL 匯出失敗（已攔截下載）：${targetLabel} ${detail}`;
}

export const createCadSelectionScopeSlice: CadSlice<CadSelectionScopeSlice> = (set, get) => ({
    setPreviewMeshPayload: (payload) =>
      set((state) => {
        state.previewMeshPayload = payload;
      }),

    setFeatureErrors: (errors) =>
      set((state) => {
        state.featureErrors = { ...errors };
      }),

    setSolidCatalog: (catalog) =>
      set((state) => {
        state.solidCatalog = { ...catalog };
      }),

    setHighlightedSolidKey: (solidKey) =>
      set((state) => {
        state.highlightedSolidKey = solidKey;
      }),

    setIsPickingScopeSolid: (active) =>
      set((state) => {
        state.isPickingScopeSolid = active;
      }),

    notifyScopeSolidPicked: (solidKey) => {
      set((state) => {
        state.highlightedSolidKey = solidKey;
      });
      notifyScopeSolidPickListeners(solidKey);
    },

    refreshSolidCatalog: async (bodyId) => {
      const doc = get().document;
      if (!doc || typeof Worker === 'undefined') return;
      const targetBodyId = bodyId ?? doc.activeBodyId ?? doc.bodies[0]?.id;
      if (!targetBodyId) return;
      try {
        const cadWorker = workerPool.getCADWorker();
        if (typeof cadWorker.getSolidCatalog !== 'function') return;
        const entries = await cadWorker.getSolidCatalog(targetBodyId);
        set((state) => {
          state.solidCatalog[targetBodyId] = entries ?? [];
        });
      } catch (err) {
        console.warn('cadStore.refreshSolidCatalog failed:', err);
      }
    },

    exportSolidSTEP: async (bodyId, solidKey, fileName) => {
      const guard = canExportFormatInCurrentState('STEP', {
        isGeometryStale: get().isGeometryStale,
        isRecomputing: get().isRecomputing,
      });
      if (!guard.allowed) {
        get().setStatusMessage?.(
          `單體 ${solidKey} STEP 匯出已阻止：${guard.reason ?? '目前狀態禁止匯出'}`
        );
        return false;
      }
      try {
        get().setStatusMessage?.(`正在匯出單體 STEP (${solidKey})...`);
        const cadWorker = workerPool.getCADWorker();
        const buf = await cadWorker.exportSolidSTEP(bodyId, solidKey);
        if (!buf || buf.byteLength === 0) {
          get().setStatusMessage?.(`單體 ${solidKey} STEP 匯出失敗：產出資料為空`);
          return false;
        }
        const safeName = (fileName || solidKey || 'solid').replace(/[\\/:*?"<>|]/g, '_');
        triggerBrowserDownload(new Blob([buf], { type: 'application/step' }), `${safeName}.stp`);
        get().setStatusMessage?.(`已成功匯出單體 STEP: ${safeName}.stp`);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        get().setStatusMessage?.(`單體 STEP 匯出失敗: ${msg}`);
        return false;
      }
    },

    exportSolidSTL: async (bodyId, solidKey, linearDeflection = 0.1, fileName) => {
      const stateSnapshot = get();
      const docSnapshot = stateSnapshot.document;
      const versionSnapshot = stateSnapshot.recomputeVersion;
      const target = resolveSolidTargetIdentity({
        document: docSnapshot,
        solidCatalog: stateSnapshot.solidCatalog,
        bodyId,
        solidKey,
        fileName,
      });

      const preflight = evaluateStlExportPreflightGuard({
        document: docSnapshot,
        isRecomputing: stateSnapshot.isRecomputing,
        isGeometryStale: stateSnapshot.isGeometryStale,
        recomputeVersion: versionSnapshot,
        tnpDiagnostics: stateSnapshot.tnpDiagnostics,
        target,
      });
      if (!preflight.allowed) {
        get().setStatusMessage?.(
          preflight.reason ?? `單體 ${formatTargetIdentityLabel(target)} STL 匯出已阻止`
        );
        return false;
      }

      if (!docSnapshot) {
        return false;
      }

      try {
        get().setStatusMessage?.(
          `正在匯出單體 Binary STL：${formatTargetIdentityLabel(target)}...`
        );
        const cadWorker = workerPool.getCADWorker();
        const stlOptions: StlExportOptions = {
          expectedRecomputeVersion: versionSnapshot,
          isGeometryStale: false,
        };
        const buf = await cadWorker.exportSolidSTL(
          bodyId,
          solidKey,
          linearDeflection,
          stlOptions
        );

        const latest = get();
        const postAwaitCheck = verifyPostAwaitStlExportState({
          latestDocument: latest.document,
          expectedDocumentId: docSnapshot.id,
          latestIsRecomputing: latest.isRecomputing,
          latestIsGeometryStale: latest.isGeometryStale,
          latestRecomputeVersion: latest.recomputeVersion,
          expectedRecomputeVersion: versionSnapshot,
          latestTnpDiagnostics: latest.tnpDiagnostics,
          target,
        });
        if (!postAwaitCheck.ok) {
          get().setStatusMessage?.(postAwaitCheck.errorMessage);
          return false;
        }

        const bufferCheck = validateStlBufferForDownload(buf, target);
        if (!bufferCheck.valid) {
          get().setStatusMessage?.(bufferCheck.errorMessage);
          return false;
        }

        const safeName = (fileName || target.entityName || solidKey || 'solid').replace(
          /[\\/:*?"<>|]/g,
          '_'
        );
        triggerBrowserDownload(new Blob([buf], { type: 'model/stl' }), `${safeName}.stl`);
        get().setStatusMessage?.(
          `已成功匯出單體 Binary STL: ${safeName}.stl（${formatTargetIdentityLabel(target)}，三角形數: ${bufferCheck.validation.triangleCount}）`
        );
        return true;
      } catch (err) {
        const formattedErr = formatWorkerStlExportError({
          error: err,
          document: get().document,
          solidCatalog: get().solidCatalog,
          bodyId,
          fallbackTarget: target,
        });
        get().setStatusMessage?.(formattedErr);
        return false;
      }
    },
    setSelectionMode: (mode) =>
      set((state) => {
        state.selectionMode = mode;
      }),

    setContourPickingSession: (session) =>
      set((state) => {
        if (!session) {
          state.candidateContourRegions = [];
          state.hoveredContourId = null;
          state.activeContourSketchId = null;
          state.selectedContourIds = [];
          state.isContourPickingActive = false;
          if (state.selectionMode === 'CONTOUR_REGION') {
            state.selectionMode = 'FACE';
          }
          return;
        }
        state.activeContourSketchId = session.sketchId;
        state.candidateContourRegions = session.regions;
        state.selectedContourIds = [...session.selectedContourIds];
        state.hoveredContourId = null;
        if (session.isActive !== undefined) {
          state.isContourPickingActive = session.isActive;
          if (session.isActive) {
            state.selectionMode = 'CONTOUR_REGION';
          }
        }
      }),

    setContourPickingActive: (active) =>
      set((state) => {
        state.isContourPickingActive = active;
        if (active) {
          state.selectionMode = 'CONTOUR_REGION';
        } else if (state.selectionMode === 'CONTOUR_REGION') {
          state.selectionMode = 'FACE';
        }
      }),

    setHoveredContourId: (contourId) =>
      set((state) => {
        state.hoveredContourId = contourId;
      }),

    setHoveredSubShape: (subShape) =>
      set((state) => {
        state.hoveredSubShape = subShape;
      }),

    setSelectedContourIds: (contourIds) =>
      set((state) => {
        state.selectedContourIds = [...contourIds];
      }),

    toggleSelectedContourId: (contourId) =>
      set((state) => {
        const idx = state.selectedContourIds.indexOf(contourId);
        if (idx >= 0) {
          state.selectedContourIds.splice(idx, 1);
        } else {
          state.selectedContourIds.push(contourId);
        }
      }),

    clearContourPickingSession: () =>
      set((state) => {
        state.candidateContourRegions = [];
        state.hoveredContourId = null;
        state.activeContourSketchId = null;
        state.selectedContourIds = [];
        state.isContourPickingActive = false;
        if (state.selectionMode === 'CONTOUR_REGION') {
          state.selectionMode = 'FACE';
        }
      }),

    select: (id, multi = false) =>
      set((state) => {
        if (!multi) {
          state.selectedIds = [id];
        } else {
          const index = state.selectedIds.indexOf(id);
          if (index >= 0) {
            state.selectedIds.splice(index, 1);
          } else {
            state.selectedIds.push(id);
          }
        }
      }),

    setSelectedSubShapes: (subShapes) =>
      set((state) => {
        state.selectedSubShapes = subShapes;
      }),

    addSubShapeSelection: (subShape, multi = false) =>
      set((state) => {
        if (!multi) {
          state.selectedSubShapes = [subShape];
        } else {
          const idx = state.selectedSubShapes.findIndex(
            (s) => s.persistentId === subShape.persistentId
          );
          if (idx >= 0) {
            state.selectedSubShapes.splice(idx, 1);
          } else {
            state.selectedSubShapes.push(subShape);
          }
        }
      }),

    clearSelection: () =>
      set((state) => {
        state.selectedIds = [];
        state.selectedSubShapes = [];
        state.highlightedSolidKey = null;
      }),
});