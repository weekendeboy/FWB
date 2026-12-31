import React from 'react';
import {
  Link2,
  Minus,
  Maximize2,
  Minimize2,
  RotateCcw,
  Circle,
  Equal,
  Anchor,
  Dot,
  Split,
  AlignJustify,
} from 'lucide-react';
import {
  SketchConstraint,
  SketchConstraintType,
  ConstraintTarget,
  SketchEntity,
} from '../../../types/sketch';

export function generateConstraintId(type: string): string {
  return `c-${type.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export function isPointTarget(t: ConstraintTarget, entities: Record<string, SketchEntity>): boolean {
  if (t.entityId === 'ORIGIN' || t.entityId === 'origin') return true;
  const ent = entities[t.entityId];
  if (!ent) return false;
  if (ent.type === 'POINT') return true;
  if (ent.type === 'BSPLINE') {
    return typeof t.subIndex === 'number' && t.subIndex >= 0;
  }
  if (
    t.subIndex === 0 ||
    t.subIndex === 1 ||
    t.subIndex === 2 ||
    t.subIndex === 3 ||
    t.subIndex === 4 ||
    t.subIndex === 5 ||
    t.subIndex === 6
  ) {
    return true;
  }
  return false;
}

export function isCurveTarget(t: ConstraintTarget, entities: Record<string, SketchEntity>): boolean {
  if (t.entityId === 'ORIGIN' || t.entityId === 'origin') return false;
  const ent = entities[t.entityId];
  if (!ent) return false;
  if (ent.type === 'POINT') return false;
  return t.subIndex === -1 || t.subIndex === undefined;
}

/**
 * 將時間戳 / UUID 圖元或約束 ID 格式化為可區分的簡短識別標籤
 */
export function formatEntityShortId(
  entityId: string,
  entities?: Record<string, SketchEntity>
): string {
  if (entityId === 'ORIGIN' || entityId === 'origin') return 'Origin';
  if (entities && entities[entityId]) {
    const idx = Object.keys(entities).indexOf(entityId) + 1;
    const typePrefixMap: Record<SketchEntity['type'], string> = {
      POINT: 'Pt',
      LINE: 'Line',
      CIRCLE: 'Circle',
      ARC: 'Arc',
      SLOT: 'Slot',
      ELLIPSE: 'Ellipse',
      ARC_OF_ELLIPSE: 'EllArc',
      PARABOLA: 'Parabola',
      ARC_OF_PARABOLA: 'ParaArc',
      HYPERBOLA: 'Hyperbola',
      ARC_OF_HYPERBOLA: 'HypArc',
      BSPLINE: 'Spline',
    };
    const prefix = typePrefixMap[entities[entityId].type] ?? entities[entityId].type;
    return `${prefix}#${idx}`;
  }
  const parts = entityId.split('-').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]}-${parts[parts.length - 1]}`;
  }
  return entityId.length <= 8 ? entityId : entityId.slice(-6);
}

/**
 * 將約束目標格式化為易讀的繁體中文名稱（供約束清單與屬性卡顯示，不影響 formatEntityShortId 契約）
 */
export function formatFriendlyConstraintTarget(
  target: ConstraintTarget,
  entities?: Record<string, SketchEntity>
): string {
  if (target.entityId === 'ORIGIN' || target.entityId === 'origin') {
    return '原點';
  }
  const ent = entities?.[target.entityId];
  if (!ent || !entities) {
    return formatEntityShortId(target.entityId, entities);
  }
  const idx = Object.keys(entities).indexOf(target.entityId) + 1;
  const typeLabelMap: Record<SketchEntity['type'], string> = {
    POINT: '點',
    LINE: '線段',
    CIRCLE: '圓',
    ARC: '圓弧',
    SLOT: '槽口',
    ELLIPSE: '橢圓',
    ARC_OF_ELLIPSE: '橢圓弧',
    PARABOLA: '拋物線',
    ARC_OF_PARABOLA: '拋物線弧',
    HYPERBOLA: '雙曲線',
    ARC_OF_HYPERBOLA: '雙曲線弧',
    BSPLINE: '樣條',
  };
  const base = `${typeLabelMap[ent.type] ?? ent.type} ${idx}`;
  if (ent.type === 'LINE') {
    if (target.subIndex === 0) return `${base} 起點`;
    if (target.subIndex === 1) return `${base} 終點`;
  } else if (ent.type === 'CIRCLE') {
    if (target.subIndex === 2) return `${base} 圓心`;
  } else if (ent.type === 'ARC') {
    if (target.subIndex === 0) return `${base} 起點`;
    if (target.subIndex === 1) return `${base} 終點`;
    if (target.subIndex === 2) return `${base} 圓心`;
  } else if (ent.type === 'SLOT') {
    if (target.subIndex === 0) return `${base} 中心 1`;
    if (target.subIndex === 1) return `${base} 中心 2`;
  } else if (ent.type === 'ELLIPSE' || ent.type === 'ARC_OF_ELLIPSE') {
    if (target.subIndex === 2) return `${base} 中心`;
  } else if (ent.type === 'BSPLINE' && typeof target.subIndex === 'number' && target.subIndex >= 0) {
    return `${base} 控制點 ${target.subIndex}`;
  }
  return base;
}

export function formatFriendlyConstraintTargets(
  targets: ConstraintTarget[],
  entities?: Record<string, SketchEntity>
): string {
  return targets.map((t) => formatFriendlyConstraintTarget(t, entities)).join('、');
}

export function getTargetLabel(t: ConstraintTarget, entities: Record<string, SketchEntity>): string {
  if (t.entityId === 'ORIGIN' || t.entityId === 'origin') return '草圖原點 (Origin)';
  const ent = entities[t.entityId];
  const shortId = formatEntityShortId(t.entityId, entities);
  if (!ent) return `圖元 (${shortId})`;

  if (ent.type === 'POINT') return `草圖點 (${shortId})`;
  if (ent.type === 'LINE') {
    if (t.subIndex === 0) return `直線起點 (${shortId})`;
    if (t.subIndex === 1) return `直線終點 (${shortId})`;
    return `直線本體 (${shortId})`;
  }
  if (ent.type === 'CIRCLE') {
    if (t.subIndex === 2) return `圓心 (${shortId})`;
    return `圓周 (${shortId})`;
  }
  if (ent.type === 'ARC') {
    if (t.subIndex === 0) return `圓弧起點 (${shortId})`;
    if (t.subIndex === 1) return `圓弧終點 (${shortId})`;
    if (t.subIndex === 2) return `圓弧圓心 (${shortId})`;
    return `圓弧本體 (${shortId})`;
  }
  if (ent.type === 'SLOT') {
    if (t.subIndex === 0) return `槽口中心 1 (${shortId})`;
    if (t.subIndex === 1) return `槽口中心 2 (${shortId})`;
    return `槽口本體 (${shortId})`;
  }
  if (ent.type === 'ELLIPSE') {
    if (t.subIndex === 0 || t.subIndex === 1) return `橢圓長軸端點 (${shortId})`;
    if (t.subIndex === 3 || t.subIndex === 4) return `橢圓短軸端點 (${shortId})`;
    if (t.subIndex === 2) return `橢圓中心 (${shortId})`;
    if (t.subIndex === 5 || t.subIndex === 6) return `橢圓焦點 (${shortId})`;
    return `橢圓本體 (${shortId})`;
  }
  if (ent.type === 'ARC_OF_ELLIPSE') {
    if (t.subIndex === 0) return `橢圓弧起點 (${shortId})`;
    if (t.subIndex === 1) return `橢圓弧終點 (${shortId})`;
    if (t.subIndex === 2) return `橢圓弧中心 (${shortId})`;
    if (t.subIndex === 5 || t.subIndex === 6) return `橢圓弧焦點 (${shortId})`;
    return `橢圓弧本體 (${shortId})`;
  }
  if (ent.type === 'PARABOLA' || ent.type === 'ARC_OF_PARABOLA') {
    if (ent.type === 'ARC_OF_PARABOLA' && t.subIndex === 0) return `拋物線弧起點 (${shortId})`;
    if (ent.type === 'ARC_OF_PARABOLA' && t.subIndex === 1) return `拋物線弧終點 (${shortId})`;
    if (t.subIndex === 2 || t.subIndex === 0) return `拋物線頂點 (${shortId})`;
    if (t.subIndex === 5) return `拋物線焦點 (${shortId})`;
    return `拋物線本體 (${shortId})`;
  }
  if (ent.type === 'HYPERBOLA' || ent.type === 'ARC_OF_HYPERBOLA') {
    if (ent.type === 'ARC_OF_HYPERBOLA' && t.subIndex === 0) return `雙曲線弧起點 (${shortId})`;
    if (ent.type === 'ARC_OF_HYPERBOLA' && t.subIndex === 1) return `雙曲線弧終點 (${shortId})`;
    if (t.subIndex === 2) return `雙曲線中心 (${shortId})`;
    if (t.subIndex === 5 || t.subIndex === 6) return `雙曲線焦點 (${shortId})`;
    return `雙曲線本體 (${shortId})`;
  }
  if (ent.type === 'BSPLINE') {
    if (typeof t.subIndex === 'number' && t.subIndex >= 0) {
      return `B-Spline 控制點 ${t.subIndex} (${shortId})`;
    }
    return `B-Spline 曲線 (${shortId})`;
  }
  return `圖元 (${shortId})`;
}

export interface RelationDefinition {
  type: SketchConstraintType | 'COLLINEAR';
  label: string;
  tooltip: string;
  icon: React.ReactNode;
  canApply: (targets: ConstraintTarget[], entities: Record<string, SketchEntity>) => boolean;
  createTargets: (targets: ConstraintTarget[], entities: Record<string, SketchEntity>) => ConstraintTarget[] | null;
}

export function isDimensionConstraint(c: SketchConstraint): boolean {
  return (
    c.type === 'DISTANCE' ||
    c.type === 'DISTANCE_X' ||
    c.type === 'DISTANCE_Y' ||
    c.type === 'DIAMETER' ||
    c.type === 'ANGLE' ||
    c.type === 'ARC_LENGTH' ||
    Boolean(c.isDiameter)
  );
}

export const RELATION_DEFINITIONS: RelationDefinition[] = [
  {
    type: 'HORIZONTAL',
    label: '水平',
    tooltip: '約束線段為水平或使多點 Y 座標對齊',
    icon: <Minus className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length === 1) {
        return isCurveTarget(targets[0], ents) && ents[targets[0].entityId]?.type === 'LINE';
      }
      if (targets.length === 2) {
        return isPointTarget(targets[0], ents) && isPointTarget(targets[1], ents);
      }
      return false;
    },
    createTargets: (targets, ents) => {
      if (targets.length === 1 && isCurveTarget(targets[0], ents)) {
        return [{ entityId: targets[0].entityId, subIndex: -1 }];
      }
      if (targets.length === 2 && isPointTarget(targets[0], ents) && isPointTarget(targets[1], ents)) {
        return [targets[0], targets[1]];
      }
      return null;
    },
  },
  {
    type: 'VERTICAL',
    label: '垂直',
    tooltip: '約束線段為垂直或使多點 X 座標對齊',
    icon: <Minus className="w-4 h-4 stroke-[2.5] rotate-90" />,
    canApply: (targets, ents) => {
      if (targets.length === 1) {
        return isCurveTarget(targets[0], ents) && ents[targets[0].entityId]?.type === 'LINE';
      }
      if (targets.length === 2) {
        return isPointTarget(targets[0], ents) && isPointTarget(targets[1], ents);
      }
      return false;
    },
    createTargets: (targets, ents) => {
      if (targets.length === 1 && isCurveTarget(targets[0], ents)) {
        return [{ entityId: targets[0].entityId, subIndex: -1 }];
      }
      if (targets.length === 2 && isPointTarget(targets[0], ents) && isPointTarget(targets[1], ents)) {
        return [targets[0], targets[1]];
      }
      return null;
    },
  },
  {
    type: 'COINCIDENT',
    label: '重合',
    tooltip: '約束兩點位置重疊或點在曲線/圓心上',
    icon: <Link2 className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      const t1 = targets[0];
      const t2 = targets[1];
      if (isPointTarget(t1, ents) && isPointTarget(t2, ents)) return true;
      if (
        (isPointTarget(t1, ents) && isCurveTarget(t2, ents)) ||
        (isCurveTarget(t1, ents) && isPointTarget(t2, ents))
      ) {
        return true;
      }
      const e1 = ents[t1.entityId];
      const e2 = ents[t2.entityId];
      if (
        e1 && e2 &&
        (e1.type === 'CIRCLE' || e1.type === 'ARC') &&
        (e2.type === 'CIRCLE' || e2.type === 'ARC')
      ) {
        return true;
      }
      return false;
    },
    createTargets: (targets, ents) => {
      if (targets.length !== 2) return null;
      const t1 = targets[0];
      const t2 = targets[1];
      if (isPointTarget(t1, ents) && isPointTarget(t2, ents)) {
        return [t1, t2];
      }
      if (isPointTarget(t1, ents) && isCurveTarget(t2, ents)) {
        return [t1, { entityId: t2.entityId, subIndex: -1 }];
      }
      if (isCurveTarget(t1, ents) && isPointTarget(t2, ents)) {
        return [t2, { entityId: t1.entityId, subIndex: -1 }];
      }
      const e1 = ents[t1.entityId];
      const e2 = ents[t2.entityId];
      if (
        e1 && e2 &&
        (e1.type === 'CIRCLE' || e1.type === 'ARC') &&
        (e2.type === 'CIRCLE' || e2.type === 'ARC')
      ) {
        return [
          { entityId: t1.entityId, subIndex: 2 },
          { entityId: t2.entityId, subIndex: 2 },
        ];
      }
      return null;
    },
  },
  {
    type: 'PARALLEL',
    label: '平行',
    tooltip: '約束兩條線段方向互相平行',
    icon: <Split className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      return targets.every(
        (t) => isCurveTarget(t, ents) && ents[t.entityId]?.type === 'LINE'
      );
    },
    createTargets: (targets) => {
      return [
        { entityId: targets[0].entityId, subIndex: -1 },
        { entityId: targets[1].entityId, subIndex: -1 },
      ];
    },
  },
  {
    type: 'COLLINEAR',
    label: '共線',
    tooltip: '約束兩條直線共線 (同時派發平行 PARALLEL 與點在線上 POINT_ON_CURVE 約束)',
    icon: <AlignJustify className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      return targets.every(
        (t) => isCurveTarget(t, ents) && ents[t.entityId]?.type === 'LINE'
      );
    },
    createTargets: (targets) => {
      return [
        { entityId: targets[0].entityId, subIndex: -1 },
        { entityId: targets[1].entityId, subIndex: -1 },
      ];
    },
  },
  {
    type: 'PERPENDICULAR',
    label: '正交',
    tooltip: '約束兩條線段夾角為 90 度',
    icon: <Maximize2 className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      return targets.every(
        (t) => isCurveTarget(t, ents) && ents[t.entityId]?.type === 'LINE'
      );
    },
    createTargets: (targets) => {
      return [
        { entityId: targets[0].entityId, subIndex: -1 },
        { entityId: targets[1].entityId, subIndex: -1 },
      ];
    },
  },
  {
    type: 'TANGENT',
    label: '相切',
    tooltip: '約束線段與圓弧/圓形相切，或兩圓弧相切',
    icon: <RotateCcw className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      const e1 = ents[targets[0].entityId];
      const e2 = ents[targets[1].entityId];
      if (!e1 || !e2) return false;
      const tangentCurveTypes = new Set([
        'CIRCLE',
        'ARC',
        'ELLIPSE',
        'ARC_OF_ELLIPSE',
        'PARABOLA',
        'ARC_OF_PARABOLA',
        'HYPERBOLA',
        'ARC_OF_HYPERBOLA',
        'BSPLINE',
      ]);
      const e1Curve = tangentCurveTypes.has(e1.type);
      const e2Curve = tangentCurveTypes.has(e2.type);
      return (
        (e1.type === 'LINE' && e2Curve) ||
        (e2.type === 'LINE' && e1Curve) ||
        (e1Curve && e2Curve)
      );
    },
    createTargets: (targets) => {
      return [
        { entityId: targets[0].entityId, subIndex: -1 },
        { entityId: targets[1].entityId, subIndex: -1 },
      ];
    },
  },
  {
    type: 'CONCENTRIC',
    label: '同心',
    tooltip: '約束兩圓形或圓弧圓心重疊',
    icon: <Circle className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      const e1 = ents[targets[0].entityId];
      const e2 = ents[targets[1].entityId];
      if (!e1 || !e2) return false;
      const centerCurveTypes = new Set([
        'CIRCLE',
        'ARC',
        'ELLIPSE',
        'ARC_OF_ELLIPSE',
        'HYPERBOLA',
        'ARC_OF_HYPERBOLA',
      ]);
      return centerCurveTypes.has(e1.type) && centerCurveTypes.has(e2.type);
    },
    createTargets: (targets) => {
      return [
        { entityId: targets[0].entityId, subIndex: 2 },
        { entityId: targets[1].entityId, subIndex: 2 },
      ];
    },
  },
  {
    type: 'EQUAL_LENGTH',
    label: '等長',
    tooltip: '約束兩條線段長度相等',
    icon: <Equal className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      return targets.every(
        (t) => isCurveTarget(t, ents) && ents[t.entityId]?.type === 'LINE'
      );
    },
    createTargets: (targets) => {
      return [
        { entityId: targets[0].entityId, subIndex: -1 },
        { entityId: targets[1].entityId, subIndex: -1 },
      ];
    },
  },
  {
    type: 'EQUAL_RADIUS',
    label: '等半徑',
    tooltip: '約束兩圓弧或圓形半徑相等',
    icon: <Minimize2 className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      const e1 = ents[targets[0].entityId];
      const e2 = ents[targets[1].entityId];
      if (!e1 || !e2) return false;
      return (
        (e1.type === 'CIRCLE' || e1.type === 'ARC') &&
        (e2.type === 'CIRCLE' || e2.type === 'ARC')
      );
    },
    createTargets: (targets) => {
      return [
        { entityId: targets[0].entityId, subIndex: -1 },
        { entityId: targets[1].entityId, subIndex: -1 },
      ];
    },
  },
  {
    type: 'POINT_ON_CURVE',
    label: '點在曲線上',
    tooltip: '約束點位於直線或圓弧/圓形上',
    icon: <Dot className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      const hasPt = targets.some((t) => isPointTarget(t, ents));
      const hasCurve = targets.some((t) => isCurveTarget(t, ents));
      return hasPt && hasCurve;
    },
    createTargets: (targets, ents) => {
      const pt = targets.find((t) => isPointTarget(t, ents));
      const curve = targets.find((t) => isCurveTarget(t, ents));
      if (pt && curve) {
        return [
          pt,
          { entityId: curve.entityId, subIndex: -1 },
        ];
      }
      return null;
    },
  },
  {
    type: 'MIDPOINT',
    label: '中點',
    tooltip: '約束點或圓心位於線段之中點',
    icon: <Dot className="w-4 h-4 stroke-[2.5] text-amber-400" />,
    canApply: (targets, ents) => {
      if (targets.length !== 2) return false;
      const hasPt = targets.some((t) => isPointTarget(t, ents));
      const hasLine = targets.some(
        (t) => isCurveTarget(t, ents) && ents[t.entityId]?.type === 'LINE'
      );
      return hasPt && hasLine;
    },
    createTargets: (targets, ents) => {
      const pt = targets.find((t) => isPointTarget(t, ents));
      const line = targets.find(
        (t) => isCurveTarget(t, ents) && ents[t.entityId]?.type === 'LINE'
      );
      if (pt && line) {
        return [
          pt,
          { entityId: line.entityId, subIndex: -1 },
        ];
      }
      return null;
    },
  },
  {
    type: 'SYMMETRIC',
    label: '對稱',
    tooltip: '約束兩圖元對第三條中心對稱線對稱',
    icon: <Split className="w-4 h-4 stroke-[2.5] text-cyan-400" />,
    canApply: (targets, ents) => {
      if (targets.length !== 3) return false;
      const lineIndices = targets
        .map((t, idx) => (ents[t.entityId]?.type === 'LINE' && (t.subIndex === -1 || t.subIndex === undefined || ents[t.entityId]?.isConstruction) ? idx : -1))
        .filter((idx) => idx >= 0);
      if (lineIndices.length === 0) return false;
      for (const symIdx of lineIndices) {
        const others = targets.filter((_, i) => i !== symIdx);
        if (others.every((t) => isPointTarget(t, ents))) return true;
        if (others.every((t) => isCurveTarget(t, ents) && ents[t.entityId]?.type === 'LINE')) return true;
      }
      return false;
    },
    createTargets: (targets, ents) => {
      if (targets.length !== 3) return null;
      let symIdx = targets.findIndex(
        (t) => ents[t.entityId]?.type === 'LINE' && ents[t.entityId]?.isConstruction
      );
      if (symIdx < 0) {
        symIdx = targets.findIndex(
          (t) => ents[t.entityId]?.type === 'LINE' && (t.subIndex === -1 || t.subIndex === undefined)
        );
      }
      if (symIdx < 0) symIdx = 2;
      const symLine = targets[symIdx];
      const others = targets.filter((_, i) => i !== symIdx);
      return [
        others[0],
        others[1],
        { entityId: symLine.entityId, subIndex: -1 },
      ];
    },
  },
  {
    type: 'FIXED',
    label: '固定',
    tooltip: '將選定之端點、圓心或線段固定錨定於目前位置',
    icon: <Anchor className="w-4 h-4 stroke-[2.5]" />,
    canApply: (targets) => targets.length >= 1 && targets.length <= 4,
    createTargets: (targets, ents) => {
      return targets.map((t) => {
        if (isPointTarget(t, ents)) {
          return { entityId: t.entityId, subIndex: t.subIndex ?? 0 };
        }
        return { entityId: t.entityId, subIndex: -1 };
      });
    },
  },
];
