import { describe, it, expect } from 'vitest';
import { executePowerTrim, splitEntityByOtherEntities } from '../tools/PowerTrimTool';
import { ExtendSplitTool } from '../tools/ExtendSplitTool';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../types/sketch';
import { PlaneGCSSolver } from '../../workers/sketch/PlaneGCSSolver';

describe('PowerTrimTool (ARC/CIRCLE 交點裁切與約束遷移)', () => {
  it('應正確支援 ARC vs ARC 交點分割與裁切', () => {
    // 兩個相交於 (0, 8) 與 (0, -8) 的圓弧 (R = 10, 圓心 (-6, 0) 與 (6, 0))
    const arc1: SketchArcEntity = {
      id: 'arc-1',
      type: 'ARC',
      center: { x: -6, y: 0 },
      radius: 10,
      startAngle: -Math.PI / 2,
      endAngle: Math.PI / 2,
      isConstruction: false,
    };
    const arc2: SketchArcEntity = {
      id: 'arc-2',
      type: 'ARC',
      center: { x: 6, y: 0 },
      radius: 10,
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [arc1.id]: arc1,
      [arc2.id]: arc2,
    };

    const segs = splitEntityByOtherEntities(arc1, entities);
    // 兩個交點 (0, -8) 與 (0, 8) 將半圓弧切成 3 段
    expect(segs.length).toBe(3);

    // 劃過 arc1 中間段 (x = 4, y = 0) 執行裁切，應保留上下兩段圓弧並派發 CONCENTRIC + EQUAL_RADIUS
    const trimRes = executePowerTrim(
      { x: 2, y: 0 },
      { x: 6, y: 0 },
      entities,
      {}
    );
    expect(trimRes.trimmedCount).toBe(1);
    expect(trimRes.newEntities[arc1.id]).toBeUndefined();
    const keptArcs = Object.values(trimRes.newEntities).filter((e) => e.id !== arc2.id);
    expect(keptArcs.length).toBe(2);

    const allConstraints = Object.values(trimRes.newConstraints);
    const concentric = allConstraints.filter((c) => c.type === 'CONCENTRIC');
    const eqRad = allConstraints.filter((c) => c.type === 'EQUAL_RADIUS');
    expect(concentric.length).toBe(1);
    expect(eqRad.length).toBe(1);
  });

  it('應正確支援 CIRCLE vs ARC 交點分割並遷移圓心與半徑約束', () => {
    const circle: SketchCircleEntity = {
      id: 'circ-1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 10,
      isConstruction: false,
    };
    const cutterArc: SketchArcEntity = {
      id: 'arc-cutter',
      type: 'ARC',
      center: { x: 10, y: 0 },
      radius: 10,
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [circle.id]: circle,
      [cutterArc.id]: cutterArc,
    };
    const constraints: Record<string, SketchConstraint> = {
      'fix-center': {
        id: 'fix-center',
        type: 'FIXED',
        targets: [{ entityId: circle.id, subIndex: 2 }],
        isDriving: true,
      },
      'rad-dim': {
        id: 'rad-dim',
        type: 'DISTANCE',
        targets: [{ entityId: circle.id }],
        value: 20, // 直徑 20 (半徑 10)
        isDriving: true,
      },
    };

    // 劃過圓右側 (10, 0) 裁切掉右側弧段，保留左側大弧
    const trimRes = executePowerTrim(
      { x: 8, y: 0 },
      { x: 12, y: 0 },
      entities,
      constraints
    );
    expect(trimRes.trimmedCount).toBe(1);
    const keptArcs = Object.values(trimRes.newEntities).filter((e) => e.id !== cutterArc.id);
    expect(keptArcs.length).toBe(1);
    const keptArc = keptArcs[0] as SketchArcEntity;
    expect(keptArc.type).toBe('ARC');

    // 驗證 FIXED(center) 與 DISTANCE(radius) 約束皆遷移至 keptArc
    const migFixed = trimRes.newConstraints['fix-center'];
    const migRad = trimRes.newConstraints['rad-dim'];
    expect(migFixed?.targets[0].entityId).toBe(keptArc.id);
    expect(migFixed?.targets[0].subIndex).toBe(2);
    expect(migRad?.targets[0].entityId).toBe(keptArc.id);
  });
});

