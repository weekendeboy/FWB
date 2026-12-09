/**
 * 拓撲命名保護模糊匹配尋回與嚴格守衛
 * File: FreeWebCad/src/workers/cad/tnpFingerprintResolver.ts
 */

import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { TopoFingerprint, TopoSubShapeRef } from '../../types/tnp';
import { OCCTScope } from './OCCTScope';
import { buildSubShapeIndex, getSubShape } from './operations/tesselate';
import {
  EvolutionHistorySession,
  getActiveEvolutionHistorySession,
  resolveEvolutionCandidateIndices,
} from './tnpEvolutionHistory';
import {
  type TNPResolutionStatus,
  areSurfaceTypesCompatible,
  areCurveTypesCompatible,
  getFingerprintFromRef,
  computeSubShapeFingerprint,
  toSubShapeKind,
} from './tnpFingerprintExtractor';

export const MAX_TNP_MATCH_SCORE = 1.25;

export interface ResolveSubShapeResult {
  resolvedIndex: number;
  resolvedShape: TopoDS_Shape;
  matchScore: number;
  updatedRef: TopoSubShapeRef;
  status?: TNPResolutionStatus;
}

function safeSetRefStatus(ref: TopoSubShapeRef, status: TNPResolutionStatus): void {
  if (!Object.isFrozen(ref)) {
    (ref as { status?: TNPResolutionStatus }).status = status;
  }
}

function safeUpdateMatchedRef(
  ref: TopoSubShapeRef,
  resolvedIndex: number,
  fp?: TopoFingerprint
): TopoSubShapeRef {
  if (!Object.isFrozen(ref)) {
    ref.localIndex = resolvedIndex;
    if (fp) {
      ref.fingerprint = fp;
      (ref as { persistentFingerprint?: TopoFingerprint }).persistentFingerprint = fp;
    }
    (ref as { status?: TNPResolutionStatus }).status = 'MATCHED';
    return ref;
  }
  return {
    ...ref,
    localIndex: resolvedIndex,
    ...(fp ? { fingerprint: fp } : {}),
  };
}

/**
 * 拓撲命名保護尋回器 (resolveSubShapeRef)
 * 當上游形體重算導致 localIndex 洗牌時，利用空間幾何指紋精確尋回對應圖元；
 * 當所有候選分數皆超過信心門檻 MAX_TNP_MATCH_SCORE 時，拒絕錯配並回傳 null (DANGLING)。
 */
