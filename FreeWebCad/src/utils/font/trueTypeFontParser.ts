import type { Point2D } from '../../types/sketch';
import {
  type FontGlyphDefinition,
  type ParsedTrueTypeFont,
  computeSignedArea,
  ensureWinding,
  sanitizeClosedPolygon,
} from './glyphPolygonPrimitives';

// ============================================================================
// Engine B: 純 TS SFNT TrueType (.ttf) 解析器（零外部依賴）
// ============================================================================

interface SfntTableRecord {
  offset: number;
  length: number;
}

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

function parseCmapTable(
  view: DataView,
  cmapOffset: number,
  maxLength: number
): Map<number, number> {
  const map = new Map<number, number>();
  if (cmapOffset + 4 > maxLength) return map;

  const numTables = view.getUint16(cmapOffset + 2, false);
  let chosenSubtableOffset = -1;
  let chosenFormat = -1;
  let bestPriority = -1;

  for (let i = 0; i < numTables; i++) {
    const recOff = cmapOffset + 4 + i * 8;
    if (recOff + 8 > maxLength) break;
    const platformID = view.getUint16(recOff, false);
    const encodingID = view.getUint16(recOff + 2, false);
    const relOff = view.getUint32(recOff + 4, false);
    const subOff = cmapOffset + relOff;
    if (subOff + 2 > maxLength) continue;
    const fmt = view.getUint16(subOff, false);

    let priority = 0;
    if (platformID === 3 && encodingID === 10 && fmt === 12) priority = 100;
    else if (platformID === 0 && fmt === 12) priority = 90;
    else if (platformID === 3 && encodingID === 1 && fmt === 4) priority = 80;
    else if (platformID === 0 && fmt === 4) priority = 70;
    else if (fmt === 4) priority = 50;

    if (priority > bestPriority) {
      bestPriority = priority;
      chosenSubtableOffset = subOff;
      chosenFormat = fmt;
    }
  }

  if (chosenSubtableOffset < 0) return map;

  if (chosenFormat === 12 && chosenSubtableOffset + 16 <= maxLength) {
    const numGroups = view.getUint32(chosenSubtableOffset + 12, false);
    for (let g = 0; g < numGroups; g++) {
      const gOff = chosenSubtableOffset + 16 + g * 12;
      if (gOff + 12 > maxLength) break;
      const startChar = view.getUint32(gOff, false);
      const endChar = view.getUint32(gOff + 4, false);
      const startGlyph = view.getUint32(gOff + 8, false);
      const span = Math.min(endChar - startChar + 1, 65536);
      for (let k = 0; k < span; k++) {
        map.set(startChar + k, startGlyph + k);
      }
    }
  } else if (chosenFormat === 4 && chosenSubtableOffset + 14 <= maxLength) {
    const segCountX2 = view.getUint16(chosenSubtableOffset + 6, false);
    const segCount = segCountX2 >> 1;
    const endCodeBase = chosenSubtableOffset + 14;
    const startCodeBase = endCodeBase + segCountX2 + 2;
    const idDeltaBase = startCodeBase + segCountX2;
    const idRangeOffsetBase = idDeltaBase + segCountX2;

    for (let s = 0; s < segCount; s++) {
      const endCode = view.getUint16(endCodeBase + s * 2, false);
      const startCode = view.getUint16(startCodeBase + s * 2, false);
      const idDelta = view.getInt16(idDeltaBase + s * 2, false);
      const idRangeOffset = view.getUint16(idRangeOffsetBase + s * 2, false);
      if (startCode === 0xffff && endCode === 0xffff) break;

      for (let code = startCode; code <= endCode; code++) {
        let glyphId = 0;
        if (idRangeOffset === 0) {
          glyphId = (code + idDelta) & 0xffff;
        } else {
          const ptrOff = idRangeOffsetBase + s * 2 + idRangeOffset + (code - startCode) * 2;
          if (ptrOff + 2 <= maxLength) {
            const rawId = view.getUint16(ptrOff, false);
            glyphId = rawId === 0 ? 0 : (rawId + idDelta) & 0xffff;
          }
        }
        map.set(code, glyphId);
      }
    }
  }

  return map;
}

interface RawGlyfPoint {
  x: number;
  y: number;
  onCurve: boolean;
}

