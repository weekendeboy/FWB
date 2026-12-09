/**
 * SolidWorks 風格拋物線互動繪製工具 (ParabolaTool)
 * File: FreeWebCad/src/viewport/tools/ParabolaTool.ts
 *
 * 規格說明：
 * 三步點擊流程：
 * 1. 點擊 1 定義頂點 V(x0, y0) (或焦點)。
 * 2. 點擊 2 定義對稱軸向 θ 與開口大小 (焦距 p)。
 * 3. 點擊 3 定義弧段長度與端點，生成 ARC_OF_PARABOLA 圖元。
 */

import { Point2D, SketchArcOfParabolaEntity, SnapInference } from '../../types/sketch';

export interface ParabolaPreviewState {
  step: number;
  vertex: Point2D | null;
  focalLength: number;
  rotation: number;
  startParam: number;
  endParam: number;
  currentCursor?: Point2D;
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export class ParabolaTool {
  step = 0; // 0: 頂點, 1: 軸向與焦距, 2: 弧長度
  vertex: Point2D | null = null;
  focalLength = 10;
  rotation = 0;
  startParam = -20;
  endParam = 20;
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
    if (this.step === 1 && this.vertex) {
      const dist = Math.hypot(pt.x - this.vertex.x, pt.y - this.vertex.y);
      this.focalLength = Math.max(0.5, dist);
      this.rotation = Math.atan2(pt.y - this.vertex.y, pt.x - this.vertex.x);
    } else if (this.step === 2 && this.vertex) {
      const dx = pt.x - this.vertex.x;
      const dy = pt.y - this.vertex.y;
      const vVal = -dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation);
      const span = Math.max(5, Math.abs(vVal));
      this.startParam = -span;
      this.endParam = span;
    }
  }

  onMouseDown(
    pt: Point2D,
    _snap?: SnapInference | null
  ): {
    finished: boolean;
    entity?: SketchArcOfParabolaEntity;
    step: number;
  } {
    if (this.step === 0) {
      this.vertex = { ...pt };
      this.step = 1;
      return { finished: false, step: 1 };
    }

    if (this.step === 1) {
      if (!this.vertex) return { finished: false, step: 0 };
      const dist = Math.hypot(pt.x - this.vertex.x, pt.y - this.vertex.y);
      this.focalLength = Math.max(0.5, dist);
      this.rotation = Math.atan2(pt.y - this.vertex.y, pt.x - this.vertex.x);
      this.step = 2;
      return { finished: false, step: 2 };
    }

    if (this.step === 2) {
      if (!this.vertex) return { finished: false, step: 0 };
      const dx = pt.x - this.vertex.x;
      const dy = pt.y - this.vertex.y;
      const vVal = -dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation);
      const span = Math.max(5, Math.abs(vVal));
      this.startParam = -span;
      this.endParam = span;

      const entity: SketchArcOfParabolaEntity = {
        id: generateId('arc-parabola'),
        type: 'ARC_OF_PARABOLA',
        vertex: { ...this.vertex },
        focalLength: Number(this.focalLength.toFixed(4)),
        rotation: Number(this.rotation.toFixed(6)),
        startParam: Number(this.startParam.toFixed(4)),
        endParam: Number(this.endParam.toFixed(4)),
        isConstruction: this.isConstruction,
      };

      const result = {
        finished: true,
        entity,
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
    entity?: SketchArcOfParabolaEntity;
    step: number;
  } {
    return this.onMouseDown(pt, snap);
  }

  getPreview(cursor?: Point2D): ParabolaPreviewState | null {
    const cur = cursor ?? this.currentCursor;
    if (this.step === 0 || !this.vertex) return null;

    let focal = this.focalLength;
    let rot = this.rotation;
    let sp = this.startParam;
    let ep = this.endParam;

    if (this.step === 1 && cur) {
      const dist = Math.hypot(cur.x - this.vertex.x, cur.y - this.vertex.y);
      focal = Math.max(0.5, dist);
      rot = Math.atan2(cur.y - this.vertex.y, cur.x - this.vertex.x);
    } else if (this.step === 2 && cur) {
      const dx = cur.x - this.vertex.x;
      const dy = cur.y - this.vertex.y;
      const vVal = -dx * Math.sin(this.rotation) + dy * Math.cos(this.rotation);
      const span = Math.max(5, Math.abs(vVal));
      sp = -span;
      ep = span;
    }

    return {
      step: this.step,
      vertex: this.vertex,
      focalLength: focal,
      rotation: rot,
      startParam: sp,
      endParam: ep,
      currentCursor: cur ?? undefined,
    };
  }

  reset(): void {
    this.step = 0;
    this.vertex = null;
    this.focalLength = 10;
    this.rotation = 0;
    this.startParam = -20;
    this.endParam = 20;
    this.currentCursor = null;
  }
}
