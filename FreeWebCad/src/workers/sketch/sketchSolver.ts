/**
 * 草圖約束求解調度器 (SketchSolver / PlaneGCSSolver)
 * File: FreeWebCad/src/workers/sketch/sketchSolver.ts
 *
 * 職責：
 * 1. 封裝與調度 @salusoft89/planegcs 求解系統，支援完整 2D 圖元（點、線、圓、弧、槽口、橢圓、橢圓弧、
 *    雙曲線、雙曲弧、拋物線、拋物弧、B-Spline）與幾何/尺寸約束。
 * 2. 約束分派與映射 (registerConstraintsToWrapper)：
 *    - COINCIDENT: 端點、中心、焦點、控制點重合
 *    - POINT_ON_CURVE: 點在線/圓/弧/橢圓/雙曲弧/拋物弧/B-Spline 上
 *    - TANGENT: 線-圓、線-弧、圓-圓、圓-弧、弧-弧、線-橢圓 (tangent_le)、B-Spline 節點切向 (tangent_at_bspline_knot)
 *    - CONCENTRIC: 圓/弧/橢圓/雙曲線同心約束
 *    - EQUAL_LENGTH / EQUAL_RADIUS / EQUAL_RADII / EQUAL_FOCUS: 等長、等半徑、雙橢圓等長短軸、雙拋物線等焦距
 *    - HORIZONTAL / VERTICAL: 線段、橢圓長軸、特徵點對齊
 *    - 尺寸約束: 距離、水平/垂直尺寸、角度、弧長、直徑、長短半徑
 * 3. 連通分量圖分割 (Connected Components DSU) 隔離求解，防止非相關子圖過定義交叉感染。
 * 4. 整合 DOFCalculator 進行雅可比矩陣奇異性、部分冗餘與欠定義圖元著色分析。
 * 5. 整合 DragHandler 支援 SolidWorks 式特徵點運動學即時拖曳求解 (< 15ms)。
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
  SketchConstraint,
  SketchSolveResult,
  SketchSolverStatus,
} from '../../types/sketch';
import { GCSWrapper } from './gcsWrapper';
import { DOFCalculator } from './dofCalculator';
import { DragHandler } from './dragHandler';

import { registerConstraintsToGcsWrapper } from './sketchConstraintWrapperRegistrar';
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

export class SketchSolver {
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
   * 求解草圖幾何約束
   */
  solve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>
  ): SketchSolveResult {
    if (!this.sys) {
      throw new Error('SketchSolver is not initialized. Call init() first.');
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

    // 3. 指派約束至對應連通子圖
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

    // 4. 逐一求解各連通子圖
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

      // 孤立無約束子圖
      if (compConCount === 0) {
        let compDof = 0;
        const compDofMap: Record<string, boolean> = {};
        for (const [id, ent] of Object.entries(compEnts)) {
          compDof += DOFCalculator.getEntityIntrinsicDof(ent);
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

      // 含有約束之子圖
      sys.clear_data();
      sys.set_max_iterations(100);
      sys.set_covergence_threshold(1e-8);

      const wrapper = new GCSWrapper(sys, this.mod ?? undefined);

      try {
        wrapper.registerEntities(compEnts);
        SketchSolver.registerConstraintsToWrapper(wrapper, compCons);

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
          updatedCompEntities = wrapper.extractUpdatedEntities(compEnts);
          compDof = Math.max(0, sys.dof());
          compStatus = compDof === 0 ? 'FULLY_CONSTRAINED' : 'UNDER_CONSTRAINED';
        } else {
          compStatus = 'FAILED';
          compDof = Math.max(0, sys.dof());
        }

        const conflictingTags = emscVecToArray(sys.get_conflicting());
        const redundantTags = emscVecToArray(sys.get_redundant());
        const partiallyRedundantTags = emscVecToArray(sys.get_partially_redundant());

        const diag = wrapper.mapDiagnostics(conflictingTags, redundantTags, partiallyRedundantTags);

        if (diag.conflictingConstraints.length > 0) {
          compStatus = 'OVER_CONSTRAINED';
        }

        const compDofMap = isSuccess
          ? DOFCalculator.analyze(sys, compEnts, wrapper, compDof)
          : Object.fromEntries(Object.keys(compEnts).map((id) => [id, false]));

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
        wrapper.dispose();
        sys.clear_data();
      }
    }

    // 5. 合併所有子圖結果
    let totalDof = 0;
    const mergedEntities: Record<string, SketchEntity> = {};
    const mergedConflicting: string[] = [];
    const mergedRedundant: string[] = [];
    const mergedPartiallyRedundant: string[] = [];
    const mergedDofMap: Record<string, boolean> = {};

    let hasOverConstrained = false;
    let hasFailed = false;
    let hasUnderConstrained = false;

    for (const res of subResults) {
      totalDof += res.dof;
      Object.assign(mergedEntities, res.entities);
      Object.assign(mergedDofMap, res.entityDofMap);

      for (const id of res.conflictingConstraints) {
        if (!mergedConflicting.includes(id)) mergedConflicting.push(id);
      }
      for (const id of res.redundantConstraints) {
        if (!mergedRedundant.includes(id)) mergedRedundant.push(id);
      }
      for (const id of res.partiallyRedundantConstraints) {
        if (!mergedPartiallyRedundant.includes(id)) mergedPartiallyRedundant.push(id);
      }

      if (res.status === 'OVER_CONSTRAINED') hasOverConstrained = true;
      if (res.status === 'FAILED') hasFailed = true;
      if (res.status === 'UNDER_CONSTRAINED') hasUnderConstrained = true;
    }

    let overallStatus: SketchSolverStatus;
    if (hasOverConstrained || mergedConflicting.length > 0) {
      overallStatus = 'OVER_CONSTRAINED';
    } else if (hasFailed) {
      overallStatus = 'FAILED';
    } else if (hasUnderConstrained || totalDof > 0) {
      overallStatus = 'UNDER_CONSTRAINED';
    } else {
      overallStatus = 'FULLY_CONSTRAINED';
    }

    return {
      status: overallStatus,
      dof: totalDof,
      entities: mergedEntities,
      conflictingConstraints: mergedConflicting,
      redundantConstraints: mergedRedundant,
      partiallyRedundantConstraints: mergedPartiallyRedundant,
      entityDofMap: mergedDofMap,
    };
  }

  /**
   * 欠定義頂點動態拖曳即時求解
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
      throw new Error('SketchSolver is not initialized. Call init() first.');
    }
    return DragHandler.solve(
      this.sys,
      entities,
      constraints,
      draggedEntityId,
      draggedSubIndex,
      targetX,
      targetY,
      this.mod ?? undefined,
      SketchSolver.registerConstraintsToWrapper
    );
  }

  /**
   * 將草圖幾何約束註冊至 GCSWrapper 內部 PlaneGCS 系統
   */
  static registerConstraintsToWrapper(
    wrapper: GCSWrapper,
    constraints: Record<string, SketchConstraint>
  ): void {
    registerConstraintsToGcsWrapper(wrapper, constraints);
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
    this.mod = null;
    this.initPromise = null;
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
