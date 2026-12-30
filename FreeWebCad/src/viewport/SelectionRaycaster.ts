/**
 * SolidWorks 經典風格 three-mesh-bvh 快速拾取求交器 (SelectionRaycaster)
 * File: FreeWebCad/src/viewport/SelectionRaycaster.ts
 *
 * 模組拆分重構：
 * 1. 容差計算 -> ./raycast/raycastThreshold.ts
 * 2. 拓撲幾何指紋提取 -> ./raycast/subShapeFingerprint.ts
 * 3. 疊加層幾何萃取與材質管理 -> ./raycast/highlightMeshBuilder.ts
 */

import * as THREE from 'three';
import { SelectionMode, SelectionTarget } from '../types/viewport';
import { TopoSubShapeRef } from '../types/tnp';
import { ModelMeshGroup } from './RenderPipeline';
import { computeWorldPickThreshold } from './raycast/raycastThreshold';
import {
  appendFaceTriangles,
  appendEdgeSegments,
  appendSolidSubRangeTriangles,
  appendVertexPoint,
  updateOverlayGeometry,
  createHighlightLayers,
  disposeHighlightLayers,
  HighlightLayers,
} from './raycast/highlightMeshBuilder';
import type { MeshSolidSubRange, SubShapePrimitiveRange } from '../types/worker-rpc';
import { findSubShapeRangeByPrimitive } from '../utils/subShapeRangeLookup';

function resolveFaceSubIndex(
  geometry: THREE.BufferGeometry,
  faceIndex: number | null | undefined
): { hasValidFaceIndex: boolean; subIndex: number } {
  if (typeof faceIndex !== 'number' || faceIndex < 0) {
    return { hasValidFaceIndex: false, subIndex: 0 };
  }
  const faceRanges = geometry.userData?.faceRanges as readonly SubShapePrimitiveRange[] | undefined;
  if (faceRanges && faceRanges.length > 0) {
    const matched = findSubShapeRangeByPrimitive(faceRanges, faceIndex);
    if (matched) {
      return { hasValidFaceIndex: true, subIndex: matched.id };
    }
  }
  const faceIdMap = geometry.userData?.faceIdMap as Uint32Array | undefined;
  if (faceIdMap && faceIndex < faceIdMap.length) {
    return { hasValidFaceIndex: true, subIndex: faceIdMap[faceIndex] };
  }
  return { hasValidFaceIndex: false, subIndex: 0 };
}

function resolveEdgeSubIndex(geometry: THREE.BufferGeometry, hitVertexIndex: number | undefined): number {
  if (typeof hitVertexIndex !== 'number' || hitVertexIndex < 0) {
    return 0;
  }
  const segIdx = Math.floor(hitVertexIndex / 2);
  const edgeRanges = geometry.userData?.edgeRanges as readonly SubShapePrimitiveRange[] | undefined;
  if (edgeRanges && edgeRanges.length > 0) {
    const matched = findSubShapeRangeByPrimitive(edgeRanges, segIdx);
    if (matched) {
      return matched.id;
    }
  }
  const edgeIdMap = geometry.userData?.edgeIdMap as Uint32Array | undefined;
  if (edgeIdMap && segIdx >= 0 && segIdx < edgeIdMap.length) {
    return edgeIdMap[segIdx];
  }
  return 0;
}

/**
 * 依據幾何面索引 (localFaceIndex) 自網格 solidSubRanges 反查所屬持久化實體鍵 (solidKey)
 */
export function resolveSolidKeyFromFaceIndex(
  solidSubRanges: MeshSolidSubRange[] | undefined,
  localFaceIndex: number
): string | null {
  if (!solidSubRanges || solidSubRanges.length === 0) return null;
  for (const sr of solidSubRanges) {
    if (sr.faceIndices.includes(localFaceIndex)) {
      return sr.solidKey;
    }
  }
  return null;
}

// 保持與既有模組 100% 相容的 Re-exports
export { computeWorldPickThreshold } from './raycast/raycastThreshold';
export { computeMeshSubShapeFingerprint } from './raycast/subShapeFingerprint';

export interface RaycastHitResult {
  target: SelectionTarget;
  point: THREE.Vector3;
  normal?: THREE.Vector3;
  meshGroup: ModelMeshGroup;
  distance?: number;
}

export class SelectionRaycaster {
  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2();
  private layers: HighlightLayers;

