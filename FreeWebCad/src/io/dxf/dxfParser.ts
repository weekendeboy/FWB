/**
 * DXF R12 / 2000 / 2004+ 進階向量圖元解析器
 * File: FreeWebCad/src/io/dxf/dxfParser.ts
 *
 * 支援解析：
 * - LINE, CIRCLE, ARC, POINT
 * - LWPOLYLINE, POLYLINE / VERTEX (含 Bulge 凸度圓弧推導)
 * - ELLIPSE: 解析中心點 (10/20)、主軸終點向量 (11/21)、短長軸比率 (40)、起訖弧度 (41/42)
 *   生成高精度 SketchEllipseEntity 或 SketchArcOfEllipseEntity
 * - SPLINE: 解析階數 (71)、控制點數 (73)、節點數 (72)、節點向量 (40)、控制點 (10/20)、權重 (41)
 *   生成標準高精度 SketchBSplineEntity (零資訊損失)
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPointEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';
import { autoRepairMissingCoincidences } from '../../utils/sketchAutoHeal';

export interface ParsedDxfResult {
  entities: SketchEntity[];
  layers: string[];
  constraints?: SketchConstraint[];
}

export interface DxfParseOptions {
  autoMergeCoincidences?: boolean;
  maxGap?: number;
}

interface DxfGroup {
  code: number;
  value: string;
}

interface PolyVertex {
  x: number;
  y: number;
  bulge: number;
}

/**
 * 依據 DXF 頂點凸度 (Bulge = tan(θ/4)) 推導直線或逆時針圓弧
 */
export function bulgeToArcOrLine(
  p1: Point2D,
  p2: Point2D,
  bulge: number,
  baseId: string
): SketchLineEntity | SketchArcEntity | null {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chordLen = Math.hypot(dx, dy);

  if (chordLen < 1e-6) {
    return null;
  }

  if (Math.abs(bulge) <= 1e-5) {
    return {
      id: baseId,
      type: 'LINE',
      isConstruction: false,
      start: { x: p1.x, y: p1.y },
      end: { x: p2.x, y: p2.y },
    };
  }

  const b = bulge;
  const radius = (chordLen / 2) * ((1 + b * b) / (2 * Math.abs(b)));
  const d = (chordLen / 2) * ((1 - b * b) / (2 * b));

  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;

  const nx = -dy / chordLen;
  const ny = dx / chordLen;

  const cx = mx + d * nx;
  const cy = my + d * ny;

  const theta1 = Math.atan2(p1.y - cy, p1.x - cx);
  const theta2 = Math.atan2(p2.y - cy, p2.x - cx);

  const normalizeAngle = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

  let startAngle: number;
  let endAngle: number;

  if (b > 0) {
    startAngle = normalizeAngle(theta1);
    endAngle = normalizeAngle(theta2);
  } else {
    startAngle = normalizeAngle(theta2);
    endAngle = normalizeAngle(theta1);
  }

  return {
    id: baseId,
    type: 'ARC',
    isConstruction: false,
    center: { x: cx, y: cy },
    radius,
    startAngle,
    endAngle,
  };
}