export function resolveSubShapeRef(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession
): ResolveSubShapeResult | null {
  if (!currentSolid || currentSolid.IsNull() || !ref) {
    return null;
  }

  const subIndex = buildSubShapeIndex(oc, currentSolid, scope);
  const count =
    ref.subType === 'FACE'
      ? subIndex.faceCount
      : ref.subType === 'EDGE'
      ? subIndex.edgeCount
      : subIndex.vertexCount;

  if (count === 0) {
    safeSetRefStatus(ref, 'DANGLING');
    return null;
  }

  const targetFp = getFingerprintFromRef(ref);

  // Layer 1: 優先查詢 OCCT 運算演變歷史映射（Modified / Generated / IsDeleted / IsSame）
  const activeSession = evolutionSession ?? getActiveEvolutionHistorySession();
  let restrictedCandidateIndices: number[] | null = null;
  if (activeSession) {
    const evo = resolveEvolutionCandidateIndices(activeSession, ref);
    if (evo.explicitlyDeleted) {
      safeSetRefStatus(ref, 'DANGLING');
      return null;
    }
    if (evo.candidateIndices && evo.candidateIndices.length === 1) {
      const evoIdx = evo.candidateIndices[0];
      if (evoIdx >= 0 && evoIdx < count) {
        const evoShape = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), evoIdx);
        const evoFp = computeSubShapeFingerprint(oc, evoShape, ref.subType, scope);
        const typeOk =
          !targetFp ||
          ((!targetFp.surfaceType ||
            !evoFp.surfaceType ||
            areSurfaceTypesCompatible(targetFp.surfaceType, evoFp.surfaceType)) &&
            (!targetFp.curveType ||
              !evoFp.curveType ||
              targetFp.areaOrLength <= 0 ||
              areCurveTypesCompatible(targetFp.curveType, evoFp.curveType)));
        if (typeOk) {
          const updatedRef = safeUpdateMatchedRef(ref, evoIdx, evoFp);
          return {
            resolvedIndex: evoIdx,
            resolvedShape: evoShape,
            matchScore: 0,
            updatedRef,
            status: 'MATCHED',
          };
        }
      }
    } else if (evo.candidateIndices && evo.candidateIndices.length > 1) {
      const valid = evo.candidateIndices.filter((idx) => idx >= 0 && idx < count);
      if (valid.length > 0) {
        restrictedCandidateIndices = valid;
      }
    }
  }

  if (!targetFp) {
    // 無幾何指紋時退回單純索引查找（相容手寫純索引測試夾具）
    try {
      if (ref.localIndex >= 0 && ref.localIndex < count) {
        const shape = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), ref.localIndex);
        safeSetRefStatus(ref, 'MATCHED');
        return {
          resolvedIndex: ref.localIndex,
          resolvedShape: shape,
          matchScore: 0,
          updatedRef: ref,
          status: 'MATCHED',
        };
      }
    } catch {
      safeSetRefStatus(ref, 'DANGLING');
      return null;
    }
    safeSetRefStatus(ref, 'DANGLING');
    return null;
  }

  // Layer 2a. 快速路徑：先比對原 localIndex 處的圖元是否仍然吻合 (並相容舊存檔簡化指紋 areaOrLength <= 0)
  if (
    ref.localIndex >= 0 &&
    ref.localIndex < count &&
    (!restrictedCandidateIndices || restrictedCandidateIndices.includes(ref.localIndex))
  ) {
    try {
      const shapeAtLocal = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), ref.localIndex);
      const fastFp = computeSubShapeFingerprint(oc, shapeAtLocal, ref.subType, scope);

      if (ref.subType !== 'VERTEX' && targetFp.areaOrLength <= 0) {
        const updatedRef = safeUpdateMatchedRef(ref, ref.localIndex, fastFp);
        return {
          resolvedIndex: ref.localIndex,
          resolvedShape: shapeAtLocal,
          matchScore: 0,
          updatedRef,
          status: 'MATCHED',
        };
      }

      const typeMismatch =
        (targetFp.surfaceType &&
          fastFp.surfaceType &&
          !areSurfaceTypesCompatible(targetFp.surfaceType, fastFp.surfaceType)) ||
        (targetFp.curveType &&
          fastFp.curveType &&
          targetFp.areaOrLength > 0 &&
          !areCurveTypesCompatible(targetFp.curveType, fastFp.curveType));

      if (!typeMismatch) {
        const dCentroid = Math.hypot(
          fastFp.centroid.x - targetFp.centroid.x,
          fastFp.centroid.y - targetFp.centroid.y,
          fastFp.centroid.z - targetFp.centroid.z
        );
        const dSize =
          Math.abs(fastFp.areaOrLength - targetFp.areaOrLength) /
          Math.max(targetFp.areaOrLength, 1e-3);

        let dNormal = 0;
        if (fastFp.normalOrDirection && targetFp.normalOrDirection) {
          const rawDot =
            fastFp.normalOrDirection.x * targetFp.normalOrDirection.x +
            fastFp.normalOrDirection.y * targetFp.normalOrDirection.y +
            fastFp.normalOrDirection.z * targetFp.normalOrDirection.z;
          const effDot = ref.subType === 'FACE' ? rawDot : Math.abs(rawDot);
          dNormal = 1 - Math.max(-1, Math.min(1, effDot));
        }

        if (dCentroid < 1e-4 && dSize < 5e-3 && dNormal < 1e-3) {
          safeSetRefStatus(ref, 'MATCHED');
          return {
            resolvedIndex: ref.localIndex,
            resolvedShape: shapeAtLocal,
            matchScore: 0,
            updatedRef: {
              ...ref,
              fingerprint: fastFp,
            },
            status: 'MATCHED',
          };
        }
      }
    } catch {
      // 快速路徑例外時進入完整搜尋
    }
  }

  // Layer 2b. 完整幾何指紋權重搜尋與信心門檻檢查（若有演變候選子集則優先於候選內比對）
  const indicesToScan =
    restrictedCandidateIndices ?? Array.from({ length: count }, (_, idx) => idx);
  let bestIndex = -1;
  let bestShape: TopoDS_Shape | null = null;
  let bestScore = Infinity;
  let secondBestScore = Infinity;
  let bestFp: TopoFingerprint | null = null;

  const charLength = Math.max(
    1.0,
    targetFp.areaOrLength > 0
      ? ref.subType === 'FACE'
        ? Math.sqrt(targetFp.areaOrLength)
        : targetFp.areaOrLength
      : 10.0
  );

  for (const i of indicesToScan) {
    try {
      const candidateShape = getSubShape(oc, subIndex, toSubShapeKind(ref.subType), i);
      const candFp = computeSubShapeFingerprint(oc, candidateShape, ref.subType, scope);

      // 曲面或曲線類型不符合者直接排除 (若來源指紋未定或屬舊存檔簡化指紋，不進行錯誤型別剔除)
      if (
        (targetFp.areaOrLength > 0 || ref.subType === 'VERTEX') &&
        targetFp.surfaceType &&
        candFp.surfaceType &&
        !areSurfaceTypesCompatible(targetFp.surfaceType, candFp.surfaceType)
      ) {
        continue;
      }
      if (
        targetFp.areaOrLength > 0 &&
        targetFp.curveType &&
        candFp.curveType &&
        !areCurveTypesCompatible(targetFp.curveType, candFp.curveType)
      ) {
        continue;
      }

      const dx = candFp.centroid.x - targetFp.centroid.x;
      const dy = candFp.centroid.y - targetFp.centroid.y;
      const dz = candFp.centroid.z - targetFp.centroid.z;
      const dist = Math.hypot(dx, dy, dz);

      let normalDiff = 0;
      let rawDot = 1;
      let absDot = 1;
      if (targetFp.normalOrDirection && candFp.normalOrDirection) {
        rawDot =
          candFp.normalOrDirection.x * targetFp.normalOrDirection.x +
          candFp.normalOrDirection.y * targetFp.normalOrDirection.y +
          candFp.normalOrDirection.z * targetFp.normalOrDirection.z;
        absDot = Math.abs(rawDot);
        if (ref.subType === 'FACE') {
          normalDiff = 1 - Math.max(-1, Math.min(1, rawDot));
        } else {
          normalDiff = 1 - Math.min(1, absDot);
        }
      }

      const candCharLen = Math.max(
        1.0,
        candFp.areaOrLength > 0
          ? ref.subType === 'FACE'
            ? Math.sqrt(candFp.areaOrLength)
            : candFp.areaOrLength
          : 10.0
      );
      const effectiveCharLength = Math.max(1.0, charLength + candCharLen);
      const minCharLength = Math.max(1.0, Math.min(charLength, candCharLen));

      const sizeDiff =
        Math.abs(candFp.areaOrLength - targetFp.areaOrLength) /
        (candFp.areaOrLength + targetFp.areaOrLength + 1e-6);

      // 基礎加權分數：質心權重 1.0 + 法向/切線權重 1.0 + 歸一化面積/長度權重 0.35
      let score = 1.0 * (dist / effectiveCharLength) + 1.0 * normalDiff + 0.35 * sizeDiff;

      // 方向偏差懲罰 (FACE 法向 rawDot < 0.5；EDGE 切向/軸向夾角 > 45度即 absDot < 0.7071)
      if (targetFp.normalOrDirection && candFp.normalOrDirection) {
        if (ref.subType === 'FACE' && rawDot < 0.5) {
          score += 1.0;
        } else if (ref.subType === 'EDGE' && absDot < 0.7071) {
          score += 1.0;
        }
      }

      // 判定是否為共面同向之等比例縮放平面 (保留上游整體縮放特徵追蹤能力)
      let isSamePlaneScale = false;
      if (
        ref.subType === 'FACE' &&
        targetFp.surfaceType === 'PLANE' &&
        candFp.surfaceType === 'PLANE' &&
        targetFp.normalOrDirection &&
        candFp.normalOrDirection &&
        rawDot > 0.999
      ) {
        const planeNormalShift =
          dx * targetFp.normalOrDirection.x +
          dy * targetFp.normalOrDirection.y +
          dz * targetFp.normalOrDirection.z;
        if (Math.abs(planeNormalShift) < 1e-2) {
          isSamePlaneScale = true;
        }
      }

      const targetAdj = targetFp.adjacentSubShapeHashes ?? [];
      const candAdj = candFp.adjacentSubShapeHashes ?? [];
      const hasAdjSupport =
        targetAdj.length > 0 &&
        candAdj.length > 0 &&
        targetAdj.some((h) => candAdj.includes(h));

      if (!isSamePlaneScale && !hasAdjSupport) {
        const normalizedShift = dist / minCharLength;
        if (normalizedShift > 0.75) {
          score += 0.85 * (normalizedShift - 0.75);
        }

        if (targetFp.areaOrLength > 1e-6 && candFp.areaOrLength > 1e-6) {
          const sizeRatio = Math.max(
            candFp.areaOrLength / targetFp.areaOrLength,
            targetFp.areaOrLength / candFp.areaOrLength
          );
          if (sizeRatio > 1.8) {
            score += 0.35 * Math.min(3.0, sizeRatio - 1.8);
          }
        }
      }

      if (score < bestScore) {
        secondBestScore = bestScore;
        bestScore = score;
        bestIndex = i;
        bestShape = candidateShape;
        bestFp = candFp;
      } else if (score < secondBestScore) {
        secondBestScore = score;
      }
    } catch {
      continue;
    }
  }

  let finalScore = bestScore;
  if (
    bestIndex >= 0 &&
    bestScore > 0.6 &&
    secondBestScore < Infinity &&
    secondBestScore - bestScore < 0.05
  ) {
    // 高不確定性之多候選歧義邊界懲罰
    finalScore += 0.7;
  }

  if (bestIndex >= 0 && bestShape && bestFp && finalScore <= MAX_TNP_MATCH_SCORE) {
    // 更新 ref 之 localIndex 與最新指紋（嚴守 Immer 凍結防護）
    const updatedRef = safeUpdateMatchedRef(ref, bestIndex, bestFp);

    return {
      resolvedIndex: bestIndex,
      resolvedShape: bestShape,
      matchScore: finalScore,
      updatedRef,
      status: 'MATCHED',
    };
  }

  if (bestIndex >= 0 && finalScore > MAX_TNP_MATCH_SCORE) {
    console.warn(
      `TNPEngine: Rejected low-confidence TNP match for "${ref.persistentId}" (score=${finalScore.toFixed(3)} > ${MAX_TNP_MATCH_SCORE}). Status=DANGLING.`
    );
  }
  safeSetRefStatus(ref, 'DANGLING');
  return null;
}

