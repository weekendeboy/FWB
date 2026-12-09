/**
 * 圖元與約束參數映射器 (GCSMapper)
 * File: FreeWebCad/src/workers/sketch/GCSMapper.ts
 *
 * 職責：
 * 1. 為草圖圖元 (Point, Line, Circle, Arc, Rect, Slot) 分配連續記憶體指標 (double*)。
 * 2. 委託 gcsConstraintRegistrar 映射前端幾何與尺寸約束至 GCS 求解器底層方程式。
 * 3. 雙向追蹤 Constraint ID ⇄ GCS tagId，支援衝突、冗餘與部分冗餘約束之精確診斷。
 * 4. RAII 管理由 make_point, make_line, make_circle, make_arc 產生之暫存 C++ 物件，防止 WASM 記憶體洩漏。
 */

import type {
  GcsSystem,
  Point as GcsPoint,
  Line as GcsLine,
  Circle as GcsCircle,
  Arc as GcsArc,
  Curve as GcsCurve,
} from '@salusoft89/planegcs/dist/planegcs_dist/gcs_system.js';
import {
  SketchEntity,
  SketchConstraint,
  ConstraintTarget,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { registerConstraintsToMapper } from './gcsConstraintRegistrar';

export interface TargetPointCoords {
  xParam: number;
  yParam: number;
}

export class GCSMapper {
  readonly sys: GcsSystem;
  readonly originXParam: number;
  readonly originYParam: number;
  readonly entityParams = new Map<string, Record<string, number>>();
  readonly tagToConstraintId = new Map<number, string>();
  readonly constraintIdToTag = new Map<string, number>();

  private readonly allocatedGeometries: Array<{ delete: () => void }> = [];
  private readonly lineGeometries = new Map<string, GcsLine>();
  private readonly circleGeometries = new Map<string, GcsCircle>();
  private readonly arcGeometries = new Map<string, GcsArc>();
  private nextTagId = 1;

  constructor(sys: GcsSystem) {
    this.sys = sys;
    this.originXParam = this.sys.push_p_param(0.0, true);
    this.originYParam = this.sys.push_p_param(0.0, true);
  }

  /**
   * 分配並綁定下一個約束 Tag ID
   */
  allocateNextTagId(constraintId: string): number {
    const tagId = this.nextTagId++;
    this.tagToConstraintId.set(tagId, constraintId);
    this.constraintIdToTag.set(constraintId, tagId);
    return tagId;
  }

  /**
   * 為草圖所有圖元分配連續記憶體指標 (double*)
   */
  registerEntities(entities: Record<string, SketchEntity>): void {
    for (const [id, entity] of Object.entries(entities)) {
      switch (entity.type) {
        case 'POINT': {
          const xParam = this.sys.push_p_param(entity.position.x, false);
          const yParam = this.sys.push_p_param(entity.position.y, false);
          this.entityParams.set(id, { x: xParam, y: yParam });
          break;
        }

        case 'LINE': {
          const startX = this.sys.push_p_param(entity.start.x, false);
          const startY = this.sys.push_p_param(entity.start.y, false);
          const endX = this.sys.push_p_param(entity.end.x, false);
          const endY = this.sys.push_p_param(entity.end.y, false);
          this.entityParams.set(id, { startX, startY, endX, endY });
          this.lineGeometries.set(id, this.makeLineGeom(startX, startY, endX, endY));
          break;
        }

        case 'CIRCLE': {
          const centerX = this.sys.push_p_param(entity.center.x, false);
          const centerY = this.sys.push_p_param(entity.center.y, false);
          const radius = this.sys.push_p_param(entity.radius, false);
          this.entityParams.set(id, { centerX, centerY, radius });
          this.circleGeometries.set(id, this.makeCircleGeom(centerX, centerY, radius));
          break;
        }

        case 'ARC': {
          const centerX = this.sys.push_p_param(entity.center.x, false);
          const centerY = this.sys.push_p_param(entity.center.y, false);
          const radius = this.sys.push_p_param(entity.radius, false);
          const startAngle = this.sys.push_p_param(entity.startAngle, false);
          const endAngle = this.sys.push_p_param(entity.endAngle, false);

          const sp = arcStartPoint(entity);
          const ep = arcEndPoint(entity);

          const startX = this.sys.push_p_param(sp.x, false);
          const startY = this.sys.push_p_param(sp.y, false);
          const endX = this.sys.push_p_param(ep.x, false);
          const endY = this.sys.push_p_param(ep.y, false);

          this.entityParams.set(id, {
            centerX,
            centerY,
            radius,
            startAngle,
            endAngle,
            startX,
            startY,
            endX,
            endY,
          });

          // 綁定圓弧內部規則約束 (保證端點與圓心、半徑、角度之幾何一致性)
          const arcGeom = this.makeArcGeom(
            centerX,
            centerY,
            startX,
            startY,
            endX,
            endY,
            startAngle,
            endAngle,
            radius
          );
          this.sys.add_constraint_arc_rules(arcGeom, 0, true, 1.0);
          this.arcGeometries.set(id, arcGeom);
          break;
        }

        case 'SLOT': {
          const c1x = this.sys.push_p_param(entity.center1.x, false);
          const c1y = this.sys.push_p_param(entity.center1.y, false);
          const c2x = this.sys.push_p_param(entity.center2.x, false);
          const c2y = this.sys.push_p_param(entity.center2.y, false);
          const radius = this.sys.push_p_param(entity.radius, false);
          this.entityParams.set(id, { c1x, c1y, c2x, c2y, radius });
          this.lineGeometries.set(id, this.makeLineGeom(c1x, c1y, c2x, c2y));
          break;
        }
      }
    }
  }

  /**
   * 註冊草圖幾何約束至 GCS 求解器 (委託 gcsConstraintRegistrar)
   */
  registerConstraints(constraints: Record<string, SketchConstraint>): void {
    registerConstraintsToMapper(this, constraints);
  }

  /**
   * 檢測顯式語意互斥 (例如同一條線段同時被加上水平與垂直約束)
   */
  detectSemanticContradictions(constraints: Record<string, SketchConstraint>): string[] {
    const lineMap = new Map<string, { horiz?: string; vert?: string }>();
    const conflicts: string[] = [];

    for (const c of Object.values(constraints)) {
      if (c.isActive === false || !c.isDriving) continue;
      if (c.type === 'HORIZONTAL' || c.type === 'VERTICAL') {
        for (const t of c.targets) {
          if (t.subIndex === undefined || t.subIndex === -1) {
            const entry = lineMap.get(t.entityId) ?? {};
            if (c.type === 'HORIZONTAL') entry.horiz = c.id;
            if (c.type === 'VERTICAL') entry.vert = c.id;
            lineMap.set(t.entityId, entry);
          }
        }
      }
    }

    for (const [, entry] of lineMap) {
      if (entry.horiz && entry.vert) {
        conflicts.push(entry.horiz, entry.vert);
      }
    }

    return [...new Set(conflicts)];
  }

  /**
   * 求解完畢後提取最新幾何座標
   */
  extractUpdatedEntities(originalEntities: Record<string, SketchEntity>): Record<string, SketchEntity> {
    const updated: Record<string, SketchEntity> = {};

    for (const [id, entity] of Object.entries(originalEntities)) {
      const params = this.entityParams.get(id);
      if (!params) {
        updated[id] = entity;
        continue;
      }

      switch (entity.type) {
        case 'POINT': {
          updated[id] = {
            ...entity,
            position: {
              x: this.sys.get_p_param(params.x),
              y: this.sys.get_p_param(params.y),
            },
          };
          break;
        }

        case 'LINE': {
          updated[id] = {
            ...entity,
            start: {
              x: this.sys.get_p_param(params.startX),
              y: this.sys.get_p_param(params.startY),
            },
            end: {
              x: this.sys.get_p_param(params.endX),
              y: this.sys.get_p_param(params.endY),
            },
          };
          break;
        }

        case 'CIRCLE': {
          updated[id] = {
            ...entity,
            center: {
              x: this.sys.get_p_param(params.centerX),
              y: this.sys.get_p_param(params.centerY),
            },
            radius: Math.abs(this.sys.get_p_param(params.radius)),
          };
          break;
        }

        case 'ARC': {
          const centerX = this.sys.get_p_param(params.centerX);
          const centerY = this.sys.get_p_param(params.centerY);
          const radius = Math.abs(this.sys.get_p_param(params.radius));
          const startAngle = this.sys.get_p_param(params.startAngle);
          const endAngle = this.sys.get_p_param(params.endAngle);

          updated[id] = {
            ...entity,
            center: { x: centerX, y: centerY },
            radius,
            startAngle,
            endAngle,
          };
          break;
        }

        case 'SLOT': {
          updated[id] = {
            ...entity,
            center1: {
              x: this.sys.get_p_param(params.c1x),
              y: this.sys.get_p_param(params.c1y),
            },
            center2: {
              x: this.sys.get_p_param(params.c2x),
              y: this.sys.get_p_param(params.c2y),
            },
            radius: Math.abs(this.sys.get_p_param(params.radius)),
          };
          break;
        }
      }
    }

    return updated;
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

  // ===== 內部輔助幾何物件建立與暫存追蹤 =====

  getTargetPoint(target: ConstraintTarget): TargetPointCoords | null {
    if (target.entityId === 'ORIGIN') {
      return { xParam: this.originXParam, yParam: this.originYParam };
    }
    const params = this.entityParams.get(target.entityId);
    if (!params) return null;

    if (params.x !== undefined) {
      return { xParam: params.x, yParam: params.y };
    }

    if (target.subIndex === undefined || target.subIndex === -1) {
      return null;
    }

    if (params.startAngle !== undefined) {
      if (target.subIndex === 0) {
        return { xParam: params.startX, yParam: params.startY };
      }
      if (target.subIndex === 1) {
        return { xParam: params.endX, yParam: params.endY };
      }
      if (target.subIndex === 2) {
        return { xParam: params.centerX, yParam: params.centerY };
      }
      return null;
    }

    if (params.startX !== undefined) {
      if (target.subIndex === 0) {
        return { xParam: params.startX, yParam: params.startY };
      }
      if (target.subIndex === 1) {
        return { xParam: params.endX, yParam: params.endY };
      }
      return null;
    }

    if (params.centerX !== undefined) {
      if (target.subIndex === 0 || target.subIndex === 2) {
        return { xParam: params.centerX, yParam: params.centerY };
      }
      return null;
    }

    if (params.c1x !== undefined) {
      if (target.subIndex === 0) {
        return { xParam: params.c1x, yParam: params.c1y };
      }
      if (target.subIndex === 1) {
        return { xParam: params.c2x, yParam: params.c2y };
      }
      return null;
    }

    return null;
  }

  getTargetLine(target: ConstraintTarget): GcsLine | null {
    const cached = this.lineGeometries.get(target.entityId);
    if (cached) return cached;
    const params = this.entityParams.get(target.entityId);
    if (!params || params.startX === undefined || params.startAngle !== undefined) return null;
    const line = this.makeLineGeom(params.startX, params.startY, params.endX, params.endY);
    this.lineGeometries.set(target.entityId, line);
    return line;
  }

  getCircleOrArcAsCircle(target: ConstraintTarget): GcsCircle | null {
    const directCircle = this.getTargetCircle(target);
    if (directCircle) return directCircle;
    const params = this.entityParams.get(target.entityId);
    if (params && params.centerX !== undefined && params.radius !== undefined) {
      const circle = this.makeCircleGeom(params.centerX, params.centerY, params.radius);
      return circle;
    }
    return null;
  }

  getTargetCircle(target: ConstraintTarget): GcsCircle | null {
    const cached = this.circleGeometries.get(target.entityId);
    if (cached) return cached;
    const params = this.entityParams.get(target.entityId);
    if (!params || params.centerX === undefined || params.startAngle !== undefined) return null;
    const circle = this.makeCircleGeom(params.centerX, params.centerY, params.radius);
    this.circleGeometries.set(target.entityId, circle);
    return circle;
  }

  getTargetArc(target: ConstraintTarget): GcsArc | null {
    const cached = this.arcGeometries.get(target.entityId);
    if (cached) return cached;
    const params = this.entityParams.get(target.entityId);
    if (!params || params.startAngle === undefined) return null;
    const arc = this.makeArcGeom(
      params.centerX,
      params.centerY,
      params.startX,
      params.startY,
      params.endX,
      params.endY,
      params.startAngle,
      params.endAngle,
      params.radius
    );
    this.arcGeometries.set(target.entityId, arc);
    return arc;
  }

  getTargetCurve(target: ConstraintTarget): GcsCurve | null {
    return this.getTargetLine(target) ?? this.getTargetArc(target) ?? this.getTargetCircle(target);
  }

  getTargetRadiusParam(target: ConstraintTarget): number | undefined {
    if (target.subIndex === 0 || target.subIndex === 1) {
      return undefined;
    }
    const params = this.entityParams.get(target.entityId);
    return params?.radius;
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

  getTagForConstraint(constraintId: string): number | undefined {
    return this.constraintIdToTag.get(constraintId);
  }

  getConstraintIdForTag(tagId: number): string | undefined {
    return this.tagToConstraintId.get(tagId);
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
   * RAII 釋放所有在 mapping 期間建立之 C++ 實例，100% 杜絕 WASM 記憶體洩漏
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
    this.lineGeometries.clear();
    this.circleGeometries.clear();
    this.arcGeometries.clear();
    this.entityParams.clear();
    this.tagToConstraintId.clear();
    this.constraintIdToTag.clear();
  }
}
