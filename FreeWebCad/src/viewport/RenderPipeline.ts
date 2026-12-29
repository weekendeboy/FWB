/**
 * Three.js 三層獨立網格渲染管線 (RenderPipeline)
 * File: FreeWebCad/src/viewport/RenderPipeline.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律與 task-1.3-three-bvh-viewport.md 規格：
 * 1. 將 Worker 傳回的 TransferableMeshPayload 拆分建立三層獨立渲染實體：
 *    - Face Mesh (THREE.Mesh): SolidWorks 經典鋁合金金屬調 (色號 #c0c8d0, roughness: 0.35, metalness: 0.25)
 *    - Edge LineSegments (THREE.LineSegments): 黑色/深灰工程邊線 (#2c3e50, polygonOffset 防穿透)
 *    - Vertex Points (THREE.Points): 選取模式為頂點時顯現之輔助節點
 * 2. 為 Face Mesh geometry 建立 three-mesh-bvh 空間加速樹 (computeBoundsTree)
 * 3. 實作 disposeThreeMesh / disposeModelGroup 確保 WebGL GPU 顯存 100% 釋放
 * 4. 支援 SolidWorks 四種顯示模式切換 (SHADED_EDGES, SHADED, HIDDEN_EDGES, WIREFRAME)
 */

import * as THREE from 'three';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { MeshSolidSubRange, TessellationMetrics, TransferableMeshPayload } from '../types/worker-rpc';
import { ViewportStyle, SelectionMode } from '../types/viewport';
import { buildSubShapeRangeMap } from '../utils/subShapeRangeLookup';

// 注入 three-mesh-bvh 擴充原型
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export interface ModelMeshGroup extends THREE.Group {
  userData: {
    featureId: string;
    isModelMeshGroup: boolean;
    isSketchProfile?: boolean;
    isReferenceCurve?: boolean;
    isSurfaceBody?: boolean;
    solidSubRanges?: MeshSolidSubRange[];
    tessellationMeta?: TessellationMetrics;
  };
  faceMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  edgeLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  vertexPoints: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
}

/**
 * 徹底釋放單一 Three.js 網格、線段或點雲的 GPU 資源 (Geometry、BVH Tree 與 Materials)
 */
export function disposeThreeMesh(
  obj: THREE.Mesh | THREE.LineSegments | THREE.Points | THREE.Object3D
): void {
  if (!obj) return;

  if ('geometry' in obj && obj.geometry) {
    const geom = obj.geometry as THREE.BufferGeometry;
    if (typeof geom.disposeBoundsTree === 'function') {
      try {
        geom.disposeBoundsTree();
      } catch (e) {
        console.warn('disposeBoundsTree warning:', e);
      }
    }
    geom.dispose();
    if (geom.userData) {
      geom.userData.faceIdMap = undefined;
      geom.userData.faceRanges = undefined;
      geom.userData.faceRangeMap = undefined;
      geom.userData.edgeIdMap = undefined;
      geom.userData.edgeRanges = undefined;
      geom.userData.edgeRangeMap = undefined;
      geom.userData.solidSubRanges = undefined;
    }
  }

  if ('material' in obj && obj.material) {
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of materials) {
      if (!mat) continue;
      mat.dispose();
    }
  }
}

/**
 * 釋放整個零件/特徵的模型群組
 */
export function disposeModelGroup(group: ModelMeshGroup | THREE.Group): void {
  group.traverse((child) => {
    if (child !== group) {
      disposeThreeMesh(child as THREE.Mesh);
    }
  });
  group.clear();
}

/**
 * SolidWorks 經典鋁合金灰材質
 */
export function createDefaultFaceMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0xc0c8d0,
    roughness: 0.35,
    metalness: 0.2,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1, // 偏移微調以讓邊線浮於表面上，杜絕 Z-fighting
    polygonOffsetUnits: 1,
  });
}

/**
 * SolidWorks 經典透明青銀雙面曲面材質 (bodyKind === 'SURFACE')
 */
export const SURFACE_FRONT_FACE_COLOR = 0x7dd3fc;
export const SURFACE_BACK_FACE_TINT = 0x3b5573;

export function createSurfaceFaceMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: SURFACE_FRONT_FACE_COLOR,
    roughness: 0.3,
    metalness: 0.15,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

  mat.userData.frontColorHex = SURFACE_FRONT_FACE_COLOR;
  mat.userData.backTintHex = SURFACE_BACK_FACE_TINT;
  mat.userData.doubleSideBackTint = true;
  mat.customProgramCacheKey = () => 'surface-double-side-back-tint-v1';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.surfaceBackTint = {
      value: new THREE.Color(SURFACE_BACK_FACE_TINT),
    };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 surfaceBackTint;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