function flattenQuadraticContour(rawPts: RawGlyfPoint[], subdivisions = 6): Point2D[] {
  if (rawPts.length === 0) return [];
  if (rawPts.length === 1) return [{ x: rawPts[0].x, y: rawPts[0].y }];

  // Reconstruct implicit on-curve midpoints between adjacent off-curve points
  const expanded: RawGlyfPoint[] = [];
  const n = rawPts.length;
  for (let i = 0; i < n; i++) {
    const cur = rawPts[i];
    const next = rawPts[(i + 1) % n];
    expanded.push(cur);
    if (!cur.onCurve && !next.onCurve) {
      expanded.push({
        x: (cur.x + next.x) * 0.5,
        y: (cur.y + next.y) * 0.5,
        onCurve: true,
      });
    }
  }

  // Rotate so first element is on-curve
  const firstOnIdx = expanded.findIndex((p) => p.onCurve);
  if (firstOnIdx < 0) {
    return expanded.map((p) => ({ x: p.x, y: p.y }));
  }
  const ordered = [
    ...expanded.slice(firstOnIdx),
    ...expanded.slice(0, firstOnIdx),
  ];

  const out: Point2D[] = [];
  let idx = 0;
  const len = ordered.length;
  while (idx < len) {
    const p0 = ordered[idx];
    const p1 = ordered[(idx + 1) % len];
    if (p1.onCurve) {
      out.push({ x: p0.x, y: p0.y });
      idx += 1;
    } else {
      const p2 = ordered[(idx + 2) % len];
      for (let s = 0; s < subdivisions; s++) {
        const t = s / subdivisions;
        const omt = 1 - t;
        out.push({
          x: omt * omt * p0.x + 2 * omt * t * p1.x + t * t * p2.x,
          y: omt * omt * p0.y + 2 * omt * t * p1.y + t * t * p2.y,
        });
      }
      idx += 2;
    }
  }

  return out;
}

function decodeGlyfContours(
  view: DataView,
  glyphId: number,
  locaOffsets: number[],
  glyfBase: number,
  scale: number,
  depth = 0
): Point2D[][] {
  if (depth > 8 || glyphId < 0 || glyphId + 1 >= locaOffsets.length) return [];
  const startRel = locaOffsets[glyphId];
  const endRel = locaOffsets[glyphId + 1];
  if (endRel <= startRel) return [];

  const off = glyfBase + startRel;
  if (off + 10 > view.byteLength) return [];

  const numberOfContours = view.getInt16(off, false);
  let cursor = off + 10;

  if (numberOfContours === 0) return [];

  if (numberOfContours > 0) {
    if (cursor + numberOfContours * 2 + 2 > view.byteLength) return [];
    const endPts: number[] = [];
    for (let c = 0; c < numberOfContours; c++) {
      endPts.push(view.getUint16(cursor, false));
      cursor += 2;
    }
    const numPoints = endPts[endPts.length - 1] + 1;
    const instructionLen = view.getUint16(cursor, false);
    cursor += 2 + instructionLen;

    const flags: number[] = [];
    while (flags.length < numPoints && cursor < view.byteLength) {
      const flag = view.getUint8(cursor++);
      flags.push(flag);
      if ((flag & 0x08) !== 0 && cursor < view.byteLength) {
        const repeatCount = view.getUint8(cursor++);
        for (let r = 0; r < repeatCount && flags.length < numPoints; r++) {
          flags.push(flag);
        }
      }
    }

    const xs: number[] = [];
    let curX = 0;
    for (let i = 0; i < numPoints; i++) {
      const f = flags[i] ?? 0;
      if ((f & 0x02) !== 0) {
        const dx = cursor < view.byteLength ? view.getUint8(cursor++) : 0;
        curX += (f & 0x10) !== 0 ? dx : -dx;
      } else if ((f & 0x10) === 0 && cursor + 1 < view.byteLength) {
        curX += view.getInt16(cursor, false);
        cursor += 2;
      }
      xs.push(curX);
    }

    const ys: number[] = [];
    let curY = 0;
    for (let i = 0; i < numPoints; i++) {
      const f = flags[i] ?? 0;
      if ((f & 0x04) !== 0) {
        const dy = cursor < view.byteLength ? view.getUint8(cursor++) : 0;
        curY += (f & 0x20) !== 0 ? dy : -dy;
      } else if ((f & 0x20) === 0 && cursor + 1 < view.byteLength) {
        curY += view.getInt16(cursor, false);
        cursor += 2;
      }
      ys.push(curY);
    }

    const contours: Point2D[][] = [];
    let prevStart = 0;
    for (let c = 0; c < numberOfContours; c++) {
      const last = endPts[c];
      const rawContour: RawGlyfPoint[] = [];
      for (let idx = prevStart; idx <= last && idx < numPoints; idx++) {
        rawContour.push({
          x: xs[idx] * scale,
          y: ys[idx] * scale,
          onCurve: (flags[idx] & 0x01) !== 0,
        });
      }
      prevStart = last + 1;
      const flat = sanitizeClosedPolygon(flattenQuadraticContour(rawContour), 1e-4);
      if (flat.length >= 3 && Math.abs(computeSignedArea(flat)) > 1e-6) {
        contours.push(flat);
      }
    }
    return contours;
  }

  // Composite glyph (numberOfContours < 0)
  const outContours: Point2D[][] = [];
  let hasMore = true;
  while (hasMore && cursor + 4 <= view.byteLength) {
    const flags = view.getUint16(cursor, false);
    const subGlyphId = view.getUint16(cursor + 2, false);
    cursor += 4;

    const words = (flags & 0x0001) !== 0;
    const argsXY = (flags & 0x0002) !== 0;
    let dx = 0;
    let dy = 0;
    if (words) {
      if (argsXY) {
        dx = view.getInt16(cursor, false) * scale;
        dy = view.getInt16(cursor + 2, false) * scale;
      }
      cursor += 4;
    } else {
      if (argsXY) {
        dx = view.getInt8(cursor) * scale;
        dy = view.getInt8(cursor + 1) * scale;
      }
      cursor += 2;
    }

    let a = 1;
    let b = 0;
    let c = 0;
    let d = 1;
    if ((flags & 0x0008) !== 0) {
      const s = view.getInt16(cursor, false) / 16384;
      a = s;
      d = s;
      cursor += 2;
    } else if ((flags & 0x0040) !== 0) {
      a = view.getInt16(cursor, false) / 16384;
      d = view.getInt16(cursor + 2, false) / 16384;
      cursor += 4;
    } else if ((flags & 0x0080) !== 0) {
      a = view.getInt16(cursor, false) / 16384;
      b = view.getInt16(cursor + 2, false) / 16384;
      c = view.getInt16(cursor + 4, false) / 16384;
      d = view.getInt16(cursor + 6, false) / 16384;
      cursor += 8;
    }

    const subContours = decodeGlyfContours(view, subGlyphId, locaOffsets, glyfBase, scale, depth + 1);
    for (const sc of subContours) {
      outContours.push(
        sc.map((p) => ({
          x: a * p.x + c * p.y + dx,
          y: b * p.x + d * p.y + dy,
        }))
      );
    }

    hasMore = (flags & 0x0020) !== 0;
  }

  return outContours;
}

