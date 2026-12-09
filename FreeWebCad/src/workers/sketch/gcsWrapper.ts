import { extractUpdatedEntities } from './gcsEntityExtractor';
/**
 * PlaneGCS WASM 圖元轉換與封裝映射器 (GCSWrapper / GCSMapper)
 * File: FreeWebCad/src/workers/sketch/gcsWrapper.ts
 *
 * 職責：
 * 1. 為草圖所有圖元（點、線、圓、圓弧、槽口、橢圓、橢圓弧、雙曲線、雙曲弧、拋物線、拋物弧、B-Spline）
 *    於 @salusoft89/planegcs 求解系統中分配連續記憶體參數指標 (double*)。
 * 2. 封裝與建立各圖元對應之 PlaneGCS 幾何實例 (Point, Line, Circle, Arc, Ellipse, Hyperbola,
 *    Parabola, ArcOfEllipse, ArcOfHyperbola, ArcOfParabola, BSpline)。
 * 3. 雙向座標映射：
 *    - Push: 將前端幾何參數轉換並載入至 PlaneGCS 內部模型。
 *    - Pull: 求解收斂後，精確提取數值解並回填更新前端資料結構 (Center, Radii, Rotation, Angles, Poles)。
 * 4. 100% RAII 管理所有於 Emscripten 堆積分配之 GCS 幾何物件與向量 (IntVector / DoubleVector)，杜絕 WASM 記憶體洩漏。
 */

import type {
  GcsSystem,
  ModuleStatic,
} from '@salusoft89/planegcs';
import type {
  Point as GcsPoint,
  Line as GcsLine,
  Circle as GcsCircle,
  Arc as GcsArc,
  Curve as GcsCurve,
  Ellipse as GcsEllipse,
  Hyperbola as GcsHyperbola,
  Parabola as GcsParabola,
  ArcOfEllipse as GcsArcOfEllipse,
  ArcOfHyperbola as GcsArcOfHyperbola,
  ArcOfParabola as GcsArcOfParabola,
  BSpline as GcsBSpline,
} from '@salusoft89/planegcs/dist/planegcs_dist/gcs_system.js';
import {
  SketchEntity,
  ConstraintTarget,
} from '../../types/sketch';

import { registerEntitiesToGcs } from './gcsEntityRegistrar';
export interface TargetPointCoords {
  xParam: number;
  yParam: number;
}

export class GCSWrapper {
  readonly sys: GcsSystem;
  readonly mod?: ModuleStatic;
  readonly originXParam: number;
  readonly originYParam: number;
  readonly entityParams = new Map<string, Record<string, number>>();
  readonly tagToConstraintId = new Map<number, string>();
  readonly constraintIdToTag = new Map<string, number>();

  readonly allocatedGeometries: Array<{ delete: () => void }> = [];
  readonly allocatedVectors: Array<{ delete: () => void }> = [];
  readonly lineGeometries = new Map<string, GcsLine>();
  readonly circleGeometries = new Map<string, GcsCircle>();
  readonly arcGeometries = new Map<string, GcsArc>();
  readonly ellipseGeometries = new Map<string, GcsEllipse>();
  readonly arcOfEllipseGeometries = new Map<string, GcsArcOfEllipse>();
  readonly hyperbolaGeometries = new Map<string, GcsHyperbola>();
  readonly arcOfHyperbolaGeometries = new Map<string, GcsArcOfHyperbola>();
  readonly parabolaGeometries = new Map<string, GcsParabola>();
  readonly arcOfParabolaGeometries = new Map<string, GcsArcOfParabola>();
  readonly bsplineGeometries = new Map<string, GcsBSpline>();

  constructor(sys: GcsSystem, mod?: ModuleStatic) {
    this.sys = sys;
    this.mod = mod;
    this.originXParam = this.sys.push_p_param(0.0, true);
    this.originYParam = this.sys.push_p_param(0.0, true);
  }

