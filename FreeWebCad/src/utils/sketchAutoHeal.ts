/**
 * 草圖 2D 拓撲四階段自動癒合與修復引擎 (Sketch Topology Auto-Heal Engine)
 * File: FreeWebCad/src/utils/sketchAutoHeal.ts
 *
 * 職責：
 * 1. 階段 1：退化圖元與重疊線段清理 (Removed Degenerate & Overlapping Segments)
 * 2. 階段 2：過長穿出毛刺修剪與端點吸附 (Trimmed Whiskers & Re-coincident)
 * 3. 階段 3：T-Junction 丁字交點分割與約束無損遷移 (Split T-Junctions)
 * 4. 階段 4：微小縫隙自動補齊重合 (Auto-Repair Missing Coincidences)
 * 5. 確保拓撲修復後達到成面標準 (canMakeWireFace === true)
 */

import type {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
  ConstraintTarget,
  Point2D,
} from '../types/sketch';
import {
  computeSketchDiagnostics,
  DIAGNOSTIC_TOLERANCE,
} from './sketchDiagnostics';
import { arcStartPoint, arcEndPoint } from './sketchGeometry';

export interface MissingCoincidencePair {
  target1: ConstraintTarget;
  target2: ConstraintTarget;
  distance: number;
  midpoint: Point2D;
}

export interface AutoRepairMissingCoincidencesResult {
  updatedEntities: Record<string, SketchEntity>;
  newConstraints: SketchConstraint[];
  repairedPairs: MissingCoincidencePair[];
}

function generateHealId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function isClosePoints(p1: Point2D, p2: Point2D, tol = DIAGNOSTIC_TOLERANCE): boolean {
  return Math.hypot(p1.x - p2.x, p1.y - p2.y) <= tol;
}

function getEntityEndpoint(entity: SketchEntity, subIndex: 0 | 1): Point2D | null {
  if (entity.type === 'LINE') {
    return subIndex === 0 ? { ...(entity as SketchLineEntity).start } : { ...(entity as SketchLineEntity).end };
  }
  if (entity.type === 'ARC') {
    return subIndex === 0 ? arcStartPoint(entity as SketchArcEntity) : arcEndPoint(entity as SketchArcEntity);
  }
  return null;
}

function alignEndpointToPoint(
  entity: SketchEntity,
  subIndex: number | undefined,
  pt: Point2D
): void {
  if (entity.type === 'LINE') {
    const line = entity as SketchLineEntity;
    if (subIndex === 0) line.start = { ...pt };
    else if (subIndex === 1) line.end = { ...pt };
  } else if (entity.type === 'ARC') {
    const arc = entity as SketchArcEntity;
    const ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x);
    if (subIndex === 0) arc.startAngle = ang;
    else if (subIndex === 1) arc.endAngle = ang;
  }
}

function hasCoincidentBetween(
  constraints: Record<string, SketchConstraint>,
  t1: ConstraintTarget,
  t2: ConstraintTarget
): boolean {
  const k1 = `${t1.entityId}:${t1.subIndex ?? 0}`;
  const k2 = `${t2.entityId}:${t2.subIndex ?? 0}`;
  for (const c of Object.values(constraints)) {
    if (c.isActive === false || c.type !== 'COINCIDENT' || c.targets.length < 2) continue;
    const keys = c.targets.map((t) => `${t.entityId}:${t.subIndex ?? 0}`);
    if (keys.includes(k1) && keys.includes(k2)) return true;
  }
  return false;
}

/**
 * 搜尋幾何端點在指定間隙容差 (maxGap) 內但尚未建立 COINCIDENT 約束的圖元對
 */
