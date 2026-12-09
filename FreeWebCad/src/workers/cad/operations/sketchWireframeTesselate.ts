/**
 * 純幾何 2D 草圖轉 3D 線框網格細分與邊線圖元解析
 * File: FreeWebCad/src/workers/cad/operations/sketchWireframeTesselate.ts
 */

import type {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
  Point2D,
} from '../../../types/sketch';
import type { SketchFeature } from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { Vector3D } from '../../../types/math';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import {
  SketchPlaneDefinition,
  project2Dto3D,
} from '../../../utils/sketchPlaneMath';
import { arcStartPoint, arcEndPoint } from '../../../utils/sketchGeometry';

export interface SketchWireframeTessellationResult {
  payload: TransferableMeshPayload;
  edgeEntityIds: string[];
  constructionEdgeIndices: number[];
}

/**
 * 純幾何 2D 草圖轉 3D 線框網格細分 (含建構線/中心線、開放線段與完整 edgeIdMap 映射)
 * 零 WASM / OCCT 執行期依賴，可供 Worker 與主執行緒 3D 軸線拾取共用。
 */
export function tessellateSketchWireframe(
  sketchId: string,
  entities: Record<string, SketchEntity> | SketchEntity[],
  plane: SketchPlaneDefinition
): SketchWireframeTessellationResult {
  const entityList: SketchEntity[] = Array.isArray(entities)
    ? entities
    : Object.values(entities || {});

  const edgePositionsList: number[] = [];
  const edgeIdMapList: number[] = [];
  const edgeEntityIds: string[] = [];
  const constructionEdgeIndices: number[] = [];
  const vertexPositionsList: number[] = [];

  const pushUniqueVertex = (pt: Point2D) => {
    const p3 = project2Dto3D(pt, plane);
    for (let i = 0; i < vertexPositionsList.length; i += 3) {
      const dx = vertexPositionsList[i] - p3.x;
      const dy = vertexPositionsList[i + 1] - p3.y;
      const dz = vertexPositionsList[i + 2] - p3.z;
      if (dx * dx + dy * dy + dz * dz <= 1e-10) {
        return;
      }
    }
    vertexPositionsList.push(p3.x, p3.y, p3.z);
  };

  const emitArcSegments = (
    center: Point2D,
    radius: number,
    startAngle: number,
    endAngle: number,
    edgeIdx: number,
    fullCircle = false
  ) => {
    let sweep = fullCircle
      ? Math.PI * 2
      : (((endAngle - startAngle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    if (sweep < 1e-6) {
      sweep = Math.PI * 2;
    }
    const segments = fullCircle
      ? 48
      : Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 48));

    let prev = project2Dto3D(
      {
        x: center.x + radius * Math.cos(startAngle),
        y: center.y + radius * Math.sin(startAngle),
      },
      plane
    );
    for (let s = 1; s <= segments; s++) {
      const theta = startAngle + (s / segments) * sweep;
      const next = project2Dto3D(
        {
          x: center.x + radius * Math.cos(theta),
          y: center.y + radius * Math.sin(theta),
        },
        plane
      );
      edgePositionsList.push(prev.x, prev.y, prev.z, next.x, next.y, next.z);
      edgeIdMapList.push(edgeIdx);
      prev = next;
    }
  };

  for (const ent of entityList) {
    if (!ent) continue;

    switch (ent.type) {
      case 'POINT': {
        pushUniqueVertex(ent.position);
        break;
      }
      case 'LINE': {
        const line = ent as SketchLineEntity;
        const p1 = project2Dto3D(line.start, plane);
        const p2 = project2Dto3D(line.end, plane);
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y, p2.z - p1.z);
        if (len <= 1e-6) break;

        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(line.id);
        if (line.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }
        edgePositionsList.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
        edgeIdMapList.push(edgeIdx);
        pushUniqueVertex(line.start);
        pushUniqueVertex(line.end);
        break;
      }
      case 'CIRCLE': {
        const circ = ent as SketchCircleEntity;
        if (circ.radius <= 1e-6) break;

        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(circ.id);
        if (circ.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }
        emitArcSegments(circ.center, circ.radius, 0, Math.PI * 2, edgeIdx, true);
        break;
      }
      case 'ARC': {
        const arc = ent as SketchArcEntity;
        if (arc.radius <= 1e-6) break;

        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(arc.id);
        if (arc.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }
        emitArcSegments(arc.center, arc.radius, arc.startAngle, arc.endAngle, edgeIdx, false);
        pushUniqueVertex(arcStartPoint(arc));
        pushUniqueVertex(arcEndPoint(arc));
        break;
      }
      case 'SLOT': {
        const slot = ent as SketchSlotEntity;
        const c1 = slot.center1;
        const c2 = slot.center2;
        const r = slot.radius;
        const dx = c2.x - c1.x;
        const dy = c2.y - c1.y;
        const len = Math.hypot(dx, dy);
        if (len <= 1e-4 || r <= 1e-4) break;

        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(slot.id);
        if (slot.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }

        const ang = Math.atan2(dy, dx);
        const pA: Point2D = { x: c1.x - r * Math.sin(ang), y: c1.y + r * Math.cos(ang) };
        const pB: Point2D = { x: c2.x - r * Math.sin(ang), y: c2.y + r * Math.cos(ang) };
        const pC: Point2D = { x: c2.x + r * Math.sin(ang), y: c2.y - r * Math.cos(ang) };
        const pD: Point2D = { x: c1.x + r * Math.sin(ang), y: c1.y - r * Math.cos(ang) };

        const pA3 = project2Dto3D(pA, plane);
        const pB3 = project2Dto3D(pB, plane);
        const pC3 = project2Dto3D(pC, plane);
        const pD3 = project2Dto3D(pD, plane);

        edgePositionsList.push(pA3.x, pA3.y, pA3.z, pB3.x, pB3.y, pB3.z);
        edgeIdMapList.push(edgeIdx);
        edgePositionsList.push(pC3.x, pC3.y, pC3.z, pD3.x, pD3.y, pD3.z);
        edgeIdMapList.push(edgeIdx);

        emitArcSegments(c2, r, ang - Math.PI / 2, ang + Math.PI / 2, edgeIdx, false);
        emitArcSegments(c1, r, ang + Math.PI / 2, ang + (Math.PI * 3) / 2, edgeIdx, false);
        break;
      }
      case 'ELLIPSE': {
        const el = ent as SketchEllipseEntity;
        if (el.majorRadius <= 1e-6 || el.minorRadius <= 1e-6) break;
        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(el.id);
        if (el.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }
        const cosR = Math.cos(el.rotation);
        const sinR = Math.sin(el.rotation);
        const numSegs = 48;
        let prev3D: Vector3D | null = null;
        for (let s = 0; s <= numSegs; s++) {
          const theta = (s / numSegs) * Math.PI * 2;
          const lx = el.majorRadius * Math.cos(theta);
          const ly = el.minorRadius * Math.sin(theta);
          const p2d: Point2D = {
            x: el.center.x + lx * cosR - ly * sinR,
            y: el.center.y + lx * sinR + ly * cosR,
          };
          const p3d = project2Dto3D(p2d, plane);
          if (prev3D) {
            edgePositionsList.push(prev3D.x, prev3D.y, prev3D.z, p3d.x, p3d.y, p3d.z);
            edgeIdMapList.push(edgeIdx);
          }
          prev3D = p3d;
        }
        pushUniqueVertex(el.center);
        break;
      }
      case 'ARC_OF_ELLIPSE': {
        const elArc = ent as SketchArcOfEllipseEntity;
        if (elArc.majorRadius <= 1e-6 || elArc.minorRadius <= 1e-6) break;
        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(elArc.id);
        if (elArc.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }
        let sweep = (elArc.endAngle - elArc.startAngle) % (Math.PI * 2);
        if (sweep <= 0) sweep += Math.PI * 2;
        const cosR = Math.cos(elArc.rotation);
        const sinR = Math.sin(elArc.rotation);
        const numSegs = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 48));
        let prev3D: Vector3D | null = null;
        for (let s = 0; s <= numSegs; s++) {
          const theta = elArc.startAngle + (s / numSegs) * sweep;
          const lx = elArc.majorRadius * Math.cos(theta);
          const ly = elArc.minorRadius * Math.sin(theta);
          const p2d: Point2D = {
            x: elArc.center.x + lx * cosR - ly * sinR,
            y: elArc.center.y + lx * sinR + ly * cosR,
          };
          const p3d = project2Dto3D(p2d, plane);
          if (s === 0 || s === numSegs) {
            pushUniqueVertex(p2d);
          }
          if (prev3D) {
            edgePositionsList.push(prev3D.x, prev3D.y, prev3D.z, p3d.x, p3d.y, p3d.z);
            edgeIdMapList.push(edgeIdx);
          }
          prev3D = p3d;
        }
        break;
      }
      case 'HYPERBOLA':
      case 'ARC_OF_HYPERBOLA': {
        const hyp = ent as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
        const startParam = 'startParam' in hyp ? hyp.startParam : -2;
        const endParam = 'endParam' in hyp ? hyp.endParam : 2;
        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(hyp.id);
        if (hyp.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }
        const cosR = Math.cos(hyp.rotation);
        const sinR = Math.sin(hyp.rotation);
        const numSegs = 24;
        let prev3D: Vector3D | null = null;
        for (let s = 0; s <= numSegs; s++) {
          const u = startParam + (s / numSegs) * (endParam - startParam);
          const lx = hyp.majorRadius * Math.cosh(u);
          const ly = hyp.minorRadius * Math.sinh(u);
          const p2d: Point2D = {
            x: hyp.center.x + lx * cosR - ly * sinR,
            y: hyp.center.y + lx * sinR + ly * cosR,
          };
          const p3d = project2Dto3D(p2d, plane);
          if (s === 0 || s === numSegs) {
            pushUniqueVertex(p2d);
          }
          if (prev3D) {
            edgePositionsList.push(prev3D.x, prev3D.y, prev3D.z, p3d.x, p3d.y, p3d.z);
            edgeIdMapList.push(edgeIdx);
          }
          prev3D = p3d;
        }
        break;
      }
      case 'PARABOLA':
      case 'ARC_OF_PARABOLA': {
        const par = ent as SketchParabolaEntity | SketchArcOfParabolaEntity;
        const startParam = 'startParam' in par ? par.startParam : -10;
        const endParam = 'endParam' in par ? par.endParam : 10;
        const edgeIdx = edgeEntityIds.length;
        edgeEntityIds.push(par.id);
        if (par.isConstruction) {
          constructionEdgeIndices.push(edgeIdx);
        }
        const cosR = Math.cos(par.rotation);
        const sinR = Math.sin(par.rotation);
        const numSegs = 24;
        let prev3D: Vector3D | null = null;
        for (let s = 0; s <= numSegs; s++) {
          const u = startParam + (s / numSegs) * (endParam - startParam);
          const lx = (u * u) / (4 * Math.max(1e-6, par.focalLength));
          const ly = u;
          const p2d: Point2D = {
            x: par.vertex.x + lx * cosR - ly * sinR,
            y: par.vertex.y + lx * sinR + ly * cosR,
          };
          const p3d = project2Dto3D(p2d, plane);
          if (s === 0 || s === numSegs) {
            pushUniqueVertex(p2d);
          }
          if (prev3D) {
            edgePositionsList.push(prev3D.x, prev3D.y, prev3D.z, p3d.x, p3d.y, p3d.z);
            edgeIdMapList.push(edgeIdx);
          }
          prev3D = p3d;
        }
        break;
      }
      case 'BSPLINE': {
        const bsp = ent as SketchBSplineEntity;
        if (bsp.poles && bsp.poles.length >= 2) {
          const edgeIdx = edgeEntityIds.length;
          edgeEntityIds.push(bsp.id);
          if (bsp.isConstruction) {
            constructionEdgeIndices.push(edgeIdx);
          }
          for (const pole of bsp.poles) {
            pushUniqueVertex(pole);
          }
          for (let i = 0; i < bsp.poles.length - 1; i++) {
            const p1 = project2Dto3D(bsp.poles[i], plane);
            const p2 = project2Dto3D(bsp.poles[i + 1], plane);
            edgePositionsList.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
            edgeIdMapList.push(edgeIdx);
          }
          if (bsp.periodic && bsp.poles.length > 2) {
            const p1 = project2Dto3D(bsp.poles[bsp.poles.length - 1], plane);
            const p2 = project2Dto3D(bsp.poles[0], plane);
            edgePositionsList.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
            edgeIdMapList.push(edgeIdx);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const sourcePositions = edgePositionsList.length > 0 ? edgePositionsList : vertexPositionsList;
  if (sourcePositions.length > 0) {
    for (let i = 0; i < sourcePositions.length; i += 3) {
      const x = sourcePositions[i];
      const y = sourcePositions[i + 1];
      const z = sourcePositions[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  } else {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }

  return {
    payload: {
      featureId: sketchId,
      boundingBox: {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
      },
      facePositions: new Float32Array(0),
      faceNormals: new Float32Array(0),
      faceIndices: new Uint32Array(0),
      faceIdMap: new Uint32Array(0),
      edgePositions: new Float32Array(edgePositionsList),
      edgeIdMap: new Uint32Array(edgeIdMapList),
      vertexPositions: new Float32Array(vertexPositionsList),
    },
    edgeEntityIds,
    constructionEdgeIndices,
  };
}

/**
 * 由草圖邊線索引或 3D 空間指紋反查對應的草圖 LINE 圖元 ID (供旋轉/陣列軸線選取使用)
 */
export function resolveSketchLineEntityIdFromEdge(
  sketch: SketchFeature,
  edgeEntityIds: string[] | undefined,
  edgeLocalIndex: number,
  edgeCentroidOrHitPoint?: Vector3D,
  edgeDirection?: Vector3D
): string | null {
  if (!sketch || !sketch.entities) return null;

  // 1. 直接由 edgeEntityIds 索引映射查找
  if (edgeEntityIds && edgeLocalIndex >= 0 && edgeLocalIndex < edgeEntityIds.length) {
    const mappedId = edgeEntityIds[edgeLocalIndex];
    const ent = sketch.entities[mappedId];
    if (ent && ent.type === 'LINE') {
      return ent.id;
    }
  }

  // 2. 幾何反查：將草圖內所有 LINE 投影至 3D 空間比對距離與方向共線性
  if (edgeCentroidOrHitPoint && sketch.plane) {
    let normDir: Vector3D | undefined;
    if (edgeDirection) {
      const dirLen = Math.hypot(edgeDirection.x, edgeDirection.y, edgeDirection.z);
      if (dirLen > 1e-9) {
        normDir = {
          x: edgeDirection.x / dirLen,
          y: edgeDirection.y / dirLen,
          z: edgeDirection.z / dirLen,
        };
      }
    }

    let bestId: string | null = null;
    let bestScore = Infinity;

    for (const ent of Object.values(sketch.entities)) {
      if (ent.type !== 'LINE') continue;
      const line = ent as SketchLineEntity;
      const p1 = project2Dto3D(line.start, sketch.plane);
      const p2 = project2Dto3D(line.end, sketch.plane);
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const dz = p2.z - p1.z;
      const segLenSq = dx * dx + dy * dy + dz * dz;
      const segLen = Math.sqrt(segLenSq);
      if (segLen <= 1e-6) continue;

      const t = Math.max(
        0,
        Math.min(
          1,
          ((edgeCentroidOrHitPoint.x - p1.x) * dx +
            (edgeCentroidOrHitPoint.y - p1.y) * dy +
            (edgeCentroidOrHitPoint.z - p1.z) * dz) /
            segLenSq
        )
      );
      const projX = p1.x + t * dx;
      const projY = p1.y + t * dy;
      const projZ = p1.z + t * dz;
      const dist = Math.hypot(
        edgeCentroidOrHitPoint.x - projX,
        edgeCentroidOrHitPoint.y - projY,
        edgeCentroidOrHitPoint.z - projZ
      );

      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const midZ = (p1.z + p2.z) * 0.5;
      const midDist = Math.hypot(
        edgeCentroidOrHitPoint.x - midX,
        edgeCentroidOrHitPoint.y - midY,
        edgeCentroidOrHitPoint.z - midZ
      );

      const ux = dx / segLen;
      const uy = dy / segLen;
      const uz = dz / segLen;
      const align = normDir
        ? Math.abs(ux * normDir.x + uy * normDir.y + uz * normDir.z)
        : 1;

      if (dist <= Math.max(0.5, segLen * 0.05) && (!normDir || align > 0.98)) {
        const score = dist + midDist * 0.05 + (1 - align) * 10;
        if (score < bestScore) {
          bestScore = score;
          bestId = line.id;
        }
      }
    }

    if (bestId) {
      return bestId;
    }
  }

  // 3. 若無幾何線索且無外部映射，退回確定性順序索引
  if (!edgeEntityIds && sketch.plane && edgeLocalIndex >= 0) {
    const generated = tessellateSketchWireframe(sketch.id, sketch.entities, sketch.plane);
    if (edgeLocalIndex < generated.edgeEntityIds.length) {
      const candidateId = generated.edgeEntityIds[edgeLocalIndex];
      const ent = sketch.entities[candidateId];
      if (ent && ent.type === 'LINE') {
        return ent.id;
      }
    }
  }

  return null;
}

/**
 * 將視埠選取之 EDGE 子圖元參照解析為旋轉/陣列特徵可用的 axisRef
 * （依序支援直接草圖線段 ID、草圖邊線索引/3D 指紋反查，以及 3D 實體邊線參照）
 */
export function resolveAxisRefFromSelectedEdge(
  selectedEdge: TopoSubShapeRef,
  currentSketch: SketchFeature | undefined
): string {
  if (currentSketch?.entities?.[selectedEdge.persistentId]?.type === 'LINE') {
    return selectedEdge.persistentId;
  }

  if (currentSketch && selectedEdge.sourceFeatureId === currentSketch.id) {
    const prefix = `${currentSketch.id}:SketchEntity:`;
    if (selectedEdge.persistentId?.startsWith(prefix)) {
      const extractedId = selectedEdge.persistentId.slice(prefix.length);
      if (currentSketch.entities?.[extractedId]?.type === 'LINE') {
        return extractedId;
      }
    }

    const resolvedLineId = resolveSketchLineEntityIdFromEdge(
      currentSketch,
      undefined,
      selectedEdge.localIndex,
      selectedEdge.fingerprint?.centroid,
      selectedEdge.fingerprint?.normalOrDirection
    );
    if (resolvedLineId) {
      return resolvedLineId;
    }
  }

  return selectedEdge.persistentId?.includes('Edge:')
    ? selectedEdge.persistentId
    : `${selectedEdge.sourceFeatureId}:Edge:${selectedEdge.localIndex}`;
}
