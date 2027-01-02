import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { generateCenterRectangle } from '../../viewport/generators/centerRectangleGenerator';
import type {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchConstraint,
} from '../../types/sketch';

/**
 * 複現與回歸測試：
 * 矩形 42.07 × 30.05 旁加未約束圓 R8.41 (39.67, 25.96)
 * 當草圖僅有 1 個寬度驅動尺寸並修改 42.07 → 80 或 42.07 → 50 時：
 * - 未約束圓半徑 (8.41) 與圓心 (39.67, 25.96) 必須保持不變
 * - 矩形高度 (30.05) 必須保持不變
 * - 不得將單一尺寸變更當成全草圖等比縮放
 */
function buildRectWithFreeCircle(
  widthDimType: 'DISTANCE' | 'DISTANCE_X',
  widthTargetLine: 'r-bot' | 'r-top',
  anchorOrigin: boolean,
  offsetX = 0,
  offsetY = 0
): {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
} {
  const W = 42.07;
  const H = 30.05;
  const entities: Record<string, SketchEntity> = {
    'r-bot': {
      id: 'r-bot',
      type: 'LINE',
      start: { x: offsetX, y: offsetY },
      end: { x: offsetX + W, y: offsetY },
      isConstruction: false,
    },
    'r-right': {
      id: 'r-right',
      type: 'LINE',
      start: { x: offsetX + W, y: offsetY },
      end: { x: offsetX + W, y: offsetY + H },
      isConstruction: false,
    },
    'r-top': {
      id: 'r-top',
      type: 'LINE',
      start: { x: offsetX + W, y: offsetY + H },
      end: { x: offsetX, y: offsetY + H },
      isConstruction: false,
    },
    'r-left': {
      id: 'r-left',
      type: 'LINE',
      start: { x: offsetX, y: offsetY + H },
      end: { x: offsetX, y: offsetY },
      isConstruction: false,
    },
    'c-free': {
      id: 'c-free',
      type: 'CIRCLE',
      center: { x: 39.67, y: 25.96 },
      radius: 8.41,
      isConstruction: false,
    },
  };

  const constraints: Record<string, SketchConstraint> = {
    'c-coinc-1': {
      id: 'c-coinc-1',
      type: 'COINCIDENT',
      targets: [
        { entityId: 'r-bot', subIndex: 1 },
        { entityId: 'r-right', subIndex: 0 },
      ],
      isDriving: true,
    },
    'c-coinc-2': {
      id: 'c-coinc-2',
      type: 'COINCIDENT',
      targets: [
        { entityId: 'r-right', subIndex: 1 },
        { entityId: 'r-top', subIndex: 0 },
      ],
      isDriving: true,
    },
    'c-coinc-3': {
      id: 'c-coinc-3',
      type: 'COINCIDENT',
      targets: [
        { entityId: 'r-top', subIndex: 1 },
        { entityId: 'r-left', subIndex: 0 },
      ],
      isDriving: true,
    },
    'c-coinc-4': {
      id: 'c-coinc-4',
      type: 'COINCIDENT',
      targets: [
        { entityId: 'r-left', subIndex: 1 },
        { entityId: 'r-bot', subIndex: 0 },
      ],
      isDriving: true,
    },
    'c-h-bot': {
      id: 'c-h-bot',
      type: 'HORIZONTAL',
      targets: [{ entityId: 'r-bot', subIndex: -1 }],
      isDriving: true,
    },
    'c-h-top': {
      id: 'c-h-top',
      type: 'HORIZONTAL',
      targets: [{ entityId: 'r-top', subIndex: -1 }],
      isDriving: true,
    },
    'c-v-right': {
      id: 'c-v-right',
      type: 'VERTICAL',
      targets: [{ entityId: 'r-right', subIndex: -1 }],
      isDriving: true,
    },
    'c-v-left': {
      id: 'c-v-left',
      type: 'VERTICAL',
      targets: [{ entityId: 'r-left', subIndex: -1 }],
      isDriving: true,
    },
    'c-dim-w':
      widthDimType === 'DISTANCE'
        ? {
            id: 'c-dim-w',
            type: 'DISTANCE',
            targets: [{ entityId: widthTargetLine }],
            value: W,
            isDriving: true,
          }
        : {
            id: 'c-dim-w',
            type: 'DISTANCE_X',
            targets: [
              { entityId: widthTargetLine, subIndex: 0 },
              { entityId: widthTargetLine, subIndex: 1 },
            ],
            value: W,
            isDriving: true,
          },
  };

  if (anchorOrigin) {
    constraints['c-fix-origin'] = {
      id: 'c-fix-origin',
      type: 'COINCIDENT',
      targets: [
        { entityId: 'r-bot', subIndex: 0 },
        { entityId: 'origin', subIndex: 0 },
      ],
      isDriving: true,
    };
  }

  return { entities, constraints };
}

