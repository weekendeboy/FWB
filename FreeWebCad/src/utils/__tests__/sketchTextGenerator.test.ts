/**
 * Task 3.59 單元測試：2D 草圖向量文字閉合拓撲、孔洞雙環、曲線排字、非破壞性群組更新與純 TS TTF 解析
 * File: FreeWebCad/src/utils/__tests__/sketchTextGenerator.test.ts
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  BUILTIN_ISO_SANS_GLYPHS,
  generateSketchTextEntities,
  parseTrueTypeFont,
  createSyntheticTrueTypeFontBuffer,
  encodeArrayBufferToBase64,
} from '../fontTextGenerator';
import { computeSketchDiagnostics } from '../sketchTransformUtils';
import { computePolygonSignedArea } from '../../workers/cad/operations/wireFaceNesting';
import { useSketchStore } from '../../store/useSketchStore';
import { findTextGroupForEntity } from '../../viewport/tools/SketchTextTool';
import type { SketchArcEntity, SketchEntity, SketchLineEntity } from '../../types/sketch';

describe('Task 3.59: 2D Sketch Vector Text Generator & TrueType Parser', () => {
  beforeEach(() => {
    useSketchStore.getState().exitSketch();
  });

  it('驗證全內建字型與 "FWC-08AB" 具備零懸空頂點、零自相交且帶孔字元精確生成外環 + 孔島', () => {
    const res = generateSketchTextEntities({
      id: 'txt-fwc',
      text: 'FWC-08AB',
      origin: { x: 0, y: 0 },
      height: 10,
      charSpacingFactor: 1.0,
      italicAngleDeg: 0,
      alignment: 'LEFT',
    });

    expect(res.entities.length).toBeGreaterThan(20);
    expect(res.entities.every((e) => !e.isConstruction && e.textGroupId === 'txt-fwc')).toBe(true);

    const entityMap: Record<string, SketchEntity> = {};
    for (const e of res.entities) entityMap[e.id] = e;

    const diag = computeSketchDiagnostics(entityMap);
    expect(diag.openVertices).toEqual([]);
    expect(diag.selfIntersections).toEqual([]);
    expect(diag.degenerateEntities ?? []).toEqual([]);
    expect(diag.nonManifoldVertices ?? []).toEqual([]);
    expect(diag.canMakeWireFace).toBe(true);

    // 驗證每個含孔洞字元具備精確迴路數：0(2環), 8(3環), A(2環), B(3環)
    const poseMap = new Map(res.characterPoses.map((p) => [p.char, p.loopCount]));
    expect(poseMap.get('F')).toBe(1);
    expect(poseMap.get('W')).toBe(1);
    expect(poseMap.get('C')).toBe(1);
    expect(poseMap.get('0')).toBe(2);
    expect(poseMap.get('8')).toBe(3);
    expect(poseMap.get('A')).toBe(2);
    expect(poseMap.get('B')).toBe(3);

    // 逐字驗證內建字庫全符號 (A-Z, a-z, 0-9, 標點與 Ø/°/%) 無任何自相交或開放頂點
    for (const [ch, def] of Object.entries(BUILTIN_ISO_SANS_GLYPHS)) {
      if (ch === ' ') continue;
      const single = generateSketchTextEntities({
        id: `glyph-${ch.charCodeAt(0)}`,
        text: ch,
        origin: { x: 0, y: 0 },
        height: 10,
      });
      const singleMap: Record<string, SketchEntity> = {};
      for (const e of single.entities) singleMap[e.id] = e;
      const d = computeSketchDiagnostics(singleMap);
      expect(d.openVertices, `char '${ch}' openVertices`).toEqual([]);
      expect(d.selfIntersections, `char '${ch}' selfIntersections`).toEqual([]);
      expect(d.canMakeWireFace, `char '${ch}' canMakeWireFace`).toBe(true);
      expect(single.contours.length).toBe(def.contours.length);
    }
  });

  it('驗證斜體傾角 (15°) 錯切變換與沿 R=30mm 圓弧排字切線夾角誤差 < 0.5°', () => {
    // A. 斜體 15° 驗證
    const italicRes = generateSketchTextEntities({
      id: 'txt-italic',
      text: 'I',
      origin: { x: 0, y: 0 },
      height: 10,
      italicAngleDeg: 15,
      alignment: 'CENTER',
    });
    const xsBottom = italicRes.contours[0].filter((p) => p.y < 1).map((p) => p.x);
    const xsTop = italicRes.contours[0].filter((p) => p.y > 9).map((p) => p.x);
    const avgBottom = xsBottom.reduce((a, b) => a + b, 0) / xsBottom.length;
    const avgTop = xsTop.reduce((a, b) => a + b, 0) / xsTop.length;
    const expectedShear = 10 * Math.tan((15 * Math.PI) / 180);
    expect(Math.abs(avgTop - avgBottom - expectedShear)).toBeLessThan(1e-4);

    // B. 沿 R=30mm 圓弧導引排字驗證
    const arcGuide: SketchArcEntity = {
      id: 'guide-arc-30',
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 30,
      startAngle: 0,
      endAngle: Math.PI,
      isConstruction: false,
    };
    const arcRes = generateSketchTextEntities(
      {
        id: 'txt-on-arc',
        text: 'FWC-2026',
        origin: { x: 0, y: 0 },
        height: 6,
        alignment: 'CENTER',
        guideEntityId: arcGuide.id,
        offsetFromGuide: 2,
      },
      { [arcGuide.id]: arcGuide }
    );

    expect(arcRes.characterPoses.length).toBe(8);
    for (const pose of arcRes.characterPoses) {
      const rActual = Math.hypot(pose.baselineCenter.x, pose.baselineCenter.y);
      expect(Math.abs(rActual - 32)).toBeLessThan(1e-4);

      const phi = Math.atan2(pose.baselineCenter.y, pose.baselineCenter.x);
      // 順時針外環切線向量 T = (sin(phi), -cos(phi))
      const expectedTx = Math.sin(phi);
      const expectedTy = -Math.cos(phi);
      const actualTx = Math.cos(pose.tangentAngleRad);
      const actualTy = Math.sin(pose.tangentAngleRad);
      const cosErr = Math.max(-1, Math.min(1, expectedTx * actualTx + expectedTy * actualTy));
      const angleDiffDeg = (Math.acos(cosErr) * 180) / Math.PI;
      expect(angleDiffDeg).toBeLessThan(0.5);
    }

    // C. 沿直線與翻轉方向驗證
    const lineGuide: SketchLineEntity = {
      id: 'guide-line-1',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 50 },
      isConstruction: false,
    };
    const lineRes = generateSketchTextEntities(
      {
        id: 'txt-on-line',
        text: 'AB',
        origin: { x: 0, y: 0 },
        height: 5,
        alignment: 'CENTER',
        guideEntityId: lineGuide.id,
        reversePath: true,
      },
      { [lineGuide.id]: lineGuide }
    );
    expect((lineRes.characterPoses[0].tangentAngleRad * 180) / Math.PI).toBeCloseTo(-135, 3);
  });

  it('驗證 Store 非破壞性文字群組修改 ("A" -> "O") 與刪除完全不遺留任何孤兒線段或失效約束', () => {
    const store = useSketchStore.getState();
    store.startSketch('sk-text-store', 'plane-front');

    const groupA = store.addOrUpdateTextGroup({
      id: 'grp-1',
      text: 'A',
      origin: { x: 5, y: 5 },
      height: 10,
    });
    expect(useSketchStore.getState().textGroups.length).toBe(1);
    expect(groupA.generatedEntityIds.length).toBeGreaterThan(5);
    const oldEntityIds = new Set(groupA.generatedEntityIds);
    const oldConstraintIds = new Set(groupA.generatedConstraintIds);

    // 反查實體所屬文字群組 (供雙擊開啟編輯)
    const foundGrp = findTextGroupForEntity(
      groupA.generatedEntityIds[0],
      useSketchStore.getState().entities,
      useSketchStore.getState().textGroups
    );
    expect(foundGrp?.id).toBe('grp-1');

    // 非破壞性修改為 "O"
    const groupO = useSketchStore.getState().addOrUpdateTextGroup({
      id: 'grp-1',
      text: 'O',
      origin: { x: 5, y: 5 },
      height: 12,
    });
    const stateAfterUpdate = useSketchStore.getState();
    expect(stateAfterUpdate.textGroups.length).toBe(1);
    expect(stateAfterUpdate.textGroups[0].text).toBe('O');
    expect(stateAfterUpdate.textGroups[0].height).toBe(12);

    // 確保舊的 'A' 線段與約束 100% 清除
    for (const oldEid of oldEntityIds) {
      expect(stateAfterUpdate.entities[oldEid]).toBeUndefined();
    }
    for (const oldCid of oldConstraintIds) {
      expect(stateAfterUpdate.constraints[oldCid]).toBeUndefined();
    }
    // 所有剩餘約束皆不得引用不存在的圖元
    for (const c of Object.values(stateAfterUpdate.constraints)) {
      for (const t of c.targets) {
        expect(stateAfterUpdate.entities[t.entityId]).toBeDefined();
      }
    }
    expect(Object.keys(stateAfterUpdate.entities).length).toBe(groupO.generatedEntityIds.length);

    // 刪除文字群組後徹底清空
    useSketchStore.getState().removeTextGroup('grp-1');
    const stateAfterRemove = useSketchStore.getState();
    expect(stateAfterRemove.textGroups.length).toBe(0);
    expect(Object.keys(stateAfterRemove.entities).length).toBe(0);
    expect(Object.keys(stateAfterRemove.constraints).length).toBe(0);
  });

  it('驗證純 TypeScript SFNT TrueType (.ttf) 二進位解析器正確擷取 cmap/glyf 雙環輪廓並可生成草圖實體', () => {
    const ttfBuf = createSyntheticTrueTypeFontBuffer();
    const parsed = parseTrueTypeFont(ttfBuf);

    expect(parsed.unitsPerEm).toBe(1000);
    const glyphIdO = parsed.cmap.get('O'.charCodeAt(0));
    expect(glyphIdO).toBe(1);
    const glyphO = parsed.glyphs.get(glyphIdO!);
    expect(glyphO).toBeDefined();
    expect(glyphO!.advanceWidth).toBeCloseTo(0.7, 5);
    expect(glyphO!.contours.length).toBe(2);

    // 驗證外環 CCW (>0)、內孔 CW (<0)
    const areas = glyphO!.contours.map((c) => computePolygonSignedArea(c));
    expect(areas[0]).toBeGreaterThan(0);
    expect(areas[1]).toBeLessThan(0);

    const b64 = encodeArrayBufferToBase64(ttfBuf);
    const ttfEntitiesRes = generateSketchTextEntities({
      id: 'txt-custom-ttf',
      text: 'O',
      origin: { x: 0, y: 0 },
      height: 10,
      fontSource: 'CUSTOM_TTF',
      customFontName: 'Synthetic.ttf',
      customFontBase64: b64,
    });

    expect(ttfEntitiesRes.contours.length).toBe(2);
    const entityMap: Record<string, SketchEntity> = {};
    for (const e of ttfEntitiesRes.entities) entityMap[e.id] = e;
    const diag = computeSketchDiagnostics(entityMap);
    expect(diag.openVertices).toEqual([]);
    expect(diag.selfIntersections).toEqual([]);
    expect(diag.canMakeWireFace).toBe(true);
  });
});
