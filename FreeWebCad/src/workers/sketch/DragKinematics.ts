/**
 * 欠定義幾何動態拖曳即時運動學求解器 (DragKinematics)
 * File: FreeWebCad/src/workers/sketch/DragKinematics.ts
 *
 * 職責：
 * 委託 DragHandler 執行欠定義幾何動態拖曳與運動學求解，保留 DragKinematics 公開介面以達 100% 舊相容性。
 */

import type { GcsSystem } from '@salusoft89/planegcs';
import {
  SketchEntity,
  SketchConstraint,
  SketchSolveResult,
} from '../../types/sketch';
import { DragHandler } from './dragHandler';
import { SketchSolver } from './sketchSolver';

export class DragKinematics {
  /**
   * 執行欠定義幾何動態拖曳求解
   */
  static solve(
    sys: GcsSystem,
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>,
    draggedEntityId: string,
    draggedSubIndex: number,
    targetX: number,
    targetY: number
  ): SketchSolveResult {
    return DragHandler.solve(
      sys,
      entities,
      constraints,
      draggedEntityId,
      draggedSubIndex,
      targetX,
      targetY,
      undefined,
      SketchSolver.registerConstraintsToWrapper
    );
  }
}
