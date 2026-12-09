/**
 * DXF & SVG 2D 雙向交換引擎單元測試
 * File: FreeWebCad/src/io/__tests__/dxfSvgExchange.test.ts
 *
 * 驗證：
 * 1. DXF Bulge (Group Code 42 = tan(θ/4)) 頂點凸度推導圓弧 (LWPOLYLINE / POLYLINE)
 * 2. DXF Writer 建構線過濾與分離圖層
 * 3. SVG <line>, <rect> (含圓角), <circle>, <polyline>, <polygon>, <path> 解析與 Y-up 座標翻轉
 * 4. SVG <path> 三次/二次貝茲曲線自適應離散與橢圓弧/圓弧推導
 * 5. SVG 1:1 mm 實體尺寸匯出與雙向往返無損測試
 */

import { describe, it, expect } from 'vitest';
import { DxfReader, bulgeToArcOrLine } from '../dxf/DxfReader';
import { DxfWriter } from '../dxf/DxfWriter';
import { SvgReader } from '../svg/SvgReader';
import { SvgWriter } from '../svg/SvgWriter';
import {
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchEntity,
} from '../../types/sketch';

describe('DXF Bulge & Advanced Polyline Parsing (Task 2.32)', () => {
  it('bulgeToArcOrLine: 正凸度 b = 1.0 (半圓 180 度 CCW)', () => {
    // 從 (0, 0) 至 (10, 0)，b = 1.0 -> 半徑 5，弦中點 (5, 0)，向左法向 (0, 1)
    // 圓心 (5, 0)，起點 (0, 0) 對應 π，訖點 (10, 0) 對應 2π (0)
    const arc = bulgeToArcOrLine({ x: 0, y: 0 }, { x: 10, y: 0 }, 1.0, 'arc-semi');
    expect(arc).not.toBeNull();
    expect(arc?.type).toBe('ARC');

    if (arc?.type === 'ARC') {
      expect(arc.center.x).toBeCloseTo(5, 5);
      expect(arc.center.y).toBeCloseTo(0, 5);
      expect(arc.radius).toBeCloseTo(5, 5);
      // 逆時針從 (0, 0) 掃向 (10, 0)
      expect(arc.startAngle).toBeCloseTo(Math.PI, 5);
      expect(arc.endAngle).toBeCloseTo(0, 5);
    }
  });

  it('bulgeToArcOrLine: 90 度圓弧 CCW (b = tan(π/8) ≈ 0.41421356)', () => {
    // 從 (10, 0) 至 (0, 10)，圓心 (0, 0)，半徑 10，角 0 -> π/2
    const b = Math.tan(Math.PI / 8);
    const arc = bulgeToArcOrLine({ x: 10, y: 0 }, { x: 0, y: 10 }, b, 'arc-90');
    expect(arc).not.toBeNull();
    expect(arc?.type).toBe('ARC');

    if (arc?.type === 'ARC') {
      expect(arc.center.x).toBeCloseTo(0, 4);
      expect(arc.center.y).toBeCloseTo(0, 4);
      expect(arc.radius).toBeCloseTo(10, 4);
      expect(arc.startAngle).toBeCloseTo(0, 4);
      expect(arc.endAngle).toBeCloseTo(Math.PI / 2, 4);
    }
  });

  it('bulgeToArcOrLine: 負凸度 b = -1.0 (順時針走向)', () => {
    const arc = bulgeToArcOrLine({ x: 0, y: 0 }, { x: 10, y: 0 }, -1.0, 'arc-cw');
    expect(arc).not.toBeNull();
    expect(arc?.type).toBe('ARC');

    if (arc?.type === 'ARC') {
      expect(arc.center.x).toBeCloseTo(5, 5);
      expect(arc.center.y).toBeCloseTo(0, 5);
      expect(arc.radius).toBeCloseTo(5, 5);
      // FreeWebCad CCW 約定：起訖點調換，從 (10, 0) [角 0] 掃至 (0, 0) [角 π]
      expect(arc.startAngle).toBeCloseTo(0, 5);
      expect(arc.endAngle).toBeCloseTo(Math.PI, 5);
    }
  });

  it('bulgeToArcOrLine: 零凸度 b = 0 回傳 LINE', () => {
    const line = bulgeToArcOrLine({ x: 0, y: 0 }, { x: 10, y: 10 }, 0, 'line-straight');
    expect(line).not.toBeNull();
    expect(line?.type).toBe('LINE');
    if (line?.type === 'LINE') {
      expect(line.start).toEqual({ x: 0, y: 0 });
      expect(line.end).toEqual({ x: 10, y: 10 });
    }
  });

  it('DxfReader: 解析包含 Bulge 的封閉 LWPOLYLINE (跑道槽口形)', () => {
    // 跑道形：頂部直線 (0,10)->(20,10)、右半圓 (20,10)->(20,-10) [b = -1]、底邊直線 (20,-10)->(0,-10)、左半圓 (0,-10)->(0,10) [b = -1]
    const dxfString = [
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'LWPOLYLINE',
      '8', 'LAYER_SLOT',
      '70', '1', // 封閉
      '90', '4',
      '10', '0.0',
      '20', '10.0',
      '42', '0.0', // 直線至 (20, 10)
      '10', '20.0',
      '20', '10.0',
      '42', '-1.0', // 順時針半圓至 (20, -10)
      '10', '20.0',
      '20', '-10.0',
      '42', '0.0', // 直線至 (0, -10)
      '10', '0.0',
      '20', '-10.0',
      '42', '-1.0', // 順時針半圓閉合回 (0, 10)
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');

    const result = DxfReader.parse(dxfString);
    expect(result.layers).toContain('LAYER_SLOT');
    expect(result.entities.length).toBe(4);

    const lines = result.entities.filter((e) => e.type === 'LINE');
    const arcs = result.entities.filter((e) => e.type === 'ARC');

    expect(lines.length).toBe(2);
    expect(arcs.length).toBe(2);

    const arc1 = arcs[0] as SketchArcEntity;
    expect(arc1.center.x).toBeCloseTo(20, 4);
    expect(arc1.center.y).toBeCloseTo(0, 4);
    expect(arc1.radius).toBeCloseTo(10, 4);
  });

  it('DxfReader: 解析傳統 POLYLINE / VERTEX / SEQEND 結構', () => {
    const dxfString = [
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'POLYLINE',
      '8', 'CONTOUR',
      '70', '1',
      '0', 'VERTEX',
      '10', '0.0',
      '20', '0.0',
      '42', '0.0',
      '0', 'VERTEX',
      '10', '10.0',
      '20', '0.0',
      '42', '1.0', // 半圓至 (10, 10)
      '0', 'VERTEX',
      '10', '10.0',
      '20', '10.0',
      '0', 'VERTEX',
      '10', '0.0',
      '20', '10.0',
      '0', 'SEQEND',
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');

    const result = DxfReader.parse(dxfString);
    expect(result.entities.length).toBe(4); // 3 條直線 + 1 圓弧
    const arcs = result.entities.filter((e) => e.type === 'ARC');
    expect(arcs.length).toBe(1);
    const arc = arcs[0] as SketchArcEntity;
    expect(arc.center.x).toBeCloseTo(10, 4);
    expect(arc.center.y).toBeCloseTo(5, 4);
    expect(arc.radius).toBeCloseTo(5, 4);
  });

  it('DxfReader: autoMergeCoincidences 支援自動補齊重合約束', () => {
    const dxfString = [
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'LINE',
      '10', '0.0',
      '20', '0.0',
      '11', '10.0',
      '21', '0.0',
      '0', 'LINE',
      '10', '10.0',
      '20', '0.0',
      '11', '10.0',
      '21', '10.0',
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');

    const result = DxfReader.parse(dxfString, { autoMergeCoincidences: true });
    expect(result.constraints).toBeDefined();
    expect(result.constraints && result.constraints.length).toBeGreaterThan(0);
    const coinc = result.constraints?.find((c) => c.type === 'COINCIDENT');
    expect(coinc).toBeDefined();
  });
});

describe('DXF Writer Export & Construction Filtering (Task 2.32)', () => {
  it('預設過濾 isConstruction === true 的建構線', () => {
    const entities: SketchEntity[] = [
      {
        id: 'line-real',
        type: 'LINE',
        isConstruction: false,
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
      },
      {
        id: 'line-aux',
        type: 'LINE',
        isConstruction: true,
        start: { x: 0, y: 0 },
        end: { x: 0, y: 50 },
      },
    ];

    const dxf = DxfWriter.exportSketch(entities);
    expect(dxf).toContain('50.000000');
    // 只有一個 LINE 圖元
    const lineMatches = dxf.match(/\nLINE\n/g);
    expect(lineMatches?.length).toBe(1);
  });

  it('指定 separateConstructionLayer: true 分離至 CONSTRUCTION 圖層', () => {
    const entities: SketchEntity[] = [
      {
        id: 'line-real',
        type: 'LINE',
        isConstruction: false,
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
      },
      {
        id: 'line-const',
        type: 'LINE',
        isConstruction: true,
        start: { x: 0, y: 0 },
        end: { x: 0, y: 10 },
      },
    ];

    const dxf = DxfWriter.exportSketch(entities, {
      separateConstructionLayer: true,
    });
    expect(dxf).toContain('CONSTRUCTION');
    const lineMatches = dxf.match(/\nLINE\n/g);
    expect(lineMatches?.length).toBe(2);
  });

  it('DXF 雙向往返無損測試 (Roundtrip: Write -> Read)', () => {
    const originalEntities: SketchEntity[] = [
      {
        id: 'line1',
        type: 'LINE',
        isConstruction: false,
        start: { x: 10, y: 20 },
        end: { x: 30, y: 40 },
      },
      {
        id: 'circle1',
        type: 'CIRCLE',
        isConstruction: false,
        center: { x: 50, y: 50 },
        radius: 25,
      },
      {
        id: 'arc1',
        type: 'ARC',
        isConstruction: false,
        center: { x: 0, y: 0 },
        radius: 15,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
    ];

    const exportedDxf = DxfWriter.exportSketch(originalEntities);
    const readResult = DxfReader.parse(exportedDxf);

    expect(readResult.entities.length).toBe(3);

    const readLine = readResult.entities.find((e) => e.type === 'LINE') as SketchLineEntity;
    expect(readLine.start.x).toBeCloseTo(10, 4);
    expect(readLine.start.y).toBeCloseTo(20, 4);
    expect(readLine.end.x).toBeCloseTo(30, 4);
    expect(readLine.end.y).toBeCloseTo(40, 4);

    const readCircle = readResult.entities.find((e) => e.type === 'CIRCLE') as SketchCircleEntity;
    expect(readCircle.center.x).toBeCloseTo(50, 4);
    expect(readCircle.center.y).toBeCloseTo(50, 4);
    expect(readCircle.radius).toBeCloseTo(25, 4);

    const readArc = readResult.entities.find((e) => e.type === 'ARC') as SketchArcEntity;
    expect(readArc.center.x).toBeCloseTo(0, 4);
    expect(readArc.center.y).toBeCloseTo(0, 4);
    expect(readArc.radius).toBeCloseTo(15, 4);
    expect(readArc.startAngle).toBeCloseTo(0, 4);
    expect(readArc.endAngle).toBeCloseTo(Math.PI / 2, 4);
  });
});

describe('SVG 2D Vector Exchange Engine (Task 2.32)', () => {
  it('SvgReader: 解析 <line> 並進行 Y-down 轉 Y-up 座標翻轉 (ycad = -ysvg)', () => {
    const svg = `<svg viewBox="0 0 100 100">
      <line x1="10" y1="20" x2="30" y2="40" />
    </svg>`;

    const result = SvgReader.parse(svg);
    expect(result.entities.length).toBe(1);
    const line = result.entities[0] as SketchLineEntity;
    expect(line.type).toBe('LINE');
    expect(line.start).toEqual({ x: 10, y: -20 });
    expect(line.end).toEqual({ x: 30, y: -40 });
  });

  it('SvgReader: 解析 <circle> 並翻轉圓心 Y 座標', () => {
    const svg = `<svg><circle cx="50" cy="80" r="15" /></svg>`;
    const result = SvgReader.parse(svg);
    expect(result.entities.length).toBe(1);
    const circle = result.entities[0] as SketchCircleEntity;
    expect(circle.type).toBe('CIRCLE');
    expect(circle.center).toEqual({ x: 50, y: -80 });
    expect(circle.radius).toBe(15);
  });

  it('SvgReader: 解析標準 <rect> 分解為 4 條封閉直線', () => {
    const svg = `<svg><rect x="10" y="20" width="50" height="30" /></svg>`;
    const result = SvgReader.parse(svg);
    expect(result.entities.length).toBe(4);
    const lines = result.entities as SketchLineEntity[];
    expect(lines.every((l) => l.type === 'LINE')).toBe(true);

    // 驗證頂點連續閉合
    expect(lines[0].start).toEqual({ x: 10, y: -20 });
    expect(lines[0].end).toEqual({ x: 60, y: -20 });
    expect(lines[1].start).toEqual({ x: 60, y: -20 });
    expect(lines[1].end).toEqual({ x: 60, y: -50 });
    expect(lines[2].start).toEqual({ x: 60, y: -50 });
    expect(lines[2].end).toEqual({ x: 10, y: -50 });
    expect(lines[3].start).toEqual({ x: 10, y: -50 });
    expect(lines[3].end).toEqual({ x: 10, y: -20 });
  });

  it('SvgReader: 解析圓角 <rect rx="5"> 分解為 4 條線與 4 個 90 度 ARC', () => {
    const svg = `<svg><rect x="0" y="0" width="40" height="30" rx="5" /></svg>`;
    const result = SvgReader.parse(svg);
    expect(result.entities.length).toBe(8);

    const lines = result.entities.filter((e) => e.type === 'LINE');
    const arcs = result.entities.filter((e) => e.type === 'ARC') as SketchArcEntity[];

    expect(lines.length).toBe(4);
    expect(arcs.length).toBe(4);

    // 4 個圓角的半徑皆為 5
    expect(arcs.every((a) => Math.abs(a.radius - 5) < 1e-4)).toBe(true);

    // 驗證右上角圓弧 (中心在 (35, -5))
    const trArc = arcs.find((a) => Math.abs(a.center.x - 35) < 1e-4 && Math.abs(a.center.y - (-5)) < 1e-4);
    expect(trArc).toBeDefined();
    expect(trArc?.startAngle).toBeCloseTo(0, 4);
    expect(trArc?.endAngle).toBeCloseTo(Math.PI / 2, 4);
  });

  it('SvgReader: 解析 <polyline> 與 <polygon> (polygon 自帶閉合段)', () => {
    const svg = `<svg>
      <polyline points="0,0 10,10 20,0" />
      <polygon points="100,100 120,100 120,120" />
    </svg>`;

    const result = SvgReader.parse(svg);
    // polyline: 2 lines; polygon: 3 lines
    expect(result.entities.length).toBe(5);
  });

  it('SvgReader: 解析 <path d="M...L...H...V...Z"> 基本直線與水平/垂直線', () => {
    const svg = `<svg><path d="M 10 10 L 30 10 H 50 V 40 Z" /></svg>`;
    const result = SvgReader.parse(svg);
    expect(result.entities.length).toBe(4);
  });

  it('SvgReader: 解析 <path d="M...C..."> 三次貝茲曲線並自適應離散為多段線', () => {
    const svg = `<svg><path d="M 0 0 C 10 20 30 20 40 0" /></svg>`;
    const result = SvgReader.parse(svg, { curveTolerance: 0.1 });
    expect(result.entities.length).toBeGreaterThanOrEqual(4);
    expect(result.entities.every((e) => e.type === 'LINE')).toBe(true);

    const first = result.entities[0] as SketchLineEntity;
    const last = result.entities[result.entities.length - 1] as SketchLineEntity;
    expect(first.start.x).toBeCloseTo(0, 4);
    expect(first.start.y).toBeCloseTo(0, 4);
    expect(last.end.x).toBeCloseTo(40, 4);
    expect(last.end.y).toBeCloseTo(0, 4);
  });

  it('SvgReader: 解析 <path d="M...Q..."> 二次貝茲曲線自適應離散', () => {
    const svg = `<svg><path d="M 0 0 Q 20 30 40 0" /></svg>`;
    const result = SvgReader.parse(svg, { curveTolerance: 0.1 });
    expect(result.entities.length).toBeGreaterThanOrEqual(2);
    expect(result.entities.every((e) => e.type === 'LINE')).toBe(true);
  });

  it('SvgReader: 解析 <path d="M...A..."> 正圓弧轉為原生 SketchArcEntity', () => {
    // 從 (10, 0) 畫 90 度圓弧至 (0, 10)，半徑 10，CCW (sweep-flag = 0)
    const svg = `<svg><path d="M 10 0 A 10 10 0 0 0 0 10" /></svg>`;
    const result = SvgReader.parse(svg);
    expect(result.entities.length).toBe(1);
    expect(result.entities[0].type).toBe('ARC');

    const arc = result.entities[0] as SketchArcEntity;
    expect(arc.radius).toBeCloseTo(10, 4);
  });

  it('SvgWriter: 輸出帶有 1:1 mm 單位與 viewBox 的標準 SVG', () => {
    const entities: SketchEntity[] = [
      {
        id: 'line1',
        type: 'LINE',
        isConstruction: false,
        start: { x: 0, y: 0 },
        end: { x: 100, y: 0 },
      },
      {
        id: 'circle1',
        type: 'CIRCLE',
        isConstruction: false,
        center: { x: 50, y: 50 },
        radius: 20,
      },
    ];

    const svgString = SvgWriter.exportSketch(entities, { padding: 10 });
    expect(svgString).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svgString).toContain('width=');
    expect(svgString).toContain('mm');
    expect(svgString).toContain('height=');
    expect(svgString).toContain('viewBox=');
    expect(svgString).toContain('<line');
    expect(svgString).toContain('<circle');
  });

  it('SvgWriter: 支援圓弧 (ARC) 與槽口 (SLOT) 輸出', () => {
    const entities: SketchEntity[] = [
      {
        id: 'arc1',
        type: 'ARC',
        isConstruction: false,
        center: { x: 0, y: 0 },
        radius: 25,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
      {
        id: 'slot1',
        type: 'SLOT',
        isConstruction: false,
        center1: { x: -20, y: 0 },
        center2: { x: 20, y: 0 },
        radius: 10,
      },
    ];

    const svgString = SvgWriter.exportSketch(entities);
    expect(svgString).toContain('<path d="M');
    expect(svgString).toContain('A 25.000 25.000');
  });

  it('SVG 雙向往返測試 (SvgWriter -> SvgReader)', () => {
    const originalEntities: SketchEntity[] = [
      {
        id: 'l1',
        type: 'LINE',
        isConstruction: false,
        start: { x: 0, y: 0 },
        end: { x: 40, y: 0 },
      },
      {
        id: 'c1',
        type: 'CIRCLE',
        isConstruction: false,
        center: { x: 20, y: 20 },
        radius: 10,
      },
    ];

    const exportedSvg = SvgWriter.exportSketch(originalEntities, { padding: 0 });
    const parsedResult = SvgReader.parse(exportedSvg);

    expect(parsedResult.entities.length).toBe(2);
    const readCircle = parsedResult.entities.find((e) => e.type === 'CIRCLE') as SketchCircleEntity;
    expect(readCircle).toBeDefined();
    expect(readCircle.radius).toBeCloseTo(10, 2);
  });
});
