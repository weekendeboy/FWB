/**
 * PlaneGCS WASM 變分求解器封裝 (PlaneGCSSolver)
 * File: FreeWebCad/src/workers/sketch/PlaneGCSSolver.ts
 *
 * 職責：
 * 1. 延遲載入並封裝 @salusoft89/planegcs WebAssembly 模組實例。
 * 2. 建立 GCS.System 求解系統，配置最大迭代次數 (100) 與收斂容許公差 (1e-8)。
 * 3. 整合 GCSMapper，將草圖圖元與約束映射至連續指標矩陣。
 * 4. 執行變分非線性數值優化 (DogLeg / Levenberg-Marquardt)，返回收斂圖元座標與自由度分析。
 * 5. 衝突診斷：識別過定義與互斥約束，輸出 conflictingConstraints 與 redundantConstraints。
 * 6. 100% RAII 記憶體管理，無 Emscripten C++ 堆疊殘留。
 */

import {
  init_planegcs_module,
  type GcsSystem,
  type ModuleStatic,
  Algorithm,
  SolveStatus,
} from '@salusoft89/planegcs';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchConstraint,
  SketchSolveResult,
  SketchSolverStatus,
} from '../../types/sketch';
import { GCSMapper } from './GCSMapper';
import { DragKinematics } from './DragKinematics';
import { DOFAnalyzer } from './DOFAnalyzer';

function getEntityIntrinsicDof(entity: SketchEntity): number {
  switch (entity.type) {
    case 'POINT':
      return 2;
    case 'LINE':
      return 4;
    case 'CIRCLE':
      return 3;
    case 'ARC':
      return 5;
    case 'SLOT':
      return 5;
    default:
      return 2;
  }
}

export class DisjointSet {
  private parent = new Map<string, string>();

  constructor(elements: string[]) {
    for (const el of elements) {
      this.parent.set(el, el);
    }
  }

  find(i: string): string {
    const root = this.parent.get(i);
    if (!root || root === i) return root ?? i;
    const res = this.find(root);
    this.parent.set(i, res);
    return res;
  }

  union(i: string, j: string): void {
    const rootI = this.find(i);
    const rootJ = this.find(j);
    if (rootI !== rootJ) {
      this.parent.set(rootI, rootJ);
    }
  }
}

export class PlaneGCSSolver {
  private mod: ModuleStatic | null = null;
  private sys: GcsSystem | null = null;
  private initPromise: Promise<void> | null = null;