  /**
   * 為草圖圖元分配連續記憶體指標 (double*)，並建立底層幾何實例
   */
  registerEntities(entities: Record<string, SketchEntity>): void {
    registerEntitiesToGcs(this, entities);
  }


  /**
   * 求解後回填數值解至前端圖元資料結構
   */
  /**
   * 求解後回填數值解至前端圖元資料結構
   */
  extractUpdatedEntities(originalEntities: Record<string, SketchEntity>): Record<string, SketchEntity> {
    return extractUpdatedEntities(this.sys, this.entityParams, originalEntities);
  }
  /**
   * 取得約束指定目標之關鍵特徵點座標指標
   */
  getTargetPoint(target: ConstraintTarget): TargetPointCoords | null {
    if (target.entityId === 'ORIGIN') {
      return { xParam: this.originXParam, yParam: this.originYParam };
    }
    const params = this.entityParams.get(target.entityId);
    if (!params) return null;

    // 1. POINT
    if (params.x !== undefined) {
      return { xParam: params.x, yParam: params.y };
    }

    // 2. LINE
    if (params.startX !== undefined && params.startAngle === undefined) {
      if (target.subIndex === 0) return { xParam: params.startX, yParam: params.startY };
      if (target.subIndex === 1) return { xParam: params.endX, yParam: params.endY };
      return null;
    }

    // 3. CIRCLE
    if (params.centerX !== undefined && params.radius !== undefined && params.startAngle === undefined) {
      if (target.subIndex === 0 || target.subIndex === 2 || target.subIndex === undefined || target.subIndex === -1) {
        return { xParam: params.centerX, yParam: params.centerY };
      }
      return null;
    }

    // 4. ARC
    if (params.centerX !== undefined && params.radius !== undefined && params.startAngle !== undefined) {
      if (target.subIndex === 0) return { xParam: params.startX, yParam: params.startY };
      if (target.subIndex === 1) return { xParam: params.endX, yParam: params.endY };
      if (target.subIndex === 2) return { xParam: params.centerX, yParam: params.centerY };
      return null;
    }

    // 5. SLOT
    if (params.c1x !== undefined) {
      if (target.subIndex === 0) return { xParam: params.c1x, yParam: params.c1y };
      if (target.subIndex === 1) return { xParam: params.c2x, yParam: params.c2y };
      return null;
    }

    // 6. ELLIPSE
    if (params.focus1X !== undefined && params.radmin !== undefined && params.startAngle === undefined) {
      if (target.subIndex === 0 && params.major1X !== undefined) {
        return { xParam: params.major1X, yParam: params.major1Y };
      }
      if (target.subIndex === 1 && params.major2X !== undefined) {
        return { xParam: params.major2X, yParam: params.major2Y };
      }
      if (target.subIndex === 2 || target.subIndex === -1 || target.subIndex === undefined) {
        return { xParam: params.centerX, yParam: params.centerY };
      }
      if (target.subIndex === 5) {
        return { xParam: params.focus1X, yParam: params.focus1Y };
      }
      return null;
    }

    // 7. ARC_OF_ELLIPSE
    if (params.focus1X !== undefined && params.radmin !== undefined && params.startAngle !== undefined && params.startX !== undefined) {
      if (target.subIndex === 0) return { xParam: params.startX, yParam: params.startY };
      if (target.subIndex === 1) return { xParam: params.endX, yParam: params.endY };
      if (target.subIndex === 2) return { xParam: params.centerX, yParam: params.centerY };
      if (target.subIndex === 5) return { xParam: params.focus1X, yParam: params.focus1Y };
      return null;
    }

    // 8. HYPERBOLA / ARC_OF_HYPERBOLA
    if (params.focus1X !== undefined && params.radmin !== undefined) {
      if (target.subIndex === 0 && params.startX !== undefined) return { xParam: params.startX, yParam: params.startY };
      if (target.subIndex === 1 && params.endX !== undefined) return { xParam: params.endX, yParam: params.endY };
      if (target.subIndex === 2) return { xParam: params.centerX, yParam: params.centerY };
      if (target.subIndex === 5) return { xParam: params.focus1X, yParam: params.focus1Y };
      return null;
    }

    // 9. PARABOLA / ARC_OF_PARABOLA
    if (params.vertexX !== undefined) {
      if (target.subIndex === 0 && params.startX !== undefined) return { xParam: params.startX, yParam: params.startY };
      if (target.subIndex === 1 && params.endX !== undefined) return { xParam: params.endX, yParam: params.endY };
      if (target.subIndex === 2 || target.subIndex === 0) return { xParam: params.vertexX, yParam: params.vertexY };
      if (target.subIndex === 5 || target.subIndex === 1) return { xParam: params.focus1X, yParam: params.focus1Y };
      return null;
    }

    // 10. BSPLINE
    if (params['pole_0_x'] !== undefined) {
      const sub = target.subIndex ?? 0;
      if (sub === -1) return null;
      const px = params[`pole_${sub}_x`];
      const py = params[`pole_${sub}_y`];
      if (px !== undefined && py !== undefined) {
        return { xParam: px, yParam: py };
      }
    }

    return null;
  }

