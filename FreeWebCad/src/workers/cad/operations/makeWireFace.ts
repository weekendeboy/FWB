/**
 * OpenCASCADE.js 2D 草圖輪廓成邊、封閉線框組裝與 Bullseye 帶孔嵌套成面管線
 * File: FreeWebCad/src/workers/cad/operations/makeWireFace.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二、鐵律三與 docs/ARCHITECTURE_MAPPING.md 第 4.2 節：
 * 1. 幾何拓撲轉換與圖元離散化委託 wireEdgeBuilder.ts 處理
 * 2. 多邊形包圍盒、包含性、自相交檢測與相切偏移委託 wireFaceNesting.ts 處理
 * 3. 封閉環識別 (Wire Builder)：依據頂點重合走訪組裝封閉的 TopoDS_Wire
 * 4. 巢狀島嶼分類器 (Bullseye Classifier)：
 *    - 最外層線框歸類為 outerWire (CCW 逆時針方向)
 *    - 包含在外框內部的獨立封閉環（圓孔、槽孔）歸類為 innerHoleWires (CW 順時針方向)
 * 5. 平面成面：
 *    - BRepBuilderAPI_MakeFace_15(outerWire, true) 建立基底外框平面
 *    - mkFaceBase.Add(holeWire) 逐一挖除內孔
 * 6. 記憶體零洩漏：所有臨時 C++ 實例無條件納入 internalScope 統一管理釋放
 */

import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../types/occ';
import { SketchEntity, Point2D, type ContourResolveOptions } from '../../../types/sketch';
import { SketchPlaneDefinition, project2Dto3D } from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import { resolveContours } from './contourResolver';
import {
  computePolygonSignedArea,
  isPointInPolygon,
  computePolygonBBox,
  getInteriorTestPoint,
  checkSegmentsIntersection,
  distPointToSegment,
  computeMinPolygonDistance,
  isPolygonStrictlyInside,
  buildInwardOffsetPolygon,
  isAngleStrictlyOnArc,
} from './wireFaceNesting';
import {
  normalizeSketchEntities,
  buildEdgeSegmentsAndLoops,
  extractOpenProfileDetails,
  extractOpenProfileEntityIds,
  OpenProfileEndpoint,
} from './wireEdgeBuilder';

export interface WireFaceResult {
  face: TopoDS_Face;
  outerWire: TopoDS_Wire;
  innerWires: TopoDS_Wire[];
  isValid: boolean;
}

export type { OpenProfileEndpoint };
export { extractOpenProfileDetails, extractOpenProfileEntityIds };

export interface MakeWireFacesOptions extends ContourResolveOptions {
  /** 強制啟用 ContourResolver 2D 求交切分與最小閉合區域管線 */
  useContourResolver?: boolean;
}

/**
 * 主成面函式（單一外框快捷版）：將草圖圖元轉化為單一帶孔 TopoDS_Face
 * @remarks 生產環境（DAGEngine / CADWorker）請統一呼叫複數版 {@link makeWireFaces} 以支援多外框獨立輪廓 (P2-08)。
 */
export function makeWireFace(
  oc: OpenCascadeInstance,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  options?: MakeWireFacesOptions
): TopoDS_Face {
  const faces = makeWireFaces(oc, entities, plane, scope, options);
  if (faces.length === 0) {
    const openEndpoints = extractOpenProfileDetails(entities);
    if (openEndpoints.length > 0) {
      const first = openEndpoints[0];
      throw new Error(
        `makeWireFace: Sketch profile is open: entity [${first.entityId}] at (${first.point.x.toFixed(3)}, ${first.point.y.toFixed(3)}) is not closed.`
      );
    }
    throw new Error('makeWireFace: No valid closed wire profile found in sketch entities.');
  }
  return faces[0];
}

/**
 * 完整成面管線：支援多個獨立外圍外框，產出所有 TopoDS_Face 陣列
 */
