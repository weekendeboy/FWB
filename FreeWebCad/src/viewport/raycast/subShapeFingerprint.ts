/**
 * SolidWorks 網格拓撲特徵指紋提取演算法 (TNP 指紋追蹤)
 * File: FreeWebCad/src/viewport/raycast/subShapeFingerprint.ts
 */

import * as THREE from 'three';
import { CurveType, SurfaceType, TopoFingerprint } from '../../types/tnp';
import { Vector3D } from '../../types/math';
import { ModelMeshGroup } from '../RenderPipeline';

/**
 * 依據 Three.js 實體網格與幾何資訊提取拓撲次級幾何指紋 (面積/長度/質心/法向/曲線類型)
 */
export function computeMeshSubShapeFingerprint(
  group: ModelMeshGroup,
  subType: 'FACE' | 'EDGE' | 'VERTEX',
  localIndex: number,
  fallbackPoint?: Vector3D,
  fallbackNormal?: Vector3D
): TopoFingerprint {
  if (subType === 'FACE') {
    const mesh = group?.faceMesh;
    const geom = mesh?.geometry;
    const faceIdMap = geom?.userData?.faceIdMap as Uint32Array | undefined;
    const posAttr = geom?.getAttribute('position') as THREE.BufferAttribute | undefined;
    const indexAttr = geom?.getIndex();

    if (mesh && faceIdMap && posAttr && indexAttr) {
      mesh.updateWorldMatrix(true, false);
      const matrix = mesh.matrixWorld;
      const maxTriByIndex = Math.floor(indexAttr.count / 3);
      const triLimit = Math.min(faceIdMap.length, maxTriByIndex);

      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      const p2 = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const cross = new THREE.Vector3();
      const weightedCentroid = new THREE.Vector3();
      const weightedNormal = new THREE.Vector3();
      let totalArea = 0;

      const triNormals: THREE.Vector3[] = [];

      for (let triIdx = 0; triIdx < triLimit; triIdx++) {
        if (faceIdMap[triIdx] !== localIndex) continue;

        const i0 = indexAttr.getX(triIdx * 3);
        const i1 = indexAttr.getX(triIdx * 3 + 1);
        const i2 = indexAttr.getX(triIdx * 3 + 2);
        if (i0 >= posAttr.count || i1 >= posAttr.count || i2 >= posAttr.count) continue;

        p0.fromBufferAttribute(posAttr, i0).applyMatrix4(matrix);
        p1.fromBufferAttribute(posAttr, i1).applyMatrix4(matrix);
        p2.fromBufferAttribute(posAttr, i2).applyMatrix4(matrix);

        e1.subVectors(p1, p0);
        e2.subVectors(p2, p0);
        cross.crossVectors(e1, e2);
        const area = cross.length() * 0.5;
        if (area <= 1e-9) continue;

        const triNorm = cross.clone().normalize();
        triNormals.push(triNorm);

        totalArea += area;
        const triCentroid = p0.clone().add(p1).add(p2).multiplyScalar(1 / 3);
        weightedCentroid.addScaledVector(triCentroid, area);
        weightedNormal.addScaledVector(triNorm, area);
      }

      if (totalArea > 1e-9) {
        weightedCentroid.divideScalar(totalArea);
        const normalLen = weightedNormal.length();
        const meanNormal = normalLen > 1e-9 ? weightedNormal.divideScalar(normalLen) : new THREE.Vector3(0, 0, 1);

        let maxAngleDev = 0;
        for (const tn of triNormals) {
          const dot = Math.min(1, Math.max(-1, tn.dot(meanNormal)));
          const angle = Math.acos(dot);
          if (angle > maxAngleDev) {
            maxAngleDev = angle;
          }
        }

        let surfaceType: SurfaceType | undefined = undefined;
        if (maxAngleDev < 0.05) {
          surfaceType = 'PLANE';
        }

        return {
          surfaceType,
          areaOrLength: totalArea,
          centroid: {
            x: weightedCentroid.x,
            y: weightedCentroid.y,
            z: weightedCentroid.z,
          },
          normalOrDirection: {
            x: meanNormal.x,
            y: meanNormal.y,
            z: meanNormal.z,
          },
          adjacentSubShapeHashes: [],
        };
      }
    }

    return {
      surfaceType: 'PLANE',
      areaOrLength: 0,
      centroid: fallbackPoint ? { x: fallbackPoint.x, y: fallbackPoint.y, z: fallbackPoint.z } : { x: 0, y: 0, z: 0 },
      normalOrDirection: fallbackNormal
        ? { x: fallbackNormal.x, y: fallbackNormal.y, z: fallbackNormal.z }
        : { x: 0, y: 0, z: 1 },
      adjacentSubShapeHashes: [],
    };
  }

  if (subType === 'EDGE') {
    const lines = group?.edgeLines;
    const geom = lines?.geometry;
    const edgeIdMap = geom?.userData?.edgeIdMap as Uint32Array | undefined;
    const posAttr = geom?.getAttribute('position') as THREE.BufferAttribute | undefined;

    if (lines && edgeIdMap && posAttr) {
      lines.updateWorldMatrix(true, false);
      const matrix = lines.matrixWorld;
      const maxSegByIndex = Math.floor(posAttr.count / 2);
      const segLimit = Math.min(edgeIdMap.length, maxSegByIndex);

      interface EdgeSeg {
        pA: THREE.Vector3;
        pB: THREE.Vector3;
        dir: THREE.Vector3;
        len: number;
      }

      const segs: EdgeSeg[] = [];
      const weightedCentroid = new THREE.Vector3();
      let totalLength = 0;

      for (let segIdx = 0; segIdx < segLimit; segIdx++) {
        if (edgeIdMap[segIdx] !== localIndex) continue;

        const pA = new THREE.Vector3().fromBufferAttribute(posAttr, segIdx * 2).applyMatrix4(matrix);
        const pB = new THREE.Vector3().fromBufferAttribute(posAttr, segIdx * 2 + 1).applyMatrix4(matrix);
        const diff = new THREE.Vector3().subVectors(pB, pA);
        const len = diff.length();
        if (len <= 1e-9) continue;

        const dir = diff.clone().divideScalar(len);
        segs.push({ pA, pB, dir, len });

        totalLength += len;
        weightedCentroid.x += ((pA.x + pB.x) * 0.5) * len;
        weightedCentroid.y += ((pA.y + pB.y) * 0.5) * len;
        weightedCentroid.z += ((pA.z + pB.z) * 0.5) * len;
      }

      if (segs.length > 0 && totalLength > 1e-9) {
        weightedCentroid.divideScalar(totalLength);

        const refDir = segs[0].dir;
        let maxAngleDev = 0;
        for (let i = 1; i < segs.length; i++) {
          const absDot = Math.min(1, Math.abs(segs[i].dir.dot(refDir)));
          const angle = Math.acos(absDot);
          if (angle > maxAngleDev) {
            maxAngleDev = angle;
          }
        }

        const isCollinear = maxAngleDev < 1e-2;
        const firstPt = segs[0].pA;
        const lastPt = segs[segs.length - 1].pB;
        const isClosed = firstPt.distanceTo(lastPt) < 1e-3;

        let curveType: CurveType | undefined;
        let normalOrDirection: Vector3D | undefined;

        if (isCollinear && segs.length <= 2) {
          curveType = 'LINE';
          const chord = new THREE.Vector3().subVectors(lastPt, firstPt);
          const chordLen = chord.length();
          const unit = chordLen > 1e-9 ? chord.divideScalar(chordLen) : refDir;
          normalOrDirection = { x: unit.x, y: unit.y, z: unit.z };
        } else if (!isCollinear) {
          // 採樣有序頂點，驗證是否共面且等半徑（圓弧或封閉圓）
          const samplePts: THREE.Vector3[] = [firstPt];
          for (const seg of segs) {
            samplePts.push(seg.pB);
          }

          let fittedNormal: THREE.Vector3 | null = null;
          let isCircular = false;

          if (samplePts.length >= 3) {
            const idx0 = 0;
            const idx1 = isClosed
              ? Math.floor(samplePts.length / 3)
              : Math.floor((samplePts.length - 1) / 2);
            const idx2 = isClosed
              ? Math.floor((2 * samplePts.length) / 3)
              : samplePts.length - 1;

            const q0 = samplePts[idx0];
            const q1 = samplePts[idx1];
            const q2 = samplePts[idx2];

            const a = new THREE.Vector3().subVectors(q1, q0);
            const b = new THREE.Vector3().subVectors(q2, q0);
            const crossAB = new THREE.Vector3().crossVectors(a, b);
            const crossLenSq = crossAB.lengthSq();

            if (crossLenSq > 1e-12) {
              fittedNormal = crossAB.clone().normalize();
              const term1 = new THREE.Vector3().crossVectors(crossAB, a).multiplyScalar(b.lengthSq());
              const term2 = new THREE.Vector3().crossVectors(b, crossAB).multiplyScalar(a.lengthSq());
              const center = q0.clone().add(term1.add(term2).divideScalar(2 * crossLenSq));
              const radius = center.distanceTo(q0);

              if (radius > 1e-6) {
                const planeTol = Math.max(1e-2, radius * 1e-3);
                const radialTol = Math.max(1e-2, radius * 1e-2);
                let maxPlaneErr = 0;
                let maxRadialErr = 0;
                const rel = new THREE.Vector3();

                for (const pt of samplePts) {
                  rel.subVectors(pt, q0);
                  const planeErr = Math.abs(rel.dot(fittedNormal));
                  const radialErr = Math.abs(pt.distanceTo(center) - radius);
                  if (planeErr > maxPlaneErr) maxPlaneErr = planeErr;
                  if (radialErr > maxRadialErr) maxRadialErr = radialErr;
                }

                if (maxPlaneErr <= planeTol && maxRadialErr <= radialTol) {
                  isCircular = true;
                }
              }
            }
          }

          if (isCircular) {
            curveType = 'CIRCLE';
          }

          if (isClosed && fittedNormal) {
            normalOrDirection = {
              x: fittedNormal.x,
              y: fittedNormal.y,
              z: fittedNormal.z,
            };
          } else {
            const chord = new THREE.Vector3().subVectors(lastPt, firstPt);
            const chordLen = chord.length();
            if (chordLen > 1e-9) {
              chord.divideScalar(chordLen);
              normalOrDirection = { x: chord.x, y: chord.y, z: chord.z };
            } else if (fittedNormal) {
              normalOrDirection = {
                x: fittedNormal.x,
                y: fittedNormal.y,
                z: fittedNormal.z,
              };
            }
          }
        } else {
          // 共線但超過 2 條細分線段：不強制指定型別，交由 Worker TNPEngine 判別
          const chord = new THREE.Vector3().subVectors(lastPt, firstPt);
          const chordLen = chord.length();
          const unit = chordLen > 1e-9 ? chord.divideScalar(chordLen) : refDir;
          normalOrDirection = { x: unit.x, y: unit.y, z: unit.z };
        }

        return {
          curveType,
          areaOrLength: totalLength,
          centroid: {
            x: weightedCentroid.x,
            y: weightedCentroid.y,
            z: weightedCentroid.z,
          },
          normalOrDirection,
          adjacentSubShapeHashes: [],
        };
      }
    }

    return {
      curveType: undefined,
      areaOrLength: 0,
      centroid: fallbackPoint ? { x: fallbackPoint.x, y: fallbackPoint.y, z: fallbackPoint.z } : { x: 0, y: 0, z: 0 },
      normalOrDirection: fallbackNormal
        ? { x: fallbackNormal.x, y: fallbackNormal.y, z: fallbackNormal.z }
        : undefined,
      adjacentSubShapeHashes: [],
    };
  }

  // VERTEX
  const points = group?.vertexPoints;
  const posAttr = points?.geometry?.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (points && posAttr && localIndex >= 0 && localIndex < posAttr.count) {
    points.updateWorldMatrix(true, false);
    const v = new THREE.Vector3().fromBufferAttribute(posAttr, localIndex).applyMatrix4(points.matrixWorld);
    return {
      areaOrLength: 0,
      centroid: { x: v.x, y: v.y, z: v.z },
      adjacentSubShapeHashes: [],
    };
  }

  return {
    areaOrLength: 0,
    centroid: fallbackPoint ? { x: fallbackPoint.x, y: fallbackPoint.y, z: fallbackPoint.z } : { x: 0, y: 0, z: 0 },
    adjacentSubShapeHashes: [],
  };
}