  getTargetLine(target: ConstraintTarget): GcsLine | null {
    return this.lineGeometries.get(target.entityId) ?? null;
  }

  getTargetCircle(target: ConstraintTarget): GcsCircle | null {
    return this.circleGeometries.get(target.entityId) ?? null;
  }

  getTargetArc(target: ConstraintTarget): GcsArc | null {
    return this.arcGeometries.get(target.entityId) ?? null;
  }

  getTargetEllipse(target: ConstraintTarget): GcsEllipse | null {
    return this.ellipseGeometries.get(target.entityId) ?? null;
  }

  getTargetArcOfEllipse(target: ConstraintTarget): GcsArcOfEllipse | null {
    return this.arcOfEllipseGeometries.get(target.entityId) ?? null;
  }

  getTargetHyperbola(target: ConstraintTarget): GcsHyperbola | null {
    return this.hyperbolaGeometries.get(target.entityId) ?? null;
  }

  getTargetArcOfHyperbola(target: ConstraintTarget): GcsArcOfHyperbola | null {
    return this.arcOfHyperbolaGeometries.get(target.entityId) ?? null;
  }

  getTargetParabola(target: ConstraintTarget): GcsParabola | null {
    return this.parabolaGeometries.get(target.entityId) ?? null;
  }

  getTargetArcOfParabola(target: ConstraintTarget): GcsArcOfParabola | null {
    return this.arcOfParabolaGeometries.get(target.entityId) ?? null;
  }

  getTargetBSpline(target: ConstraintTarget): GcsBSpline | null {
    return this.bsplineGeometries.get(target.entityId) ?? null;
  }

  getTargetCurve(target: ConstraintTarget): GcsCurve | null {
    return (
      this.getTargetLine(target) ??
      this.getTargetArc(target) ??
      this.getTargetCircle(target) ??
      this.getTargetEllipse(target) ??
      this.getTargetArcOfEllipse(target) ??
      this.getTargetHyperbola(target) ??
      this.getTargetArcOfHyperbola(target) ??
      this.getTargetParabola(target) ??
      this.getTargetArcOfParabola(target) ??
      this.getTargetBSpline(target)
    );
  }

  getCircleOrArcAsCircle(target: ConstraintTarget): GcsCircle | null {
    const directCircle = this.getTargetCircle(target);
    if (directCircle) return directCircle;
    const params = this.entityParams.get(target.entityId);
    if (params && params.centerX !== undefined && params.radius !== undefined) {
      return this.makeCircleGeom(params.centerX, params.centerY, params.radius);
    }
    return null;
  }

