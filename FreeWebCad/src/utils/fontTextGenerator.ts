/**
 * 2D 草圖向量文字幾何產生器、純 TS TrueType (.ttf) 解析器與曲線路徑排字核心
 * File: FreeWebCad/src/utils/fontTextGenerator.ts
 *
 * 嚴格架構與幾何守則：
 * 1. Zero 外部 npm 依賴 & 100% 離線可用（不引入 opentype.js，不聯網抓取字型）。
 * 2. Engine A (`BUILTIN_ISO_SANS`): 內建高精準閉合工程無襯線字型，全字集皆由嚴格封閉、
 *    無自相交、具備正向外環 (CCW) 與反向孔洞內環 (CW) 之多邊形輪廓組成，確保直接送入
 *    `makeWireFaces` Bullseye 演算法可精準挖出 `'0'`, `'8'`, `'A'`, `'B'`, `'O'`, `'P'`, `'R'` 等透空孔洞。
 * 3. Engine B (`parseTrueTypeFont`): 純 TypeScript SFNT `.ttf` 二進位解析器，支援 `head` / `maxp` /
 *    `hhea` / `hmtx` / `cmap` (Format 4/12) / `loca` / `glyf`（含簡易字形二次貝茲隱式中點離散化與複合字形）。
 * 4. 支援斜體變換 (`italicAngleDeg`)、對齊 (`LEFT`/`CENTER`/`RIGHT`) 與沿草圖 `LINE`/`ARC`/`CIRCLE` 路徑均勻排字。
 */

import type {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
  SketchTextGroup,
} from '../types/sketch';

import {
  type FontGlyphDefinition,
  type ParsedTrueTypeFont,
  type TextCharacterPose,
  type GenerateSketchTextResult,
  sanitizeClosedPolygon,
} from './font/glyphPolygonPrimitives';
import { populateBuiltinGlyphsPartA } from './font/builtinIsoSansPartA';
import { populateBuiltinGlyphsPartB } from './font/builtinIsoSansPartB';
import {
  parseTrueTypeFont,
  encodeArrayBufferToBase64,
  decodeBase64ToUint8Array,
  createSyntheticTrueTypeFontBuffer,
  getParsedCustomFont,
} from './font/trueTypeFontParser';

export type {
  FontGlyphDefinition,
  ParsedTrueTypeFont,
  TextCharacterPose,
  GenerateSketchTextResult,
};
export {
  parseTrueTypeFont,
  encodeArrayBufferToBase64,
  decodeBase64ToUint8Array,
  createSyntheticTrueTypeFontBuffer,
};

function buildBuiltinGlyphTable(): Record<string, FontGlyphDefinition> {
  const T = 0.13;
  const T2 = 0.12;
  const table: Record<string, FontGlyphDefinition> = {};
  populateBuiltinGlyphsPartA(table, T, T2);
  populateBuiltinGlyphsPartB(table, T, T2);
  return table;
}

export const BUILTIN_ISO_SANS_GLYPHS: Record<string, FontGlyphDefinition> = buildBuiltinGlyphTable();

// ============================================================================
// 路徑排字與閉合 SketchEntity[] 產生核心
// ============================================================================

function resolveGlyphForChar(
  ch: string,
  parsedFont: ParsedTrueTypeFont | null
): FontGlyphDefinition {
  if (parsedFont) {
    const code = ch.codePointAt(0) ?? 32;
    const gId = parsedFont.cmap.get(code);
    if (gId !== undefined && parsedFont.glyphs.has(gId)) {
      return parsedFont.glyphs.get(gId)!;
    }
  }
  return BUILTIN_ISO_SANS_GLYPHS[ch] ?? BUILTIN_ISO_SANS_GLYPHS[' ']!;
}

function getArcSweepRad(arc: SketchArcEntity): number {
  let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
  if (sweep <= 0) sweep += Math.PI * 2;
  return sweep;
}

interface PlacementFrame {
  origin: Point2D;
  tangentAngleRad: number;
}