/**
 * 純 TypeScript 解析標準 SFNT TrueType (.ttf) 二進位字型檔
 */
export function parseTrueTypeFont(buffer: ArrayBuffer | Uint8Array): ParsedTrueTypeFont {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 12) {
    throw new Error('無效的字型檔：檔案長度不足 SFNT 標頭大小');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sfntTag = readTag(view, 0);
  if (sfntTag === 'OTTO') {
    throw new Error('僅支援 TrueType (.ttf) 字型檔；尚不支援 PostScript/CFF (.otf) 輪廓');
  }
  const numTables = view.getUint16(4, false);
  const tables = new Map<string, SfntTableRecord>();

  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    if (recOff + 16 > bytes.byteLength) break;
    const tag = readTag(view, recOff);
    const offset = view.getUint32(recOff + 8, false);
    const length = view.getUint32(recOff + 12, false);
    tables.set(tag, { offset, length });
  }

  const required = ['head', 'maxp', 'hhea', 'hmtx', 'cmap', 'loca', 'glyf'];
  for (const tag of required) {
    if (!tables.has(tag)) {
      throw new Error(`無效的 TrueType (.ttf) 字型檔：缺少必要資料表 '${tag}'`);
    }
  }

  const head = tables.get('head')!;
  const maxp = tables.get('maxp')!;
  const hhea = tables.get('hhea')!;
  const hmtx = tables.get('hmtx')!;
  const cmapRec = tables.get('cmap')!;
  const loca = tables.get('loca')!;
  const glyf = tables.get('glyf')!;

  const unitsPerEm = Math.max(1, view.getUint16(head.offset + 18, false));
  const indexToLocFormat = view.getInt16(head.offset + 50, false);
  const numGlyphs = view.getUint16(maxp.offset + 4, false);
  const ascender = view.getInt16(hhea.offset + 4, false);
  const descender = view.getInt16(hhea.offset + 6, false);
  const numberOfHMetrics = view.getUint16(hhea.offset + 34, false);

  const glyphWidths: number[] = [];
  let lastAdv = unitsPerEm * 0.6;
  for (let i = 0; i < numGlyphs; i++) {
    if (i < numberOfHMetrics && hmtx.offset + i * 4 + 2 <= bytes.byteLength) {
      lastAdv = view.getUint16(hmtx.offset + i * 4, false);
    }
    glyphWidths.push(lastAdv);
  }

  const locaOffsets: number[] = [];
  for (let i = 0; i <= numGlyphs; i++) {
    if (indexToLocFormat === 0) {
      const off = loca.offset + i * 2;
      locaOffsets.push(off + 2 <= bytes.byteLength ? view.getUint16(off, false) * 2 : 0);
    } else {
      const off = loca.offset + i * 4;
      locaOffsets.push(off + 4 <= bytes.byteLength ? view.getUint32(off, false) : 0);
    }
  }

  const cmap = parseCmapTable(view, cmapRec.offset, bytes.byteLength);
  const scale = 1 / unitsPerEm;
  const glyphs = new Map<number, FontGlyphDefinition>();

  for (const glyphId of new Set(cmap.values())) {
    const rawContours = decodeGlyfContours(view, glyphId, locaOffsets, glyf.offset, scale);
    // 依據多邊形面積階層正規化外環 (CCW) 與孔洞 (CW)
    const normalizedContours = rawContours.map((poly, idx) => {
      let depth = 0;
      const areaA = Math.abs(computeSignedArea(poly));
      const testPt = poly[0];
      for (let j = 0; j < rawContours.length; j++) {
        if (idx === j) continue;
        if (Math.abs(computeSignedArea(rawContours[j])) > areaA && isPointInRing(testPt, rawContours[j])) {
          depth++;
        }
      }
      return ensureWinding(poly, depth % 2 === 0);
    });
    const advNorm = (glyphWidths[glyphId] ?? unitsPerEm * 0.6) * scale;
    glyphs.set(glyphId, {
      advanceWidth: advNorm,
      contours: normalizedContours,
    });
  }

  return {
    fontFamily: 'CustomTTF',
    unitsPerEm,
    ascender,
    descender,
    cmap,
    glyphs,
    glyphWidths,
  };
}

