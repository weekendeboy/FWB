/**
 * SolidWorks 風格參考基準幾何屬性面板 (DatumLinePointCSPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DatumLinePointCSPropertyManager.tsx
 *
 * 支援三大工程參考幾何：
 * 1. 基準軸 (DATUM_LINE)：TWO_POINTS / TWO_PLANES / CYLINDER_AXIS / POINT_NORMAL / EDGE
 * 2. 基準點 (DATUM_POINT)：COORDINATES / CENTER_OF_MASS / ON_CURVE_RATIO / THREE_PLANES / MIDPOINT
 * 3. 局部座標系 (COORDINATE_SYSTEM)：ORIGIN_AXES / OFFSET_EULER
 */

import { useEffect, useRef } from 'react';
import { useCadStore } from '../../../store/useCadStore';
import {
  DatumLineFeature,
  DatumPointFeature,
  DatumPointRef,
  CoordinateSystemFeature,
} from '../../../types/features';
import { Vector3D } from '../../../types/math';
import { TopoSubShapeRef } from '../../../types/tnp';
import {
  computeRotationFromNormalAndXDir,
  multiplyQuaternions,
} from '../../../utils/datumPlanes';
import {
  getSketchPlaneFromId,
  normalizeVec,
  addVec,
  scaleVec,
  subVec,
  dotVec,
} from '../../../utils/sketchPlaneMath';
import {
  intersectTwoPlanes,
  intersectThreePlanes,
  eulerDegreesToQuaternion,
  getCoordSystemAxesFromPlacement,
} from '../../../workers/cad/operations/makeDatum';
import { workerPool } from '../../../workers/workerPool';
import type { setDatumGeometryPreview } from '../../../viewport/scene/DatumGeometryRenderer';

export interface UseDatumPreviewSyncParams {
  candidateFeature: DatumLineFeature | DatumPointFeature | CoordinateSystemFeature;
  document: ReturnType<typeof useCadStore.getState>['document'];
  datumPoints: DatumPointFeature[];
  datumLines: DatumLineFeature[];
  coordSystems: CoordinateSystemFeature[];
  setPreviewError: (err: string | null) => void;
  setDatumGeometryPreview: typeof setDatumGeometryPreview;
}

