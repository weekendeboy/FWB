/**
 * 跨零件三級 TNP 容錯重綁與懸空凍結引擎
 * File: FreeWebCad/src/utils/crossPartTnpRepair.ts
 *
 * Tier 1：persistentId / id 精確命中 → 無警告自動刷新 cachedLocalDatum
 * Tier 2：同拓撲類別幾何指紋加權相似度 > 0.90 且具唯一領先優勢 (>= 0.03) → 自動重綁並標示黃色警告
 * Tier 3：無高分候選 → 保留原 cachedLocalDatum 凍結原名義定位（嚴禁刪 Mate 或零件飛散），標示 (?)
 */

import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyMate,
  CrossPartTnpMateResult,
  CrossPartTnpRepairReport,
  CrossPartTnpTargetResult,
  CrossPartTnpTier,
  MateTarget,
} from '../types/assembly';

export interface TnpRepairOptions {
  /** 相似度門檻（預設 0.90） */
  tier2Threshold?: number;
  /** 與次高分最小領先差（預設 0.03，避免對稱面誤綁） */
  ambiguityMargin?: number;
  /** 原點距離縮放特徵長度 mm（預設 50） */
  characteristicLengthMm?: number;
}

function areKindsCompatible(a: AssemblyDatumEntity['kind'], b: AssemblyDatumEntity['kind']): boolean {
  if (a === b) return true;
  const axial = new Set<AssemblyDatumEntity['kind']>(['CYLINDER', 'CONE', 'LINE', 'CIRCLE', 'DATUM_AXIS']);
  if (axial.has(a) && axial.has(b)) return true;
  const planar = new Set<AssemblyDatumEntity['kind']>(['PLANE', 'DATUM_PLANE']);
  if (planar.has(a) && planar.has(b)) return true;
  const pt = new Set<AssemblyDatumEntity['kind']>(['VERTEX', 'DATUM_POINT']);
  if (pt.has(a) && pt.has(b)) return true;
  return false;
}

/**
 * 計算兩個幾何基準實體之間的加權相似度 [0, 1]
 * 權重：方向對齊 0.35、原點距離 0.30、半徑比 0.20、面積/長度比 0.15
 */
export function computeDatumFingerprintSimilarity(
  oldDatum: AssemblyDatumEntity,
  candidate: AssemblyDatumEntity,
  characteristicLengthMm = 50
): number {
  if (oldDatum.subType !== candidate.subType) return 0;
  if (!areKindsCompatible(oldDatum.kind, candidate.kind)) return 0;

  let weightSum = 0;
  let scoreSum = 0;

  // 1. 方向 / 法向對齊 (0.35)
  if (oldDatum.direction && candidate.direction) {
    const l1 = Math.hypot(oldDatum.direction.x, oldDatum.direction.y, oldDatum.direction.z);
    const l2 = Math.hypot(candidate.direction.x, candidate.direction.y, candidate.direction.z);
    if (l1 > 1e-12 && l2 > 1e-12) {
      const dot = Math.abs(
        (oldDatum.direction.x * candidate.direction.x +
          oldDatum.direction.y * candidate.direction.y +
          oldDatum.direction.z * candidate.direction.z) /
          (l1 * l2)
      );
      scoreSum += 0.35 * Math.min(1, dot);
      weightSum += 0.35;
    }
  }

  // 2. 原點空間距離 (0.30)
  const dist = Math.hypot(
    oldDatum.origin.x - candidate.origin.x,
    oldDatum.origin.y - candidate.origin.y,
    oldDatum.origin.z - candidate.origin.z
  );
  const lc = Math.max(1e-3, characteristicLengthMm);
  const posScore = Math.exp(-dist / lc);
  scoreSum += 0.30 * posScore;
  weightSum += 0.30;

  // 3. 半徑比例 (0.20)
  if (oldDatum.radius !== undefined && candidate.radius !== undefined) {
    const rMax = Math.max(oldDatum.radius, candidate.radius, 1e-9);
    const rMin = Math.max(0, Math.min(oldDatum.radius, candidate.radius));
    scoreSum += 0.20 * (rMin / rMax);
    weightSum += 0.20;
  }

  // 4. 面積 / 長度比例 (0.15)
  const aMax = Math.max(oldDatum.areaOrLength, candidate.areaOrLength, 1e-9);
  const aMin = Math.max(0, Math.min(oldDatum.areaOrLength, candidate.areaOrLength));
  scoreSum += 0.15 * (aMin / aMax);
  weightSum += 0.15;

  return weightSum > 0 ? scoreSum / weightSum : 0;
}

