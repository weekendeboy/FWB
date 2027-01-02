/**
 * SolidWorks 視埠選取高亮網格與幾何緩衝區建構器 (HighlightMeshBuilder)
 * File: FreeWebCad/src/viewport/raycast/highlightMeshBuilder.ts
 */

import * as THREE from 'three';
import type { MeshSolidSubRange, SubShapePrimitiveRange } from '../../types/worker-rpc';
import { findSubShapeRangeById } from '../../utils/subShapeRangeLookup';

function pushTriangleVertices(
  triIdx: number,
  posAttr: THREE.BufferAttribute,
  indexAttr: THREE.BufferAttribute,
  matrix: THREE.Matrix4,
  applyWorldMatrix: boolean,
  tempVec: THREE.Vector3,
  positionsOut: number[],
  indicesOut: number[],
  vertOffset: number
): number {
  const i1 = indexAttr.getX(triIdx * 3);
  const i2 = indexAttr.getX(triIdx * 3 + 1);
  const i3 = indexAttr.getX(triIdx * 3 + 2);
  if (i1 >= posAttr.count || i2 >= posAttr.count || i3 >= posAttr.count) {
    return vertOffset;
  }
  for (const idx of [i1, i2, i3]) {
    tempVec.fromBufferAttribute(posAttr, idx);
    if (applyWorldMatrix) {
      tempVec.applyMatrix4(matrix);
    }
    positionsOut.push(tempVec.x, tempVec.y, tempVec.z);
  }
  indicesOut.push(vertOffset, vertOffset + 1, vertOffset + 2);
  return vertOffset + 3;
}

function pushEdgeSegmentVertices(
  segIdx: number,
  posAttr: THREE.BufferAttribute,
  matrix: THREE.Matrix4,
  applyWorldMatrix: boolean,
  tempVec: THREE.Vector3,
  positionsOut: number[]
): void {
  const i1 = segIdx * 2;
  const i2 = segIdx * 2 + 1;
  if (i2 >= posAttr.count) return;
  for (const idx of [i1, i2]) {
    tempVec.fromBufferAttribute(posAttr, idx);
    if (applyWorldMatrix) {
      tempVec.applyMatrix4(matrix);
    }
    positionsOut.push(tempVec.x, tempVec.y, tempVec.z);
  }
}

/**
 * 萃取指定拓撲面 (targetFaceIndex) 之全數三角網格至輸出緩衝區（優先走 O(1) 連續區間切片）
 */
export function appendFaceTriangles(
  mesh: THREE.Mesh,
  targetFaceIndex: number,
  positionsOut: number[],
  indicesOut: number[],
  vertOffset: number,
  applyWorldMatrix: boolean
): number {
  const geom = mesh.geometry;
  const faceIdMap = geom.userData?.faceIdMap as Uint32Array | undefined;
  const faceRanges = geom.userData?.faceRanges as readonly SubShapePrimitiveRange[] | undefined;
  const faceRangeMap = geom.userData?.faceRangeMap as ReadonlyMap<number, SubShapePrimitiveRange> | undefined;
  const posAttr = geom.getAttribute('position') as THREE.BufferAttribute | undefined;
  const indexAttr = geom.getIndex();

  if (!posAttr || !indexAttr) {
    return vertOffset;
  }

  if (applyWorldMatrix) {
    mesh.updateWorldMatrix(true, false);
  }
  const matrix = mesh.matrixWorld;
  const v = new THREE.Vector3();
  const maxTriByIndex = Math.floor(indexAttr.count / 3);

  const targetRange = findSubShapeRangeById(faceRanges, faceRangeMap, targetFaceIndex);
  if (
    targetRange &&
    targetRange.first >= 0 &&
    targetRange.count >= 0 &&
    targetRange.first + targetRange.count <= maxTriByIndex
  ) {
    const endTri = targetRange.first + targetRange.count;
    for (let triIdx = targetRange.first; triIdx < endTri; triIdx++) {
      vertOffset = pushTriangleVertices(
        triIdx,
        posAttr,
        indexAttr,
        matrix,
        applyWorldMatrix,
        v,
        positionsOut,
        indicesOut,
        vertOffset
      );
    }
    return vertOffset;
  }

  if (!faceIdMap) {
    return vertOffset;
  }

  const triLimit = Math.min(faceIdMap.length, maxTriByIndex);
  for (let triIdx = 0; triIdx < triLimit; triIdx++) {
    if (faceIdMap[triIdx] !== targetFaceIndex) continue;
    vertOffset = pushTriangleVertices(
      triIdx,
      posAttr,
      indexAttr,
      matrix,
      applyWorldMatrix,
      v,
      positionsOut,
      indicesOut,
      vertOffset
    );
  }

  return vertOffset;
}

