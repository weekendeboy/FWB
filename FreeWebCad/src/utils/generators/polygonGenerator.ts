/**
 * 2D 正多邊形與圓角矩形草圖圖元與約束生成器
 * File: FreeWebCad/src/utils/generators/polygonGenerator.ts
 *
 * 職責：
 * 1. generateRegularPolygon: 支援 N = 3..32，內接 (INSCRIBED) 與外切 (CIRCUMSCRIBED)，自動生成等長、切線/點在線上約束。
 * 2. generateRoundedRectangle: 生成 4 條 LINE + 4 條 ARC，並建立 8 端點重合、2 水平 2 垂直、8 切線與 3 等半徑約束。
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchPointEntity,
  SketchArcEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';

/**
 * 正多邊形幾何與約束生成器 (N = 3..32，支援內接 INSCRIBED 與外切 CIRCUMSCRIBED)
 */
export function generateRegularPolygon(
  center: Point2D,
  radiusPoint: Point2D,
  sides: number,
  mode: 'INSCRIBED' | 'CIRCUMSCRIBED' = 'INSCRIBED',
  isConstruction = false
): {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
  lines: SketchLineEntity[];
  centerPt: SketchPointEntity;
  refCircle: SketchCircleEntity;
} {
  const N = Math.max(3, Math.min(32, Math.round(sides)));
  const C = center;
  const pt = radiusPoint;
  const R = Math.hypot(pt.x - C.x, pt.y - C.y);
  const theta0 = Math.atan2(pt.y - C.y, pt.x - C.x);
  const Rv = mode === 'CIRCUMSCRIBED' ? R / Math.cos(Math.PI / N) : R;
  const startAngle = mode === 'CIRCUMSCRIBED' ? theta0 - Math.PI / N : theta0;

  const vertices: Point2D[] = [];
  for (let i = 0; i < N; i++) {
    const a = startAngle + (2 * Math.PI * i) / N;
    vertices.push({
      x: C.x + Rv * Math.cos(a),
      y: C.y + Rv * Math.sin(a),
    });
  }

  const lines: SketchLineEntity[] = [];
  for (let i = 0; i < N; i++) {
    const nextI = (i + 1) % N;
    lines.push({
      id: `poly-line-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'LINE',
      start: vertices[i],
      end: vertices[nextI],
      isConstruction,
    });
  }

  const centerPt: SketchPointEntity = {
    id: `poly-center-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type: 'POINT',
    position: { ...C },
    isConstruction: true,
  };

  const refCircle: SketchCircleEntity = {
    id: `poly-circle-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type: 'CIRCLE',
    center: { ...C },
    radius: R,
    isConstruction: true,
  };

  const polyConstraints: SketchConstraint[] = [
    {
      id: `c-poly-center-coinc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: centerPt.id, subIndex: 0 },
        { entityId: refCircle.id, subIndex: 2 },
      ],
      isDriving: true,
    },
  ];

  for (let i = 0; i < N; i++) {
    const nextI = (i + 1) % N;
    polyConstraints.push({
      id: `c-poly-coinc-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: lines[i].id, subIndex: 1 },
        { entityId: lines[nextI].id, subIndex: 0 },
      ],
      isDriving: true,
    });

    if (mode === 'INSCRIBED') {
      polyConstraints.push({
        id: `c-poly-poc-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: lines[i].id, subIndex: 0 },
          { entityId: refCircle.id, subIndex: -1 },
        ],
        isDriving: true,
      });
    } else {
      polyConstraints.push({
        id: `c-poly-tan-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'TANGENT',
        targets: [
          { entityId: lines[i].id, subIndex: -1 },
          { entityId: refCircle.id, subIndex: -1 },
        ],
        isDriving: true,
      });
    }
  }

  // 等長約束：INSCRIBED 下需 N-1 條；CIRCUMSCRIBED 下當 N=4 時因外切四邊形滿足 Pitot 定理 (s0 + s2 = s1 + s3)，
  // 第 4 條邊長必然等於前三邊，若再加上第三條等長會產生冗餘，故 N=4 時僅需 2 條等長約束
  const eqLenCount = mode === 'CIRCUMSCRIBED' && N === 4 ? N - 2 : N - 1;
  for (let i = 1; i <= eqLenCount; i++) {
    polyConstraints.push({
      id: `c-poly-eqlen-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'EQUAL_LENGTH',
      targets: [
        { entityId: lines[0].id, subIndex: -1 },
        { entityId: lines[i].id, subIndex: -1 },
      ],
      isDriving: true,
    });
  }

  // 對外切 4 邊形 (CIRCUMSCRIBED N=4)，菱形機構具備 1 個剪切自由度，加入正交約束鎖定為正方形 (90°)
  if (mode === 'CIRCUMSCRIBED' && N === 4) {
    polyConstraints.push({
      id: `c-poly-perp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'PERPENDICULAR',
      targets: [
        { entityId: lines[0].id, subIndex: -1 },
        { entityId: lines[1].id, subIndex: -1 },
      ],
      isDriving: true,
    });
  }

  return {
    entities: [...lines, centerPt, refCircle],
    constraints: polyConstraints,
    lines,
    centerPt,
    refCircle,
  };
}

/**
 * 依據兩對角頂點與角隅半徑構建圓角矩形 (Rounded Rectangle)
 * 產生 4 條 LINE + 4 條四分之一圓 ARC，並建立：
 * - 8 個端點 COINCIDENT 閉合約束
 * - 2 條 HORIZONTAL、2 條 VERTICAL
 * - 8 個端點切點 TANGENT 約束
 * - 3 條 EQUAL_RADIUS (4 個圓角等半徑) 與 1 條 DISTANCE (半徑驅動)
 */
export function generateRoundedRectangle(
  p1: Point2D,
  p2: Point2D,
  cornerRadius: number,
  prefix = 'rrect'
): {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
  lines: SketchLineEntity[];
  arcs: SketchArcEntity[];
} {
  const xMin = Math.min(p1.x, p2.x);
  const xMax = Math.max(p1.x, p2.x);
  const yMin = Math.min(p1.y, p2.y);
  const yMax = Math.max(p1.y, p2.y);

  const w = xMax - xMin;
  const h = yMax - yMin;
  const maxR = Math.min(w, h) / 2 - 0.01;
  const r = Math.max(0.1, Math.min(cornerRadius, maxR > 0.1 ? maxR : 0.1));

  const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  // 4 個角隅圓心
  const cBL: Point2D = { x: xMin + r, y: yMin + r };
  const cBR: Point2D = { x: xMax - r, y: yMin + r };
  const cTR: Point2D = { x: xMax - r, y: yMax - r };
  const cTL: Point2D = { x: xMin + r, y: yMax - r };

  // 4 條邊線 (逆時針方向)
  // 底邊: (xMin + r, yMin) -> (xMax - r, yMin)
  const bottomLine: SketchLineEntity = {
    id: `${prefix}-line-bot-${idSuffix}`,
    type: 'LINE',
    start: { x: xMin + r, y: yMin },
    end: { x: xMax - r, y: yMin },
    isConstruction: false,
  };
  // 右邊: (xMax, yMin + r) -> (xMax, yMax - r)
  const rightLine: SketchLineEntity = {
    id: `${prefix}-line-right-${idSuffix}`,
    type: 'LINE',
    start: { x: xMax, y: yMin + r },
    end: { x: xMax, y: yMax - r },
    isConstruction: false,
  };
  // 頂邊: (xMax - r, yMax) -> (xMin + r, yMax)
  const topLine: SketchLineEntity = {
    id: `${prefix}-line-top-${idSuffix}`,
    type: 'LINE',
    start: { x: xMax - r, y: yMax },
    end: { x: xMin + r, y: yMax },
    isConstruction: false,
  };
  // 左邊: (xMin, yMax - r) -> (xMin, yMin + r)
  const leftLine: SketchLineEntity = {
    id: `${prefix}-line-left-${idSuffix}`,
    type: 'LINE',
    start: { x: xMin, y: yMax - r },
    end: { x: xMin, y: yMin + r },
    isConstruction: false,
  };

  // 4 段角隅圓弧 (逆時針 CCW，0 為 +X，π/2 為 +Y)
  // 右下角 BR: 從 -π/2 (底) 到 0 (右)
  const arcBR: SketchArcEntity = {
    id: `${prefix}-arc-br-${idSuffix}`,
    type: 'ARC',
    center: cBR,
    radius: r,
    startAngle: -Math.PI / 2,
    endAngle: 0,
    isConstruction: false,
  };
  // 右上角 TR: 從 0 (右) 到 π/2 (頂)
  const arcTR: SketchArcEntity = {
    id: `${prefix}-arc-tr-${idSuffix}`,
    type: 'ARC',
    center: cTR,
    radius: r,
    startAngle: 0,
    endAngle: Math.PI / 2,
    isConstruction: false,
  };
  // 左上角 TL: 從 π/2 (頂) 到 π (左)
  const arcTL: SketchArcEntity = {
    id: `${prefix}-arc-tl-${idSuffix}`,
    type: 'ARC',
    center: cTL,
    radius: r,
    startAngle: Math.PI / 2,
    endAngle: Math.PI,
    isConstruction: false,
  };
  // 左下角 BL: 從 π (左) 到 3π/2 (底)
  const arcBL: SketchArcEntity = {
    id: `${prefix}-arc-bl-${idSuffix}`,
    type: 'ARC',
    center: cBL,
    radius: r,
    startAngle: Math.PI,
    endAngle: (3 * Math.PI) / 2,
    isConstruction: false,
  };

  const lines = [bottomLine, rightLine, topLine, leftLine];
  const arcs = [arcBR, arcTR, arcTL, arcBL];

  const constraints: SketchConstraint[] = [
    // 8 個端點重合 (閉合迴路)
    {
      id: `c-coinc-b-br-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: bottomLine.id, subIndex: 1 }, { entityId: arcBR.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-coinc-br-r-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: arcBR.id, subIndex: 1 }, { entityId: rightLine.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-coinc-r-tr-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: rightLine.id, subIndex: 1 }, { entityId: arcTR.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-coinc-tr-t-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: arcTR.id, subIndex: 1 }, { entityId: topLine.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-coinc-t-tl-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: topLine.id, subIndex: 1 }, { entityId: arcTL.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-coinc-tl-l-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: arcTL.id, subIndex: 1 }, { entityId: leftLine.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-coinc-l-bl-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: leftLine.id, subIndex: 1 }, { entityId: arcBL.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-coinc-bl-b-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [{ entityId: arcBL.id, subIndex: 1 }, { entityId: bottomLine.id, subIndex: 0 }],
      isDriving: true,
    },

    // 2 條水平、2 條垂直
    {
      id: `c-horiz-bot-${idSuffix}`,
      type: 'HORIZONTAL',
      targets: [{ entityId: bottomLine.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-horiz-top-${idSuffix}`,
      type: 'HORIZONTAL',
      targets: [{ entityId: topLine.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-vert-right-${idSuffix}`,
      type: 'VERTICAL',
      targets: [{ entityId: rightLine.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-vert-left-${idSuffix}`,
      type: 'VERTICAL',
      targets: [{ entityId: leftLine.id, subIndex: -1 }],
      isDriving: true,
    },

    // 8 個相切約束
    {
      id: `c-tan-b-br-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: bottomLine.id, subIndex: 1 }, { entityId: arcBR.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-tan-br-r-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: rightLine.id, subIndex: 0 }, { entityId: arcBR.id, subIndex: 1 }],
      isDriving: true,
    },
    {
      id: `c-tan-r-tr-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: rightLine.id, subIndex: 1 }, { entityId: arcTR.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-tan-tr-t-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: topLine.id, subIndex: 0 }, { entityId: arcTR.id, subIndex: 1 }],
      isDriving: true,
    },
    {
      id: `c-tan-t-tl-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: topLine.id, subIndex: 1 }, { entityId: arcTL.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-tan-tl-l-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: leftLine.id, subIndex: 0 }, { entityId: arcTL.id, subIndex: 1 }],
      isDriving: true,
    },
    {
      id: `c-tan-l-bl-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: leftLine.id, subIndex: 1 }, { entityId: arcBL.id, subIndex: 0 }],
      isDriving: true,
    },
    {
      id: `c-tan-bl-b-${idSuffix}`,
      type: 'TANGENT',
      targets: [{ entityId: bottomLine.id, subIndex: 0 }, { entityId: arcBL.id, subIndex: 1 }],
      isDriving: true,
    },

    // 3 條等半徑 (4 角隅半徑相等)
    {
      id: `c-eqrad-br-tr-${idSuffix}`,
      type: 'EQUAL_RADIUS',
      targets: [{ entityId: arcBR.id, subIndex: -1 }, { entityId: arcTR.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-eqrad-tr-tl-${idSuffix}`,
      type: 'EQUAL_RADIUS',
      targets: [{ entityId: arcTR.id, subIndex: -1 }, { entityId: arcTL.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-eqrad-tl-bl-${idSuffix}`,
      type: 'EQUAL_RADIUS',
      targets: [{ entityId: arcTL.id, subIndex: -1 }, { entityId: arcBL.id, subIndex: -1 }],
      isDriving: true,
    },

    // 1 條圓角半徑尺寸驅動約束
    {
      id: `c-dist-radius-${idSuffix}`,
      type: 'DISTANCE',
      targets: [{ entityId: arcBR.id, subIndex: -1 }],
      value: r,
      isDriving: true,
    },
  ];

  return {
    entities: [...lines, ...arcs],
    constraints,
    lines,
    arcs,
  };
}
