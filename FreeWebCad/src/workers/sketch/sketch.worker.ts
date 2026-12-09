/**
 * 2D 草圖幾何約束求解工作執行緒 (Sketch Worker)
 * File: FreeWebCad/src/workers/sketch/sketch.worker.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律三：
 * 主執行緒嚴禁直接 import @salusoft89/planegcs，所有草圖約束求解與拖曳運算封裝於此。
 * 透過 Comlink 暴露 SketchWorkerAPI。
 */

import * as Comlink from 'comlink';
import { SketchWorkerAPI } from '../../types/worker-rpc';
import { SketchEntity, SketchConstraint, SketchSolveResult } from '../../types/sketch';
import { PlaneGCSSolver } from './PlaneGCSSolver';

const solver = new PlaneGCSSolver();

const sketchWorkerAPI: SketchWorkerAPI = {
  /**
   * 求解草圖約束並回傳收斂座標與自由度診斷 (@salusoft89/planegcs 變分求解器)
   */
  async solveSketch(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>
  ): Promise<SketchSolveResult> {
    await solver.init();
    return solver.solve(entities, constraints);
  },

  /**
   * 欠定義頂點拖曳動態求解 (即時反饋滑鼠拖拉軌跡)
   */
  async dragSolve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>,
    draggedEntityId: string,
    draggedSubIndex: number,
    targetX: number,
    targetY: number
  ): Promise<SketchSolveResult> {
    await solver.init();
    return solver.dragSolve(
      entities,
      constraints,
      draggedEntityId,
      draggedSubIndex,
      targetX,
      targetY
    );
  },
};

Comlink.expose(sketchWorkerAPI);

export type SketchWorkerType = typeof sketchWorkerAPI;
