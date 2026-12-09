/**
 * SolidWorks Offset Entities (等距實體) 幾何引擎與預覽管理器
 * File: FreeWebCad/src/viewport/tools/OffsetEntitiesTool.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  SketchConstraint,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { ellipseArcStartPoint, ellipseArcEndPoint } from '../../utils/curveIntersections';
import { evaluateBSplineDerivative } from '../../utils/bsplineMath';
import { generateId } from './trim/splitEntity';
import {
  chainAndOrderMixedCurves,
  chainAndOrderSegments,
  type LineChain,
  type MixedCurveChain,
  type OrientedCurveSegment,
  getSegmentEndpointTangents,
} from './offset/offsetChainBuilder';
import {
  expandEntitiesWithMeta,
  offsetCircle,
  offsetArc,
  offsetEllipse,
  offsetArcOfEllipse,
  getEllipseTangentAtAngle,
  offsetBSpline,
  appendBidirectionalCaps,
} from './offset/offsetCurveGenerator';
import { offsetLineChain, offsetMixedChain } from './offset/offsetMixedChain';

export interface OffsetOptions {
  /** 等距偏移距離 (mm，正值向左/外側，負值向右/內側) */
  distance: number;
  /** 是否為雙向等距 */
  bidirectional?: boolean;
  /** 開放輪廓雙向等距之端點封口方式 */
  capEnds?: 'NONE' | 'LINE' | 'ARC';
  /** 是否將原始圖元切換為建構線 */
  makeBaseConstruction?: boolean;
  /** 是否自動建立參數化等距驅動約束鏈 (預設 true) */
  addOffsetConstraints?: boolean;
}

export interface OffsetResult {
  newEntities: SketchEntity[];
  modifiedEntities: SketchEntity[];
  newConstraints: SketchConstraint[];
}

export type { LineChain, OrientedCurveSegment, MixedCurveChain };

export interface OffsetPreviewConfig {
  selectedEntityIds: string[];
  options: OffsetOptions;
  previewEntities: SketchEntity[];
}

export type OffsetPreviewListener = (config: OffsetPreviewConfig | null) => void;
let activeOffsetPreviewConfig: OffsetPreviewConfig | null = null;
const offsetPreviewListeners: Set<OffsetPreviewListener> = new Set();

export function setActiveOffsetPreview(config: OffsetPreviewConfig | null): void {
  activeOffsetPreviewConfig = config;
  offsetPreviewListeners.forEach((listener) => listener(config));
}

export function getActiveOffsetPreview(): OffsetPreviewConfig | null {
  return activeOffsetPreviewConfig;
}

export function subscribeOffsetPreview(listener: OffsetPreviewListener): () => void {
  offsetPreviewListeners.add(listener);
  return () => {
    offsetPreviewListeners.delete(listener);
  };
}

export {
  chainAndOrderMixedCurves,
  chainAndOrderSegments,
};

/**
 * 等距圖元主要入口函式
 */