export function findMissingCoincidences(
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  maxGap = 0.05
): MissingCoincidencePair[] {
  const parent = new Map<string, string>();
  const find = (i: string): string => {
    let root = i;
    while (parent.has(root)) {
      root = parent.get(root)!;
    }
    let curr = i;
    while (curr !== root && parent.has(curr)) {
      const next = parent.get(curr)!;
      parent.set(curr, root);
      curr = next;
    }
    return root;
  };

  const union = (i: string, j: string): void => {
    const rootI = find(i);
    const rootJ = find(j);
    if (rootI !== rootJ) {
      parent.set(rootI, rootJ);
    }
  };

  for (const c of Object.values(constraints)) {
    if (c.isActive === false) continue;
    if (c.type === 'COINCIDENT' && c.targets && c.targets.length >= 2) {
      for (let i = 0; i < c.targets.length; i++) {
        const k1 = `${c.targets[i].entityId}:${c.targets[i].subIndex ?? 0}`;
        for (let j = i + 1; j < c.targets.length; j++) {
          const k2 = `${c.targets[j].entityId}:${c.targets[j].subIndex ?? 0}`;
          union(k1, k2);
        }
      }
    }
  }

  interface EndpointInfo {
    target: ConstraintTarget;
    coord: Point2D;
  }

  const endpoints: EndpointInfo[] = [];

  for (const ent of Object.values(entities)) {
    if (ent.isConstruction) continue;

    if (ent.type === 'LINE') {
      const line = ent as SketchLineEntity;
      endpoints.push({
        target: { entityId: line.id, subIndex: 0 },
        coord: { ...line.start },
      });
      endpoints.push({
        target: { entityId: line.id, subIndex: 1 },
        coord: { ...line.end },
      });
    } else if (ent.type === 'ARC') {
      const arc = ent as SketchArcEntity;
      endpoints.push({
        target: { entityId: arc.id, subIndex: 0 },
        coord: arcStartPoint(arc),
      });
      endpoints.push({
        target: { entityId: arc.id, subIndex: 1 },
        coord: arcEndPoint(arc),
      });
    }
  }

  const result: MissingCoincidencePair[] = [];
  const handledClusters = new Set<string>();

  for (let i = 0; i < endpoints.length; i++) {
    for (let j = i + 1; j < endpoints.length; j++) {
      const ep1 = endpoints[i];
      const ep2 = endpoints[j];

      if (ep1.target.entityId === ep2.target.entityId) continue;

      const k1 = `${ep1.target.entityId}:${ep1.target.subIndex}`;
      const k2 = `${ep2.target.entityId}:${ep2.target.subIndex}`;

      if (find(k1) === find(k2)) continue;

      const dist = Math.hypot(ep1.coord.x - ep2.coord.x, ep1.coord.y - ep2.coord.y);
      if (dist <= maxGap) {
        const clusterPairKey = [find(k1), find(k2)].sort().join('::');
        if (!handledClusters.has(clusterPairKey)) {
          handledClusters.add(clusterPairKey);
          union(k1, k2);
          result.push({
            target1: ep1.target,
            target2: ep2.target,
            distance: dist,
            midpoint: {
              x: (ep1.coord.x + ep2.coord.x) / 2,
              y: (ep1.coord.y + ep2.coord.y) / 2,
            },
          });
        }
      }
    }
  }

  return result;
}

/**
 * 自動修復未封閉的微小間隙並補齊重合約束
 */