function resolveSingleTarget(
  target: MateTarget,
  slot: 1 | 2,
  newCatalog: AssemblyDatumEntity[],
  options: Required<TnpRepairOptions>
): { updatedTarget: MateTarget; result: CrossPartTnpTargetResult } {
  const ref = target.subShapeRef;

  // Tier 1: persistentId / id 精確命中
  const exactMatch = newCatalog.find(
    (e) =>
      (ref.persistentId && e.subShapeRef.persistentId === ref.persistentId) ||
      (target.cachedLocalDatum?.id && e.id === target.cachedLocalDatum.id)
  );
  if (exactMatch) {
    return {
      updatedTarget: {
        ...target,
        subShapeRef: exactMatch.subShapeRef,
        cachedLocalDatum: exactMatch,
      },
      result: {
        slot,
        tier: 1,
        score: 1,
        matchedEntityId: exactMatch.id,
        reason: `精確 ID 命中 (${exactMatch.id})`,
      },
    };
  }

  // Tier 2: 幾何指紋相似度 > 0.90 且唯一領先
  const oldDatum = target.cachedLocalDatum;
  if (oldDatum) {
    const scored = newCatalog
      .map((entity) => ({
        entity,
        score: computeDatumFingerprintSimilarity(
          oldDatum,
          entity,
          options.characteristicLengthMm
        ),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    const second = scored[1];
    const isUniqueWinner =
      best !== undefined &&
      best.score > options.tier2Threshold &&
      (!second || best.score - second.score >= options.ambiguityMargin);

    if (isUniqueWinner && best) {
      return {
        updatedTarget: {
          ...target,
          subShapeRef: best.entity.subShapeRef,
          cachedLocalDatum: best.entity,
        },
        result: {
          slot,
          tier: 2,
          score: best.score,
          matchedEntityId: best.entity.id,
          reason: `幾何指紋重綁 (相似度 ${(best.score * 100).toFixed(1)}%)`,
        },
      };
    }

    // Tier 3: 懸空凍結 — 保留 cachedLocalDatum 絕不刪除約束或令零件飛散
    return {
      updatedTarget: {
        ...target,
        cachedLocalDatum: oldDatum,
      },
      result: {
        slot,
        tier: 3,
        score: best?.score ?? 0,
        reason: best
          ? `參考遺失或候選模糊 (最高分 ${(best.score * 100).toFixed(1)}%)，已凍結原基準`
          : '找不到相容幾何參考，已凍結原基準',
      },
    };
  }

  return {
    updatedTarget: target,
    result: {
      slot,
      tier: 3,
      score: 0,
      reason: '缺乏局部快取基準且 ID 失效，標記為懸空 (?)',
    },
  };
}

export function repairCrossPartTnpForPrototype(
  matesInput: AssemblyMate[],
  instancesInput: AssemblyComponentInstance[],
  partIdOrHash: string,
  newCatalog: AssemblyDatumEntity[],
  rawOptions: TnpRepairOptions = {}
): CrossPartTnpRepairReport {
  const options: Required<TnpRepairOptions> = {
    tier2Threshold: rawOptions.tier2Threshold ?? 0.90,
    ambiguityMargin: rawOptions.ambiguityMargin ?? 0.03,
    characteristicLengthMm: rawOptions.characteristicLengthMm ?? 50,
  };

  const affectedInstanceIds = new Set<string>();
  for (const inst of instancesInput) {
    if (inst.contentHash === partIdOrHash || inst.partDocumentId === partIdOrHash) {
      affectedInstanceIds.add(inst.instanceId);
    }
  }

  let tier1Count = 0;
  let tier2Count = 0;
  let tier3Count = 0;
  const mateResults: CrossPartTnpMateResult[] = [];
  const brokenInstanceSet = new Set<string>();
  const updatedMates: AssemblyMate[] = [];

  for (const mate of matesInput) {
    const touch1 =
      affectedInstanceIds.has(mate.entity1.instanceId) ||
      mate.entity1.partId === partIdOrHash;
    const touch2 =
      affectedInstanceIds.has(mate.entity2.instanceId) ||
      mate.entity2.partId === partIdOrHash;

    if (!touch1 && !touch2) {
      updatedMates.push(mate);
      continue;
    }

    const targets: CrossPartTnpTargetResult[] = [];
    let nextE1 = mate.entity1;
    let nextE2 = mate.entity2;
    let e1Broken = mate.entity1Broken ?? false;
    let e2Broken = mate.entity2Broken ?? false;
    let worstTier: CrossPartTnpTier = 1;
    let worstScore = 1;

    if (touch1) {
      const r1 = resolveSingleTarget(mate.entity1, 1, newCatalog, options);
      nextE1 = r1.updatedTarget;
      targets.push(r1.result);
      e1Broken = r1.result.tier === 3;
      if (r1.result.tier === 1) tier1Count += 1;
      else if (r1.result.tier === 2) tier2Count += 1;
      else {
        tier3Count += 1;
        brokenInstanceSet.add(mate.entity1.instanceId);
      }
      if (r1.result.tier > worstTier) worstTier = r1.result.tier;
      worstScore = Math.min(worstScore, r1.result.score);
    }

    if (touch2) {
      const r2 = resolveSingleTarget(mate.entity2, 2, newCatalog, options);
      nextE2 = r2.updatedTarget;
      targets.push(r2.result);
      e2Broken = r2.result.tier === 3;
      if (r2.result.tier === 1) tier1Count += 1;
      else if (r2.result.tier === 2) tier2Count += 1;
      else {
        tier3Count += 1;
        brokenInstanceSet.add(mate.entity2.instanceId);
      }
      if (r2.result.tier > worstTier) worstTier = r2.result.tier;
      worstScore = Math.min(worstScore, r2.result.score);
    }

    const nextMate: AssemblyMate = {
      ...mate,
      entity1: nextE1,
      entity2: nextE2,
      entity1Broken: e1Broken,
      entity2Broken: e2Broken,
      tnpWarningTier: worstTier === 1 ? undefined : worstTier,
      tnpScore: worstTier === 1 ? undefined : worstScore,
      tnpMessage:
        worstTier === 1
          ? undefined
          : targets
              .filter((t) => t.tier >= 2)
              .map((t) => `E${t.slot}: ${t.reason}`)
              .join('；'),
      status:
        e1Broken || e2Broken
          ? 'BROKEN_REF'
          : mate.isSuppressed
          ? 'SUPPRESSED'
          : mate.status === 'BROKEN_REF'
          ? 'OK'
          : mate.status ?? 'OK',
    };

    updatedMates.push(nextMate);
    mateResults.push({
      mateId: mate.id,
      mateName: mate.name,
      worstTier,
      targets,
    });
  }

  return {
    partKey: partIdOrHash,
    tier1Count,
    tier2Count,
    tier3Count,
    mateResults,
    brokenInstanceIds: Array.from(brokenInstanceSet),
    updatedMates,
  };
}

export function rebindBrokenMateTarget(
  mate: AssemblyMate,
  slot: 1 | 2,
  newEntity: AssemblyDatumEntity
): AssemblyMate {
  const prevTarget = slot === 1 ? mate.entity1 : mate.entity2;
  const nextTarget: MateTarget = {
    ...prevTarget,
    subShapeRef: newEntity.subShapeRef,
    cachedLocalDatum: newEntity,
  };
  const nextE1Broken = slot === 1 ? false : Boolean(mate.entity1Broken);
  const nextE2Broken = slot === 2 ? false : Boolean(mate.entity2Broken);
  const stillBroken = nextE1Broken || nextE2Broken;

  return {
    ...mate,
    entity1: slot === 1 ? nextTarget : mate.entity1,
    entity2: slot === 2 ? nextTarget : mate.entity2,
    entity1Broken: nextE1Broken,
    entity2Broken: nextE2Broken,
    tnpWarningTier: stillBroken ? 3 : undefined,
    tnpScore: stillBroken ? mate.tnpScore : undefined,
    tnpMessage: stillBroken ? mate.tnpMessage : undefined,
    status: stillBroken ? 'BROKEN_REF' : mate.isSuppressed ? 'SUPPRESSED' : 'OK',
  };
}