export function useDatumPreviewSync({
  candidateFeature,
  document,
  datumPoints,
  datumLines,
  coordSystems,
  setPreviewError,
  setDatumGeometryPreview,
}: UseDatumPreviewSyncParams): void {
  // 即時 3D 預覽計算（純前端數學即時算 + Worker 精準求值同步）
  const previewSeqRef = useRef(0);
  useEffect(() => {
    const seq = ++previewSeqRef.current;
    setPreviewError(null);

    const resolveSimplePoint = (ref: DatumPointRef | undefined): Vector3D | null => {
      if (!ref) return null;
      if (typeof ref === 'string') {
        if (ref === 'origin' || ref === 'world-origin') return { x: 0, y: 0, z: 0 };
        const dp = datumPoints.find((p) => p.id === ref);
        if (dp) return dp.position;
        const cs = coordSystems.find((c) => c.id === ref);
        if (cs) return cs.placement.position;
        return null;
      }
      if ('subType' in ref) {
        return ref.fingerprint?.centroid ?? null;
      }
      return ref;
    };

    const resolveSimplePlane = (ref: string | TopoSubShapeRef | undefined) => {
      if (!ref) return null;
      if (typeof ref === 'string') {
        const pln = getSketchPlaneFromId(ref, document);
        return { origin: pln.origin, normal: pln.normal };
      }
      if (ref.fingerprint?.normalOrDirection && ref.fingerprint?.centroid) {
        return {
          origin: ref.fingerprint.centroid,
          normal: ref.fingerprint.normalOrDirection,
        };
      }
      return null;
    };

    // 先做純 TS 即時預覽 (零延遲)
    try {
      if (candidateFeature.type === 'DATUM_LINE') {
        const dl = candidateFeature as DatumLineFeature;
        if (dl.mode === 'TWO_PLANES') {
          const p1 = resolveSimplePlane(dl.planeRef1);
          const p2 = resolveSimplePlane(dl.planeRef2);
          if (p1 && p2) {
            const pose = intersectTwoPlanes(p1, p2);
            const dir = dl.isReversed
              ? { x: -pose.direction.x, y: -pose.direction.y, z: -pose.direction.z }
              : pose.direction;
            setDatumGeometryPreview({ kind: 'DATUM_LINE', origin: pose.origin, direction: dir, name: '基準軸預覽' });
          }
        } else if (dl.mode === 'TWO_POINTS') {
          const p1 = resolveSimplePoint(dl.pointRef1);
          const p2 = resolveSimplePoint(dl.pointRef2);
          if (p1 && p2) {
            const diff = subVec(p2, p1);
            if (Math.hypot(diff.x, diff.y, diff.z) > 1e-6) {
              let dir = normalizeVec(diff);
              if (dl.isReversed) dir = { x: -dir.x, y: -dir.y, z: -dir.z };
              setDatumGeometryPreview({ kind: 'DATUM_LINE', origin: p1, direction: dir, name: '基準軸預覽' });
            }
          }
        }
      } else if (candidateFeature.type === 'DATUM_POINT') {
        const dpt = candidateFeature as DatumPointFeature;
        if (dpt.mode === 'COORDINATES' && dpt.coordinates) {
          let pos = dpt.coordinates;
          if (dpt.baseCoordSystemId && dpt.baseCoordSystemId !== 'world') {
            const cs = coordSystems.find((c) => c.id === dpt.baseCoordSystemId);
            if (cs) {
              const axes = getCoordSystemAxesFromPlacement(cs.placement);
              pos = addVec(
                axes.placement.position,
                addVec(scaleVec(axes.xDir, pos.x), addVec(scaleVec(axes.yDir, pos.y), scaleVec(axes.zDir, pos.z)))
              );
            }
          }
          setDatumGeometryPreview({ kind: 'DATUM_POINT', position: pos, name: '基準點預覽' });
        } else if (dpt.mode === 'THREE_PLANES' && dpt.planeRefs && dpt.planeRefs.length >= 3) {
          const p1 = resolveSimplePlane(dpt.planeRefs[0]);
          const p2 = resolveSimplePlane(dpt.planeRefs[1]);
          const p3 = resolveSimplePlane(dpt.planeRefs[2]);
          if (p1 && p2 && p3) {
            const pos = intersectThreePlanes(p1, p2, p3);
            setDatumGeometryPreview({ kind: 'DATUM_POINT', position: pos, name: '基準點預覽' });
          }
        }
      } else if (candidateFeature.type === 'COORDINATE_SYSTEM') {
        const cs = candidateFeature as CoordinateSystemFeature;
        if (cs.mode === 'OFFSET_EULER') {
          let basePos: Vector3D = { x: 0, y: 0, z: 0 };
          let baseQuat = { x: 0, y: 0, z: 0, w: 1 };
          let bx: Vector3D = { x: 1, y: 0, z: 0 };
          let by: Vector3D = { x: 0, y: 1, z: 0 };
          let bz: Vector3D = { x: 0, y: 0, z: 1 };
          if (cs.baseCoordSystemId && cs.baseCoordSystemId !== 'world') {
            const baseCs = coordSystems.find((c) => c.id === cs.baseCoordSystemId);
            if (baseCs) {
              const axes = getCoordSystemAxesFromPlacement(baseCs.placement);
              basePos = axes.placement.position;
              baseQuat = axes.placement.rotation;
              bx = axes.xDir;
              by = axes.yDir;
              bz = axes.zDir;
            }
          }
          const pos = addVec(
            basePos,
            addVec(scaleVec(bx, cs.offsetX ?? 0), addVec(scaleVec(by, cs.offsetY ?? 0), scaleVec(bz, cs.offsetZ ?? 0)))
          );
          const q = multiplyQuaternions(
            baseQuat,
            eulerDegreesToQuaternion(cs.rotX ?? 0, cs.rotY ?? 0, cs.rotZ ?? 0)
          );
          const res = getCoordSystemAxesFromPlacement({ position: pos, rotation: q });
          setDatumGeometryPreview({
            kind: 'COORDINATE_SYSTEM',
            placement: res.placement,
            xDir: res.xDir,
            yDir: res.yDir,
            zDir: res.zDir,
            name: '座標系預覽',
          });
        } else {
          const orig = resolveSimplePoint(cs.originRef) ?? { x: 0, y: 0, z: 0 };
          const resolveSimpleDir = (ref: string | TopoSubShapeRef | undefined, fb: Vector3D): Vector3D => {
            if (!ref) return fb;
            if (typeof ref === 'string') {
              if (ref === 'axis-x') return { x: 1, y: 0, z: 0 };
              if (ref === 'axis-y') return { x: 0, y: 1, z: 0 };
              if (ref === 'axis-z') return { x: 0, y: 0, z: 1 };
              const dl = datumLines.find((l) => l.id === ref);
              if (dl) return dl.direction;
            }
            if (typeof ref === 'object' && ref.fingerprint?.normalOrDirection) {
              return ref.fingerprint.normalOrDirection;
            }
            return fb;
          };
          const zDir = normalizeVec(resolveSimpleDir(cs.zAxisRef, { x: 0, y: 0, z: 1 }));
          const xRaw = resolveSimpleDir(cs.xAxisRef, { x: 1, y: 0, z: 0 });
          const xProj = subVec(xRaw, scaleVec(zDir, dotVec(xRaw, zDir)));
          const xDir = Math.hypot(xProj.x, xProj.y, xProj.z) > 1e-6 ? normalizeVec(xProj) : { x: 1, y: 0, z: 0 };
          const rot = computeRotationFromNormalAndXDir(zDir, xDir);
          const res = getCoordSystemAxesFromPlacement({ position: orig, rotation: rot });
          setDatumGeometryPreview({
            kind: 'COORDINATE_SYSTEM',
            placement: res.placement,
            xDir: res.xDir,
            yDir: res.yDir,
            zDir: res.zDir,
            name: '座標系預覽',
          });
        }
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
      setDatumGeometryPreview(null);
    }

    // 若有背景 Worker，交由 OCCT 執行精準幾何求值預覽 (CYLINDER_AXIS, CENTER_OF_MASS, ON_CURVE_RATIO, EDGE 等)
    if (document && typeof Worker !== 'undefined') {
      try {
        const cadWorker = workerPool.getCADWorker();
        if (typeof cadWorker.evaluateDatumPreview === 'function') {
          cadWorker
            .evaluateDatumPreview(document, candidateFeature)
            .then((res) => {
              if (previewSeqRef.current !== seq || !res) return;
              if (candidateFeature.type === 'DATUM_LINE' && res.origin && res.direction) {
                setDatumGeometryPreview({
                  kind: 'DATUM_LINE',
                  origin: res.origin,
                  direction: res.direction,
                  name: '基準軸預覽',
                });
              } else if (candidateFeature.type === 'DATUM_POINT' && res.position) {
                setDatumGeometryPreview({
                  kind: 'DATUM_POINT',
                  position: res.position,
                  name: '基準點預覽',
                });
              } else if (candidateFeature.type === 'COORDINATE_SYSTEM' && res.placement) {
                setDatumGeometryPreview({
                  kind: 'COORDINATE_SYSTEM',
                  placement: res.placement,
                  xDir: res.xDir,
                  yDir: res.yDir,
                  zDir: res.zDir,
                  name: '座標系預覽',
                });
              }
            })
            .catch(() => {});
        }
      } catch {
        // Worker 未就緒時忽略
      }
    }
  }, [candidateFeature, document, datumPoints, datumLines, coordSystems]);

}