function measureRectAndCircle(entities: Record<string, SketchEntity>) {
  const bot = entities['r-bot'] as SketchLineEntity;
  const right = entities['r-right'] as SketchLineEntity;
  const circ = entities['c-free'] as SketchCircleEntity;
  return {
    width: Math.hypot(bot.end.x - bot.start.x, bot.end.y - bot.start.y),
    height: Math.hypot(right.end.x - right.start.x, right.end.y - right.start.y),
    circleRadius: circ.radius,
    circleCenterX: circ.center.x,
    circleCenterY: circ.center.y,
    leftX: Math.min(bot.start.x, bot.end.x),
    rightX: Math.max(bot.start.x, bot.end.x),
  };
}

describe('Dimension edit anchoring regression (no unintended global scaling)', () => {
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    solver = new PlaneGCSSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  for (const dimType of ['DISTANCE', 'DISTANCE_X'] as const) {
    for (const targetLine of ['r-bot', 'r-top'] as const) {
      for (const anchorOrigin of [false, true] as const) {
        it(`PlaneGCSSolver: ${dimType} on ${targetLine} (originAnchor=${anchorOrigin}) 42.07 -> 80 -> 50 keeps height and free circle unchanged`, () => {
          const { entities, constraints } = buildRectWithFreeCircle(dimType, targetLine, anchorOrigin);

          // 42.07 -> 80
          const c80 = {
            ...constraints,
            'c-dim-w': { ...constraints['c-dim-w'], value: 80 },
          };
          const res80 = solver.solve(entities, c80);
          expect(res80.status).not.toBe('FAILED');
          expect(res80.conflictingConstraints).toHaveLength(0);
          const m80 = measureRectAndCircle(res80.entities);
          expect(m80.width).toBeCloseTo(80, 2);
          expect(m80.height).toBeCloseTo(30.05, 2);
          expect(m80.circleRadius).toBeCloseTo(8.41, 2);
          expect(m80.circleCenterX).toBeCloseTo(39.67, 2);
          expect(m80.circleCenterY).toBeCloseTo(25.96, 2);

          // 42.07 -> 50
          const c50 = {
            ...constraints,
            'c-dim-w': { ...constraints['c-dim-w'], value: 50 },
          };
          const res50 = solver.solve(entities, c50);
          expect(res50.status).not.toBe('FAILED');
          expect(res50.conflictingConstraints).toHaveLength(0);
          const m50 = measureRectAndCircle(res50.entities);
          expect(m50.width).toBeCloseTo(50, 2);
          expect(m50.height).toBeCloseTo(30.05, 2);
          expect(m50.circleRadius).toBeCloseTo(8.41, 2);
          expect(m50.circleCenterX).toBeCloseTo(39.67, 2);
          expect(m50.circleCenterY).toBeCloseTo(25.96, 2);

          // 80 -> 50 (from previous solved state)
          const res80to50 = solver.solve(res80.entities, c50);
          expect(res80to50.status).not.toBe('FAILED');
          expect(res80to50.conflictingConstraints).toHaveLength(0);
          const m80to50 = measureRectAndCircle(res80to50.entities);
          expect(m80to50.width).toBeCloseTo(50, 2);
          expect(m80to50.height).toBeCloseTo(30.05, 2);
          expect(m80to50.circleRadius).toBeCloseTo(8.41, 2);
          expect(m80to50.circleCenterX).toBeCloseTo(39.67, 2);
          expect(m80to50.circleCenterY).toBeCloseTo(25.96, 2);
        });
      }
    }
  }

  it('PlaneGCSSolver: offset corner rectangle (10, 5) + free circle keeps height and circle unchanged', () => {
    const { entities, constraints } = buildRectWithFreeCircle('DISTANCE', 'r-bot', false, 10, 5);
    const res80 = solver.solve(entities, {
      ...constraints,
      'c-dim-w': { ...constraints['c-dim-w'], value: 80 },
    });
    expect(res80.status).not.toBe('FAILED');
    expect(res80.conflictingConstraints).toHaveLength(0);
    const m80 = measureRectAndCircle(res80.entities);
    expect(m80.width).toBeCloseTo(80, 2);
    expect(m80.height).toBeCloseTo(30.05, 2);
    expect(m80.circleRadius).toBeCloseTo(8.41, 2);
    expect(m80.circleCenterX).toBeCloseTo(39.67, 2);
    expect(m80.circleCenterY).toBeCloseTo(25.96, 2);
  });

  it('PlaneGCSSolver: center rectangle 42.07x30.05 + free circle keeps height and circle unchanged', () => {
    const W = 42.07;
    const H = 30.05;
    const crect = generateCenterRectangle({ x: 0, y: 0 }, { x: W / 2, y: H / 2 }, { prefix: 'cr' });
    const entities: Record<string, SketchEntity> = {
      'c-free': {
        id: 'c-free',
        type: 'CIRCLE',
        center: { x: 39.67, y: 25.96 },
        radius: 8.41,
        isConstruction: false,
      },
    };
    for (const e of crect.entities) entities[e.id] = e;
    const constraints: Record<string, SketchConstraint> = {
      'c-dim-w': {
        id: 'c-dim-w',
        type: 'DISTANCE',
        targets: [{ entityId: crect.lines[0].id }],
        value: 80,
        isDriving: true,
      },
    };
    for (const c of crect.constraints) constraints[c.id] = c;

    const res = solver.solve(entities, constraints);
    expect(res.status).not.toBe('FAILED');
    expect(res.conflictingConstraints).toHaveLength(0);
    const bot = res.entities[crect.lines[0].id] as SketchLineEntity;
    const right = res.entities[crect.lines[1].id] as SketchLineEntity;
    const circ = res.entities['c-free'] as SketchCircleEntity;
    expect(Math.hypot(bot.end.x - bot.start.x, bot.end.y - bot.start.y)).toBeCloseTo(80, 2);
    expect(Math.hypot(right.end.x - right.start.x, right.end.y - right.start.y)).toBeCloseTo(H, 2);
    expect(circ.radius).toBeCloseTo(8.41, 2);
    expect(circ.center.x).toBeCloseTo(39.67, 2);
    expect(circ.center.y).toBeCloseTo(25.96, 2);
  });

  it('PlaneGCSSolver: single circle DIAMETER edit keeps its center fixed', () => {
    const entities: Record<string, SketchEntity> = {
      c1: { id: 'c1', type: 'CIRCLE', center: { x: 39.67, y: 25.96 }, radius: 8.41, isConstruction: false },
    };
    const constraints: Record<string, SketchConstraint> = {
      d1: { id: 'd1', type: 'DIAMETER', targets: [{ entityId: 'c1' }], value: 30, isDriving: true },
    };
    const res = solver.solve(entities, constraints);
    expect(res.status).not.toBe('FAILED');
    expect(res.conflictingConstraints).toHaveLength(0);
    const c1 = res.entities['c1'] as SketchCircleEntity;
    expect(c1.radius).toBeCloseTo(15, 2);
    expect(c1.center.x).toBeCloseTo(39.67, 2);
    expect(c1.center.y).toBeCloseTo(25.96, 2);
  });
});
