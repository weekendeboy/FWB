/**
 * SolidWorks 風格控制多邊形 B-Spline (Style Spline) 互動繪製工具
 * File: FreeWebCad/src/viewport/tools/BSplineTool.ts
 *
 * 規格說明：
 * 1. 支援 SolidWorks「控制多邊形 B-Spline」繪製模式：
 *    - 連續單擊滑鼠依序放置控制點 (Poles P0, P1, ..., Pk)。
 *    - 移動滑鼠時即時以 De Boor 演算法細分生成平滑曲線橡皮筋預覽。
 *    - 雙擊或按下 Enter 鍵結束繪製。
 * 2. 曲線建立後預設顯示虛線控制多邊形外框與圓形控制點握把 (Handles)。
 */

import { Point2D, SketchBSplineEntity, SnapInference } from '../../types/sketch';
import { evaluateBSplineSamples } from '../interaction/hitTest';

export interface BSplinePreviewState {
  poles: Point2D[];
  degree: number;
  currentCursor?: Point2D;
  evaluatedPoints: Point2D[];
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export class BSplineTool {
  poles: Point2D[] = [];
  degree = 3;
  isConstruction = false;
  currentCursor: Point2D | null = null;

  constructor(options?: { isConstruction?: boolean; degree?: number }) {
    if (options?.isConstruction !== undefined) {
      this.isConstruction = options.isConstruction;
    }
    if (options?.degree !== undefined) {
      this.degree = options.degree;
    }
  }

  setConstruction(isConstruction: boolean): void {
    this.isConstruction = isConstruction;
  }

  getPoles(): Point2D[] {
    return [...this.poles];
  }

  onMouseMove(pt: Point2D, _snap?: SnapInference | null): void {
    this.currentCursor = pt;
  }

  onMouseDown(
    pt: Point2D,
    _snap?: SnapInference | null
  ): {
    finished: boolean;
    entity?: SketchBSplineEntity;
    polesCount?: number;
  } {
    // 點回起點 P0（>=3 點）時自動閉合為週期性 B-Spline 閉環
    if (this.poles.length >= 3) {
      const first = this.poles[0];
      if (Math.hypot(pt.x - first.x, pt.y - first.y) <= 0.1) {
        return this.finish(true);
      }
    }

    // 檢查若點擊位置與上一點幾乎重合，視為結束
    if (this.poles.length > 0) {
      const last = this.poles[this.poles.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) < 1e-4) {
        return this.finish();
      }
    }

    this.poles.push({ ...pt });
    return {
      finished: false,
      polesCount: this.poles.length,
    };
  }

  handleClick(
    pt: Point2D,
    snap?: SnapInference | null
  ): {
    finished: boolean;
    entity?: SketchBSplineEntity;
    polesCount?: number;
  } {
    return this.onMouseDown(pt, snap);
  }

  onDoubleClick(_pt?: Point2D): {
    finished: boolean;
    entity?: SketchBSplineEntity;
  } {
    return this.finish();
  }

  handleKeyDown(key: string): {
    finished: boolean;
    entity?: SketchBSplineEntity;
  } {
    if (key === 'Enter') {
      return this.finish();
    }
    if (key === 'Escape') {
      this.reset();
      return { finished: false };
    }
    return { finished: false };
  }

  finish(forceClosed = false): {
    finished: boolean;
    entity?: SketchBSplineEntity;
  } {
    if (this.poles.length < 2) {
      this.reset();
      return { finished: false };
    }

    let finalPoles = this.poles;
    let isPeriodic = forceClosed && this.poles.length >= 3;
    if (!isPeriodic && this.poles.length >= 4) {
      const first = this.poles[0];
      const last = this.poles[this.poles.length - 1];
      if (Math.hypot(last.x - first.x, last.y - first.y) <= 0.1) {
        isPeriodic = true;
        finalPoles = this.poles.slice(0, -1);
      }
    }

    const deg = Math.max(1, Math.min(this.degree, finalPoles.length - 1));

    const entity: SketchBSplineEntity = {
      id: generateId('bspline'),
      type: 'BSPLINE',
      degree: deg,
      poles: finalPoles.map((p) => ({
        x: Number(p.x.toFixed(4)),
        y: Number(p.y.toFixed(4)),
      })),
      periodic: isPeriodic,
      isConstruction: this.isConstruction,
      showControlPolygon: true,
    };

    this.reset();
    return {
      finished: true,
      entity,
    };
  }

  getPreview(cursor?: Point2D): BSplinePreviewState | null {
    if (this.poles.length === 0) return null;

    const cur = cursor ?? this.currentCursor;
    const tempPoles = [...this.poles];
    if (cur) {
      tempPoles.push(cur);
    }

    const deg = Math.max(1, Math.min(this.degree, tempPoles.length - 1));
    const samples = evaluateBSplineSamples(tempPoles, deg, undefined, false, 48);

    return {
      poles: tempPoles,
      degree: deg,
      currentCursor: cur ?? undefined,
      evaluatedPoints: samples,
    };
  }

  reset(): void {
    this.poles = [];
    this.currentCursor = null;
  }
}