if (!gl_FrontFacing) {
  diffuseColor.rgb = mix(diffuseColor.rgb, surfaceBackTint, 0.72);
}`
      );
  };

  return mat;
}

/**
 * SolidWorks 深色輪廓邊線材質
 */
export function createDefaultEdgeMaterial(): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({
    color: 0x243342,
    linewidth: 1,
    depthTest: true,
  });
}

/**
 * 自由曲面亮青藍開放邊界線材質
 */
export function createSurfaceEdgeMaterial(): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    linewidth: 1,
    depthTest: true,
  });
}

/**
 * 頂點輔助點材質
 */
export function createDefaultVertexMaterial(): THREE.PointsMaterial {
  return new THREE.PointsMaterial({
    color: 0x0284c7, // sky-600
    size: 6,
    sizeAttenuation: false,
    depthTest: true,
  });
}

let bvhBuildCount = 0;

/**
 * 取得累計建立 three-mesh-bvh boundsTree 次數（供效能遙測與回歸測試讀取）
 */
export function getBvhBuildCount(): number {
  return bvhBuildCount;
}

/**
 * 重置 BVH 建立計數器
 */
export function resetBvhBuildCount(): void {
  bvhBuildCount = 0;
}

/**
 * 依據 TransferableMeshPayload 建立三層獨立渲染群組 (Face Mesh + Edge Lines + Vertex Points)
 */
export function createModelMeshGroup(payload: TransferableMeshPayload): ModelMeshGroup {
  const isSketchProfile = payload.featureId.toLowerCase().includes('sketch');
  const isSurfaceBody = payload.bodyKind === 'SURFACE';
  const isReferenceCurve = payload.bodyKind === 'CURVE';
  const group = new THREE.Group() as ModelMeshGroup;
  group.userData = {
    featureId: payload.featureId,
    isModelMeshGroup: true,
    isSketchProfile,
    isReferenceCurve,
    isSurfaceBody,
    solidSubRanges: payload.solidSubRanges ?? [],
    tessellationMeta: payload.tessellationMeta,
  };

  // 1. 表面 Face Mesh 建立
  const faceGeometry = new THREE.BufferGeometry();
  if (payload.facePositions.length > 0) {
    faceGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(payload.facePositions, 3)
    );
    if (payload.faceNormals.length > 0) {
      faceGeometry.setAttribute(
        'normal',
        new THREE.BufferAttribute(payload.faceNormals, 3)
      );
    } else {
      faceGeometry.computeVertexNormals();
    }
    if (payload.faceIndices.length > 0) {
      // 建立獨立 Uint32Array 複本，杜絕與 store payload / sketchPlaneMath 發生可變記憶體別名衝突
      faceGeometry.setIndex(new THREE.BufferAttribute(new Uint32Array(payload.faceIndices), 1));
    }
    faceGeometry.computeBoundingBox();
    faceGeometry.computeBoundingSphere();

    // 儲存局部 faceIdMap、連續區間索引 faceRanges (O(log F)/O(1) 反查與切片) 與多實體區間 solidSubRanges
    faceGeometry.userData.faceIdMap = payload.faceIdMap;
    faceGeometry.userData.faceRanges = payload.faceRanges;
    faceGeometry.userData.faceRangeMap = buildSubShapeRangeMap(payload.faceRanges);
    faceGeometry.userData.solidSubRanges = payload.solidSubRanges ?? [];
    faceGeometry.userData.tessellationMeta = payload.tessellationMeta;

    // 建立 three-mesh-bvh 空間加速樹：強制啟用 indirect: true
    // 嚴禁預設 partition() 原地重排 geometry.index，確保與 faceIdMap 永遠維持 1:1 原始拓撲對齊
    if (typeof faceGeometry.computeBoundsTree === 'function') {
      try {
        let hasInvalidCoord = false;
        for (let i = 0; i < payload.facePositions.length; i++) {
          if (!Number.isFinite(payload.facePositions[i])) {
            hasInvalidCoord = true;
            break;
          }
        }
        if (!hasInvalidCoord) {
          faceGeometry.computeBoundsTree({ indirect: true });
          bvhBuildCount += 1;
        } else {
          console.warn('three-mesh-bvh computeBoundsTree skipped: non-finite vertex coordinate');
        }
      } catch (err) {
        console.warn('three-mesh-bvh computeBoundsTree error:', err);
      }
    }
  }

  const faceMaterial = isSurfaceBody
    ? createSurfaceFaceMaterial()
    : createDefaultFaceMaterial();
  const faceMesh = new THREE.Mesh(faceGeometry, faceMaterial);
  faceMesh.name = `faceMesh_${payload.featureId}`;
  faceMesh.userData.isFaceMesh = true;
  faceMesh.castShadow = true;
  faceMesh.receiveShadow = true;
  group.add(faceMesh);
  group.faceMesh = faceMesh;

  // 2. 邊線 Edge LineSegments 建立
  const edgeGeometry = new THREE.BufferGeometry();
  if (payload.edgePositions.length > 0) {
    edgeGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(payload.edgePositions, 3)
    );
    edgeGeometry.computeBoundingBox();
    edgeGeometry.computeBoundingSphere();
    edgeGeometry.userData.edgeIdMap = payload.edgeIdMap;
    edgeGeometry.userData.edgeRanges = payload.edgeRanges;
    edgeGeometry.userData.edgeRangeMap = buildSubShapeRangeMap(payload.edgeRanges);
  }

  const edgeMaterial = isSurfaceBody
    ? createSurfaceEdgeMaterial()
    : createDefaultEdgeMaterial();
  if (isSketchProfile) {
    // 草圖特徵在 3D 視埠中僅作為參考幾何邊線，強制關閉面網格渲染
    faceMesh.visible = false;
    edgeMaterial.color.setHex(0x0ea5e9); // 清晰天藍色邊線
  } else if (isReferenceCurve) {
    // 3D 參考曲線 (HELIX / SPIRAL / PROJECTED_CURVE) 強制隱藏面網格並使用鮮明青綠色
    faceMesh.visible = false;
    edgeMaterial.color.setHex(0x14b8a6);
  }

  const edgeLines = new THREE.LineSegments(edgeGeometry, edgeMaterial) as THREE.LineSegments<
    THREE.BufferGeometry,
    THREE.LineBasicMaterial
  >;
  edgeLines.name = `edgeLines_${payload.featureId}`;
  group.add(edgeLines);
  group.edgeLines = edgeLines;

  // 3. 關鍵頂點 Vertex Points 建立
  const vertexGeometry = new THREE.BufferGeometry();
  if (payload.vertexPositions.length > 0) {
    vertexGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(payload.vertexPositions, 3)
    );
    vertexGeometry.computeBoundingBox();
    vertexGeometry.computeBoundingSphere();
  }

  const vertexMaterial = createDefaultVertexMaterial();
  const vertexPoints = new THREE.Points(vertexGeometry, vertexMaterial) as THREE.Points<
    THREE.BufferGeometry,
    THREE.PointsMaterial
  >;
  vertexPoints.name = `vertexPoints_${payload.featureId}`;
  vertexPoints.visible = false; // 預設隱藏，選取模式切換為 VERTEX 時啟動
  group.add(vertexPoints);
  group.vertexPoints = vertexPoints;

  return group;
}

/**
 * 依據 SolidWorks 視埠顯示樣式更新 ModelMeshGroup 之渲染屬性
 */
export function applyViewportStyleToGroup(group: ModelMeshGroup, style: ViewportStyle): void {
  const { faceMesh, edgeLines } = group;
  const isSketchProfile =
    group.userData.isSketchProfile ??
    group.userData.featureId?.toLowerCase().includes('sketch');
  const isReferenceCurve = group.userData.isReferenceCurve === true;
  const isSurfaceBody = group.userData.isSurfaceBody === true;

  if (isReferenceCurve) {
    faceMesh.visible = false;
    edgeLines.visible = true;
    return;
  }

  switch (style) {
    case 'SHADED_EDGES':
      faceMesh.visible = !isSketchProfile;
      faceMesh.material.wireframe = false;
      faceMesh.material.transparent = isSurfaceBody;
      faceMesh.material.opacity = isSurfaceBody ? 0.85 : 1.0;
      faceMesh.material.needsUpdate = true;
      edgeLines.visible = true;
      break;

    case 'SHADED':
      faceMesh.visible = !isSketchProfile;
      faceMesh.material.wireframe = false;
      faceMesh.material.transparent = isSurfaceBody;
      faceMesh.material.opacity = isSurfaceBody ? 0.85 : 1.0;
      faceMesh.material.needsUpdate = true;
      edgeLines.visible = false;
      break;

    case 'HIDDEN_EDGES':
      faceMesh.visible = !isSketchProfile;
      faceMesh.material.wireframe = false;
      faceMesh.material.transparent = true;
      faceMesh.material.opacity = 0.2;
      faceMesh.material.needsUpdate = true;
      edgeLines.visible = true;
      break;

    case 'WIREFRAME':
      faceMesh.visible = false;
      edgeLines.visible = true;
      break;
  }
}

/**
 * 依據選取模式切換輔助圖元可見度
 */
export function applySelectionModeToGroup(group: ModelMeshGroup, mode: SelectionMode): void {
  group.vertexPoints.visible = mode === 'VERTEX';
}
