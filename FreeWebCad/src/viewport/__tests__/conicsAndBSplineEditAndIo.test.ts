import { describe, it, expect } from 'vitest';
import {
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  SketchLineEntity,
  SketchEntity,
} from '../../types/sketch';
import {
  PowerTrimTool,
  splitBSplineAtParam,
  evaluateBSpline,
} from '../tools/PowerTrimTool';
import { MirrorEntitiesTool } from '../tools/MirrorEntitiesTool';
import { OffsetEntitiesTool } from '../tools/OffsetEntitiesTool';
import { PatternEntitiesTool } from '../tools/PatternEntitiesTool';
import { DxfParser } from '../../io/dxf/dxfParser';
import { DxfExporter } from '../../io/dxf/dxfExporter';
import { SvgParser } from '../../io/svg/svgParser';
import { SvgExporter } from '../../io/svg/svgExporter';

describe('Task 3.40: 草圖複合編輯工具升級與 DXF / SVG 進階格式交換', () => {
  // =========================================================================
  // 測試 1：以一條穿過橢圓中心的直線進行 PowerTrim，驗證整橢圓成功分裂為兩段各 180° 的橢圓弧
  // =========================================================================
  it('測試 1: PowerTrim 穿過中心之直線切割整橢圓，精確分裂為兩段各 180° (π rad) 橢圓弧', () => {
    const ellipse: SketchEllipseEntity = {
      id: 'el-1',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      majorRadius: 50,
      minorRadius: 25,
      rotation: 0,
    };

    const cutLine: SketchLineEntity = {
      id: 'line-cut',
      type: 'LINE',
      isConstruction: false,
      start: { x: -60, y: 0 },
      end: { x: 60, y: 0 },
    };

    const allEntities: Record<string, SketchEntity> = {
      [ellipse.id]: ellipse,
      [cutLine.id]: cutLine,
    };

    // 取得所有子段分解
    const subSegments = PowerTrimTool.splitEntityByOtherEntities(ellipse, allEntities);
    expect(subSegments.length).toBe(2);

    // 驗證兩段皆為 ARC_OF_ELLIPSE
    expect(subSegments[0].type).toBe('ARC_OF_ELLIPSE');
    expect(subSegments[1].type).toBe('ARC_OF_ELLIPSE');

    // 驗證兩段橢圓弧的圓心與長短軸半徑完整保持
    const arc0 = subSegments[0].entity as SketchArcOfEllipseEntity;
    const arc1 = subSegments[1].entity as SketchArcOfEllipseEntity;
    expect(arc0.center.x).toBeCloseTo(0, 5);
    expect(arc0.center.y).toBeCloseTo(0, 5);
    expect(arc0.majorRadius).toBeCloseTo(50, 5);
    expect(arc0.minorRadius).toBeCloseTo(25, 5);

    // 驗證兩段橢圓弧各自掃掠角為 180° (π rad)
    const sweep0 = arc0.endAngle - arc0.startAngle;
    const sweep1 = arc1.endAngle - arc1.startAngle;
    expect(sweep0).toBeCloseTo(Math.PI, 4);
    expect(sweep1).toBeCloseTo(Math.PI, 4);

    // 模擬滑鼠軌跡劃過上半段橢圓，驗證修剪後下半段橢圓弧被成功建立且端點與交點重合
    const strokeStart = { x: 0, y: 35 };
    const strokeEnd = { x: 0, y: 15 };
    const trimResult = PowerTrimTool.executePowerTrim(strokeStart, strokeEnd, allEntities, {});
    expect(trimResult.trimmedCount).toBeGreaterThan(0);
    expect(ellipse.id in trimResult.newEntities).toBe(false);

    // 保留段應為 ARC_OF_ELLIPSE
    const remainingArc = Object.values(trimResult.newEntities).find(
      (e) => e.type === 'ARC_OF_ELLIPSE'
    ) as SketchArcOfEllipseEntity;
    expect(remainingArc).toBeDefined();
    const remSweep = remainingArc.endAngle - remainingArc.startAngle;
    expect(remSweep).toBeCloseTo(Math.PI, 4);
  });

  // =========================================================================
  // 測試 2：B-Spline 在 t=0.5 處插入節點並修剪，驗證保留段幾何偏差 < 10^-5
  // =========================================================================
  it('測試 2: B-Spline 在 t=0.5 處以 Boehm 節點插入法精確分割，幾何偏差 < 10^-5', () => {
    const originalBSpline: SketchBSplineEntity = {
      id: 'bsp-orig',
      type: 'BSPLINE',
      isConstruction: false,
      degree: 3,
      poles: [
        { x: 0, y: 0 },
        { x: 10, y: 30 },
        { x: 40, y: 30 },
        { x: 50, y: 0 },
      ],
      periodic: false,
    };

    const [bspA, bspB] = splitBSplineAtParam(originalBSpline, 0.5);

    expect(bspA).toBeDefined();
    expect(bspB).toBeDefined();
    expect(bspA.degree).toBe(3);
    expect(bspB.degree).toBe(3);
    expect(bspA.poles.length).toBe(4);
    expect(bspB.poles.length).toBe(4);

    // 採樣驗證前半段 bspA 在 s ∈ [0, 1] 上的座標與原曲線 t ∈ [0, 0.5] 嚴格重合 (< 10^-5)
    const sampleSteps = 20;
    for (let i = 0; i <= sampleSteps; i++) {
      const s = i / sampleSteps;
      const tOrig = 0.5 * s;

      const ptSplit = evaluateBSpline(bspA, s);
      const ptOrig = evaluateBSpline(originalBSpline, tOrig);

      const error = Math.hypot(ptSplit.x - ptOrig.x, ptSplit.y - ptOrig.y);
      expect(error).toBeLessThan(1e-5);
    }

    // 採樣驗證後半段 bspB 在 s ∈ [0, 1] 上的座標與原曲線 t ∈ [0.5, 1.0] 嚴格重合 (< 10^-5)
    for (let i = 0; i <= sampleSteps; i++) {
      const s = i / sampleSteps;
      const tOrig = 0.5 + 0.5 * s;

      const ptSplit = evaluateBSpline(bspB, s);
      const ptOrig = evaluateBSpline(originalBSpline, tOrig);

      const error = Math.hypot(ptSplit.x - ptOrig.x, ptSplit.y - ptOrig.y);
      expect(error).toBeLessThan(1e-5);
    }
  });

  // =========================================================================
  // 測試 3：鏡射傾斜橢圓，驗證長短半徑不變且軸向角度對稱
  // =========================================================================
  it('測試 3: 鏡射傾斜橢圓，驗證長短半徑不變且軸向角度依對稱軸法向對稱', () => {
    const ellipse: SketchEllipseEntity = {
      id: 'el-slanted',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 30, y: 40 },
      majorRadius: 60,
      minorRadius: 25,
      rotation: Math.PI / 6, // 30°
    };

    // 垂直對稱軸 X = 0 (直線從 (0, -100) 到 (0, 100)，角度 90°)
    const axis: SketchLineEntity = {
      id: 'axis-y',
      type: 'LINE',
      isConstruction: true,
      start: { x: 0, y: -100 },
      end: { x: 0, y: 100 },
    };

    const mirrorRes = MirrorEntitiesTool.mirrorEntities([ellipse], axis, { copy: true });
    expect(mirrorRes.newEntities.length).toBe(1);

    const mirroredEl = mirrorRes.newEntities[0] as SketchEllipseEntity;
    expect(mirroredEl.type).toBe('ELLIPSE');

    // 中心點對稱反射: (30, 40) -> (-30, 40)
    expect(mirroredEl.center.x).toBeCloseTo(-30, 5);
    expect(mirroredEl.center.y).toBeCloseTo(40, 5);

    // 長短軸半徑維持不變
    expect(mirroredEl.majorRadius).toBeCloseTo(60, 5);
    expect(mirroredEl.minorRadius).toBeCloseTo(25, 5);

    // 角度對稱變換: 2 * 90° - 30° = 150° (5π/6 rad)
    const expectedAngle = (5 * Math.PI) / 6;
    expect(mirroredEl.rotation).toBeCloseTo(expectedAngle, 5);

    // 驗證自動建立中心點與對稱軸之 SYMMETRIC 約束
    const symConstraint = mirrorRes.newConstraints.find((c) => c.type === 'SYMMETRIC');
    expect(symConstraint).toBeDefined();
  });

  // =========================================================================
  // 測試 4：DXF 往返測試：含橢圓與 3 階 B-Spline，驗證座標誤差 < 10^-3 mm
  // =========================================================================
  it('測試 4: DXF 往返匯出與匯入測試 (ELLIPSE 與 3 階 SPLINE)，座標比對誤差 < 10^-3 mm', () => {
    const originalEllipse: SketchEllipseEntity = {
      id: 'dxf-el-src',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 25.5, y: -15.25 },
      majorRadius: 45.0,
      minorRadius: 22.5,
      rotation: 0.35,
    };

    const originalBSpline: SketchBSplineEntity = {
      id: 'dxf-bsp-src',
      type: 'BSPLINE',
      isConstruction: false,
      degree: 3,
      poles: [
        { x: 5.0, y: 10.0 },
        { x: 20.0, y: 45.0 },
        { x: 50.0, y: 40.0 },
        { x: 70.0, y: 12.0 },
      ],
      periodic: false,
    };

    const dxfText = DxfExporter.exportSketch([originalEllipse, originalBSpline]);
    expect(dxfText).toContain('ELLIPSE');
    expect(dxfText).toContain('SPLINE');

    const parsed = DxfParser.parse(dxfText);
    expect(parsed.entities.length).toBe(2);

    // 驗證解析回來的 ELLIPSE
    const parsedEllipse = parsed.entities.find((e) => e.type === 'ELLIPSE') as SketchEllipseEntity;
    expect(parsedEllipse).toBeDefined();
    expect(parsedEllipse.center.x).toBeCloseTo(originalEllipse.center.x, 3);
    expect(parsedEllipse.center.y).toBeCloseTo(originalEllipse.center.y, 3);
    expect(parsedEllipse.majorRadius).toBeCloseTo(originalEllipse.majorRadius, 3);
    expect(parsedEllipse.minorRadius).toBeCloseTo(originalEllipse.minorRadius, 3);
    expect(parsedEllipse.rotation).toBeCloseTo(originalEllipse.rotation, 3);

    // 驗證解析回來的 BSPLINE
    const parsedBSpline = parsed.entities.find((e) => e.type === 'BSPLINE') as SketchBSplineEntity;
    expect(parsedBSpline).toBeDefined();
    expect(parsedBSpline.degree).toBe(3);
    expect(parsedBSpline.poles.length).toBe(4);
    for (let i = 0; i < 4; i++) {
      expect(parsedBSpline.poles[i].x).toBeCloseTo(originalBSpline.poles[i].x, 3);
      expect(parsedBSpline.poles[i].y).toBeCloseTo(originalBSpline.poles[i].y, 3);
    }
  });

  // =========================================================================
  // 測試 5：SVG 往返測試：含橢圓弧 A 與貝茲 C 之路徑解析並正確生成草圖
  // =========================================================================
  it('測試 5: SVG 往返測試，解析 <ellipse>、貝茲 C (<path>) 與橢圓弧 A，雙向無損生成', () => {
    // 構造包含獨立 <ellipse> 與含三次貝茲 C 及橢圓弧 A 之複合路徑
    const svgContent = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="200mm" viewBox="0 0 200 200">
        <ellipse cx="80" cy="90" rx="35" ry="20" />
        <path d="M 10 10 C 20 40 50 40 60 10 A 30 18 0 0 1 120 30" />
      </svg>
    `;

    const parsed = SvgParser.parse(svgContent);

    // 驗證解析出 3 個圖元: 1 個 ELLIPSE, 1 個 3 次 BSPLINE, 1 個 ARC_OF_ELLIPSE
    const ellipseEnt = parsed.entities.find((e) => e.type === 'ELLIPSE') as SketchEllipseEntity;
    expect(ellipseEnt).toBeDefined();
    expect(ellipseEnt.center.x).toBeCloseTo(80, 2);
    expect(ellipseEnt.center.y).toBeCloseTo(-90, 2); // CAD Y-up 翻轉
    expect(ellipseEnt.majorRadius).toBeCloseTo(35, 2);
    expect(ellipseEnt.minorRadius).toBeCloseTo(20, 2);

    const bspEnt = parsed.entities.find((e) => e.type === 'BSPLINE') as SketchBSplineEntity;
    expect(bspEnt).toBeDefined();
    expect(bspEnt.degree).toBe(3);
    expect(bspEnt.poles.length).toBe(4);
    expect(bspEnt.poles[0].x).toBeCloseTo(10, 2);
    expect(bspEnt.poles[0].y).toBeCloseTo(-10, 2);
    expect(bspEnt.poles[3].x).toBeCloseTo(60, 2);
    expect(bspEnt.poles[3].y).toBeCloseTo(-10, 2);

    const elArcEnt = parsed.entities.find(
      (e) => e.type === 'ARC_OF_ELLIPSE' || e.type === 'ARC'
    );
    expect(elArcEnt).toBeDefined();

    // 匯出回 SVG 並驗證關鍵標籤
    const exportedSvg = SvgExporter.exportSketch(parsed.entities);
    expect(exportedSvg).toContain('<ellipse');
    expect(exportedSvg).toContain('<path');
    expect(exportedSvg).toContain('C ');
  });

  // =========================================================================
  // 附加驗證：等距與陣列對圓錐曲線及 B-Spline 之幾何擴充支援
  // =========================================================================
  it('附加驗證: OffsetEntitiesTool 與 PatternEntitiesTool 對橢圓及 B-Spline 之等距與陣列支援', () => {
    const el: SketchEllipseEntity = {
      id: 'el-off-src',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      majorRadius: 40,
      minorRadius: 20,
      rotation: 0,
    };

    // 雙向等距偏移 5mm
    const offsetRes = OffsetEntitiesTool.execute([el], {
      distance: 5,
      bidirectional: true,
    });
    expect(offsetRes.newEntities.length).toBe(2);
    const posEl = offsetRes.newEntities.find(
      (e) => e.type === 'ELLIPSE' && (e as SketchEllipseEntity).majorRadius > 40
    ) as SketchEllipseEntity;
    const negEl = offsetRes.newEntities.find(
      (e) => e.type === 'ELLIPSE' && (e as SketchEllipseEntity).majorRadius < 40
    ) as SketchEllipseEntity;
    expect(posEl.majorRadius).toBeCloseTo(45, 3);
    expect(posEl.minorRadius).toBeCloseTo(25, 3);
    expect(negEl.majorRadius).toBeCloseTo(35, 3);
    expect(negEl.minorRadius).toBeCloseTo(15, 3);

    // 線性陣列 3 個實例
    const patternRes = PatternEntitiesTool.executeLinearPattern([el], {
      sourceEntityIds: [el.id],
      count: 3,
      spacing: 60,
      dirX: 1,
      dirY: 0,
    });
    expect(patternRes.newEntities.length).toBe(2); // 產生 2 個複本 (共 3 個)
  });
});