export class DxfParser {
  /**
   * 解析 DXF 字串並提取草圖實體與圖層資訊
   */
  public static parse(dxfText: string, options?: DxfParseOptions): ParsedDxfResult {
    const rawLines = dxfText.split(/\r?\n/);
    const groups: DxfGroup[] = [];

    // 1. 拆解 Group Code 與 Value 成對組合
    for (let i = 0; i < rawLines.length - 1; i += 2) {
      const codeStr = rawLines[i].trim();
      if (!codeStr) continue;
      const code = parseInt(codeStr, 10);
      if (isNaN(code)) continue;
      const value = rawLines[i + 1] ? rawLines[i + 1].trim() : '';
      groups.push({ code, value });
    }

    const entities: SketchEntity[] = [];
    const layersSet = new Set<string>();

    let inEntities = false;
    let currentEntity: {
      type: string;
      props: Record<number, string[]>;
      rawGroups: DxfGroup[];
    } | null = null;

    let activePolyline: {
      layer: string;
      isClosed: boolean;
      vertices: PolyVertex[];
    } | null = null;

    const commitVertex = () => {
      if (!currentEntity || currentEntity.type !== 'VERTEX' || !activePolyline) return;
      const x = parseFloat(currentEntity.props[10]?.[0] || '0') || 0;
      const y = parseFloat(currentEntity.props[20]?.[0] || '0') || 0;
      const bulge = parseFloat(currentEntity.props[42]?.[0] || '0') || 0;
      activePolyline.vertices.push({ x, y, bulge });
      currentEntity = null;
    };

    const processPolylineVertices = (
      vertices: PolyVertex[],
      isClosed: boolean,
      polyId: string
    ): (SketchLineEntity | SketchArcEntity)[] => {
      const segs: (SketchLineEntity | SketchArcEntity)[] = [];
      const n = vertices.length;
      if (n < 2) return segs;

      const count = isClosed ? n : n - 1;
      for (let j = 0; j < count; j++) {
        const v1 = vertices[j];
        const v2 = vertices[(j + 1) % n];
        const segId = `${polyId}-seg-${j}`;
        const ent = bulgeToArcOrLine(v1, v2, v1.bulge, segId);
        if (ent) segs.push(ent);
      }
      return segs;
    };

    const commitPolyline = () => {
      if (!activePolyline) return;
      const polyId = `dxf-poly-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      layersSet.add(activePolyline.layer);
      const segs = processPolylineVertices(
        activePolyline.vertices,
        activePolyline.isClosed,
        polyId
      );
      entities.push(...segs);
      activePolyline = null;
    };

    const commitCurrentEntity = () => {
      if (!currentEntity) return;

      const { type, props, rawGroups } = currentEntity;
      const id = `dxf-${type.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const layer = props[8]?.[0] || '0';
      layersSet.add(layer);

      const getFloat = (code: number, defaultValue = 0): number => {
        const val = props[code]?.[0];
        return val ? parseFloat(val) || defaultValue : defaultValue;
      };

      if (type === 'LINE') {
        const lineEnt: SketchLineEntity = {
          id,
          type: 'LINE',
          isConstruction: false,
          start: { x: getFloat(10), y: getFloat(20) },
          end: { x: getFloat(11), y: getFloat(21) },
        };
        entities.push(lineEnt);
      } else if (type === 'CIRCLE') {
        const circleEnt: SketchCircleEntity = {
          id,
          type: 'CIRCLE',
          isConstruction: false,
          center: { x: getFloat(10), y: getFloat(20) },
          radius: Math.abs(getFloat(40, 1)),
        };
        entities.push(circleEnt);
      } else if (type === 'ARC') {
        const cx = getFloat(10);
        const cy = getFloat(20);
        const radius = Math.abs(getFloat(40, 1));
        const startDeg = getFloat(50, 0);
        const endDeg = getFloat(51, 360);

        const startRad = (startDeg * Math.PI) / 180;
        const endRad = (endDeg * Math.PI) / 180;

        const arcEnt: SketchArcEntity = {
          id,
          type: 'ARC',
          isConstruction: false,
          center: { x: cx, y: cy },
          radius,
          startAngle: startRad,
          endAngle: endRad,
        };
        entities.push(arcEnt);
      } else if (type === 'POINT') {
        const pointEnt: SketchPointEntity = {
          id,
          type: 'POINT',
          isConstruction: false,
          position: { x: getFloat(10), y: getFloat(20) },
        };
        entities.push(pointEnt);
      } else if (type === 'ELLIPSE') {
        const cx = getFloat(10);
        const cy = getFloat(20);
        const mx = getFloat(11);
        const my = getFloat(21);
        const majorRadius = Math.hypot(mx, my);
        const ratio = Math.abs(getFloat(40, 1));
        const minorRadius = Math.max(1e-4, majorRadius * ratio);
        let rotation = Math.atan2(my, mx);
        if (rotation < 0) rotation += 2 * Math.PI;

        const startParam = getFloat(41, 0);
        const endParam = getFloat(42, 2 * Math.PI);

        const isFull =
          Math.abs(endParam - startParam) >= 2 * Math.PI - 1e-4 ||
          (Math.abs(startParam) < 1e-6 && Math.abs(endParam) < 1e-6);

        if (isFull) {
          const elEnt: SketchEllipseEntity = {
            id,
            type: 'ELLIPSE',
            isConstruction: false,
            center: { x: cx, y: cy },
            majorRadius,
            minorRadius,
            rotation,
          };
          entities.push(elEnt);
        } else {
          const elArcEnt: SketchArcOfEllipseEntity = {
            id,
            type: 'ARC_OF_ELLIPSE',
            isConstruction: false,
            center: { x: cx, y: cy },
            majorRadius,
            minorRadius,
            rotation,
            startAngle: startParam,
            endAngle: endParam,
          };
          entities.push(elArcEnt);
        }
      } else if (type === 'SPLINE') {
        const flags = parseInt(props[70]?.[0] || '0', 10);
        const degree = parseInt(props[71]?.[0] || '3', 10);
        const isPeriodic = (flags & 2) !== 0;

        // 收集控制點 (10/20)、節點 (40) 與權重 (41)
        const knots: number[] = [];
        const poles: Point2D[] = [];
        const weights: number[] = [];

        let curPoleX: number | null = null;
        for (const g of rawGroups) {
          if (g.code === 40) {
            knots.push(parseFloat(g.value) || 0);
          } else if (g.code === 10) {
            curPoleX = parseFloat(g.value) || 0;
          } else if (g.code === 20 && curPoleX !== null) {
            poles.push({ x: curPoleX, y: parseFloat(g.value) || 0 });
            curPoleX = null;
          } else if (g.code === 41) {
            weights.push(parseFloat(g.value) || 1.0);
          }
        }

        if (poles.length >= 2) {
          const bspEnt: SketchBSplineEntity = {
            id,
            type: 'BSPLINE',
            isConstruction: false,
            degree,
            poles,
            knots: knots.length > 0 ? knots : undefined,
            weights: weights.length === poles.length ? weights : undefined,
            periodic: isPeriodic,
          };
          entities.push(bspEnt);
        }
      } else if (type === 'LWPOLYLINE') {
        const vertices: PolyVertex[] = [];
        let curV: PolyVertex | null = null;

        for (const g of rawGroups) {
          if (g.code === 10) {
            curV = { x: parseFloat(g.value) || 0, y: 0, bulge: 0 };
            vertices.push(curV);
          } else if (g.code === 20 && curV) {
            curV.y = parseFloat(g.value) || 0;
          } else if (g.code === 42 && curV) {
            curV.bulge = parseFloat(g.value) || 0;
          }
        }

        const flags = parseInt(props[70]?.[0] || '0', 10);
        const isClosed = (flags & 1) === 1;

        const segs = processPolylineVertices(vertices, isClosed, id);
        entities.push(...segs);
      }

      currentEntity = null;
    };

    // 2. 狀態機解析 DXF Groups
    for (let i = 0; i < groups.length; i++) {
      const { code, value } = groups[i];

      if (code === 0 && value === 'SECTION') {
        const nextGroup = groups[i + 1];
        if (nextGroup && nextGroup.code === 2 && nextGroup.value === 'ENTITIES') {
          inEntities = true;
          i++;
        }
      } else if (code === 0 && value === 'ENDSEC') {
        if (inEntities) {
          commitPolyline();
          commitCurrentEntity();
          inEntities = false;
        }
      } else if (inEntities) {
        if (code === 0) {
          const entType = value.toUpperCase();

          if (entType === 'VERTEX' && activePolyline) {
            commitVertex();
            currentEntity = {
              type: 'VERTEX',
              props: {},
              rawGroups: [],
            };
          } else if (entType === 'SEQEND') {
            commitVertex();
            commitPolyline();
          } else if (entType === 'POLYLINE') {
            commitVertex();
            commitPolyline();
            commitCurrentEntity();
            activePolyline = {
              layer: '0',
              isClosed: false,
              vertices: [],
            };
          } else {
            commitVertex();
            commitPolyline();
            commitCurrentEntity();

            currentEntity = {
              type: entType,
              props: {},
              rawGroups: [],
            };
          }
        } else if (currentEntity) {
          if (!currentEntity.props[code]) {
            currentEntity.props[code] = [];
          }
          currentEntity.props[code].push(value);
          currentEntity.rawGroups.push({ code, value });

          if (currentEntity.type === 'VERTEX' && code === 8 && activePolyline) {
            activePolyline.layer = value;
          }
        } else if (activePolyline) {
          if (code === 8) {
            activePolyline.layer = value;
          } else if (code === 70) {
            const flags = parseInt(value, 10);
            activePolyline.isClosed = (flags & 1) === 1;
          }
        }
      }
    }

    commitVertex();
    commitPolyline();
    commitCurrentEntity();

    // 3. 自動幾何端點縫合選項 (可選)
    if (options?.autoMergeCoincidences && entities.length > 0) {
      const entMap: Record<string, SketchEntity> = {};
      for (const ent of entities) {
        entMap[ent.id] = ent;
      }
      const repair = autoRepairMissingCoincidences(entMap, {}, options.maxGap ?? 0.05);
      return {
        entities: Object.values(repair.updatedEntities),
        layers: Array.from(layersSet),
        constraints: repair.newConstraints,
      };
    }

    return {
      entities,
      layers: Array.from(layersSet),
    };
  }
}
