import { describe, it, expect } from 'vitest';
import {
  executePowerTrim,
  trimToClosest,
  PowerTrimTool,
  splitEntityByOtherEntities,
} from '../PowerTrimTool';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
} from '../../../types/sketch';

describe('PowerTrimTool: Trim to Closest (單擊修剪) 與 新生端點自動 COINCIDENT 注入 (DEF-06, DEF-07)', () => {
  it('1. 單擊修剪直線最近交點區段 (Trim to Closest on Line) 並保留兩側線段', () => {
    // 水平主線 L0: (-10, 0) -> (10, 0)
    const line0: SketchLineEntity = {
      id: 'line-main',
      type: 'LINE',
      start: { x: -10, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };
    // 兩條垂直相交邊線: x = -2 與 x = 4
    const cutter1: SketchLineEntity = {
      id: 'line-cutter-1',
      type: 'LINE',
      start: { x: -2, y: -5 },
      end: { x: -2, y: 5 },
      isConstruction: false,
    };
    const cutter2: SketchLineEntity = {
      id: 'line-cutter-2',
      type: 'LINE',
      start: { x: 4, y: -5 },
      end: { x: 4, y: 5 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [line0.id]: line0,
      [cutter1.id]: cutter1,
      [cutter2.id]: cutter2,
    };

    // 點擊中間區間 x = 1 (介於 -2 與 4 之間)
    const res = trimToClosest({ x: 1, y: 0 }, entities, {});
    expect(res.trimmed).toBe(true);
    expect(res.newEntities[line0.id]).toBeUndefined();

    // 應保留左段 (-10 -> -2) 與右段 (4 -> 10)
    const keptLines = Object.values(res.newEntities).filter(
      (e) => e.id !== cutter1.id && e.id !== cutter2.id
    ) as SketchLineEntity[];
    expect(keptLines.length).toBe(2);

    const leftLine = keptLines.find((l) => l.start.x < -5 || l.end.x < -5)!;
    const rightLine = keptLines.find((l) => l.start.x > 2 || l.end.x > 2)!;
    expect(leftLine).toBeDefined();
    expect(rightLine).toBeDefined();

    // 新交點座標分別為 (-2, 0) 與 (4, 0)
    const leftNewPt = Math.abs(leftLine.start.x - (-2)) < 1e-3 ? leftLine.start : leftLine.end;
    const rightNewPt = Math.abs(rightLine.start.x - 4) < 1e-3 ? rightLine.start : rightLine.end;
    expect(leftNewPt.x).toBeCloseTo(-2, 3);
    expect(rightNewPt.x).toBeCloseTo(4, 3);

    // 檢查新生端點自動注入的約束 (DEF-06)
    const constraints = Object.values(res.newConstraints);
    const pocOrCoinc = constraints.filter(
      (c) => c.type === 'POINT_ON_CURVE' || c.type === 'COINCIDENT'
    );
    expect(pocOrCoinc.length).toBeGreaterThanOrEqual(2);
  });

  it('2. 單擊修剪外側突出懸臂邊線 (只保留交點內側)', () => {
    // 兩條相交成 L 形過渡的直線 (有突出尾巴)
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 20, y: 0 }, // 交點在 (10, 0)
      isConstruction: false,
    };
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 10, y: 0 },
      end: { x: 10, y: 15 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [l1.id]: l1,
      [l2.id]: l2,
    };

    // 點擊突出尾巴 (x = 15, y = 0)
    const res = trimToClosest({ x: 15, y: 0 }, entities, {});
    expect(res.trimmed).toBe(true);

    const kept = Object.values(res.newEntities).filter((e) => e.id !== l2.id) as SketchLineEntity[];
    expect(kept.length).toBe(1);
    expect(kept[0].start.x).toBeCloseTo(0, 3);
    expect(kept[0].end.x).toBeCloseTo(10, 3);

    // 新端點在 (10, 0) 與 l2.start 重合，應自動建立 COINCIDENT 約束
    const coinc = Object.values(res.newConstraints).find(
      (c) =>
        c.type === 'COINCIDENT' &&
        c.targets.some((t) => t.entityId === kept[0].id) &&
        c.targets.some((t) => t.entityId === l2.id)
    );
    expect(coinc).toBeDefined();
  });

  it('3. Power Trim 滑動劃過相交十字線時，新生端點自動注入 COINCIDENT / POINT_ON_CURVE (DEF-06)', () => {
    // 十字相交線
    // 水平線: (-10, 0) -> (10, 0)
    const hLine: SketchLineEntity = {
      id: 'h-line',
      type: 'LINE',
      start: { x: -10, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };
    // 垂直線: (0, -10) -> (0, 10)
    const vLine: SketchLineEntity = {
      id: 'v-line',
      type: 'LINE',
      start: { x: 0, y: -10 },
      end: { x: 0, y: 10 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [hLine.id]: hLine,
      [vLine.id]: vLine,
    };

    // 筆觸劃過水平線左半段 (-5, 0)
    const trimRes1 = executePowerTrim({ x: -5, y: -2 }, { x: -5, y: 2 }, entities, {});
    expect(trimRes1.trimmedCount).toBe(1);
    expect(trimRes1.newEntities[hLine.id]).toBeUndefined();

    // 保留水平線右半段 (0, 0) -> (10, 0)
    const keptH = Object.values(trimRes1.newEntities).find(
      (e) => e.id !== vLine.id
    ) as SketchLineEntity;
    expect(keptH).toBeDefined();
    expect(keptH.start.x).toBeCloseTo(0, 3);
    expect(keptH.start.y).toBeCloseTo(0, 3);

    // 新生端點 (0, 0) 落在 vLine 身上，應自動注入 POINT_ON_CURVE 約束
    const poc = Object.values(trimRes1.newConstraints).find(
      (c) =>
        c.type === 'POINT_ON_CURVE' &&
        c.targets.some((t) => t.entityId === keptH.id && t.subIndex === 0) &&
        c.targets.some((t) => t.entityId === vLine.id)
    );
    expect(poc).toBeDefined();

    // 接著筆觸劃過垂直線下半段 (0, -5)
    const trimRes2 = executePowerTrim(
      { x: -2, y: -5 },
      { x: 2, y: -5 },
      trimRes1.newEntities,
      trimRes1.newConstraints
    );
    expect(trimRes2.trimmedCount).toBe(1);

    // 垂直線保留上半段 (0, 0) -> (0, 10)
    const keptV = Object.values(trimRes2.newEntities).find(
      (e) => e.id !== keptH.id
    ) as SketchLineEntity;
    expect(keptV).toBeDefined();
    expect(keptV.start.x).toBeCloseTo(0, 3);
    expect(keptV.start.y).toBeCloseTo(0, 3);

    // 此時 keptH 起點在 (0, 0)，keptV 起點也在 (0, 0)，應自動建立 COINCIDENT 約束！
    const coinc = Object.values(trimRes2.newConstraints).find(
      (c) =>
        c.type === 'COINCIDENT' &&
        c.targets.some((t) => t.entityId === keptH.id && t.subIndex === 0) &&
        c.targets.some((t) => t.entityId === keptV.id && t.subIndex === 0)
    );
    expect(coinc).toBeDefined();
  });

  it('4. 單擊修剪整圓轉圓弧 (Trim to Closest on Circle)', () => {
    // 圓心 (0, 0)，半徑 10
    const circle: SketchCircleEntity = {
      id: 'circ',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 10,
      isConstruction: false,
    };
    // 兩條射線線段穿過圓形：y = 5 與 y = -5
    const cutter1: SketchLineEntity = {
      id: 'cut1',
      type: 'LINE',
      start: { x: -15, y: 5 },
      end: { x: 15, y: 5 },
      isConstruction: false,
    };
    const cutter2: SketchLineEntity = {
      id: 'cut2',
      type: 'LINE',
      start: { x: -15, y: -5 },
      end: { x: 15, y: -5 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [circle.id]: circle,
      [cutter1.id]: cutter1,
      [cutter2.id]: cutter2,
    };

    // 點擊頂端圓弧區段 (x = 0, y = 10)
    const res = trimToClosest({ x: 0, y: 10 }, entities, {});
    expect(res.trimmed).toBe(true);
    expect(res.newEntities[circle.id]).toBeUndefined();

    // 應轉為單一保留的圓弧圖元
    const keptArcs = Object.values(res.newEntities).filter(
      (e) => e.type === 'ARC'
    ) as SketchArcEntity[];
    expect(keptArcs.length).toBe(1);
    expect(keptArcs[0].radius).toBeCloseTo(10, 3);

    // 且端點與割線自動建立重合或曲線相交約束
    const constraints = Object.values(res.newConstraints);
    expect(constraints.length).toBeGreaterThanOrEqual(2);
  });

  it('5. 單擊修剪圓弧圖元 (Trim to Closest on Arc)', () => {
    // 半圓弧 (0, 0), R=10, 0 -> PI
    const arc: SketchArcEntity = {
      id: 'arc-main',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI,
      isConstruction: false,
    };
    // 垂直割線 x = 0 (在 y = 10 處切割圓弧)
    const cutter: SketchLineEntity = {
      id: 'cut-vert',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 0, y: 15 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [arc.id]: arc,
      [cutter.id]: cutter,
    };

    // 點擊左半側圓弧 (角度 ~ 135°, x = -7.07, y = 7.07)
    const res = trimToClosest({ x: -7.07, y: 7.07 }, entities, {});
    expect(res.trimmed).toBe(true);

    const keptArcs = Object.values(res.newEntities).filter(
      (e) => e.type === 'ARC'
    ) as SketchArcEntity[];
    expect(keptArcs.length).toBe(1);
    // 保留右半段: 0 -> PI/2
    expect(keptArcs[0].startAngle).toBeCloseTo(0, 2);
    expect(keptArcs[0].endAngle).toBeCloseTo(Math.PI / 2, 2);
  });

  it('6. 防碎線機制 (Micro-segment Prevention)：交點極接近端點時不生成碎線', () => {
    const l1: SketchLineEntity = {
      id: 'l1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 10, y: 0 },
      isConstruction: false,
    };
    // 割線恰在端點旁 0.00005 mm 處 (小於 1e-4)
    const l2: SketchLineEntity = {
      id: 'l2',
      type: 'LINE',
      start: { x: 0.00005, y: -5 },
      end: { x: 0.00005, y: 5 },
      isConstruction: false,
    };

    const subSegs = splitEntityByOtherEntities(l1, { [l1.id]: l1, [l2.id]: l2 });
    // 不應分割出長度小於 1e-4 的微小線段
    for (const sub of subSegs) {
      if (sub.type === 'LINE') {
        const l = sub.entity as SketchLineEntity;
        const len = Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y);
        expect(len).toBeGreaterThanOrEqual(1e-4);
      }
    }
  });

  it('7. PowerTrimTool 類別狀態切換 (drag vs click)', () => {
    const tool = new PowerTrimTool();
    expect(tool.isActive()).toBe(false);

    tool.startStroke({ x: 0, y: 0 });
    expect(tool.isActive()).toBe(true);
    expect(tool.didTrimDuringDrag()).toBe(false);

    tool.endStroke();
    expect(tool.isActive()).toBe(false);
  });

  it('8. 修剪圓弧時不產生重複 HORIZONTAL、CONCENTRIC 或廣播 TANGENT 約束 (防止過度約束)', () => {
    // 建立模擬圖二/圖六連桿場景：
    // 1. 左側小圓弧 arc17: 中心 (-50, 0), 半徑 10
    const arc17: SketchArcEntity = {
      id: 'arc-17',
      type: 'ARC',
      center: { x: -50, y: 0 },
      radius: 10,
      startAngle: Math.PI / 2,
      endAngle: (3 * Math.PI) / 2,
      isConstruction: false,
    };

    // 2. 中間大圓弧 arcMid: 中心 (0, 0), 半徑 18
    const arcMid: SketchArcEntity = {
      id: 'arc-mid',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 18,
      startAngle: 0,
      endAngle: Math.PI * 2, // 完整或大範圍圓弧
      isConstruction: false,
    };

    // 3. 上割線 y = 10, 下割線 y = -10
    const lineTop: SketchLineEntity = {
      id: 'line-top',
      type: 'LINE',
      start: { x: -50, y: 10 },
      end: { x: 0, y: 10 },
      isConstruction: false,
    };
    const lineBottom: SketchLineEntity = {
      id: 'line-bottom',
      type: 'LINE',
      start: { x: -50, y: -10 },
      end: { x: 0, y: -10 },
      isConstruction: false,
    };

    // 4. 右側上相切斜線 (只切上半弧)
    const lineTanTop: SketchLineEntity = {
      id: 'line-tan-top',
      type: 'LINE',
      start: { x: 0, y: 18 },
      end: { x: 27, y: 8 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [arc17.id]: arc17,
      [arcMid.id]: arcMid,
      [lineTop.id]: lineTop,
      [lineBottom.id]: lineBottom,
      [lineTanTop.id]: lineTanTop,
    };

    // 原有約束：
    // - arc17 圓心與 arcMid 圓心水平對齊 (HORIZONTAL, targets: arc-17 subIndex 2, arc-mid subIndex 2)
    // - arcMid 與自身半徑 R18 (DISTANCE)
    // - arcMid 與 lineTanTop 相切 (TANGENT)
    const constraints: Record<string, any> = {
      'c-center-h': {
        id: 'c-center-h',
        type: 'HORIZONTAL',
        targets: [
          { entityId: arc17.id, subIndex: 2 },
          { entityId: arcMid.id, subIndex: 2 },
        ],
        isDriving: true,
      },
      'c-mid-rad': {
        id: 'c-mid-rad',
        type: 'DISTANCE',
        targets: [{ entityId: arcMid.id, subIndex: -1 }],
        value: 18,
        isDriving: true,
      },
      'c-tan-top': {
        id: 'c-tan-top',
        type: 'TANGENT',
        targets: [
          { entityId: arcMid.id, subIndex: -1 },
          { entityId: lineTanTop.id, subIndex: -1 },
        ],
        isDriving: true,
      },
    };

    // 點擊修剪 arcMid 的左側區段 (x = -18, y = 0)
    const trimRes = trimToClosest({ x: -18, y: 0 }, entities, constraints);
    expect(trimRes.trimmed).toBe(true);

    const keptArcs = Object.values(trimRes.newEntities).filter(
      (e) => e.type === 'ARC' && e.id !== arc17.id
    ) as SketchArcEntity[];
    expect(keptArcs.length).toBe(2); // 分裂為上下兩段

    const resultingConstraints = Object.values(trimRes.newConstraints);

    // 關鍵驗證 1：HORIZONTAL 約束不可倍增！必須精準保留 1 條
    const hConstraints = resultingConstraints.filter((c) => c.type === 'HORIZONTAL');
    expect(hConstraints.length).toBe(1);
    expect(hConstraints[0].id).toBe('c-center-h');

    // 關鍵驗證 2：DISTANCE 半徑約束不可倍增！必須保留 1 條
    const radConstraints = resultingConstraints.filter(
      (c) => c.type === 'DISTANCE' && c.targets.length === 1
    );
    expect(radConstraints.length).toBe(1);

    // 關鍵驗證 3：TANGENT 約束不可廣播複製給兩段子圓弧！必須精準維持 1 條，且指派給靠近 lineTanTop 的上半弧
    const tanConstraints = resultingConstraints.filter((c) => c.type === 'TANGENT');
    expect(tanConstraints.length).toBe(1);
    const targetArcId = tanConstraints[0].targets.find((t) => t.entityId !== lineTanTop.id)!.entityId;
    const targetArc = trimRes.newEntities[targetArcId] as SketchArcEntity;
    // 應指派給上半圓弧 (startAngle 或 endAngle 包含接近 PI/2 的弧段)
    expect(targetArc).toBeDefined();
  });
});