export function autoRepairMissingCoincidences(
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  maxGap = 0.05
): AutoRepairMissingCoincidencesResult {
  const pairs = findMissingCoincidences(entities, constraints, maxGap);
  if (pairs.length === 0) {
    return {
      updatedEntities: entities,
      newConstraints: [],
      repairedPairs: [],
    };
  }

  const updatedEntities: Record<string, SketchEntity> = JSON.parse(JSON.stringify(entities));
  const newConstraints: SketchConstraint[] = [];

  for (let idx = 0; idx < pairs.length; idx++) {
    const pair = pairs[idx];
    const { target1, target2, midpoint } = pair;

    const ent1 = updatedEntities[target1.entityId];
    if (ent1) {
      if (ent1.type === 'LINE') {
        const line = ent1 as SketchLineEntity;
        if (target1.subIndex === 0) line.start = { ...midpoint };
        else if (target1.subIndex === 1) line.end = { ...midpoint };
      } else if (ent1.type === 'ARC') {
        const arc = ent1 as SketchArcEntity;
        const ang = Math.atan2(midpoint.y - arc.center.y, midpoint.x - arc.center.x);
        if (target1.subIndex === 0) arc.startAngle = ang;
        else if (target1.subIndex === 1) arc.endAngle = ang;
      }
    }

    const ent2 = updatedEntities[target2.entityId];
    if (ent2) {
      if (ent2.type === 'LINE') {
        const line = ent2 as SketchLineEntity;
        if (target2.subIndex === 0) line.start = { ...midpoint };
        else if (target2.subIndex === 1) line.end = { ...midpoint };
      } else if (ent2.type === 'ARC') {
        const arc = ent2 as SketchArcEntity;
        const ang = Math.atan2(midpoint.y - arc.center.y, midpoint.x - arc.center.x);
        if (target2.subIndex === 0) arc.startAngle = ang;
        else if (target2.subIndex === 1) arc.endAngle = ang;
      }
    }

    const constraintId = `c-coinc-repair-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
    const newConstraint: SketchConstraint = {
      id: constraintId,
      name: `自動補齊重合 #${idx + 1}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: target1.entityId, subIndex: target1.subIndex },
        { entityId: target2.entityId, subIndex: target2.subIndex },
      ],
      isDriving: true,
      isActive: true,
    };
    newConstraints.push(newConstraint);
  }

  return {
    updatedEntities,
    newConstraints,
    repairedPairs: pairs,
  };
}

export interface AutoHealTopologyOptions {
  maxGap?: number;
  maxWhiskerLength?: number;
  splitTJunctions?: boolean;
}

export interface AutoHealTopologySummary {
  removedDegenerates: number;
  trimmedWhiskers: number;
  splitTJunctions: number;
  repairedCoincidences: number;
}

export interface AutoHealTopologyResult {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  summary: AutoHealTopologySummary;
  canMakeWireFace: boolean;
}

/**
 * 草圖拓撲四階段自動癒合總成
 */