function computeGuidePlacementFrame(
  guide: SketchEntity | undefined,
  sCenter: number,
  totalWidth: number,
  alignment: 'LEFT' | 'CENTER' | 'RIGHT',
  offsetFromGuide: number,
  reversePath: boolean,
  fallbackOrigin: Point2D,
  fallbackAngleRad: number
): PlacementFrame {
  const alignShift =
    alignment === 'CENTER'
      ? -totalWidth * 0.5
      : alignment === 'RIGHT'
      ? -totalWidth
      : 0;

  if (!guide) {
    const s = sCenter + alignShift;
    const tx = Math.cos(fallbackAngleRad);
    const ty = Math.sin(fallbackAngleRad);
    const nx = -ty;
    const ny = tx;
    return {
      origin: {
        x: fallbackOrigin.x + s * tx + offsetFromGuide * nx,
        y: fallbackOrigin.y + s * ty + offsetFromGuide * ny,
      },
      tangentAngleRad: fallbackAngleRad,
    };
  }

  if (guide.type === 'LINE') {
    const line = guide as SketchLineEntity;
    const dx = line.end.x - line.start.x;
    const dy = line.end.y - line.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) {
      return computeGuidePlacementFrame(
        undefined,
        sCenter,
        totalWidth,
        alignment,
        offsetFromGuide,
        reversePath,
        fallbackOrigin,
        fallbackAngleRad
      );
    }
    const baseStart = reversePath ? line.end : line.start;
    const ux = (reversePath ? -dx : dx) / len;
    const uy = (reversePath ? -dy : dy) / len;
    const nx = -uy;
    const ny = ux;
    const baseOffsetAlongLine =
      alignment === 'CENTER'
        ? (len - totalWidth) * 0.5
        : alignment === 'RIGHT'
        ? len - totalWidth
        : 0;
    const s = baseOffsetAlongLine + sCenter;
    return {
      origin: {
        x: baseStart.x + s * ux + offsetFromGuide * nx,
        y: baseStart.y + s * uy + offsetFromGuide * ny,
      },
      tangentAngleRad: Math.atan2(uy, ux),
    };
  }

  if (guide.type === 'ARC' || guide.type === 'CIRCLE') {
    const R = guide.radius;
    const effectiveR = Math.max(1e-3, R + (reversePath ? -offsetFromGuide : offsetFromGuide));
    const center = guide.center;

    let sweep = Math.PI * 2;
    let startA = 0;
    let endA = Math.PI * 2;
    if (guide.type === 'ARC') {
      sweep = getArcSweepRad(guide);
      startA = guide.startAngle;
      endA = startA + sweep;
    }
    const arcLen = effectiveR * sweep;
    const midA = guide.type === 'ARC' ? startA + sweep * 0.5 : Math.PI * 0.5;

    if (!reversePath) {
      // 順時針閱讀順序 (左至右沿外弧頂緣)：文字方向角 θ = φ - π/2，外法向 = (cos φ, sin φ)
      let startPhi: number;
      if (alignment === 'CENTER') {
        startPhi = midA + (totalWidth * 0.5) / effectiveR;
      } else if (alignment === 'RIGHT') {
        const rightAnchor = guide.type === 'ARC' ? startA : midA - Math.PI;
        startPhi = rightAnchor + totalWidth / effectiveR;
      } else {
        startPhi = guide.type === 'ARC' ? endA : Math.PI * 0.5 + (totalWidth * 0.5) / effectiveR;
      }
      const phi = startPhi - sCenter / effectiveR;
      return {
        origin: {
          x: center.x + effectiveR * Math.cos(phi),
          y: center.y + effectiveR * Math.sin(phi),
        },
        tangentAngleRad: phi - Math.PI * 0.5,
      };
    } else {
      // 翻轉為逆時針方向 (左至右沿內底弧)：文字方向角 θ = φ + π/2，內法向 = (-cos φ, -sin φ)
      const baseStartAlong =
        alignment === 'CENTER'
          ? (arcLen - totalWidth) * 0.5
          : alignment === 'RIGHT'
          ? arcLen - totalWidth
          : 0;
      const anchorA = guide.type === 'ARC' ? startA : 1.5 * Math.PI - (totalWidth * 0.5) / effectiveR;
      const phi =
        guide.type === 'ARC'
          ? anchorA + (baseStartAlong + sCenter) / effectiveR
          : 1.5 * Math.PI + (sCenter - totalWidth * 0.5) / effectiveR;
      return {
        origin: {
          x: center.x + effectiveR * Math.cos(phi),
          y: center.y + effectiveR * Math.sin(phi),
        },
        tangentAngleRad: phi + Math.PI * 0.5,
      };
    }
  }

  return computeGuidePlacementFrame(
    undefined,
    sCenter,
    totalWidth,
    alignment,
    offsetFromGuide,
    reversePath,
    fallbackOrigin,
    fallbackAngleRad
  );
}

let sketchTextRevSeq = 0;

/**
 * 將草圖文字群組配置轉換為 100% 封閉之 SketchLineEntity[] 與端點 COINCIDENT 約束
 */