/**
 * 萃取指定持久化實體 (solidKey) 之全數三角網格至輸出緩衝區
 */
export function appendSolidSubRangeTriangles(
  mesh: THREE.Mesh,
  solidSubRanges: MeshSolidSubRange[],
  solidKey: string,
  positionsOut: number[],
  indicesOut: number[],
  vertOffset: number,
  applyWorldMatrix: boolean
): number {
  const subRange = solidSubRanges.find((sr) => sr.solidKey === solidKey);
  if (!subRange) {
    return vertOffset;
  }

  const geom = mesh.geometry;
  const faceIdMap = geom.userData?.faceIdMap as Uint32Array | undefined;
  const posAttr = geom.getAttribute('position') as THREE.BufferAttribute | undefined;
  const indexAttr = geom.getIndex();
  if (!posAttr || !indexAttr) {
    return vertOffset;
  }

  if (applyWorldMatrix) {
    mesh.updateWorldMatrix(true, false);
  }
  const matrix = mesh.matrixWorld;
  const v = new THREE.Vector3();
  const maxTriByIndex = Math.floor(indexAttr.count / 3);
  const faceSet = subRange.faceIndices.length > 0 ? new Set(subRange.faceIndices) : null;

  const pushTri = (triIdx: number) => {
    const i1 = indexAttr.getX(triIdx * 3);
    const i2 = indexAttr.getX(triIdx * 3 + 1);
    const i3 = indexAttr.getX(triIdx * 3 + 2);
    if (i1 >= posAttr.count || i2 >= posAttr.count || i3 >= posAttr.count) return;
    for (const idx of [i1, i2, i3]) {
      v.fromBufferAttribute(posAttr, idx);
      if (applyWorldMatrix) {
        v.applyMatrix4(matrix);
      }
      positionsOut.push(v.x, v.y, v.z);
    }
    indicesOut.push(vertOffset, vertOffset + 1, vertOffset + 2);
    vertOffset += 3;
  };

  if (subRange.triangleCount > 0 && subRange.triangleStart + subRange.triangleCount <= maxTriByIndex) {
    const endTri = subRange.triangleStart + subRange.triangleCount;
    for (let triIdx = subRange.triangleStart; triIdx < endTri; triIdx++) {
      pushTri(triIdx);
    }
    return vertOffset;
  }

  if (faceIdMap && faceSet) {
    const triLimit = Math.min(faceIdMap.length, maxTriByIndex);
    for (let triIdx = 0; triIdx < triLimit; triIdx++) {
      if (faceSet.has(faceIdMap[triIdx])) {
        pushTri(triIdx);
      }
    }
  }

  return vertOffset;
}

/**
 * 萃取指定拓撲邊線 (targetEdgeIndex) 之全數線段至輸出緩衝區（優先走 O(1) 連續區間切片）
 */
export function appendEdgeSegments(
  lines: THREE.LineSegments,
  targetEdgeIndex: number,
  positionsOut: number[],
  applyWorldMatrix: boolean
): void {
  const geom = lines.geometry;
  const edgeIdMap = geom.userData?.edgeIdMap as Uint32Array | undefined;
  const edgeRanges = geom.userData?.edgeRanges as readonly SubShapePrimitiveRange[] | undefined;
  const edgeRangeMap = geom.userData?.edgeRangeMap as ReadonlyMap<number, SubShapePrimitiveRange> | undefined;
  const posAttr = geom.getAttribute('position') as THREE.BufferAttribute | undefined;

  if (!posAttr) {
    return;
  }

  if (applyWorldMatrix) {
    lines.updateWorldMatrix(true, false);
  }
  const matrix = lines.matrixWorld;
  const v = new THREE.Vector3();
  const maxSeg = Math.floor(posAttr.count / 2);

  const targetRange = findSubShapeRangeById(edgeRanges, edgeRangeMap, targetEdgeIndex);
  if (
    targetRange &&
    targetRange.first >= 0 &&
    targetRange.count >= 0 &&
    targetRange.first + targetRange.count <= maxSeg
  ) {
    const endSeg = targetRange.first + targetRange.count;
    for (let segIdx = targetRange.first; segIdx < endSeg; segIdx++) {
      pushEdgeSegmentVertices(segIdx, posAttr, matrix, applyWorldMatrix, v, positionsOut);
    }
    return;
  }

  if (!edgeIdMap) {
    return;
  }

  const segLimit = Math.min(edgeIdMap.length, maxSeg);
  for (let segIdx = 0; segIdx < segLimit; segIdx++) {
    if (edgeIdMap[segIdx] !== targetEdgeIndex) continue;
    pushEdgeSegmentVertices(segIdx, posAttr, matrix, applyWorldMatrix, v, positionsOut);
  }
}