  /**
   * 初始化 WASM 模組 (相容 Vite Worker 模組與 Vitest Node.js 環境)
   */
  async init(): Promise<void> {
    if (this.mod && this.sys) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      let wasmPathOrUrl: string | undefined;

      // 1. Node.js (Vitest) 環境：優先使用 node:module 解析本機絕對檔案路徑
      if (typeof process !== 'undefined' && process.versions?.node) {
        try {
          const nodeModule = 'node:module';
          const { createRequire } = (await import(/* @vite-ignore */ nodeModule)) as {
            createRequire: (url: string) => { resolve: (id: string) => string };
          };
          const req = createRequire(import.meta.url);
          wasmPathOrUrl = req.resolve('@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm');
        } catch {
          // Ignore
        }
      }

      // 2. 瀏覽器 / Web Worker (Vite 打包環境)：使用 ?url 靜態資源路徑
      if (!wasmPathOrUrl) {
        try {
          const wasmAsset = await import(
            /* @vite-ignore */
            '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url'
          );
          if (wasmAsset && typeof wasmAsset.default === 'string') {
            wasmPathOrUrl = wasmAsset.default;
          }
        } catch {
          // Ignore
        }
      }

      this.mod = await init_planegcs_module(
        wasmPathOrUrl ? { locateFile: () => wasmPathOrUrl } : undefined
      );
      this.sys = new this.mod.GcsSystem();
    })();

    await this.initPromise;
  }

  /**
   * 求解草圖約束 (連通分量隔離求解 Connected Components Isolation)
   */
  solve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>
  ): SketchSolveResult {
    if (!this.sys) {
      throw new Error('PlaneGCSSolver is not initialized. Call init() first.');
    }

    const entityIds = Object.keys(entities);
    if (entityIds.length === 0) {
      return {
        status: 'EMPTY',
        dof: 0,
        entities: {},
        conflictingConstraints: [],
        redundantConstraints: [],
        partiallyRedundantConstraints: [],
        entityDofMap: {},
      };
    }

    // 1. 建立 Union-Find 圖連通分量
    const dsu = new DisjointSet(entityIds);

    for (const c of Object.values(constraints)) {
      if (c.isActive === false || c.isDriving === false) continue;
      const validTargets = c.targets.filter((t) => entities[t.entityId] !== undefined);
      if (validTargets.length >= 2) {
        for (let i = 1; i < validTargets.length; i++) {
          dsu.union(validTargets[0].entityId, validTargets[i].entityId);
        }
      }
    }

    // 2. 劃分各連通子圖之圖元
    const componentEntities = new Map<string, Record<string, SketchEntity>>();
    for (const id of entityIds) {
      const root = dsu.find(id);
      if (!componentEntities.has(root)) {
        componentEntities.set(root, {});
      }
      componentEntities.get(root)![id] = entities[id];
    }

    // 3. 將約束指派至對應連通子圖
    const componentConstraints = new Map<string, Record<string, SketchConstraint>>();
    for (const root of componentEntities.keys()) {
      componentConstraints.set(root, {});
    }

    for (const [cId, c] of Object.entries(constraints)) {
      if (c.isActive === false) continue;
      const validTargets = c.targets.filter((t) => entities[t.entityId] !== undefined);
      if (validTargets.length > 0) {
        const root = dsu.find(validTargets[0].entityId);
        const allSameRoot = validTargets.every((t) => dsu.find(t.entityId) === root);
        if (allSameRoot && componentConstraints.has(root)) {
          componentConstraints.get(root)![cId] = c;
        }
      }
    }

    // 4. 逐一隔離求解各連通子圖
    const subResults: Array<{
      status: SketchSolverStatus;
      dof: number;
      entities: Record<string, SketchEntity>;
      conflictingConstraints: string[];
      redundantConstraints: string[];
      partiallyRedundantConstraints: string[];
      entityDofMap: Record<string, boolean>;
    }> = [];

    const sys = this.sys;

    for (const [root, compEnts] of componentEntities.entries()) {
      const compCons = componentConstraints.get(root) ?? {};
      const compConCount = Object.keys(compCons).length;

      // 孤立無約束子圖：直接標記為 UNDER_CONSTRAINED，自由度為圖元本徵自由度，不呼叫 GCS WASM
      if (compConCount === 0) {
        let compDof = 0;
        const compDofMap: Record<string, boolean> = {};
        for (const [id, ent] of Object.entries(compEnts)) {
          compDof += getEntityIntrinsicDof(ent);
          compDofMap[id] = false;
        }
        subResults.push({
          status: 'UNDER_CONSTRAINED',
          dof: compDof,
          entities: { ...compEnts },
          conflictingConstraints: [],
          redundantConstraints: [],
          partiallyRedundantConstraints: [],
          entityDofMap: compDofMap,
        });
        continue;
      }

      // 含有約束之子圖：透過 GCS 獨立求解
      sys.clear_data();
      sys.set_max_iterations(100);
      sys.set_covergence_threshold(1e-8);

      const mapper = new GCSMapper(sys);

      try {
        // 初值預調理 (Pre-conditioning)：對同心與等半徑約束之圓弧預先對齊圓心或半徑
        const conditionedEntities: Record<string, SketchEntity> = { ...compEnts };
        for (const c of Object.values(compCons)) {
          if (c.type === 'CONCENTRIC' && c.targets.length >= 2) {
            const id1 = c.targets[0].entityId;
            const id2 = c.targets[1].entityId;
            const ent1 = conditionedEntities[id1];
            const ent2 = conditionedEntities[id2];
            if (ent1 && ent2) {
              if (ent1.type === 'ARC' && ent2.type === 'CIRCLE') {
                const arc = ent1 as SketchArcEntity;
                const circle = ent2 as SketchCircleEntity;
                conditionedEntities[id1] = { ...arc, center: { ...circle.center } };
              } else if (ent2.type === 'ARC' && ent1.type === 'CIRCLE') {
                const arc = ent2 as SketchArcEntity;
                const circle = ent1 as SketchCircleEntity;
                conditionedEntities[id2] = { ...arc, center: { ...circle.center } };
              } else if (ent1.type === 'ARC' && ent2.type === 'ARC') {
                const arc1 = ent1 as SketchArcEntity;
                const arc2 = ent2 as SketchArcEntity;
                conditionedEntities[id2] = { ...arc2, center: { ...arc1.center } };
              }
            }
          } else if (c.type === 'EQUAL_RADIUS' && c.targets.length >= 2) {
            const id1 = c.targets[0].entityId;
            const id2 = c.targets[1].entityId;
            const ent1 = conditionedEntities[id1];
            const ent2 = conditionedEntities[id2];
            if (ent1 && ent2) {
              const r1 = (ent1 as { radius: number }).radius;
              if (ent1.type === 'CIRCLE' && ent2.type === 'ARC') {
                const arc = ent2 as SketchArcEntity;
                conditionedEntities[id2] = { ...arc, radius: r1 };
              } else if (ent1.type === 'ARC' && ent2.type === 'CIRCLE') {
                const arc = ent1 as SketchArcEntity;
                const r2 = (ent2 as { radius: number }).radius;
                conditionedEntities[id1] = { ...arc, radius: r2 };
              } else if (ent1.type === 'ARC' && ent2.type === 'ARC') {
                const arc2 = ent2 as SketchArcEntity;
                conditionedEntities[id2] = { ...arc2, radius: r1 };
              }
            }
          } else if (
            (c.type === 'DISTANCE_X' || c.type === 'DISTANCE_Y') &&
            c.targets.length === 2 &&
            c.value !== undefined &&
            Number.isFinite(c.value)
          ) {
            const axis: 'x' | 'y' = c.type === 'DISTANCE_X' ? 'x' : 'y';
            const readPt = (t: { entityId: string; subIndex?: number }): { x: number; y: number } | null => {
              if (t.entityId === 'origin') return { x: 0, y: 0 };
              const e = conditionedEntities[t.entityId];
              if (!e) return null;
              if (e.type === 'POINT') return { x: e.position.x, y: e.position.y };
              if (e.type === 'LINE') return t.subIndex === 1 ? { ...e.end } : { ...e.start };
              if (e.type === 'CIRCLE' || e.type === 'ARC') return { ...e.center };
              return null;
            };
            const isEntityFixed = (entityId: string): boolean => {
              if (entityId === 'origin') return true;
              return Object.values(compCons).some(
                (fc) =>
                  fc.type === 'FIXED' &&
                  fc.targets.some((ft) => ft.entityId === entityId)
              );
            };
            const isAnchoredToOrigin = (entityId: string, pt: { x: number; y: number }): boolean => {
              if (entityId === 'origin') return true;
              if (Math.hypot(pt.x, pt.y) < 1e-4) return true;
              return Object.values(compCons).some(
                (fc) =>
                  fc.type === 'COINCIDENT' &&
                  fc.targets.some((ft) => ft.entityId === 'origin') &&
                  fc.targets.some((ft) => ft.entityId === entityId)
              );
            };
            const t0 = c.targets[0];
            const t1 = c.targets[1];
            const p0 = readPt(t0);
            const p1 = readPt(t1);
            if (p0 && p1) {
              const curDiff = p1[axis] - p0[axis];
              const curAbs = Math.abs(curDiff);
              const targetAbs = Math.abs(c.value);
              const fixed0 = isEntityFixed(t0.entityId) || isAnchoredToOrigin(t0.entityId, p0);
              const fixed1 = isEntityFixed(t1.entityId) || isAnchoredToOrigin(t1.entityId, p1);
              if (!(fixed0 && fixed1) && curAbs > 1e-6 && Math.abs(curAbs - targetAbs) > 1e-3) {
                // 優先錨定 FIXED / 原點端，否則錨定座標較小側，只平移可動側與其共軸端點
                const anchorFirst = fixed0
                  ? true
                  : fixed1
                    ? false
                    : p0[axis] <= p1[axis];
                const anchorVal = anchorFirst ? p0[axis] : p1[axis];
                const oldMovVal = anchorFirst ? p1[axis] : p0[axis];
                const dirSign = oldMovVal >= anchorVal ? 1 : -1;
                const newMovVal = anchorVal + dirSign * targetAbs;
                const shift = newMovVal - oldMovVal;
                const shiftTol = 1e-3;
                const applyShift = (pt: { x: number; y: number }): { x: number; y: number } =>
                  Math.abs(pt[axis] - oldMovVal) <= shiftTol
                    ? { ...pt, [axis]: pt[axis] + shift }
                    : pt;

                // 僅在受影響子圖未過拘束前才做初值前推
                for (const [eid, entItem] of Object.entries(conditionedEntities)) {
                  if (isEntityFixed(eid)) continue;
                  if (entItem.type === 'LINE') {
                    const nextStart = applyShift(entItem.start);
                    const nextEnd = applyShift(entItem.end);
                    if (nextStart !== entItem.start || nextEnd !== entItem.end) {
                      conditionedEntities[eid] = {
                        ...entItem,
                        start: nextStart,
                        end: nextEnd,
                      };
                    }
                  } else if (entItem.type === 'POINT') {
                    const nextPt = applyShift({ x: entItem.position.x, y: entItem.position.y });
                    if (nextPt.x !== entItem.position.x || nextPt.y !== entItem.position.y) {
                      conditionedEntities[eid] = { ...entItem, position: nextPt };
                    }
                  } else if (entItem.type === 'CIRCLE' || entItem.type === 'ARC') {
                    const nextCenter = applyShift(entItem.center);
                    if (nextCenter !== entItem.center) {
                      conditionedEntities[eid] = { ...entItem, center: nextCenter };
                    }
                  }
                }
              }
            }
          } else if (
            c.type === 'DISTANCE' &&
            c.targets.length === 1 &&
            c.value !== undefined &&
            c.value > 1e-4
          ) {
            // 對單線段長度尺寸約束執行初值預調理：長度變更時前推相連頂點與平行等距線初值
            const lineId = c.targets[0].entityId;
            const ent = conditionedEntities[lineId];
            if (ent && ent.type === 'LINE') {
              const line = ent as SketchLineEntity;
              const curLen = Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
              if (curLen > 1e-6 && Math.abs(curLen - c.value) > 1e-3) {
                const dirX = (line.end.x - line.start.x) / curLen;
                const dirY = (line.end.y - line.start.y) / curLen;
                const oldEndX = line.end.x;
                const oldEndY = line.end.y;
                const newEndX = line.start.x + dirX * c.value;
                const newEndY = line.start.y + dirY * c.value;
                const shiftX = newEndX - oldEndX;
                const shiftY = newEndY - oldEndY;

                conditionedEntities[lineId] = {
                  ...line,
                  end: { x: newEndX, y: newEndY },
                };

                const shiftedEntityIds = new Set<string>([lineId]);
                for (const other of Object.values(conditionedEntities)) {
                  if (other.type === 'LINE' && !shiftedEntityIds.has(other.id)) {
                    const oLine = other as SketchLineEntity;
                    const matchStart =
                      Math.hypot(oLine.start.x - oldEndX, oLine.start.y - oldEndY) < 1e-3;
                    const matchEnd =
                      Math.hypot(oLine.end.x - oldEndX, oLine.end.y - oldEndY) < 1e-3;
                    if (matchStart && !matchEnd) {
                      const oLen = Math.hypot(
                        oLine.end.x - oLine.start.x,
                        oLine.end.y - oLine.start.y
                      );
                      const oDirX = (oLine.end.x - oLine.start.x) / (oLen || 1);
                      const oDirY = (oLine.end.y - oLine.start.y) / (oLen || 1);
                      const dot = Math.abs(dirX * oDirX + dirY * oDirY);
                      if (dot < 1e-3) {
                        conditionedEntities[other.id] = {
                          ...oLine,
                          start: { x: oLine.start.x + shiftX, y: oLine.start.y + shiftY },
                          end: { x: oLine.end.x + shiftX, y: oLine.end.y + shiftY },
                        };
                        shiftedEntityIds.add(other.id);

                        const oOldEndX = oLine.end.x;
                        const oOldEndY = oLine.end.y;
                        for (const third of Object.values(conditionedEntities)) {
                          if (third.type === 'LINE' && !shiftedEntityIds.has(third.id)) {
                            const tLine = third as SketchLineEntity;
                            if (
                              Math.hypot(tLine.start.x - oOldEndX, tLine.start.y - oOldEndY) <
                              1e-3
                            ) {
                              conditionedEntities[third.id] = {
                                ...tLine,
                                start: { x: tLine.start.x + shiftX, y: tLine.start.y + shiftY },
                              };
                            } else if (
                              Math.hypot(tLine.end.x - oOldEndX, tLine.end.y - oOldEndY) <
                              1e-3
                            ) {
                              conditionedEntities[third.id] = {
                                ...tLine,
                                end: { x: tLine.end.x + shiftX, y: tLine.end.y + shiftY },
                              };
                            }
                          }
                        }

                        for (const pCons of Object.values(compCons)) {
                          if (pCons.type === 'PARALLEL' && pCons.targets.length >= 2) {
                            const t0 = pCons.targets[0].entityId;
                            const t1 = pCons.targets[1].entityId;
                            const offId = t0 === other.id ? t1 : t1 === other.id ? t0 : null;
                            if (
                              offId &&
                              conditionedEntities[offId]?.type === 'LINE' &&
                              !shiftedEntityIds.has(offId)
                            ) {
                              const offLine = conditionedEntities[offId] as SketchLineEntity;
                              conditionedEntities[offId] = {
                                ...offLine,
                                start: {
                                  x: offLine.start.x + shiftX,
                                  y: offLine.start.y + shiftY,
                                },
                                end: {
                                  x: offLine.end.x + shiftX,
                                  y: offLine.end.y + shiftY,
                                },
                              };
                              shiftedEntityIds.add(offId);

                              for (const cornerEnt of Object.values(conditionedEntities)) {
                                if (
                                  cornerEnt.type === 'LINE' &&
                                  !shiftedEntityIds.has(cornerEnt.id)
                                ) {
                                  const cLine = cornerEnt as SketchLineEntity;
                                  if (
                                    Math.hypot(
                                      cLine.end.x - offLine.start.x,
                                      cLine.end.y - offLine.start.y
                                    ) < 1e-3
                                  ) {
                                    conditionedEntities[cornerEnt.id] = {
                                      ...cLine,
                                      end: {
                                        x: cLine.end.x + shiftX,
                                        y: cLine.end.y + shiftY,
                                      },
                                    };
                                  } else if (
                                    Math.hypot(
                                      cLine.start.x - offLine.end.x,
                                      cLine.start.y - offLine.end.y
                                    ) < 1e-3
                                  ) {
                                    conditionedEntities[cornerEnt.id] = {
                                      ...cLine,
                                      start: {
                                        x: cLine.start.x + shiftX,
                                        y: cLine.start.y + shiftY,
                                      },
                                    };
                                  }
                                }
                              }
                            }
                          }
                        }
                      } else {
                        conditionedEntities[other.id] = {
                          ...oLine,
                          start: { x: oLine.start.x + shiftX, y: oLine.start.y + shiftY },
                        };
                      }
                    }
                  }
                }

                // 若預調理移動了含 MIDPOINT 約束之線段（例如中心矩形對角線），同步更新未固定之中點初值，防止求解器為消除中點殘差而拉偏垂直高度
                for (const mCons of Object.values(compCons)) {
                  if (mCons.type !== 'MIDPOINT' || mCons.targets.length < 2) continue;
                  const ptTarget = mCons.targets.find(
                    (t) => conditionedEntities[t.entityId]?.type === 'POINT'
                  );
                  const lnTarget = mCons.targets.find(
                    (t) => conditionedEntities[t.entityId]?.type === 'LINE'
                  );
                  if (!ptTarget || !lnTarget) continue;
                  const ptId = ptTarget.entityId;
                  const isFixedOrOrigin = Object.values(compCons).some(
                    (fc) =>
                      (fc.type === 'FIXED' && fc.targets.some((ft) => ft.entityId === ptId)) ||
                      (fc.type === 'COINCIDENT' &&
                        fc.targets.some((ft) => ft.entityId === 'origin') &&
                        fc.targets.some((ft) => ft.entityId === ptId))
                  );
                  if (isFixedOrOrigin) continue;
                  const ln = conditionedEntities[lnTarget.entityId] as SketchLineEntity;
                  const ptEnt = conditionedEntities[ptId];
                  if (ptEnt?.type === 'POINT') {
                    conditionedEntities[ptId] = {
                      ...ptEnt,
                      position: {
                        x: (ln.start.x + ln.end.x) * 0.5,
                        y: (ln.start.y + ln.end.y) * 0.5,
                      },
                    };
                  }
                }
              }
            }
          }
        }

        // 註冊圖元
        mapper.registerEntities(conditionedEntities);

        // 檢測顯式語意衝突 (例如同一線段同時水平且垂直)
        const directConflicts = mapper.detectSemanticContradictions(compCons);
        if (directConflicts.length > 0) {
          const compDofMap: Record<string, boolean> = {};
          for (const id of Object.keys(compEnts)) compDofMap[id] = false;
          subResults.push({
            status: 'OVER_CONSTRAINED',
            dof: 0,
            entities: { ...compEnts }, // 保留原座標不更新
            conflictingConstraints: directConflicts,
            redundantConstraints: [],
            partiallyRedundantConstraints: [],
            entityDofMap: compDofMap,
          });
          continue;
        }

        // 註冊約束 (委託 gcsConstraintRegistrar)
        mapper.registerConstraints(compCons);

        let solveCode = sys.solve_system(Algorithm.DogLeg);
        if (solveCode !== SolveStatus.Success && solveCode !== SolveStatus.Converged) {
          solveCode = sys.solve_system(Algorithm.LevenbergMarquardt);
        }

        const isSuccess = solveCode === SolveStatus.Success || solveCode === SolveStatus.Converged;
        let compStatus: SketchSolverStatus;
        let compDof = 0;
        let updatedCompEntities = { ...compEnts };

        if (isSuccess) {
          sys.apply_solution();
          updatedCompEntities = mapper.extractUpdatedEntities(compEnts);
          compDof = Math.max(0, sys.dof());
          compStatus = compDof === 0 ? 'FULLY_CONSTRAINED' : 'UNDER_CONSTRAINED';
        } else {
          compStatus = 'FAILED';
          compDof = Math.max(0, sys.dof());
        }

        const conflictingTags = emscVecToArray(sys.get_conflicting());
        const redundantTags = emscVecToArray(sys.get_redundant());
        const partiallyRedundantTags = emscVecToArray(sys.get_partially_redundant());

        const diag = mapper.mapDiagnostics(conflictingTags, redundantTags, partiallyRedundantTags);

        if (diag.conflictingConstraints.length > 0 || diag.redundantConstraints.length > 0) {
          compStatus = 'OVER_CONSTRAINED';
        }

        let compDofMap: Record<string, boolean> = {};
        if (isSuccess) {
          compDofMap = DOFAnalyzer.analyze(sys, compEnts, mapper, compDof);
        } else {
          for (const id of Object.keys(compEnts)) {
            compDofMap[id] = false;
          }
        }

        subResults.push({
          status: compStatus,
          dof: compDof,
          entities: updatedCompEntities,
          conflictingConstraints: diag.conflictingConstraints,
          redundantConstraints: diag.redundantConstraints,
          partiallyRedundantConstraints: diag.partiallyRedundantConstraints,
          entityDofMap: compDofMap,
        });
      } finally {
        mapper.dispose();
        sys.clear_data();
      }
    }

    // 5. 合併所有子圖結果
    let totalDof = 0;
    const allResultEntities: Record<string, SketchEntity> = {};
    const allConflicting: string[] = [];
    const allRedundant: string[] = [];
    const allPartiallyRedundant: string[] = [];
    const allEntityDofMap: Record<string, boolean> = {};
    const compStatuses: SketchSolverStatus[] = [];

    for (const res of subResults) {
      totalDof += res.dof;
      Object.assign(allResultEntities, res.entities);
      Object.assign(allEntityDofMap, res.entityDofMap);
      allConflicting.push(...res.conflictingConstraints);
      allRedundant.push(...res.redundantConstraints);
      allPartiallyRedundant.push(...res.partiallyRedundantConstraints);
      compStatuses.push(res.status);
    }

    let globalStatus: SketchSolverStatus;
    if (compStatuses.includes('OVER_CONSTRAINED')) {
      globalStatus = 'OVER_CONSTRAINED';
    } else if (compStatuses.includes('FAILED')) {
      globalStatus = 'FAILED';
    } else if (compStatuses.includes('UNDER_CONSTRAINED')) {
      globalStatus = 'UNDER_CONSTRAINED';
    } else {
      globalStatus = 'FULLY_CONSTRAINED';
    }

    return {
      status: globalStatus,
      dof: totalDof,
      entities: allResultEntities,
      conflictingConstraints: [...new Set(allConflicting)],
      redundantConstraints: [...new Set(allRedundant)],
      partiallyRedundantConstraints: [...new Set(allPartiallyRedundant)],
      entityDofMap: allEntityDofMap,
    };
  }

  /**
   * 欠定義頂點滑鼠拖曳之即時解算 (委託 DragKinematics)
   */
  dragSolve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>,
    draggedEntityId: string,
    draggedSubIndex: number,
    targetX: number,
    targetY: number
  ): SketchSolveResult {
    if (!this.sys) {
      throw new Error('PlaneGCSSolver is not initialized. Call init() first.');
    }

    return DragKinematics.solve(
      this.sys,
      entities,
      constraints,
      draggedEntityId,
      draggedSubIndex,
      targetX,
      targetY
    );
  }

  /**
   * 取得 GCS 求解器內部當前參數池大小 (用以驗證求解後與 dispose 後參數池是否完全歸零)
   */
  getParameterPoolSize(): number {
    return this.sys ? this.sys.params_size() : 0;
  }

  /**
   * 取得 WASM 線性記憶體 HEAP 位元組大小 (供長跑壓測與零洩漏驗證)
   */
  getWasmHeapSize(): number {
    const anyMod = this.mod as unknown as { HEAPU8?: Uint8Array };
    return anyMod?.HEAPU8?.length ?? 0;
  }

  /**
   * 釋放 C++ WASM 求解系統記憶體
   */
  dispose(): void {
    if (this.sys) {
      try {
        this.sys.clear_data();
        this.sys.delete();
      } catch {
        // ignore
      }
      this.sys = null;
    }
  }
}

function emscVecToArray(vec: { size: () => number; get: (i: number) => number; delete: () => void }): number[] {
  const result: number[] = [];
  for (let i = 0; i < vec.size(); i++) {
    result.push(vec.get(i));
  }
  vec.delete();
  return result;
}