function isPointInRing(pt: Point2D, ring: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function encodeArrayBufferToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  if (typeof btoa === 'function') {
    return btoa(bin);
  }
  return Buffer.from(bytes).toString('base64');
}

export function decodeBase64ToUint8Array(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

const parsedTtfCache = new Map<string, ParsedTrueTypeFont>();

export function getParsedCustomFont(base64?: string): ParsedTrueTypeFont | null {
  if (!base64) return null;
  const cached = parsedTtfCache.get(base64);
  if (cached) return cached;
  try {
    const parsed = parseTrueTypeFont(decodeBase64ToUint8Array(base64));
    parsedTtfCache.set(base64, parsed);
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 在記憶體中組裝最小合法 SFNT TrueType (.ttf) 二進位測試字型（包含 'A', 'O' 簡易字形與 cmap/loca/glyf）
 */
export function createSyntheticTrueTypeFontBuffer(): Uint8Array {
  const unitsPerEm = 1000;
  const encodeGlyph = (contours: Array<Array<{ x: number; y: number; onCurve?: boolean }>>): Uint8Array => {
    const endPts: number[] = [];
    const pts: Array<{ x: number; y: number; onCurve: boolean }> = [];
    for (const c of contours) {
      for (const p of c) {
        pts.push({ x: Math.round(p.x), y: Math.round(p.y), onCurve: p.onCurve !== false });
      }
      endPts.push(pts.length - 1);
    }
    const headerLen = 10 + endPts.length * 2 + 2;
    const coordBytesLen = pts.length * 5; // 1 flag + 2 dx + 2 dy per point
    const buf = new Uint8Array(headerLen + coordBytesLen);
    const dv = new DataView(buf.buffer);
    dv.setInt16(0, contours.length, false);
    dv.setInt16(2, 0, false);
    dv.setInt16(4, 0, false);
    dv.setInt16(6, 700, false);
    dv.setInt16(8, 1000, false);
    let off = 10;
    for (const ep of endPts) {
      dv.setUint16(off, ep, false);
      off += 2;
    }
    dv.setUint16(off, 0, false); // instructionLength
    off += 2;
    for (const p of pts) {
      buf[off++] = p.onCurve ? 0x01 : 0x00;
    }
    let prevX = 0;
    for (const p of pts) {
      dv.setInt16(off, p.x - prevX, false);
      prevX = p.x;
      off += 2;
    }
    let prevY = 0;
    for (const p of pts) {
      dv.setInt16(off, p.y - prevY, false);
      prevY = p.y;
      off += 2;
    }
    return buf;
  };

  // Glyph 0: .notdef (empty rect), Glyph 1: 'O' outer+hole
  const g0 = encodeGlyph([[{ x: 50, y: 0 }, { x: 450, y: 0 }, { x: 450, y: 800 }, { x: 50, y: 800 }]]);
  const g1 = encodeGlyph([
    [{ x: 100, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 1000 }, { x: 100, y: 1000 }],
    [{ x: 240, y: 160 }, { x: 240, y: 840 }, { x: 460, y: 840 }, { x: 460, y: 160 }],
  ]);

  const pad4 = (a: Uint8Array): Uint8Array => {
    const rem = a.length % 4;
    if (rem === 0) return a;
    const out = new Uint8Array(a.length + (4 - rem));
    out.set(a);
    return out;
  };

  const head = new Uint8Array(54);
  new DataView(head.buffer).setUint16(18, unitsPerEm, false);
  new DataView(head.buffer).setInt16(50, 1, false); // long loca format

  const maxp = new Uint8Array(6);
  new DataView(maxp.buffer).setUint32(0, 0x00005000, false);
  new DataView(maxp.buffer).setUint16(4, 2, false);

  const hhea = new Uint8Array(36);
  const hheaV = new DataView(hhea.buffer);
  hheaV.setInt16(4, 1000, false);
  hheaV.setInt16(6, 0, false);
  hheaV.setUint16(34, 2, false);

  const hmtx = new Uint8Array(8);
  const hmtxV = new DataView(hmtx.buffer);
  hmtxV.setUint16(0, 500, false);
  hmtxV.setUint16(4, 700, false);

  // cmap format 4 mapping 'O' (79) -> glyph 1 (12 + 14 + 4*2 + 2 = 36+ bytes)
  const cmapFull = new Uint8Array(48);
  const cfV = new DataView(cmapFull.buffer);
  cfV.setUint16(2, 1, false);
  cfV.setUint16(4, 3, false);
  cfV.setUint16(6, 1, false);
  cfV.setUint32(8, 12, false);
  cfV.setUint16(12, 4, false); // format 4
  cfV.setUint16(14, 36, false);
  cfV.setUint16(18, 4, false); // segCount = 2 -> segCountX2 = 4
  cfV.setUint16(26, 79, false); // endCode[0] = 'O'
  cfV.setUint16(28, 0xffff, false); // endCode[1]
  cfV.setUint16(32, 79, false); // startCode[0] = 'O'
  cfV.setUint16(34, 0xffff, false); // startCode[1]
  cfV.setInt16(36, -78, false); // idDelta[0] = 1 - 79 = -78
  cfV.setInt16(38, 1, false); // idDelta[1] = 1
  cfV.setUint16(40, 0, false); // idRangeOffset[0]
  cfV.setUint16(42, 0, false); // idRangeOffset[1]

  const glyfRaw = new Uint8Array(g0.length + g1.length);
  glyfRaw.set(g0, 0);
  glyfRaw.set(g1, g0.length);

  const loca = new Uint8Array(12); // (2 + 1) * 4 bytes
  const locaV = new DataView(loca.buffer);
  locaV.setUint32(0, 0, false);
  locaV.setUint32(4, g0.length, false);
  locaV.setUint32(8, g0.length + g1.length, false);

  const tableEntries: Array<{ tag: string; data: Uint8Array }> = [
    { tag: 'cmap', data: pad4(cmapFull) },
    { tag: 'glyf', data: pad4(glyfRaw) },
    { tag: 'head', data: pad4(head) },
    { tag: 'hhea', data: pad4(hhea) },
    { tag: 'hmtx', data: pad4(hmtx) },
    { tag: 'loca', data: pad4(loca) },
    { tag: 'maxp', data: pad4(maxp) },
  ];

  const dirSize = 12 + tableEntries.length * 16;
  const totalBytes = dirSize + tableEntries.reduce((s, t) => s + t.data.length, 0);
  const out = new Uint8Array(totalBytes);
  const outV = new DataView(out.buffer);
  outV.setUint32(0, 0x00010000, false);
  outV.setUint16(4, tableEntries.length, false);

  let dataCursor = dirSize;
  for (let i = 0; i < tableEntries.length; i++) {
    const t = tableEntries[i];
    const rec = 12 + i * 16;
    for (let k = 0; k < 4; k++) {
      out[rec + k] = t.tag.charCodeAt(k);
    }
    outV.setUint32(rec + 8, dataCursor, false);
    outV.setUint32(rec + 12, t.data.length, false);
    out.set(t.data, dataCursor);
    dataCursor += t.data.length;
  }

  return out;
}