/**
 * 萃取指定拓撲頂點 (targetVertexIndex) 世界座標至輸出緩衝區
 */
export function appendVertexPoint(
  points: THREE.Points,
  targetVertexIndex: number,
  positionsOut: number[]
): void {
  const posAttr = points.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr || targetVertexIndex < 0 || targetVertexIndex >= posAttr.count) {
    return;
  }
  points.updateWorldMatrix(true, false);
  const v = new THREE.Vector3().fromBufferAttribute(posAttr, targetVertexIndex);
  v.applyMatrix4(points.matrixWorld);
  positionsOut.push(v.x, v.y, v.z);
}

/**
 * 安全釋放舊幾何並置換新幾何緩衝區
 */
export function updateOverlayGeometry(
  obj: THREE.Mesh | THREE.LineSegments | THREE.Points,
  positions: number[],
  indices?: number[]
): boolean {
  obj.geometry.dispose();
  if (positions.length === 0) {
    obj.geometry = new THREE.BufferGeometry();
    obj.visible = false;
    return false;
  }

  const hlGeom = new THREE.BufferGeometry();
  hlGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (indices && indices.length > 0) {
    hlGeom.setIndex(indices);
    hlGeom.computeVertexNormals();
  }
  obj.geometry = hlGeom;
  obj.visible = true;
  return true;
}

export interface HighlightLayers {
  highlightFaceMesh: THREE.Mesh;
  highlightEdgeLine: THREE.LineSegments;
  highlightPoint: THREE.Points;
  highlightFaceMaterial: THREE.MeshBasicMaterial;
  highlightEdgeMaterial: THREE.LineBasicMaterial;
  highlightPointMaterial: THREE.PointsMaterial;

  selectedFaceMesh: THREE.Mesh;
  selectedEdgeLines: THREE.LineSegments;
  selectedPoints: THREE.Points;
  selectedFaceMaterial: THREE.MeshBasicMaterial;
  selectedEdgeMaterial: THREE.LineBasicMaterial;
  selectedPointMaterial: THREE.PointsMaterial;

  solidHighlightFaceMesh: THREE.Mesh;
  solidHighlightFaceMaterial: THREE.MeshBasicMaterial;
}

/**
 * 建立 SolidWorks 標準高亮與已選取疊加層幾何與材質
 */