/**
 * 拓撲命名保護重定位尋回器 (findMatchingSubShape)
 * 封裝 resolveSubShapeRef，並計算歸一化信心度 (confidence: 0 ~ 1)。
 * 當幾何不變量吻合時回傳 confidence >= 0.85，防止拓撲跳號。
 */
export function findMatchingSubShape(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession
): {
  resolvedIndex: number;
  resolvedShape: TopoDS_Shape;
  confidence: number;
  matchScore: number;
  updatedRef: TopoSubShapeRef;
} | null {
  const result = resolveSubShapeRef(oc, currentSolid, ref, scope, evolutionSession);
  if (!result || result.resolvedShape.IsNull()) {
    return null;
  }
  const confidence = Math.max(
    0,
    Math.min(1, 1 - (result.matchScore / MAX_TNP_MATCH_SCORE))
  );
  return {
    resolvedIndex: result.resolvedIndex,
    resolvedShape: result.resolvedShape,
    confidence,
    matchScore: result.matchScore,
    updatedRef: result.updatedRef,
  };
}

/**
 * 嚴格拓撲參照解析守衛 (確認決策 2 — 嚴禁 DANGLING 靜默退回舊索引)
 * 當參照懸掛遺失時立即拋出明確診斷錯誤，由 DAGEngine 標記特徵 FAILED 並保留上游健康實體。
 */