describe('ExtendSplitTool (ARC 延伸、CIRCLE 分割與單線段尺寸遷移)', () => {
  it('應正確將 ARC 延伸至最近的邊界直線', () => {
    // 圓心 (0,0), R=10, 從 0 到 π/4 (45°)，延伸終點至水平線 y = 8 (即第一象限交點 (6, 8))
    const arc: SketchArcEntity = {
      id: 'arc-ext',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 4,
      isConstruction: false,
    };
    const boundaryLine: SketchLineEntity = {
      id: 'line-top',
      type: 'LINE',
      start: { x: -20, y: 8 },
      end: { x: 20, y: 8 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [arc.id]: arc,
      [boundaryLine.id]: boundaryLine,
    };

    // 點擊靠近終點 (7.07, 7.07) 的位置，應延伸 endAngle 至 y = 8 與 R = 10 的第一象限交點 (x = 6, y = 8)
    const extRes = ExtendSplitTool.extendEntity(
      arc.id,
      { x: 7, y: 7 },
      entities,
      {}
    );
    expect(extRes).not.toBeNull();
    const updatedArc = extRes!.updatedEntity as SketchArcEntity;
    expect(updatedArc.endAngle).toBeCloseTo(Math.atan2(8, 6), 4);
  });

  it('應支援將 CIRCLE 分割為兩段半圓 ARC 並派發 COINCIDENT、CONCENTRIC 與 EQUAL_RADIUS', () => {
    const circle: SketchCircleEntity = {
      id: 'circ-split',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 15,
      isConstruction: false,
    };

    const splitRes = ExtendSplitTool.splitEntity(
      circle.id,
      { x: 15, y: 0 },
      { [circle.id]: circle },
      {}
    );
    expect(splitRes).not.toBeNull();
    expect(splitRes!.newEntities.length).toBe(2);
    expect(splitRes!.newEntities[0].type).toBe('ARC');
    expect(splitRes!.newEntities[1].type).toBe('ARC');

    const coincidents = splitRes!.newConstraints.filter((c) => c.type === 'COINCIDENT');
    const concentrics = splitRes!.newConstraints.filter((c) => c.type === 'CONCENTRIC');
    const eqRadii = splitRes!.newConstraints.filter((c) => c.type === 'EQUAL_RADIUS');
    expect(coincidents.length).toBe(2);
    expect(concentrics.length).toBe(1);
    expect(eqRadii.length).toBe(1);
  });

  it('分割帶有單目標總長 DISTANCE 約束的 LINE 時，應轉換為跨首尾雙端點的 DISTANCE 約束並通過 PlaneGCS 求解', async () => {
    const line: SketchLineEntity = {
      id: 'line-full',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      isConstruction: false,
    };
    const constraints: Record<string, SketchConstraint> = {
      'fix-0': { id: 'fix-0', type: 'FIXED', targets: [{ entityId: line.id, subIndex: 0 }], isDriving: true },
      'horiz': { id: 'horiz', type: 'HORIZONTAL', targets: [{ entityId: line.id }], isDriving: true },
      'len-100': {
        id: 'len-100',
        type: 'DISTANCE',
        targets: [{ entityId: line.id }],
        value: 100,
        isDriving: true,
      },
    };

    const splitRes = ExtendSplitTool.splitEntity(
      line.id,
      { x: 40, y: 0 },
      { [line.id]: line },
      constraints
    );
    expect(splitRes).not.toBeNull();
    const [seg1, seg2] = splitRes!.newEntities as [SketchLineEntity, SketchLineEntity];

    const migLen = splitRes!.migratedConstraints.find((c) => c.id === 'len-100');
    expect(migLen).toBeDefined();
    expect(migLen!.targets).toEqual([
      { entityId: seg1.id, subIndex: 0 },
      { entityId: seg2.id, subIndex: 1 },
    ]);

    const nextEntities: Record<string, SketchEntity> = {
      [seg1.id]: seg1,
      [seg2.id]: seg2,
    };
    const nextConstraints: Record<string, SketchConstraint> = {};
    for (const c of [...splitRes!.migratedConstraints, ...splitRes!.newConstraints]) {
      nextConstraints[c.id] = c;
    }

    const solver = new PlaneGCSSolver();
    await solver.init();
    try {
      const solveRes = solver.solve(nextEntities, nextConstraints);
      // 分割點沿線段方向有 1 個滑動自由度，整體不應衝突或冗餘
      expect(solveRes.conflictingConstraints).toHaveLength(0);
      expect(solveRes.redundantConstraints).toHaveLength(0);
      expect(solveRes.dof).toBe(1);
    } finally {
      solver.dispose();
    }
  });
});
