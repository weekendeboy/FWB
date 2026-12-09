/**
 * SolidWorks 風格部分橢圓弧互動繪製工具 (PartialEllipseTool)
 * File: FreeWebCad/src/viewport/tools/PartialEllipseTool.ts
 *
 * 規格說明：
 * 四步點擊流程：
 * 1. 第 1 步：點擊確定橢圓中心點 C(x0, y0)。
 * 2. 第 2 步：動態拉伸長軸，點擊確定長軸端點 P1（確立長半徑 a 與傾角 θ）。
 * 3. 第 3 步：動態拉伸短軸，點擊確定短半徑 b。
 * 4. 第 4 步：動態拖曳起終角射線，點擊確立掃掠範圍，生成 ARC_OF_ELLIPSE 圖元。
 */

import { Point2D, SketchArcOfEllipseEntity, SketchEntity, SnapInference } from '../../types/sketch';

export interface PartialEllipsePreviewState {
  step: number;
  center: Point2D | null;
  majorRadius: number;
  minorRadius: number;
  rotation: number;
  startAngle: number;
  endAngle: number;
  p1?: Point2D;
  currentCursor?: Point2D;
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export class PartialEllipseTool {
  step = 0; // 0: 中心, 1: 長軸端點, 2: 短軸端點, 3: 掃掠終角
  center: Point2D | null = null;
  majorRadius = 0;
  minorRadius = 0;
  rotation = 0;
  startAngle = 0;
  endAngle = Math.PI;
  p1: Point2D | null = null;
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

  private calcLocalAngle(pt: Point2D): number {
    if (!this.center) return 0;
    const dx = pt.x - this.center.x;
    const dy = pt.y - this.center.y;
    const u = dx * Math.cos(this.rotation) + dy * Math.sin(this.rotation);
    const v = -dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation);
    let ang = Math.atan2(v, u);
    if (ang < 0) ang += Math.PI * 2;
    return ang;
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
    } else if (this.step === 3 && this.center) {
      this.endAngle = this.calcLocalAngle(pt);
    }
  }

  onMouseDown(
    pt: Point2D,
    _snap?: SnapInference | null
  ): {
    finished: boolean;
    entity?: SketchArcOfEllipseEntity;
    auxEntities?: SketchEntity[];
    step: number;
  } {
    if (this.step === 0) {
      this.center = { ...pt };
      this.step = 1;
      return { finished: false, step: 1 };
    }

    if (this.step === 1) {
      if (!this.center) return { finished: false, step: 0 };
      this.p1 = { ...pt };
      this.majorRadius = Math.hypot(pt.x - this.center.x, pt.y - this.center.y);
      this.rotation = Math.atan2(pt.y - this.center.y, pt.x - this.center.x);
      if (this.majorRadius < 1e-4) this.majorRadius = 1;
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
      this.startAngle = 0; // 從長軸端點開始掃掠
      this.step = 3;
      return { finished: false, step: 3 };
    }

    if (this.step === 3) {
      if (!this.center) return { finished: false, step: 0 };
      this.endAngle = this.calcLocalAngle(pt);
      if (Math.abs(this.endAngle - this.startAngle) < 1e-3) {
        this.endAngle = Math.PI; // 預設半橢圓
      }

      const entity: SketchArcOfEllipseEntity = {
        id: generateId('arc-ellipse'),
        type: 'ARC_OF_ELLIPSE',
        center: { ...this.center },
        majorRadius: Number(this.majorRadius.toFixed(4)),
        minorRadius: Number(this.minorRadius.toFixed(4)),
        rotation: Number(this.rotation.toFixed(6)),
        startAngle: Number(this.startAngle.toFixed(6)),
        endAngle: Number(this.endAngle.toFixed(6)),
        isConstruction: this.isConstruction,
      };

      const result = {
        finished: true,
        entity,
        step: 4,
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
    entity?: SketchArcOfEllipseEntity;
    auxEntities?: SketchEntity[];
    step: number;
  } {
    return this.onMouseDown(pt, snap);
  }

  getPreview(cursor?: Point2D): PartialEllipsePreviewState | null {
    const cur = cursor ?? this.currentCursor;
    if (this.step === 0 || !this.center) return null;

    let majorR = this.majorRadius;
    let minorR = this.minorRadius;
    let rot = this.rotation;
    let endAng = this.endAngle;

    if (this.step === 1 && cur) {
      majorR = Math.hypot(cur.x - this.center.x, cur.y - this.center.y);
      rot = Math.atan2(cur.y - this.center.y, cur.x - this.center.x);
      minorR = Math.max(0.1, majorR * 0.5);
    } else if (this.step === 2 && cur) {
      const dx = cur.x - this.center.x;
      const dy = cur.y - this.center.y;
      minorR = Math.max(0.1, Math.abs(-dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation)));
    } else if (this.step === 3 && cur) {
      endAng = this.calcLocalAngle(cur);
    }

    return {
      step: this.step,
      center: this.center,
      majorRadius: majorR,
      minorRadius: minorR,
      rotation: rot,
      startAngle: this.startAngle,
      endAngle: endAng,
      p1: this.p1 ?? undefined,
      currentCursor: cur ?? undefined,
    };
  }

  reset(): void {
    this.step = 0;
    this.center = null;
    this.majorRadius = 0;
    this.minorRadius = 0;
    this.rotation = 0;
    this.startAngle = 0;
    this.endAngle = Math.PI;
    this.p1 = null;
    this.currentCursor = null;
  }
}