export function createHighlightLayers(scene: THREE.Scene): HighlightLayers {
  // 1. 懸停面高亮 (半透明橙色 #f59e0b)
  const highlightFaceMaterial = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.45,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const highlightFaceMesh = new THREE.Mesh(new THREE.BufferGeometry(), highlightFaceMaterial);
  highlightFaceMesh.userData = { isHelper: true };
  highlightFaceMesh.visible = false;
  highlightFaceMesh.renderOrder = 998;
  scene.add(highlightFaceMesh);

  // 2. 懸停邊線高亮 (鮮明橙色 #f59e0b)
  const highlightEdgeMaterial = new THREE.LineBasicMaterial({
    color: 0xf59e0b,
    linewidth: 3,
    depthTest: false,
  });
  const highlightEdgeLine = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    highlightEdgeMaterial
  );
  highlightEdgeLine.visible = false;
  highlightEdgeLine.renderOrder = 1000;
  scene.add(highlightEdgeLine);

  // 3. 懸停頂點高亮 (外顯大亮點 #f59e0b)
  const highlightPointMaterial = new THREE.PointsMaterial({
    color: 0xf59e0b,
    size: 10,
    sizeAttenuation: false,
    depthTest: false,
  });
  const highlightPoint = new THREE.Points(
    new THREE.BufferGeometry(),
    highlightPointMaterial
  );
  highlightPoint.visible = false;
  highlightPoint.renderOrder = 1002;
  scene.add(highlightPoint);

  // 4. 持久選取面高亮 (SolidWorks 經典天藍色 #0284c7)
  const selectedFaceMaterial = new THREE.MeshBasicMaterial({
    color: 0x0284c7,
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const selectedFaceMesh = new THREE.Mesh(new THREE.BufferGeometry(), selectedFaceMaterial);
  selectedFaceMesh.userData = { isHelper: true };
  selectedFaceMesh.visible = false;
  selectedFaceMesh.renderOrder = 999;
  scene.add(selectedFaceMesh);

  // 5. 持久選取邊線高亮 (天藍色 #0284c7)
  const selectedEdgeMaterial = new THREE.LineBasicMaterial({
    color: 0x0284c7,
    linewidth: 3,
    depthTest: false,
  });
  const selectedEdgeLines = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    selectedEdgeMaterial
  );
  selectedEdgeLines.visible = false;
  selectedEdgeLines.renderOrder = 1001;
  scene.add(selectedEdgeLines);

  // 6. 持久選取頂點高亮 (天藍色 #0284c7)
  const selectedPointMaterial = new THREE.PointsMaterial({
    color: 0x0284c7,
    size: 10,
    sizeAttenuation: false,
    depthTest: false,
  });
  const selectedPoints = new THREE.Points(
    new THREE.BufferGeometry(),
    selectedPointMaterial
  );
  selectedPoints.visible = false;
  selectedPoints.renderOrder = 1003;
  scene.add(selectedPoints);

  // 7. 持久化單體高亮相位層 (青綠色 #06b6d4，用於 Solid Bodies 選取與 Scope 目標預覽)
  const solidHighlightFaceMaterial = new THREE.MeshBasicMaterial({
    color: 0x06b6d4,
    transparent: true,
    opacity: 0.42,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1.5,
    polygonOffsetUnits: -1.5,
  });
  const solidHighlightFaceMesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    solidHighlightFaceMaterial
  );
  solidHighlightFaceMesh.userData = { isHelper: true };
  solidHighlightFaceMesh.visible = false;
  solidHighlightFaceMesh.renderOrder = 997;
  scene.add(solidHighlightFaceMesh);

  return {
    highlightFaceMesh,
    highlightEdgeLine,
    highlightPoint,
    highlightFaceMaterial,
    highlightEdgeMaterial,
    highlightPointMaterial,
    selectedFaceMesh,
    selectedEdgeLines,
    selectedPoints,
    selectedFaceMaterial,
    selectedEdgeMaterial,
    selectedPointMaterial,
    solidHighlightFaceMesh,
    solidHighlightFaceMaterial,
  };
}

/**
 * 徹底釋放高亮與選取疊加層 GPU 資源
 */
export function disposeHighlightLayers(layers: HighlightLayers): void {
  layers.highlightFaceMesh.geometry.dispose();
  layers.highlightFaceMaterial.dispose();
  layers.highlightEdgeLine.geometry.dispose();
  layers.highlightEdgeMaterial.dispose();
  layers.highlightPoint.geometry.dispose();
  layers.highlightPointMaterial.dispose();

  layers.selectedFaceMesh.geometry.dispose();
  layers.selectedFaceMaterial.dispose();
  layers.selectedEdgeLines.geometry.dispose();
  layers.selectedEdgeMaterial.dispose();
  layers.selectedPoints.geometry.dispose();
  layers.selectedPointMaterial.dispose();

  layers.solidHighlightFaceMesh.geometry.dispose();
  layers.solidHighlightFaceMaterial.dispose();

  layers.highlightFaceMesh.removeFromParent();
  layers.highlightEdgeLine.removeFromParent();
  layers.highlightPoint.removeFromParent();
  layers.selectedFaceMesh.removeFromParent();
  layers.selectedEdgeLines.removeFromParent();
  layers.selectedPoints.removeFromParent();
  layers.solidHighlightFaceMesh.removeFromParent();
}