export function offsetEntities(
  selectedEntities: SketchEntity[],
  options: OffsetOptions
): OffsetResult {
  const {
    distance,
    bidirectional = false,
    capEnds = 'LINE',
    makeBaseConstruction = false,
    addOffsetConstraints = true,
  } = options;

  if (Math.abs(distance) < 1e-4) {
    return { newEntities: [], modifiedEntities: [], newConstraints: [] };
  }

  const { expanded, syntheticIds } = expandEntitiesWithMeta(selectedEntities);
  const newEntities: SketchEntity[] = [];
  const newConstraints: SketchConstraint[] = [];
  const modifiedEntities: SketchEntity[] = [];

  if (makeBaseConstruction) {
    for (const ent of selectedEntities) {
      modifiedEntities.push({
        ...ent,
        isConstruction: true,
      });
    }
  }

  // 1. 獨立圓形
  const circles = expanded.filter((e): e is SketchCircleEntity => e.type === 'CIRCLE');
  for (const circ of circles) {
    const offsetCircs = offsetCircle(circ, distance, bidirectional);
    newEntities.push(...offsetCircs);

    if (addOffsetConstraints) {
      for (const oCirc of offsetCircs) {
        newConstraints.push({
          id: generateId('c-conc-circle'),
          type: 'CONCENTRIC',
          targets: [
            { entityId: circ.id, subIndex: -1 },
            { entityId: oCirc.id, subIndex: -1 },
          ],
          isDriving: true,
        });
        const d = Math.abs(oCirc.radius - circ.radius);
        if (d > 1e-4) {
          newConstraints.push({
            id: generateId('c-dist-circle'),
            type: 'DISTANCE',
            targets: [
              { entityId: circ.id, subIndex: -1 },
              { entityId: oCirc.id, subIndex: -1 },
            ],
            value: d,
            isDriving: true,
          });
        }
      }
    }
  }

  // 1B. 獨立橢圓
  const ellipses = expanded.filter((e): e is SketchEllipseEntity => e.type === 'ELLIPSE');
  for (const el of ellipses) {
    const offsetEls = offsetEllipse(el, distance, bidirectional);
    newEntities.push(...offsetEls);

    if (addOffsetConstraints) {
      for (const oEl of offsetEls) {
        newConstraints.push({
          id: generateId('c-conc-ellipse'),
          type: 'CONCENTRIC',
          targets: [
            { entityId: el.id, subIndex: -1 },
            { entityId: oEl.id, subIndex: -1 },
          ],
          isDriving: true,
        });
      }
    }
  }

  // 1C. 獨立橢圓弧
  const elArcs = expanded.filter((e): e is SketchArcOfEllipseEntity => e.type === 'ARC_OF_ELLIPSE');
  for (const arc of elArcs) {
    const a1 = offsetArcOfEllipse(arc, distance);
    if (a1) newEntities.push(a1);

    if (bidirectional) {
      const a2 = offsetArcOfEllipse(arc, -distance);
      if (a2) newEntities.push(a2);

      if (a1 && a2 && capEnds !== 'NONE') {
        const sTan = getEllipseTangentAtAngle(arc, arc.startAngle);
        const eTan = getEllipseTangentAtAngle(arc, arc.endAngle);
        appendBidirectionalCaps(
          { point: ellipseArcStartPoint(a1), entityId: a1.id, subIndex: 0 },
          { point: ellipseArcStartPoint(a2), entityId: a2.id, subIndex: 0 },
          { x: -sTan.x, y: -sTan.y },
          distance,
          capEnds,
          newEntities,
          newConstraints
        );
        appendBidirectionalCaps(
          { point: ellipseArcEndPoint(a1), entityId: a1.id, subIndex: 1 },
          { point: ellipseArcEndPoint(a2), entityId: a2.id, subIndex: 1 },
          eTan,
          distance,
          capEnds,
          newEntities,
          newConstraints
        );
      }
    }
  }

  // 1D. 獨立 B-Spline 曲線
  const bsplines = expanded.filter((e): e is SketchBSplineEntity => e.type === 'BSPLINE');
  for (const bsp of bsplines) {
    const b1 = offsetBSpline(bsp, distance);
    newEntities.push(b1);

    if (bidirectional) {
      const b2 = offsetBSpline(bsp, -distance);
      newEntities.push(b2);

      if (!bsp.periodic && capEnds !== 'NONE') {
        const sTan = evaluateBSplineDerivative(bsp, 0);
        const eTan = evaluateBSplineDerivative(bsp, 1);
        const lenS = Math.hypot(sTan.x, sTan.y) || 1e-6;
        const lenE = Math.hypot(eTan.x, eTan.y) || 1e-6;
        const uSTan: Point2D = { x: sTan.x / lenS, y: sTan.y / lenS };
        const uETan: Point2D = { x: eTan.x / lenE, y: eTan.y / lenE };

        appendBidirectionalCaps(
          { point: b1.poles[0], entityId: b1.id, subIndex: 0 },
          { point: b2.poles[0], entityId: b2.id, subIndex: 0 },
          { x: -uSTan.x, y: -uSTan.y },
          distance,
          capEnds,
          newEntities,
          newConstraints
        );
        appendBidirectionalCaps(
          { point: b1.poles[b1.poles.length - 1], entityId: b1.id, subIndex: b1.poles.length - 1 },
          { point: b2.poles[b2.poles.length - 1], entityId: b2.id, subIndex: b2.poles.length - 1 },
          uETan,
          distance,
          capEnds,
          newEntities,
          newConstraints
        );
      }
    }
  }

  // 2. 將所有 LINE 與 ARC 統一編排為混合拓撲鏈 (P1-02)
  const curveEntities = expanded.filter(
    (e): e is SketchLineEntity | SketchArcEntity => e.type === 'LINE' || e.type === 'ARC'
  );

  if (curveEntities.length > 0) {
    const mixedChains = chainAndOrderMixedCurves(curveEntities);

    for (const chain of mixedChains) {
      const hasArc = chain.segments.some((s) => s.entity.type === 'ARC');

      // 2A. 單一獨立圓弧 (保持完全相容單弧同心與封口行為)
      if (chain.segments.length === 1 && chain.segments[0].entity.type === 'ARC') {
        const arc = chain.segments[0].entity;
        const a1 = offsetArc(arc, distance);
        newEntities.push(a1);

        if (addOffsetConstraints) {
          newConstraints.push({
            id: generateId('c-conc-arc'),
            type: 'CONCENTRIC',
            targets: [
              { entityId: arc.id, subIndex: -1 },
              { entityId: a1.id, subIndex: -1 },
            ],
            isDriving: true,
          });
          const d = Math.abs(a1.radius - arc.radius);
          if (d > 1e-4) {
            newConstraints.push({
              id: generateId('c-dist-arc'),
              type: 'DISTANCE',
              targets: [
                { entityId: arc.id, subIndex: -1 },
                { entityId: a1.id, subIndex: -1 },
              ],
              value: d,
              isDriving: true,
            });
          }
        }

        if (bidirectional) {
          const a2 = offsetArc(arc, -distance);
          newEntities.push(a2);

          if (addOffsetConstraints) {
            newConstraints.push({
              id: generateId('c-conc-arc'),
              type: 'CONCENTRIC',
              targets: [
                { entityId: arc.id, subIndex: -1 },
                { entityId: a2.id, subIndex: -1 },
              ],
              isDriving: true,
            });
            const d = Math.abs(a2.radius - arc.radius);
            if (d > 1e-4) {
              newConstraints.push({
                id: generateId('c-dist-arc'),
                type: 'DISTANCE',
                targets: [
                  { entityId: arc.id, subIndex: -1 },
                  { entityId: a2.id, subIndex: -1 },
                ],
                value: d,
                isDriving: true,
              });
            }
          }

          if (capEnds !== 'NONE') {
            const tangents = getSegmentEndpointTangents(chain.segments[0]);
            appendBidirectionalCaps(
              { point: arcStartPoint(a1), entityId: a1.id, subIndex: 0 },
              { point: arcStartPoint(a2), entityId: a2.id, subIndex: 0 },
              { x: -tangents.startTangent.x, y: -tangents.startTangent.y },
              distance,
              capEnds,
              newEntities,
              newConstraints
            );
            appendBidirectionalCaps(
              { point: arcEndPoint(a1), entityId: a1.id, subIndex: 1 },
              { point: arcEndPoint(a2), entityId: a2.id, subIndex: 1 },
              tangents.endTangent,
              distance,
              capEnds,
              newEntities,
              newConstraints
            );
          }
        }
        continue;
      }

      // 2B. 純直線鏈 (保留既有法向慣例，確保既有矩形/折線等距契約 100% 相容)
      if (!hasArc) {
        const orderedLines = chain.segments.map((s) => s.entity as SketchLineEntity);
        const isClosed = orderedLines.length >= 3 && chain.isClosed;

        const chainPos = offsetLineChain(orderedLines, distance, isClosed);
        newEntities.push(...chainPos);

        for (let i = 0; i < chainPos.length - 1; i++) {
          newConstraints.push({
            id: generateId('c-coin-pos'),
            type: 'COINCIDENT',
            targets: [
              { entityId: chainPos[i].id, subIndex: 1 },
              { entityId: chainPos[i + 1].id, subIndex: 0 },
            ],
            isDriving: true,
          });
        }
        if (isClosed && chainPos.length >= 3) {
          newConstraints.push({
            id: generateId('c-coin-pos-close'),
            type: 'COINCIDENT',
            targets: [
              { entityId: chainPos[chainPos.length - 1].id, subIndex: 1 },
              { entityId: chainPos[0].id, subIndex: 0 },
            ],
            isDriving: true,
          });
        }

        if (addOffsetConstraints) {
          for (let i = 0; i < chainPos.length; i++) {
            newConstraints.push({
              id: generateId('c-par-pos'),
              type: 'PARALLEL',
              targets: [
                { entityId: orderedLines[i].id, subIndex: -1 },
                { entityId: chainPos[i].id, subIndex: -1 },
              ],
              isDriving: true,
            });
          }

          if (isClosed) {
            for (let i = 0; i < chainPos.length; i++) {
              newConstraints.push({
                id: generateId('c-dist-pos'),
                type: 'DISTANCE',
                targets: [
                  { entityId: chainPos[i].id, subIndex: 0 },
                  { entityId: orderedLines[i].id, subIndex: -1 },
                ],
                value: Math.abs(distance),
                isDriving: true,
              });
            }
          } else if (chainPos.length === 1) {
            newConstraints.push(
              {
                id: generateId('c-dist-pos'),
                type: 'DISTANCE',
                targets: [
                  { entityId: chainPos[0].id, subIndex: 0 },
                  { entityId: orderedLines[0].id, subIndex: -1 },
                ],
                value: Math.abs(distance),
                isDriving: true,
              },
              {
                id: generateId('c-eqlen-pos'),
                type: 'EQUAL_LENGTH',
                targets: [
                  { entityId: chainPos[0].id, subIndex: -1 },
                  { entityId: orderedLines[0].id, subIndex: -1 },
                ],
                isDriving: true,
              }
            );
          } else {
            for (let i = 0; i < chainPos.length; i++) {
              newConstraints.push({
                id: generateId('c-dist-pos'),
                type: 'DISTANCE',
                targets: [
                  { entityId: chainPos[i].id, subIndex: 0 },
                  { entityId: orderedLines[i].id, subIndex: -1 },
                ],
                value: Math.abs(distance),
                isDriving: true,
              });
            }
          }
        }

        if (bidirectional) {
          const chainNeg = offsetLineChain(orderedLines, -distance, isClosed);
          newEntities.push(...chainNeg);

          for (let i = 0; i < chainNeg.length - 1; i++) {
            newConstraints.push({
              id: generateId('c-coin-neg'),
              type: 'COINCIDENT',
              targets: [
                { entityId: chainNeg[i].id, subIndex: 1 },
                { entityId: chainNeg[i + 1].id, subIndex: 0 },
              ],
              isDriving: true,
            });
          }
          if (isClosed && chainNeg.length >= 3) {
            newConstraints.push({
              id: generateId('c-coin-neg-close'),
              type: 'COINCIDENT',
              targets: [
                { entityId: chainNeg[chainNeg.length - 1].id, subIndex: 1 },
                { entityId: chainNeg[0].id, subIndex: 0 },
              ],
              isDriving: true,
            });
          }

          if (addOffsetConstraints) {
            for (let i = 0; i < chainNeg.length; i++) {
              newConstraints.push({
                id: generateId('c-par-neg'),
                type: 'PARALLEL',
                targets: [
                  { entityId: orderedLines[i].id, subIndex: -1 },
                  { entityId: chainNeg[i].id, subIndex: -1 },
                ],
                isDriving: true,
              });
            }

            if (isClosed) {
              for (let i = 0; i < chainNeg.length; i++) {
                newConstraints.push({
                  id: generateId('c-dist-neg'),
                  type: 'DISTANCE',
                  targets: [
                    { entityId: chainNeg[i].id, subIndex: 0 },
                    { entityId: orderedLines[i].id, subIndex: -1 },
                  ],
                  value: Math.abs(distance),
                  isDriving: true,
                });
              }
            } else if (chainNeg.length === 1) {
              newConstraints.push(
                {
                  id: generateId('c-dist-neg'),
                  type: 'DISTANCE',
                  targets: [
                    { entityId: chainNeg[0].id, subIndex: 0 },
                    { entityId: orderedLines[0].id, subIndex: -1 },
                  ],
                  value: Math.abs(distance),
                  isDriving: true,
                },
                {
                  id: generateId('c-eqlen-neg'),
                  type: 'EQUAL_LENGTH',
                  targets: [
                    { entityId: chainNeg[0].id, subIndex: -1 },
                    { entityId: orderedLines[0].id, subIndex: -1 },
                  ],
                  isDriving: true,
                }
              );
            } else {
              for (let i = 0; i < chainNeg.length; i++) {
                newConstraints.push({
                  id: generateId('c-dist-neg'),
                  type: 'DISTANCE',
                  targets: [
                    { entityId: chainNeg[i].id, subIndex: 0 },
                    { entityId: orderedLines[i].id, subIndex: -1 },
                  ],
                  value: Math.abs(distance),
                  isDriving: true,
                });
              }
            }
          }

          if (!isClosed && chainPos.length > 0 && chainNeg.length > 0 && capEnds !== 'NONE') {
            const firstT = getSegmentEndpointTangents(chain.segments[0]).startTangent;
            const lastT = getSegmentEndpointTangents(chain.segments[chain.segments.length - 1]).endTangent;
            appendBidirectionalCaps(
              { point: chainPos[0].start, entityId: chainPos[0].id, subIndex: 0 },
              { point: chainNeg[0].start, entityId: chainNeg[0].id, subIndex: 0 },
              { x: -firstT.x, y: -firstT.y },
              distance,
              capEnds,
              newEntities,
              newConstraints
            );
            appendBidirectionalCaps(
              { point: chainPos[chainPos.length - 1].end, entityId: chainPos[chainPos.length - 1].id, subIndex: 1 },
              { point: chainNeg[chainNeg.length - 1].end, entityId: chainNeg[chainNeg.length - 1].id, subIndex: 1 },
              lastT,
              distance,
              capEnds,
              newEntities,
              newConstraints
            );
          }
        }
        continue;
      }

      // 2C. 線弧混合拓撲鏈 (P1-02)
      const posRes = offsetMixedChain(chain, distance, {
        addOffsetConstraints,
        syntheticIds,
      });
      newEntities.push(...posRes.offsetEntities);
      newConstraints.push(...posRes.constraints);

      if (bidirectional) {
        const negRes = offsetMixedChain(chain, -distance, {
          addOffsetConstraints,
          syntheticIds,
        });
        newEntities.push(...negRes.offsetEntities);
        newConstraints.push(...negRes.constraints);

        if (!chain.isClosed && posRes.offsetEntities.length > 0 && negRes.offsetEntities.length > 0) {
          const firstT = getSegmentEndpointTangents(chain.segments[0]).startTangent;
          const lastT = getSegmentEndpointTangents(chain.segments[chain.segments.length - 1]).endTangent;
          const posFirst = posRes.offsetEntities[0];
          const negFirst = negRes.offsetEntities[0];
          const posLast = posRes.offsetEntities[posRes.offsetEntities.length - 1];
          const negLast = negRes.offsetEntities[negRes.offsetEntities.length - 1];

          appendBidirectionalCaps(
            { point: posRes.startChainPt, entityId: posFirst.id, subIndex: posRes.startChainSubIndex },
            { point: negRes.startChainPt, entityId: negFirst.id, subIndex: negRes.startChainSubIndex },
            { x: -firstT.x, y: -firstT.y },
            distance,
            capEnds,
            newEntities,
            newConstraints
          );
          appendBidirectionalCaps(
            { point: posRes.endChainPt, entityId: posLast.id, subIndex: posRes.endChainSubIndex },
            { point: negRes.endChainPt, entityId: negLast.id, subIndex: negRes.endChainSubIndex },
            lastT,
            distance,
            capEnds,
            newEntities,
            newConstraints
          );
        }
      }
    }
  }

  return {
    newEntities,
    modifiedEntities,
    newConstraints,
  };
}

/**
 * OffsetEntitiesTool 元件介面
 */
export class OffsetEntitiesTool {
  public static execute(
    selectedEntities: SketchEntity[],
    options: OffsetOptions
  ): OffsetResult {
    return offsetEntities(selectedEntities, options);
  }

  public static setActiveOffsetPreview = setActiveOffsetPreview;
  public static getActiveOffsetPreview = getActiveOffsetPreview;
  public static subscribeOffsetPreview = subscribeOffsetPreview;
}

export const computeOffsetEntities = offsetEntities;