  constructor(scene: THREE.Scene) {
    // 啟用 three-mesh-bvh firstHitOnly 提前剪枝，確保回傳最近交點並跳過遠方子樹
    (this.raycaster as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
    this.layers = createHighlightLayers(scene);
  }

  public isFirstHitOnly(): boolean {
    return Boolean((this.raycaster as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly);
  }

  public getHighlightFaceMesh(): THREE.Mesh {
    return this.layers.highlightFaceMesh;
  }

  public getHighlightEdgeLine(): THREE.LineSegments {
    return this.layers.highlightEdgeLine;
  }

  public getHighlightPoint(): THREE.Points {
    return this.layers.highlightPoint;
  }

  public getSelectedFaceMesh(): THREE.Mesh {
    return this.layers.selectedFaceMesh;
  }

  public getSelectedEdgeLines(): THREE.LineSegments {
    return this.layers.selectedEdgeLines;
  }

  public getSelectedPoints(): THREE.Points {
    return this.layers.selectedPoints;
  }

  /**
   * 取得可見非透明實體表面對當前射線的最近遮擋距離與交點
   */
  private getOccludingFaceHit(
    visibleGroups: ModelMeshGroup[]
  ): { minFaceDist: number; hitPoint?: THREE.Vector3 } {
    const occludingMeshes = visibleGroups
      .filter((g) => !g.userData?.isSketchProfile)
      .map((g) => g.faceMesh)
      .filter((m) => {
        if (!m || !m.visible) return false;
        const posAttr = m.geometry?.getAttribute('position');
        if (!posAttr || posAttr.count === 0) return false;
        const mat = Array.isArray(m.material) ? m.material[0] : m.material;
        if (!mat) return true;
        const stdMat = mat as THREE.MeshStandardMaterial;
        if (stdMat.wireframe) return false;
        if (stdMat.transparent && (stdMat.opacity ?? 1) < 0.9) return false;
        return true;
      });

    if (occludingMeshes.length === 0) {
      return { minFaceDist: Infinity };
    }

    const faceIntersects = this.raycaster.intersectObjects(occludingMeshes, false);
    if (faceIntersects.length === 0) {
      return { minFaceDist: Infinity };
    }

    return {
      minFaceDist: faceIntersects[0].distance,
      hitPoint: faceIntersects[0].point,
    };
  }

  /**
   * 計算寬階段線/點拾取參考距離（避免遠距離物件遭近距離閾值漏接）
   */
  private getBroadphasePickDistance(
    camera: THREE.Camera,
    objects: THREE.Object3D[],
    faceHitPoint?: THREE.Vector3
  ): THREE.Vector3 | number {
    if (faceHitPoint) {
      return faceHitPoint;
    }
    const camPos = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    let maxDist = 0;
    const sphere = new THREE.Sphere();
    for (const obj of objects) {
      const geom = (obj as THREE.Mesh | THREE.LineSegments | THREE.Points).geometry;
      if (!geom) continue;
      if (!geom.boundingSphere) {
        geom.computeBoundingSphere();
      }
      if (geom.boundingSphere) {
        obj.updateWorldMatrix(true, false);
        sphere.copy(geom.boundingSphere).applyMatrix4(obj.matrixWorld);
        const d = camPos.distanceTo(sphere.center) + sphere.radius;
        if (d > maxDist) maxDist = d;
      }
    }
    return maxDist > 0 ? maxDist : Math.max(10, camPos.length());
  }

  /**
   * 射線拾取求交
   */
  public castRay(
    mouseNDC: THREE.Vector2,
    camera: THREE.Camera,
    modelGroups: ModelMeshGroup[],
    mode: SelectionMode,
    viewportHeightPx = 800,
    pixelRadiusOverride?: number
  ): RaycastHitResult | null {
    this.mouse.copy(mouseNDC);
    this.raycaster.setFromCamera(this.mouse, camera);

    const visibleGroups = modelGroups.filter((g) => g && g.visible !== false);
    if (visibleGroups.length === 0) {
      this.clearHighlight();
      return null;
    }

    // 依據不同選取模式進行特定求交
    if (mode === 'FACE' || mode === 'BODY') {
      const faceMeshes = visibleGroups.map((g) => g.faceMesh).filter((m) => m && m.visible);
      const intersects = this.raycaster.intersectObjects(faceMeshes, false);

      if (intersects.length > 0) {
        const hit = intersects[0];
        const mesh = hit.object as THREE.Mesh;
        const group = mesh.parent as ModelMeshGroup;
        const featureId = group?.userData?.featureId || 'unknown';

        const { hasValidFaceIndex, subIndex } = resolveFaceSubIndex(mesh.geometry, hit.faceIndex);

        const target: SelectionTarget = {
          id: mode === 'BODY' ? featureId : `${featureId}:Face:${subIndex}`,
          type: mode,
          subIndex,
        };

        // 更新懸停高亮面
        if (mode === 'FACE' && hasValidFaceIndex) {
          this.highlightFace(mesh, subIndex);
        } else {
          this.clearHighlight();
        }

        return {
          target,
          point: hit.point,
          normal: hit.face?.normal?.clone().applyNormalMatrix(
            new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)
          ),
          meshGroup: group,
          distance: hit.distance,
        };
      }

      // FACE / BODY 模式下亦允許拾取獨立 3D 參考曲線 (CURVE: SPIRAL / HELIX / PROJECTED_CURVE)
      const curveLines = visibleGroups
        .filter((g) => g.userData?.isReferenceCurve === true)
        .map((g) => g.edgeLines)
        .filter((l) => l && l.visible);
      if (curveLines.length > 0) {
        const curvePixelRadius = pixelRadiusOverride ?? 8;
        const broadphaseRef = this.getBroadphasePickDistance(camera, curveLines);
        const broadphaseTol = computeWorldPickThreshold(camera, broadphaseRef, curvePixelRadius, viewportHeightPx);
        this.raycaster.params.Line = { threshold: broadphaseTol };
        const curveIntersects = this.raycaster.intersectObjects(curveLines, false);
        const curveHit = curveIntersects.find((cHit) => {
          const localTol = computeWorldPickThreshold(camera, cHit.point, curvePixelRadius, viewportHeightPx);
          return this.raycaster.ray.distanceToPoint(cHit.point) <= localTol * 1.1;
        });
        if (curveHit) {
          const lineSeg = curveHit.object as THREE.LineSegments;
          const group = lineSeg.parent as ModelMeshGroup;
          const featureId = group?.userData?.featureId || 'unknown';
          const subIndex = resolveEdgeSubIndex(lineSeg.geometry, curveHit.index);
          const target: SelectionTarget = {
            id: `${featureId}:Edge:${subIndex}`,
            type: 'EDGE',
            subIndex,
          };
          this.highlightEdge(lineSeg, subIndex);
          return {
            target,
            point: curveHit.point,
            meshGroup: group,
            distance: curveHit.distance,
          };
        }
      }
    } else if (mode === 'EDGE') {
      const lineObjects = visibleGroups.map((g) => g.edgeLines).filter((l) => l && l.visible);
      if (lineObjects.length === 0) {
        this.clearHighlight();
        return null;
      }

      // 1. 背面邊線深度遮擋預測試（僅針對可見且實心的表面）
      const { minFaceDist, hitPoint: faceHitPoint } = this.getOccludingFaceHit(visibleGroups);

      // 2. 動態螢幕像素容差計算 (預設等價螢幕 7px，觸控模式依 pixelRadiusOverride 放大)
      const edgePixelRadius = pixelRadiusOverride ?? 7;
      const broadphaseRef = this.getBroadphasePickDistance(camera, lineObjects, faceHitPoint);
      const broadphaseEdgeTol = computeWorldPickThreshold(camera, broadphaseRef, edgePixelRadius, viewportHeightPx);
      this.raycaster.params.Line = { threshold: broadphaseEdgeTol };

      const intersects = this.raycaster.intersectObjects(lineObjects, false);
      const validHit = intersects.find((hit) => {
        const localTol = computeWorldPickThreshold(camera, hit.point, edgePixelRadius, viewportHeightPx);
        const rayDist = this.raycaster.ray.distanceToPoint(hit.point);
        if (rayDist > localTol * 1.05) {
          return false;
        }
        if (minFaceDist < Infinity) {
          const depthMargin = Math.max(localTol, minFaceDist * 0.015);
          if (hit.distance > minFaceDist + depthMargin) {
            return false;
          }
        }
        return true;
      });

      if (validHit) {
        const lineSeg = validHit.object as THREE.LineSegments;
        const group = lineSeg.parent as ModelMeshGroup;
        const featureId = group?.userData?.featureId || 'unknown';
        const subIndex = resolveEdgeSubIndex(lineSeg.geometry, validHit.index);

        const target: SelectionTarget = {
          id: `${featureId}:Edge:${subIndex}`,
          type: 'EDGE',
          subIndex,
        };

        this.highlightEdge(lineSeg, subIndex);

        return {
          target,
          point: validHit.point,
          meshGroup: group,
          distance: validHit.distance,
        };
      }
    } else if (mode === 'VERTEX') {
      const pointObjects = visibleGroups.map((g) => g.vertexPoints).filter((p) => p && p.visible);
      if (pointObjects.length === 0) {
        this.clearHighlight();
        return null;
      }

      // 1. 背面頂點深度遮擋預測試
      const { minFaceDist, hitPoint: faceHitPoint } = this.getOccludingFaceHit(visibleGroups);

      // 2. 動態螢幕像素容差計算 (預設等價螢幕 8px，觸控模式依 pixelRadiusOverride 放大)
      const vertexPixelRadius = pixelRadiusOverride ?? 8;
      const broadphaseRef = this.getBroadphasePickDistance(camera, pointObjects, faceHitPoint);
      const broadphaseVertexTol = computeWorldPickThreshold(camera, broadphaseRef, vertexPixelRadius, viewportHeightPx);
      this.raycaster.params.Points = { threshold: broadphaseVertexTol };

      const intersects = this.raycaster.intersectObjects(pointObjects, false);
      const validHit = intersects.find((hit) => {
        const localTol = computeWorldPickThreshold(camera, hit.point, vertexPixelRadius, viewportHeightPx);
        const rayDist = this.raycaster.ray.distanceToPoint(hit.point);
        if (rayDist > localTol * 1.05) {
          return false;
        }
        if (minFaceDist < Infinity) {
          const depthMargin = Math.max(localTol, minFaceDist * 0.015);
          if (hit.distance > minFaceDist + depthMargin) {
            return false;
          }
        }
        return true;
      });

      if (validHit) {
        const points = validHit.object as THREE.Points;
        const group = points.parent as ModelMeshGroup;
        const featureId = group?.userData?.featureId || 'unknown';
        const subIndex = validHit.index ?? 0;

        const target: SelectionTarget = {
          id: `${featureId}:Vertex:${subIndex}`,
          type: 'VERTEX',
          subIndex,
        };

        this.highlightVertex(validHit.point);

        return {
          target,
          point: validHit.point,
          meshGroup: group,
          distance: validHit.distance,
        };
      }
    }

    this.clearHighlight();
    return null;
  }

  /**
   * 同步更新已選取子圖元持久天藍亮顯層 (#0284c7)
   */
  public syncSelectedSubShapes(
    selectedSubShapes: TopoSubShapeRef[],
    modelGroups: ModelMeshGroup[]
  ): void {
    const groupMap = new Map<string, ModelMeshGroup>();
    for (const group of modelGroups) {
      if (group?.userData?.featureId) {
        groupMap.set(group.userData.featureId, group);
      }
    }

    const facePositions: number[] = [];
    const faceIndices: number[] = [];
    const edgePositions: number[] = [];
    const vertexPositions: number[] = [];
    let faceVertOffset = 0;

    for (const ref of selectedSubShapes) {
      const group = groupMap.get(ref.sourceFeatureId);
      if (!group || !group.visible) continue;

      if (ref.subType === 'FACE') {
        faceVertOffset = appendFaceTriangles(
          group.faceMesh,
          ref.localIndex,
          facePositions,
          faceIndices,
          faceVertOffset,
          true
        );
      } else if (ref.subType === 'EDGE') {
        appendEdgeSegments(group.edgeLines, ref.localIndex, edgePositions, true);
      } else if (ref.subType === 'VERTEX') {
        appendVertexPoint(group.vertexPoints, ref.localIndex, vertexPositions);
      }
    }

    updateOverlayGeometry(this.layers.selectedFaceMesh, facePositions, faceIndices);
    updateOverlayGeometry(this.layers.selectedEdgeLines, edgePositions);
    updateOverlayGeometry(this.layers.selectedPoints, vertexPositions);
  }

  /**
   * 提取特定 faceIndex 的所有三角形建立懸停高亮面網格
   */
  private highlightFace(mesh: THREE.Mesh, targetFaceIndex: number): void {
    const hlPositions: number[] = [];
    const hlIndices: number[] = [];
    appendFaceTriangles(mesh, targetFaceIndex, hlPositions, hlIndices, 0, false);

    if (!updateOverlayGeometry(this.layers.highlightFaceMesh, hlPositions, hlIndices)) {
      return;
    }
    mesh.updateWorldMatrix(true, false);
    this.layers.highlightFaceMesh.matrix.copy(mesh.matrixWorld);
    this.layers.highlightFaceMesh.matrixAutoUpdate = false;
    this.layers.highlightEdgeLine.visible = false;
    this.layers.highlightPoint.visible = false;
  }

  /**
   * 提取特定 edgeIndex 的所有線段建立懸停高亮邊網格
   */
  private highlightEdge(lines: THREE.LineSegments, targetEdgeIndex: number): void {
    const hlPositions: number[] = [];
    appendEdgeSegments(lines, targetEdgeIndex, hlPositions, false);

    if (!updateOverlayGeometry(this.layers.highlightEdgeLine, hlPositions)) {
      return;
    }
    lines.updateWorldMatrix(true, false);
    this.layers.highlightEdgeLine.matrix.copy(lines.matrixWorld);
    this.layers.highlightEdgeLine.matrixAutoUpdate = false;
    this.layers.highlightFaceMesh.visible = false;
    this.layers.highlightPoint.visible = false;
  }

  /**
   * 懸停頂點高亮
   */
  private highlightVertex(pos: THREE.Vector3): void {
    updateOverlayGeometry(this.layers.highlightPoint, [pos.x, pos.y, pos.z]);
    this.layers.highlightFaceMesh.visible = false;
    this.layers.highlightEdgeLine.visible = false;
  }

  /**
   * 關閉游標懸停預覽高亮（不影響已選取之天藍持久高亮）
   */
  public clearHighlight(): void {
    this.layers.highlightFaceMesh.visible = false;
    this.layers.highlightEdgeLine.visible = false;
    this.layers.highlightPoint.visible = false;
  }

  /**
   * 依 TopoSubShapeRef 主動懸停高亮對應 3D 邊線或表面（如 Fillet 清單懸停預覽）
   */
  public highlightSubShapeRef(
    ref: TopoSubShapeRef | null,
    modelGroups: ModelMeshGroup[]
  ): void {
    if (!ref) {
      this.clearHighlight();
      return;
    }
    const targetGroup = modelGroups.find(
      (g) => g?.visible && g?.userData?.featureId === ref.sourceFeatureId
    );
    if (!targetGroup) {
      this.clearHighlight();
      return;
    }
    if (ref.subType === 'EDGE') {
      this.highlightEdge(targetGroup.edgeLines, ref.localIndex);
    } else if (ref.subType === 'FACE') {
      this.highlightFace(targetGroup.faceMesh, ref.localIndex);
    } else {
      this.clearHighlight();
    }
  }

  /**
   * 關閉持久選取高亮
   */
  public clearSelectedHighlight(): void {
    this.layers.selectedFaceMesh.visible = false;
    this.layers.selectedEdgeLines.visible = false;
    this.layers.selectedPoints.visible = false;
  }

  /**
   * 依據持久化 solidKey 高亮對應多實體子集所有三角面
   */
  public highlightSolid(modelGroups: THREE.Group[], solidKey: string | null): void {
    if (!solidKey) {
      this.clearSolidHighlight();
      return;
    }

    const facePositions: number[] = [];
    const faceIndices: number[] = [];
    let vertOffset = 0;

    for (const group of modelGroups) {
      const groupRanges = group.userData?.solidSubRanges as MeshSolidSubRange[] | undefined;
      const candidateFaceMeshes: THREE.Mesh[] = [];
      const typedGroup = group as Partial<ModelMeshGroup>;
      if (typedGroup.faceMesh instanceof THREE.Mesh) {
        candidateFaceMeshes.push(typedGroup.faceMesh);
      } else {
        for (const child of group.children) {
          if (
            child instanceof THREE.Mesh &&
            (child.userData?.isFaceMesh || child.geometry.userData?.faceIdMap !== undefined)
          ) {
            candidateFaceMeshes.push(child);
          }
        }
      }

      for (const faceMesh of candidateFaceMeshes) {
        const ranges =
          (faceMesh.geometry.userData?.solidSubRanges as MeshSolidSubRange[] | undefined) ??
          groupRanges;
        if (!ranges || ranges.length === 0) continue;
        vertOffset = appendSolidSubRangeTriangles(
          faceMesh,
          ranges,
          solidKey,
          facePositions,
          faceIndices,
          vertOffset,
          true
        );
      }
    }

    updateOverlayGeometry(this.layers.solidHighlightFaceMesh, facePositions, faceIndices);
  }

  public clearSolidHighlight(): void {
    updateOverlayGeometry(this.layers.solidHighlightFaceMesh, []);
  }

  public dispose(): void {
    this.clearHighlight();
    this.clearSelectedHighlight();
    this.clearSolidHighlight();
    disposeHighlightLayers(this.layers);
  }
}