export function autoHealSketchTopology(
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  options?: AutoHealTopologyOptions
): AutoHealTopologyResult {
  const maxGap = options?.maxGap ?? 0.05;
  const maxWhiskerLength = options?.maxWhiskerLength ?? 2.0;
  const shouldSplitTJunctions = options?.splitTJunctions ?? true;

  let currentEntities: Record<string, SketchEntity> = JSON.parse(JSON.stringify(entities));
  let currentConstraints: Record<string, SketchConstraint> = JSON.parse(JSON.stringify(constraints));

  let removedDegenerates = 0;
  let trimmedWhiskers = 0;
  let splitTJunctionsCount = 0;

  // 階段 1：移除退化與重疊圖元
  const stage1Report = computeSketchDiagnostics(currentEntities, { maxWhiskerLength });
  const toRemoveIds = new Set<string>(stage1Report.degenerateEntities ?? []);
  for (const pair of stage1Report.overlappingSegments ?? []) {
    if (pair.length >= 2) {
      toRemoveIds.add(pair[1]);
    }
  }

  if (toRemoveIds.size > 0) {
    for (const id of toRemoveIds) {
      if (currentEntities[id]) {
        delete currentEntities[id];
        removedDegenerates++;
      }
    }
    for (const [cId, c] of Object.entries(currentConstraints)) {
      if (c.targets.some((t) => toRemoveIds.has(t.entityId))) {
        delete currentConstraints[cId];
      }
    }
  }

  // 階段 2：修剪穿出毛刺
  const stage2Report = computeSketchDiagnostics(currentEntities, { maxWhiskerLength });
  const whiskers = stage2Report.danglingWhiskers ?? [];

  if (whiskers.length > 0) {
    const trimmedEndpoints: Array<{
      entityId: string;
      subIndex: 0 | 1;
      point: Point2D;
    }> = [];

    for (const w of whiskers) {
      const ent = currentEntities[w.entityId];
      if (!ent || ent.isConstruction) continue;

      alignEndpointToPoint(ent, w.trimEndSubIndex, w.intersectionPoint);
      trimmedWhiskers++;
      trimmedEndpoints.push({
        entityId: w.entityId,
        subIndex: w.trimEndSubIndex,
        point: { ...w.intersectionPoint },
      });

      if (ent.type === 'LINE') {
        const line = ent as SketchLineEntity;
        for (const c of Object.values(currentConstraints)) {
          if (
            c.targets.length === 1 &&
            c.targets[0].entityId === line.id &&
            (c.type === 'DISTANCE' || c.type === 'DISTANCE_X' || c.type === 'DISTANCE_Y')
          ) {
            if (c.type === 'DISTANCE') {
              c.value = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
            } else if (c.type === 'DISTANCE_X') {
              c.value = Math.abs(line.end.x - line.start.x);
            } else if (c.type === 'DISTANCE_Y') {
              c.value = Math.abs(line.end.y - line.start.y);
            }
          }
        }
      }
    }

    for (const tep of trimmedEndpoints) {
      for (const other of Object.values(currentEntities)) {
        if (other.id === tep.entityId || other.isConstruction) continue;
        if (other.type !== 'LINE' && other.type !== 'ARC') continue;

        for (const otherSub of [0, 1] as const) {
          const otherPt = getEntityEndpoint(other, otherSub);
          if (!otherPt) continue;
          if (isClosePoints(tep.point, otherPt, DIAGNOSTIC_TOLERANCE)) {
            const t1: ConstraintTarget = { entityId: tep.entityId, subIndex: tep.subIndex };
            const t2: ConstraintTarget = { entityId: other.id, subIndex: otherSub };
            if (!hasCoincidentBetween(currentConstraints, t1, t2)) {
              const cid = generateHealId('c-whisker-coinc');
              currentConstraints[cid] = {
                id: cid,
                name: '毛刺修剪重合',
                type: 'COINCIDENT',
                targets: [t1, t2],
                isDriving: true,
                isActive: true,
              };
            }
            for (const [cId, c] of Object.entries(currentConstraints)) {
              if (
                c.type === 'POINT_ON_CURVE' &&
                c.targets.some((t) => t.entityId === tep.entityId) &&
                c.targets.some((t) => t.entityId === other.id)
              ) {
                delete currentConstraints[cId];
              }
            }
          }
        }
      }
    }
  }

  // 階段 3：分割 T-Junction 丁字交點
  if (shouldSplitTJunctions) {
    const maxIterations = 50;
    for (let iter = 0; iter < maxIterations; iter++) {
      const iterReport = computeSketchDiagnostics(currentEntities, { maxWhiskerLength });
      const tjs = iterReport.tJunctions ?? [];
      if (tjs.length === 0) break;

      const tj = tjs[0];
      const hostEnt = currentEntities[tj.hostEntityId];
      const stemEnt = currentEntities[tj.endpointTarget.entityId];
      if (!hostEnt || !stemEnt) break;

      const splitPt = { ...tj.point };
      alignEndpointToPoint(stemEnt, tj.endpointTarget.subIndex, splitPt);

      if (hostEnt.type === 'LINE') {
        const line = hostEnt as SketchLineEntity;
        const lineA: SketchLineEntity = {
          id: generateHealId('line-tj-a'),
          type: 'LINE',
          start: { ...line.start },
          end: { ...splitPt },
          isConstruction: false,
        };
        const lineB: SketchLineEntity = {
          id: generateHealId('line-tj-b'),
          type: 'LINE',
          start: { ...splitPt },
          end: { ...line.end },
          isConstruction: false,
        };

        delete currentEntities[line.id];
        currentEntities[lineA.id] = lineA;
        currentEntities[lineB.id] = lineB;

        const hasHorizOrVert = Object.values(currentConstraints).some(
          (c) =>
            (c.type === 'HORIZONTAL' || c.type === 'VERTICAL') &&
            c.targets.some((t) => t.entityId === line.id)
        );

        const nextConstraints: Record<string, SketchConstraint> = {};
        for (const [cId, c] of Object.entries(currentConstraints)) {
          const hasHost = c.targets.some((t) => t.entityId === line.id);
          if (!hasHost) {
            nextConstraints[cId] = c;
            continue;
          }

          if (
            c.type === 'POINT_ON_CURVE' &&
            c.targets.some((t) => t.entityId === tj.endpointTarget.entityId)
          ) {
            continue;
          }

          if (
            (c.type === 'DISTANCE' || c.type === 'DISTANCE_X' || c.type === 'DISTANCE_Y') &&
            c.targets.length === 1 &&
            c.targets[0].entityId === line.id
          ) {
            nextConstraints[cId] = {
              ...c,
              targets: [
                { entityId: lineA.id, subIndex: 0 },
                { entityId: lineB.id, subIndex: 1 },
              ],
            };
            continue;
          }

          if (
            c.type === 'HORIZONTAL' ||
            c.type === 'VERTICAL' ||
            c.type === 'PARALLEL' ||
            c.type === 'PERPENDICULAR'
          ) {
            const idA = generateHealId('c-tj-mig-a');
            const idB = generateHealId('c-tj-mig-b');
            nextConstraints[idA] = {
              ...c,
              id: idA,
              targets: c.targets.map((tgt) =>
                tgt.entityId === line.id ? { ...tgt, entityId: lineA.id } : tgt
              ),
            };
            nextConstraints[idB] = {
              ...c,
              id: idB,
              targets: c.targets.map((tgt) =>
                tgt.entityId === line.id ? { ...tgt, entityId: lineB.id } : tgt
              ),
            };
          } else {
            nextConstraints[cId] = {
              ...c,
              targets: c.targets.map((tgt) => {
                if (tgt.entityId !== line.id) return tgt;
                if (tgt.subIndex === 0) return { ...tgt, entityId: lineA.id, subIndex: 0 };
                if (tgt.subIndex === 1) return { ...tgt, entityId: lineB.id, subIndex: 1 };
                return { ...tgt, entityId: lineA.id };
              }),
            };
          }
        }

        const coincABId = generateHealId('c-tj-coinc-ab');
        nextConstraints[coincABId] = {
          id: coincABId,
          name: 'T-Junction 分割重合',
          type: 'COINCIDENT',
          targets: [
            { entityId: lineA.id, subIndex: 1 },
            { entityId: lineB.id, subIndex: 0 },
          ],
          isDriving: true,
          isActive: true,
        };

        const coincStemId = generateHealId('c-tj-coinc-stem');
        nextConstraints[coincStemId] = {
          id: coincStemId,
          name: 'T-Junction 端點縫合',
          type: 'COINCIDENT',
          targets: [
            { entityId: tj.endpointTarget.entityId, subIndex: tj.endpointTarget.subIndex },
            { entityId: lineA.id, subIndex: 1 },
          ],
          isDriving: true,
          isActive: true,
        };

        if (!hasHorizOrVert) {
          const paraId = generateHealId('c-tj-para');
          nextConstraints[paraId] = {
            id: paraId,
            type: 'PARALLEL',
            targets: [
              { entityId: lineA.id, subIndex: -1 },
              { entityId: lineB.id, subIndex: -1 },
            ],
            isDriving: true,
            isActive: true,
          };
        }

        currentConstraints = nextConstraints;
        splitTJunctionsCount++;
      } else if (hostEnt.type === 'ARC') {
        const arc = hostEnt as SketchArcEntity;
        const TWO_PI = Math.PI * 2;
        let normStart = arc.startAngle % TWO_PI;
        if (normStart < 0) normStart += TWO_PI;
        let sweep = (arc.endAngle - arc.startAngle) % TWO_PI;
        if (sweep <= 0) sweep += TWO_PI;
        const splitAngle = normStart + tj.paramT * sweep;

        const arcA: SketchArcEntity = {
          id: generateHealId('arc-tj-a'),
          type: 'ARC',
          center: { ...arc.center },
          radius: arc.radius,
          startAngle: normStart,
          endAngle: splitAngle,
          isConstruction: false,
        };
        const arcB: SketchArcEntity = {
          id: generateHealId('arc-tj-b'),
          type: 'ARC',
          center: { ...arc.center },
          radius: arc.radius,
          startAngle: splitAngle,
          endAngle: normStart + sweep,
          isConstruction: false,
        };

        delete currentEntities[arc.id];
        currentEntities[arcA.id] = arcA;
        currentEntities[arcB.id] = arcB;

        const nextConstraints: Record<string, SketchConstraint> = {};
        for (const [cId, c] of Object.entries(currentConstraints)) {
          const hasHost = c.targets.some((t) => t.entityId === arc.id);
          if (!hasHost) {
            nextConstraints[cId] = c;
            continue;
          }
          if (
            c.type === 'POINT_ON_CURVE' &&
            c.targets.some((t) => t.entityId === tj.endpointTarget.entityId)
          ) {
            continue;
          }
          nextConstraints[cId] = {
            ...c,
            targets: c.targets.map((tgt) => {
              if (tgt.entityId !== arc.id) return tgt;
              if (tgt.subIndex === 0) return { ...tgt, entityId: arcA.id, subIndex: 0 };
              if (tgt.subIndex === 1) return { ...tgt, entityId: arcB.id, subIndex: 1 };
              return { ...tgt, entityId: arcA.id };
            }),
          };
        }

        const coincABId = generateHealId('c-tj-arc-coinc-ab');
        nextConstraints[coincABId] = {
          id: coincABId,
          type: 'COINCIDENT',
          targets: [
            { entityId: arcA.id, subIndex: 1 },
            { entityId: arcB.id, subIndex: 0 },
          ],
          isDriving: true,
          isActive: true,
        };

        const coincStemId = generateHealId('c-tj-arc-coinc-stem');
        nextConstraints[coincStemId] = {
          id: coincStemId,
          type: 'COINCIDENT',
          targets: [
            { entityId: tj.endpointTarget.entityId, subIndex: tj.endpointTarget.subIndex },
            { entityId: arcA.id, subIndex: 1 },
          ],
          isDriving: true,
          isActive: true,
        };

        const concId = generateHealId('c-tj-arc-conc');
        nextConstraints[concId] = {
          id: concId,
          type: 'CONCENTRIC',
          targets: [
            { entityId: arcA.id, subIndex: -1 },
            { entityId: arcB.id, subIndex: -1 },
          ],
          isDriving: true,
          isActive: true,
        };

        const eqRadId = generateHealId('c-tj-arc-eqrad');
        nextConstraints[eqRadId] = {
          id: eqRadId,
          type: 'EQUAL_RADIUS',
          targets: [
            { entityId: arcA.id, subIndex: -1 },
            { entityId: arcB.id, subIndex: -1 },
          ],
          isDriving: true,
          isActive: true,
        };

        currentConstraints = nextConstraints;
        splitTJunctionsCount++;
      } else {
        break;
      }
    }
  }

  // 階段 4：自動補齊重合
  const coincRepair = autoRepairMissingCoincidences(currentEntities, currentConstraints, maxGap);
  currentEntities = coincRepair.updatedEntities;
  for (const c of coincRepair.newConstraints) {
    currentConstraints[c.id] = c;
  }
  const repairedCoincidences = coincRepair.newConstraints.length;

  const finalReport = computeSketchDiagnostics(currentEntities, { maxWhiskerLength });

  return {
    entities: currentEntities,
    constraints: currentConstraints,
    summary: {
      removedDegenerates,
      trimmedWhiskers,
      splitTJunctions: splitTJunctionsCount,
      repairedCoincidences,
    },
    canMakeWireFace: finalReport.canMakeWireFace,
  };
}