export function generateSketchTextEntities(
  group: Omit<SketchTextGroup, 'generatedEntityIds' | 'generatedConstraintIds'>,
  existingEntities?: Record<string, SketchEntity>
): GenerateSketchTextResult {
  const rev = ++sketchTextRevSeq;
  const height = Number.isFinite(group.height) && group.height > 0.05 ? group.height : 10;
  const charSpacingFactor =
    Number.isFinite(group.charSpacingFactor) && (group.charSpacingFactor ?? 1) > 0
      ? (group.charSpacingFactor as number)
      : 1.0;
  const italicTan = Math.tan(((group.italicAngleDeg ?? 0) * Math.PI) / 180);
  const alignment = group.alignment ?? 'LEFT';
  const angleRad = ((group.angleDeg ?? 0) * Math.PI) / 180;
  const reversePath = Boolean(group.reversePath);
  const offsetFromGuide = group.offsetFromGuide ?? 0;

  const parsedCustom =
    group.fontSource === 'CUSTOM_TTF'
      ? getParsedCustomFont(group.customFontBase64)
      : null;

  const chars = Array.from(group.text ?? '');
  const glyphs = chars.map((ch) => resolveGlyphForChar(ch, parsedCustom));

  // 計算各字元推進寬度與基準視覺置中偏移
  const advWidths = glyphs.map((g) => g.advanceWidth * height * charSpacingFactor);
  const totalWidth = advWidths.reduce((s, w) => s + w, 0);

  const guideEntity =
    group.guideEntityId && existingEntities
      ? existingEntities[group.guideEntityId]
      : undefined;

  const entities: SketchLineEntity[] = [];
  const constraints: SketchConstraint[] = [];
  const transformedContours: Point2D[][] = [];
  const characterPoses: TextCharacterPose[] = [];

  let cursorS = 0;
  for (let ci = 0; ci < chars.length; ci++) {
    const ch = chars[ci];
    const glyph = glyphs[ci];
    const adv = advWidths[ci];
    const sCenter = cursorS + adv * 0.5;
    cursorS += adv;

    const frame = computeGuidePlacementFrame(
      guideEntity,
      sCenter,
      totalWidth,
      alignment,
      offsetFromGuide,
      reversePath,
      group.origin,
      angleRad
    );

    characterPoses.push({
      char: ch,
      charIndex: ci,
      baselineCenter: frame.origin,
      tangentAngleRad: frame.tangentAngleRad,
      loopCount: glyph.contours.length,
    });

    if (glyph.contours.length === 0) continue;

    // 計算字元視覺中心以便繞字元局部基準原點旋轉
    let minU = Infinity;
    let maxU = -Infinity;
    for (const c of glyph.contours) {
      for (const p of c) {
        if (p.x < minU) minU = p.x;
        if (p.x > maxU) maxU = p.x;
      }
    }
    const charMidU = Number.isFinite(minU) && Number.isFinite(maxU) ? (minU + maxU) * 0.5 : glyph.advanceWidth * 0.4;

    const cosT = Math.cos(frame.tangentAngleRad);
    const sinT = Math.sin(frame.tangentAngleRad);

    for (let li = 0; li < glyph.contours.length; li++) {
      const rawLoop = glyph.contours[li];
      const worldLoop = sanitizeClosedPolygon(
        rawLoop.map((p) => {
          const xBase = (p.x - charMidU) * height;
          const yLoc = p.y * height;
          const xSheared = xBase + yLoc * italicTan;
          return {
            x: frame.origin.x + xSheared * cosT - yLoc * sinT,
            y: frame.origin.y + xSheared * sinT + yLoc * cosT,
          };
        }),
        1e-4
      );
      if (worldLoop.length < 3) continue;

      transformedContours.push(worldLoop);

      const loopLineIds: string[] = [];
      for (let vi = 0; vi < worldLoop.length; vi++) {
        const a = worldLoop[vi];
        const b = worldLoop[(vi + 1) % worldLoop.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-4) continue;
        const lineId = `${group.id}-r${rev}-c${ci}-l${li}-s${vi}`;
        entities.push({
          id: lineId,
          type: 'LINE',
          start: { ...a },
          end: { ...b },
          isConstruction: false,
          textGroupId: group.id,
        });
        loopLineIds.push(lineId);
      }

      // 為封閉環首尾頂點寫入重合約束提示，並確保端點座標嚴格等位
      for (let vi = 0; vi < loopLineIds.length; vi++) {
        const curId = loopLineIds[vi];
        const nextId = loopLineIds[(vi + 1) % loopLineIds.length];
        constraints.push({
          id: `${group.id}-r${rev}-c${ci}-l${li}-k${vi}`,
          type: 'COINCIDENT',
          targets: [
            { entityId: curId, subIndex: 1 },
            { entityId: nextId, subIndex: 0 },
          ],
          isDriving: true,
        });
      }
    }
  }

  return {
    entities,
    constraints,
    contours: transformedContours,
    characterPoses,
    totalWidth,
  };
}