  getTargetRadiusParam(target: ConstraintTarget): number | undefined {
    if (target.subIndex === 0 || target.subIndex === 1) {
      return undefined;
    }
    const params = this.entityParams.get(target.entityId);
    return params?.radius ?? params?.radmin;
  }

  getEntityParams(entityId: string): Record<string, number> | undefined {
    if (entityId === 'ORIGIN') {
      return { x: this.originXParam, y: this.originYParam };
    }
    return this.entityParams.get(entityId);
  }

  getAllEntityParams(): Map<string, Record<string, number>> {
    return this.entityParams;
  }

  makePointGeom(xParam: number, yParam: number): GcsPoint {
    const pt = this.sys.make_point(xParam, yParam);
    this.allocatedGeometries.push(pt);
    return pt;
  }

  makeLineGeom(p1x: number, p1y: number, p2x: number, p2y: number): GcsLine {
    const line = this.sys.make_line(p1x, p1y, p2x, p2y);
    this.allocatedGeometries.push(line);
    return line;
  }

  makeCircleGeom(cx: number, cy: number, radiusParam: number): GcsCircle {
    const circle = this.sys.make_circle(cx, cy, radiusParam);
    this.allocatedGeometries.push(circle);
    return circle;
  }

  makeArcGeom(
    cx: number,
    cy: number,
    sx: number,
    sy: number,
    ex: number,
    ey: number,
    sa: number,
    ea: number,
    r: number
  ): GcsArc {
    const arc = this.sys.make_arc(cx, cy, sx, sy, ex, ey, sa, ea, r);
    this.allocatedGeometries.push(arc);
    return arc;
  }

  /**
   * 診斷過定義、冗餘與部分冗餘約束之 ID 映射
   */
  mapDiagnostics(
    conflictingTags: number[],
    redundantTags: number[],
    partiallyRedundantTags: number[] = []
  ): {
    conflictingConstraints: string[];
    redundantConstraints: string[];
    partiallyRedundantConstraints: string[];
  } {
    const conflictingConstraints: string[] = [];
    const redundantConstraints: string[] = [];
    const partiallyRedundantConstraints: string[] = [];

    for (const tag of conflictingTags) {
      const cId = this.tagToConstraintId.get(tag);
      if (cId && !conflictingConstraints.includes(cId)) {
        conflictingConstraints.push(cId);
      }
    }

    for (const tag of redundantTags) {
      const cId = this.tagToConstraintId.get(tag);
      if (cId && !redundantConstraints.includes(cId)) {
        redundantConstraints.push(cId);
      }
    }

    for (const tag of partiallyRedundantTags) {
      const cId = this.tagToConstraintId.get(tag);
      if (cId && !partiallyRedundantConstraints.includes(cId)) {
        partiallyRedundantConstraints.push(cId);
      }
    }

    return { conflictingConstraints, redundantConstraints, partiallyRedundantConstraints };
  }

  /**
   * 釋放所有在 mapping 期間建立之 C++ 實例，100% 杜絕 WASM 記憶體洩漏
   */
  dispose(): void {
    for (const geom of this.allocatedGeometries) {
      try {
        geom.delete();
      } catch {
        // ignore already freed
      }
    }
    this.allocatedGeometries.length = 0;

    for (const vec of this.allocatedVectors) {
      try {
        vec.delete();
      } catch {
        // ignore already freed
      }
    }
    this.allocatedVectors.length = 0;

    this.lineGeometries.clear();
    this.circleGeometries.clear();
    this.arcGeometries.clear();
    this.ellipseGeometries.clear();
    this.arcOfEllipseGeometries.clear();
    this.hyperbolaGeometries.clear();
    this.arcOfHyperbolaGeometries.clear();
    this.parabolaGeometries.clear();
    this.arcOfParabolaGeometries.clear();
    this.bsplineGeometries.clear();
    this.entityParams.clear();
    this.tagToConstraintId.clear();
    this.constraintIdToTag.clear();
  }
}