export function makeWireFaces(
  oc: OpenCascadeInstance,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  options?: MakeWireFacesOptions
): TopoDS_Face[] {
  const shouldUseContourResolverDirectly =
    options?.useContourResolver === true ||
    options?.selectedContourIds !== undefined ||
    options?.selectedContours !== undefined;
  if (shouldUseContourResolverDirectly) {
    return resolveContours(oc, entities, plane, scope, options).faces;
  }

  const internalScope = new OCCTScope();
  try {
    const normalized = normalizeSketchEntities(entities);
    const { closedLoops, segments, validCircles } = buildEdgeSegmentsAndLoops(
      oc,
      normalized,
      plane,
      internalScope
    );

    // 0.5 圓與圓自相交 / 重疊 / 外切預檢 (P0-07 防護)
    for (let i = 0; i < validCircles.length; i++) {
      const c1 = validCircles[i];
      for (let j = i + 1; j < validCircles.length; j++) {
        const c2 = validCircles[j];
        const dx = c2.center.x - c1.center.x;
        const dy = c2.center.y - c1.center.y;
        const d = Math.hypot(dx, dy);
        const rDiff = Math.abs(c1.radius - c2.radius);
        const rSum = c1.radius + c2.radius;

        if (d <= 1e-4 && rDiff <= 1e-4) {
          throw new Error(
            `makeWireFaces: Self-intersecting wire detected (草圖輪廓自相交): circles [${c1.id}] and [${c2.id}] overlap at (${c1.center.x.toFixed(2)}, ${c1.center.y.toFixed(2)}).`
          );
        }

        if (d > rDiff + 1e-4 && d <= rSum + 1e-4) {
          const a = Math.max(
            -c1.radius,
            Math.min(
              c1.radius,
              (c1.radius * c1.radius - c2.radius * c2.radius + d * d) / (2 * d)
            )
          );
          const h = Math.sqrt(Math.max(0, c1.radius * c1.radius - a * a));
          const px = c1.center.x + (a * dx) / d;
          const py = c1.center.y + (a * dy) / d;
          const ix = px + (h * dy) / d;
          const iy = py - (h * dx) / d;
          throw new Error(
            `makeWireFaces: Self-intersecting wire detected (草圖輪廓自相交): circles [${c1.id}] and [${c2.id}] intersect near (${ix.toFixed(2)}, ${iy.toFixed(2)}).`
          );
        }
      }
    }

    // 3.5 2D 線段自相交檢驗 (P13-BOUND-04 預檢防護)：
    // 遍歷所有 2D 線段與圓弧細分段，若偵測到非端點交錯穿透 (如 8 字形自相交輪廓)，主動拋出明確語意錯誤
    for (let i = 0; i < segments.length; i++) {
      const segA = segments[i];
      for (let j = i + 1; j < segments.length; j++) {
        const segB = segments[j];
        for (let si = 0; si < segA.samples.length - 1; si++) {
          const a1 = segA.samples[si];
          const a2 = segA.samples[si + 1];
          for (let sj = 0; sj < segB.samples.length - 1; sj++) {
            const b1 = segB.samples[sj];
            const b2 = segB.samples[sj + 1];

            // 若兩子線段端點重合 (相鄰接合點)，跳過
            if (
              Math.hypot(a1.x - b1.x, a1.y - b1.y) < 1e-3 ||
              Math.hypot(a1.x - b2.x, a1.y - b2.y) < 1e-3 ||
              Math.hypot(a2.x - b1.x, a2.y - b1.y) < 1e-3 ||
              Math.hypot(a2.x - b2.x, a2.y - b2.y) < 1e-3
            ) {
              continue;
            }

            const hit = checkSegmentsIntersection(a1, a2, b1, b2);
            if (hit.intersects) {
              throw new Error(
                `makeWireFaces: Self-intersecting wire detected: segments [${segA.sourceEntityId}] and [${segB.sourceEntityId}] cross near (${hit.point!.x.toFixed(2)}, ${hit.point!.y.toFixed(2)}).`
              );
            }
          }
        }
      }
    }

    // 3.6 圓與直線/圓弧交錯預檢 (P0-07 防護)
    for (const circ of validCircles) {
      for (const line of normalized.lines) {
        if (Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y) <= 1e-4) continue;
        const minDist = distPointToSegment(circ.center, line.start, line.end);
        const dStart = Math.hypot(line.start.x - circ.center.x, line.start.y - circ.center.y);
        const dEnd = Math.hypot(line.end.x - circ.center.x, line.end.y - circ.center.y);
        const maxDist = Math.max(dStart, dEnd);

        if (minDist < circ.radius - 1e-4 && maxDist > circ.radius + 1e-4) {
          const dx = line.end.x - line.start.x;
          const dy = line.end.y - line.start.y;
          const l2 = dx * dx + dy * dy;
          const t =
            l2 > 1e-12
              ? Math.max(
                  0,
                  Math.min(
                    1,
                    ((circ.center.x - line.start.x) * dx + (circ.center.y - line.start.y) * dy) / l2
                  )
                )
              : 0;
          const nearPt = { x: line.start.x + t * dx, y: line.start.y + t * dy };
          throw new Error(
            `makeWireFaces: Self-intersecting wire detected (草圖輪廓自相交): circle [${circ.id}] crosses line [${line.id}] near (${nearPt.x.toFixed(2)}, ${nearPt.y.toFixed(2)}).`
          );
        }
      }

      for (const arc of normalized.arcs) {
        let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
        if (sweep <= 0) sweep += Math.PI * 2;
        if (sweep <= 1e-4 || arc.radius <= 1e-4) continue;

        const dx = arc.center.x - circ.center.x;
        const dy = arc.center.y - circ.center.y;
        const d = Math.hypot(dx, dy);
        const rDiff = Math.abs(circ.radius - arc.radius);
        const rSum = circ.radius + arc.radius;

        if (d <= 1e-4 && rDiff <= 1e-4) {
          throw new Error(
            `makeWireFaces: Self-intersecting wire detected (草圖輪廓自相交): circle [${circ.id}] overlaps arc [${arc.id}] at (${circ.center.x.toFixed(2)}, ${circ.center.y.toFixed(2)}).`
          );
        }

        if (d > rDiff + 1e-4 && d < rSum - 1e-4) {
          const a = (circ.radius * circ.radius - arc.radius * arc.radius + d * d) / (2 * d);
          const h = Math.sqrt(Math.max(0, circ.radius * circ.radius - a * a));
          const px = circ.center.x + (a * dx) / d;
          const py = circ.center.y + (a * dy) / d;
          const intersections: Point2D[] = [
            { x: px + (h * dy) / d, y: py - (h * dx) / d },
            { x: px - (h * dy) / d, y: py + (h * dx) / d },
          ];

          for (const inter of intersections) {
            const theta = Math.atan2(inter.y - arc.center.y, inter.x - arc.center.x);
            if (isAngleStrictlyOnArc(theta, arc.startAngle, sweep, 1e-4)) {
              throw new Error(
                `makeWireFaces: Self-intersecting wire detected (草圖輪廓自相交): circle [${circ.id}] crosses arc [${arc.id}] near (${inter.x.toFixed(2)}, ${inter.y.toFixed(2)}).`
              );
            }
          }
        }
      }
    }

    // 4. 走訪連接線段與圓弧成封閉線框 (Wire Builder)
    const used = new Uint8Array(segments.length);
    const TOL = 1e-3;
    const OCCT_CONFUSION = 1e-7;
    let hasUnclosedChain = false;

    const repairPlanarWireMicroGaps = (
      wire: TopoDS_Wire,
      maxGap: number
    ): TopoDS_Wire => {
      if (
        typeof oc.ShapeFix_Wire_2 !== 'function' ||
        typeof oc.BRepBuilderAPI_MakeFace_9 !== 'function'
      ) {
        return wire;
      }
      try {
        const pOrig = internalScope.track(
          new oc.gp_Pnt_3(plane.origin.x, plane.origin.y, plane.origin.z)
        );
        const nDir = internalScope.track(
          new oc.gp_Dir_4(plane.normal.x, plane.normal.y, plane.normal.z)
        );
        const pln = internalScope.track(new oc.gp_Pln_3(pOrig, nDir));
        const mkRef = internalScope.track(
          new oc.BRepBuilderAPI_MakeFace_9(pln, -1e4, 1e4, -1e4, 1e4)
        );
        if (!mkRef.IsDone()) return wire;
        const refFace = internalScope.track(mkRef.Face());
        const fixTol = Math.min(2e-3, Math.max(1e-4, maxGap * 2));
        const fixer = internalScope.track(new oc.ShapeFix_Wire_2(wire, refFace, fixTol));
        fixer.FixReorder_1?.();
        fixer.FixConnected_1?.(fixTol);
        fixer.FixClosed?.(fixTol);
        if (fixer.Perform()) {
          const fixedWire = internalScope.track(fixer.Wire());
          if (!fixedWire.IsNull()) {
            return fixedWire;
          }
        }
      } catch {
        // ShapeFix 僅作次微米微隙縫合輔助；最終仍由 BRepCheck_Analyzer 嚴格把關
      }
      return wire;
    };

    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;

      const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
      mkWire.Add_1(segments[i].edge);
      used[i] = 1;

      const loopStart = segments[i].start;
      let currentEnd = segments[i].end;
      const loopPolygon: Point2D[] = [...segments[i].samples];
      let maxJunctionGap = 0;

      let foundNext = true;
      while (foundNext) {
        // 檢查是否已封閉
        const closeDist = Math.hypot(currentEnd.x - loopStart.x, currentEnd.y - loopStart.y);
        if (closeDist <= TOL) {
          if (closeDist > maxJunctionGap) maxJunctionGap = closeDist;
          break;
        }

        foundNext = false;
        for (let j = 0; j < segments.length; j++) {
          if (used[j]) continue;

          // 情況 A：順向接合 (start 與 currentEnd 重合)
          const distStart = Math.hypot(
            segments[j].start.x - currentEnd.x,
            segments[j].start.y - currentEnd.y
          );
          if (distStart <= TOL) {
            if (distStart > maxJunctionGap) maxJunctionGap = distStart;
            mkWire.Add_1(segments[j].edge);
            currentEnd = segments[j].end;
            loopPolygon.push(...segments[j].samples.slice(1));
            used[j] = 1;
            foundNext = true;
            break;
          }

          // 情況 B：反向接合 (end 與 currentEnd 重合)
          const distEnd = Math.hypot(
            segments[j].end.x - currentEnd.x,
            segments[j].end.y - currentEnd.y
          );
          if (distEnd <= TOL) {
            if (distEnd > maxJunctionGap) maxJunctionGap = distEnd;
            mkWire.Add_1(segments[j].edge);
            currentEnd = segments[j].start;
            loopPolygon.push(...[...segments[j].samples].reverse().slice(1));
            used[j] = 1;
            foundNext = true;
            break;
          }
        }
      }

      // 檢查成線是否封閉且合法
      const finalCloseDist = Math.hypot(currentEnd.x - loopStart.x, currentEnd.y - loopStart.y);
      if (finalCloseDist <= TOL && mkWire.IsDone()) {
        if (finalCloseDist > maxJunctionGap) maxJunctionGap = finalCloseDist;
        let wire = internalScope.track(mkWire.Wire());
        if (maxJunctionGap > OCCT_CONFUSION) {
          wire = repairPlanarWireMicroGaps(wire, maxJunctionGap);
        }
        const signedArea = computePolygonSignedArea(loopPolygon);
        // 攔截退化零面積封閉環（例如來回重疊線段構成面積 ≈ 0 之無效線框）
        if (Math.abs(signedArea) <= 1e-6) {
          hasUnclosedChain = true;
          continue;
        }
        const bbox = computePolygonBBox(loopPolygon);
        const testPoint = getInteriorTestPoint(loopPolygon, bbox);

        closedLoops.push({
          wire,
          polygon: loopPolygon,
          bbox,
          signedArea,
          testPoint,
          depth: 0,
        });
      } else {
        hasUnclosedChain = true;
      }
    }

    if (closedLoops.length === 0 || hasUnclosedChain) {
      try {
        const resolved = resolveContours(oc, entities, plane, scope, options);
        if (resolved.faces.length > 0) {
          return resolved.faces;
        }
      } catch {
        // 若解析亦無有效閉合面域，續行原有空結果 / fallback
      }
      if (closedLoops.length === 0) {
        return [];
      }
    }

    // 5. 巢狀島嶼分類器 (Bullseye Classifier)
    // 計算包含關係：計算每個 loop 被多少個更大的 loop 包含
    const nLoops = closedLoops.length;
    for (let i = 0; i < nLoops; i++) {
      for (let j = 0; j < nLoops; j++) {
        if (i === j) continue;
        const outerBox = closedLoops[j].bbox;
        const innerBox = closedLoops[i].bbox;
        const outerArea = Math.abs(closedLoops[j].signedArea);
        const innerArea = Math.abs(closedLoops[i].signedArea);

        if (
          outerArea > innerArea &&
          outerBox.minX <= innerBox.minX + 1e-4 &&
          outerBox.minY <= innerBox.minY + 1e-4 &&
          outerBox.maxX >= innerBox.maxX - 1e-4 &&
          outerBox.maxY >= innerBox.maxY - 1e-4
        ) {
          if (isPointInPolygon(closedLoops[i].testPoint, closedLoops[j].polygon)) {
            closedLoops[i].depth += 1;
          }
        }
      }
    }

    // 分組：Depth 為偶數 (0, 2, ...) 者為外圍外框，Depth 為奇數 (1, 3, ...) 者為其內孔
    const outerLoops = closedLoops.filter((l) => l.depth % 2 === 0);
    const resultFaces: TopoDS_Face[] = [];

    for (const outer of outerLoops) {
      // 找出直接屬於此 outerLoop 的內孔 (depth = outer.depth + 1 且其 testPoint 位於 outer.polygon 內)
      const holes = closedLoops.filter((l) => {
        if (l.depth !== outer.depth + 1) return false;
        const outerBox = outer.bbox;
        const holeBox = l.bbox;
        if (
          outerBox.minX <= holeBox.minX + 1e-4 &&
          outerBox.minY <= holeBox.minY + 1e-4 &&
          outerBox.maxX >= holeBox.maxX - 1e-4 &&
          outerBox.maxY >= holeBox.maxY - 1e-4
        ) {
          return isPointInPolygon(l.testPoint, outer.polygon);
        }
        return false;
      });

      // 依據 SolidWorks / OCCT 規範：外框需為 CCW 逆時針 (signedArea > 0)
      // 若多邊形為 CW 順時針 (signedArea < 0)，則反轉 wire 方向
      if (outer.signedArea < 0) {
        (outer.wire as TopoDS_Shape).Reverse?.();
      }

      // 建立基底外框平面
      const mkFaceBase = internalScope.track(new oc.BRepBuilderAPI_MakeFace_15(outer.wire, true));
      if (!mkFaceBase.IsDone()) continue;

      // 逐一嵌入孔洞 (Holes)
      for (const hole of holes) {
        let wireToAdd = hole.wire;
        let holeSignedArea = hole.signedArea;

        // 檢驗內孔與外框多邊形之最小距離 (P13-GEOM-03 / P2-07 防護)
        const minDist = computeMinPolygonDistance(hole.polygon, outer.polygon);
        if (minDist <= 1e-4) {
          // 偵測到孔洞與外框相切 (Tangent Contact) 共享奇異頂點
          const charSize = Math.max(
            1.0,
            Math.max(hole.bbox.maxX - hole.bbox.minX, hole.bbox.maxY - hole.bbox.minY)
          );
          const scale = 1 - Math.min(0.01, 2e-4 / charSize);
          const scaledPoly = hole.polygon.map((pt) => ({
            x: hole.testPoint.x + (pt.x - hole.testPoint.x) * scale,
            y: hole.testPoint.y + (pt.y - hole.testPoint.y) * scale,
          }));

          if (isPolygonStrictlyInside(scaledPoly, outer.polygon, 1e-6)) {
            const trsf = internalScope.track(new oc.gp_Trsf_1());
            const center3D = project2Dto3D(hole.testPoint, plane);
            const pCenter = internalScope.track(new oc.gp_Pnt_3(center3D.x, center3D.y, center3D.z));
            const trsfWithScale = trsf as unknown as {
              SetScale?: (origin: typeof pCenter, scale: number) => void;
              SetScale_1?: (origin: typeof pCenter, scale: number) => void;
            };
            if (typeof trsfWithScale.SetScale === 'function') {
              trsfWithScale.SetScale(pCenter, scale);
            } else if (typeof trsfWithScale.SetScale_1 === 'function') {
              trsfWithScale.SetScale_1(pCenter, scale);
            }
            const xform = internalScope.track(new oc.BRepBuilderAPI_Transform_2(hole.wire, trsf, true));
            wireToAdd = internalScope.track(oc.TopoDS.Wire_1(xform.Shape()));
          } else {
            // 凹多邊形或非對稱內孔：等比縮放可能使另一側頂點穿出外框，改採逐頂點向內法向偏移 (2e-4 mm)
            const offsetPoly = buildInwardOffsetPolygon(hole.polygon, outer.polygon, 2e-4);
            if (!offsetPoly) {
              throw new Error(
                'makeWireFaces: Tangent inner hole could not be safely offset strictly inside outer profile.'
              );
            }
            const mkOffsetWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
            for (let k = 0; k < offsetPoly.length; k++) {
              const a2d = offsetPoly[k];
              const b2d = offsetPoly[(k + 1) % offsetPoly.length];
              const a3d = project2Dto3D(a2d, plane);
              const b3d = project2Dto3D(b2d, plane);
              const p1 = internalScope.track(new oc.gp_Pnt_3(a3d.x, a3d.y, a3d.z));
              const p2 = internalScope.track(new oc.gp_Pnt_3(b3d.x, b3d.y, b3d.z));
              const mkE = internalScope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
              if (!mkE.IsDone()) continue;
              const edge = internalScope.track(mkE.Edge());
              mkOffsetWire.Add_1(edge);
            }
            if (!mkOffsetWire.IsDone()) {
              throw new Error(
                'makeWireFaces: Failed to build inward-offset wire for tangent concave inner hole.'
              );
            }
            wireToAdd = internalScope.track(mkOffsetWire.Wire());
            holeSignedArea = computePolygonSignedArea(offsetPoly);
          }
        }

        // 內孔在 B-Rep 規則中，方向應與外框相反 (若為 CCW 則需 Reverse 為 CW)
        if (holeSignedArea > 0) {
          (wireToAdd as TopoDS_Shape).Reverse?.();
        }

        mkFaceBase.Add(wireToAdd);
      }

      const builtFace = scope.track(mkFaceBase.Face());
      // 以 BRepCheck_Analyzer 進行 2-Manifold 流形校驗 (P13-GEOM-03 防護)
      const analyzer = internalScope.track(new oc.BRepCheck_Analyzer(builtFace, true));
      if (!analyzer.IsValid_1(builtFace)) {
        throw new Error(
          'makeWireFaces: Generated face is topologically non-manifold according to BRepCheck_Analyzer.'
        );
      }

      resultFaces.push(builtFace);
    }

    return resultFaces;
  } finally {
    internalScope.dispose();
  }
}