export function requireResolvedSubShape(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  featureLabel: string,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession
): ResolveSubShapeResult {
  const res = resolveSubShapeRef(oc, currentSolid, ref, scope, evolutionSession);
  if (!res || res.resolvedShape.IsNull()) {
    const kindLabel = ref.subType === 'FACE' ? '表面' : ref.subType === 'EDGE' ? '邊線' : '頂點';
    throw new Error(
      `參照懸掛 (DANGLING)：特徵「${featureLabel}」所參照的${kindLabel} (${ref.persistentId}) 已因上游幾何變更而遺失，請編輯該特徵並重新選取目標圖元。`
    );
  }
  return res;
}

export function requireMatchingSubShape(
  oc: OpenCascadeInstance,
  currentSolid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  featureLabel: string,
  scope: OCCTScope,
  evolutionSession?: EvolutionHistorySession
): {
  resolvedIndex: number;
  resolvedShape: TopoDS_Shape;
  confidence: number;
  matchScore: number;
  updatedRef: TopoSubShapeRef;
} {
  const res = findMatchingSubShape(oc, currentSolid, ref, scope, evolutionSession);
  if (!res || res.resolvedShape.IsNull()) {
    const kindLabel = ref.subType === 'FACE' ? '表面' : ref.subType === 'EDGE' ? '邊線' : '頂點';
    throw new Error(
      `參照懸掛 (DANGLING)：特徵「${featureLabel}」所參照的${kindLabel} (${ref.persistentId}) 已因上游幾何變更而遺失，請編輯該特徵並重新選取目標圖元。`
    );
  }
  return res;
}

