/**
 * SolidWorks 風格橢圓互動繪製工具 (EllipseTool)
 * File: FreeWebCad/src/viewport/tools/EllipseTool.ts
 *
 * 規格說明：
 * 採 SolidWorks 經典三步點擊流程：
 * 1. 第 1 步：點擊確定橢圓中心點 C(x0, y0)。
 * 2. 第 2 步：移動滑鼠即時橡皮筋拉伸長軸，點擊確定長軸端點 P1（確立長軸半徑 a 與長軸傾角 θ）。
 * 3. 第 3 步：沿短軸垂直方向動態拉伸，點擊確定短軸端點 P2（確立短軸半徑 b），生成 ELLIPSE 圖元與中心十字輔助線。
 */

import { Point2D, SketchEllipseEntity, SketchLineEntity, SketchEntity, SnapInference } from '../../types/sketch';

export interface EllipsePreviewState {
  step: number;
  center: Point2D | null;
  majorRadius: number;
  minorRadius: number;
  rotation: number;
  p1?: Point2D;
  p2?: Point2D;
  currentCursor?: Point2D;
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export class EllipseTool {
  step = 0; // 0: 等待中心點, 1: 等待長軸端點, 2: 等待短軸端點
  center: Point2D | null = null;
  centerSnap: SnapInference | null = null;
  majorRadius = 0;
  minorRadius = 0;
  rotation = 0;
  p1: Point2D | null = null;
  p1Snap: SnapInference | null = null;
  isConstruction = false;
  currentCursor: Point2D | null = null;

  constructor(options?: { isConstruction?: boolean }) {
    if (options?.isConstruction !== undefined) {
      this.isConstruction = options.isConstruction;
    }
  }

  setConstruction(isConstruction: boolean): void {
    this.isConstruction = isConstruction;
  }

  getStep(): number {
    return this.step;
  }

  onMouseMove(pt: Point2D, _snap?: SnapInference | null): void {
    this.currentCursor = pt;
    if (this.step === 1 && this.center) {
      this.majorRadius = Math.hypot(pt.x - this.center.x, pt.y - this.center.y);
      this.rotation = Math.atan2(pt.y - this.center.y, pt.x - this.center.x);
      this.minorRadius = Math.max(0.1, this.majorRadius * 0.5);
    } else if (this.step === 2 && this.center) {
      const dx = pt.x - this.center.x;
      const dy = pt.y - this.center.y;
      const perpDist = Math.abs(-dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation));
      this.minorRadius = Math.max(0.1, perpDist);
    }
  }

  onMouseDown(
    pt: Point2D,
    snap?: SnapInference | null
  ): {
    finished: boolean;
    entity?: SketchEllipseEntity;
    auxEntities?: SketchEntity[];
    step: number;
  } {
    if (this.step === 0) {
      this.center = { ...pt };
      this.centerSnap = snap ?? null;
      this.step = 1;
      return { finished: false, step: 1 };
    }

    if (this.step === 1) {
      if (!this.center) return { finished: false, step: 0 };
      this.p1 = { ...pt };
      this.p1Snap = snap ?? null;
      this.majorRadius = Math.hypot(pt.x - this.center.x, pt.y - this.center.y);
      this.rotation = Math.atan2(pt.y - this.center.y, pt.x - this.center.x);
      if (this.majorRadius < 1e-4) {
        this.majorRadius = 1;
      }
      this.minorRadius = Math.max(0.1, this.majorRadius * 0.5);
      this.step = 2;
      return { finished: false, step: 2 };
    }

    if (this.step === 2) {
      if (!this.center) return { finished: false, step: 0 };
      const dx = pt.x - this.center.x;
      const dy = pt.y - this.center.y;
      const perpDist = Math.abs(-dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation));
      this.minorRadius = Math.max(0.1, perpDist);

      const entity: SketchEllipseEntity = {
        id: generateId('ellipse'),
        type: 'ELLIPSE',
        center: { ...this.center },
        majorRadius: Number(this.majorRadius.toFixed(4)),
        minorRadius: Number(this.minorRadius.toFixed(4)),
        rotation: Number(this.rotation.toFixed(6)),
        isConstruction: this.isConstruction,
      };

      // 生成十字建構輔助線
      const cos = Math.cos(this.rotation);
      const sin = Math.sin(this.rotation);
      const majorLine: SketchLineEntity = {
        id: generateId('axis-major'),
        type: 'LINE',
        start: {
          x: this.center.x - this.majorRadius * cos,
          y: this.center.y - this.majorRadius * sin,
        },
        end: {
          x: this.center.x + this.majorRadius * cos,
          y: this.center.y + this.majorRadius * sin,
        },
        isConstruction: true,
      };
      const minorLine: SketchLineEntity = {
        id: generateId('axis-minor'),
        type: 'LINE',
        start: {
          x: this.center.x + this.minorRadius * sin,
          y: this.center.y - this.minorRadius * cos,
        },
        end: {
          x: this.center.x - this.minorRadius * sin,
          y: this.center.y + this.minorRadius * cos,
        },
        isConstruction: true,
      };

      const result = {
        finished: true,
        entity,
        auxEntities: [majorLine, minorLine],
        step: 3,
      };

      this.reset();
      return result;
    }

    return { finished: false, step: 0 };
  }

  handleClick(
    pt: Point2D,
    snap?: SnapInference | null
  ): {
    finished: boolean;
    entity?: SketchEllipseEntity;
    auxEntities?: SketchEntity[];
    step: number;
  } {
    return this.onMouseDown(pt, snap);
  }

  getPreview(cursor?: Point2D): EllipsePreviewState | null {
    const cur = cursor ?? this.currentCursor;
    if (this.step === 0 || !this.center) return null;

    let majorR = this.majorRadius;
    let minorR = this.minorRadius;
    let rot = this.rotation;

    if (this.step === 1 && cur) {
      majorR = Math.hypot(cur.x - this.center.x, cur.y - this.center.y);
      rot = Math.atan2(cur.y - this.center.y, cur.x - this.center.x);
      minorR = Math.max(0.1, majorR * 0.5);
    } else if (this.step === 2 && cur) {
      const dx = cur.x - this.center.x;
      const dy = cur.y - this.center.y;
      minorR = Math.max(0.1, Math.abs(-dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation)));
    }

    return {
      step: this.step,
      center: this.center,
      majorRadius: majorR,
      minorRadius: minorR,
      rotation: rot,
      p1: this.p1 ?? (this.step === 1 && cur ? cur : undefined),
      currentCursor: cur ?? undefined,
    };
  }

  reset(): void {
    this.step = 0;
    this.center = null;
    this.centerSnap = null;
    this.majorRadius = 0;
    this.minorRadius = 0;
    this.rotation = 0;
    this.p1 = null;
    this.p1Snap = null;
    this.currentCursor = null;
  }
}
