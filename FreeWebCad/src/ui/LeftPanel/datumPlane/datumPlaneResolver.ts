/**
 * 基準面參考幾何萃取解析器 (datumPlaneResolver)
 * File: FreeWebCad/src/ui/LeftPanel/datumPlane/datumPlaneResolver.ts
 */

import { Vector3D } from '../../../types/math';
import { TopoSubShapeRef } from '../../../types/tnp';
import { TransferableMeshPayload } from '../../../types/worker-rpc';
import { DatumPlaneFeature } from '../../../types/features';
import { DocumentTree } from '../../../types/document';
import {
  extractSketchPlaneFromMeshFace,
  getSketchPlaneFromId,
} from '../../../utils/sketchPlaneMath';
import {
  DEFAULT_DATUM_PLANES,
  extractAxisFromMeshEdge,
} from '../../../utils/datumPlanes';

export interface ResolvedRefPlane {
  origin: Vector3D;
  normal: Vector3D;
  xDir?: Vector3D;
  rotation?: { x: number; y: number; z: number; w: number };
  name: string;
}

export interface ResolvedRefAxis {
  origin: Vector3D;
  direction: Vector3D;
  name: string;
}

export function resolveRef1Plane(
  selectedPlaneId1: string,
  ref1Face: TopoSubShapeRef | null,
  meshPayloads: TransferableMeshPayload[],
  document: DocumentTree | null,
  existingCustomPlanes: DatumPlaneFeature[]
): ResolvedRefPlane {
  if (selectedPlaneId1 === 'selected-face' && ref1Face) {
    const payload = meshPayloads.find((p) => p.featureId === ref1Face.sourceFeatureId);
    if (payload) {
      const plane = extractSketchPlaneFromMeshFace(
        payload,
        ref1Face.localIndex,
        ref1Face.sourceFeatureId
      );
      if (plane) {
        return {
          origin: plane.origin,
          normal: plane.normal,
          xDir: plane.xDir,
          name: `表面 #${ref1Face.localIndex}`,
        };
      }
    }
  }

  const defaultPlane = DEFAULT_DATUM_PLANES.find((p) => p.id === selectedPlaneId1);
  if (defaultPlane) {
    const planeDef = getSketchPlaneFromId(defaultPlane.id, document);
    return {
      origin: planeDef.origin,
      normal: planeDef.normal,
      xDir: planeDef.xDir,
      rotation: defaultPlane.placement.rotation,
      name: defaultPlane.name,
    };
  }

  const customPlane = existingCustomPlanes.find((p) => p.id === selectedPlaneId1);
  if (customPlane) {
    const planeDef = getSketchPlaneFromId(customPlane.id, document);
    return {
      origin: planeDef.origin,
      normal: planeDef.normal,
      xDir: planeDef.xDir,
      rotation: customPlane.placement.rotation,
      name: customPlane.name,
    };
  }

  const fallback = getSketchPlaneFromId('plane-front', document);
  return {
    origin: fallback.origin,
    normal: fallback.normal,
    xDir: fallback.xDir,
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    name: '前基準面',
  };
}

export function resolveRef2Axis(
  selectedAxisId: string,
  ref2Edge: TopoSubShapeRef | null,
  meshPayloads: TransferableMeshPayload[]
): ResolvedRefAxis {
  if (selectedAxisId === 'selected-edge' && ref2Edge) {
    const payload = meshPayloads.find((p) => p.featureId === ref2Edge.sourceFeatureId);
    if (payload) {
      const edgeAxis = extractAxisFromMeshEdge(payload, ref2Edge.localIndex);
      if (edgeAxis) {
        return {
          origin: edgeAxis.origin,
          direction: edgeAxis.direction,
          name: `邊線 #${ref2Edge.localIndex}`,
        };
      }
    }
  }

  if (selectedAxisId === 'axis-x') {
    return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 }, name: 'X 軸' };
  }
  if (selectedAxisId === 'axis-z') {
    return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 }, name: 'Z 軸' };
  }

  // 預設 Y 軸 (或 fallback)
  return { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 }, name: 'Y 軸' };
}

export function resolveRef2Plane(
  selectedPlaneId2: string,
  ref2Face: TopoSubShapeRef | null,
  meshPayloads: TransferableMeshPayload[],
  document: DocumentTree | null,
  existingCustomPlanes: DatumPlaneFeature[]
): ResolvedRefPlane {
  if (selectedPlaneId2 === 'selected-face' && ref2Face) {
    const payload = meshPayloads.find((p) => p.featureId === ref2Face.sourceFeatureId);
    if (payload) {
      const plane = extractSketchPlaneFromMeshFace(
        payload,
        ref2Face.localIndex,
        ref2Face.sourceFeatureId
      );
      if (plane) {
        return {
          origin: plane.origin,
          normal: plane.normal,
          xDir: plane.xDir,
          name: `表面 #${ref2Face.localIndex}`,
        };
      }
    }
  }

  const defaultPlane = DEFAULT_DATUM_PLANES.find((p) => p.id === selectedPlaneId2);
  if (defaultPlane) {
    const planeDef = getSketchPlaneFromId(defaultPlane.id, document);
    return {
      origin: planeDef.origin,
      normal: planeDef.normal,
      xDir: planeDef.xDir,
      name: defaultPlane.name,
    };
  }

  const customPlane = existingCustomPlanes.find((p) => p.id === selectedPlaneId2);
  if (customPlane) {
    const planeDef = getSketchPlaneFromId(customPlane.id, document);
    return {
      origin: planeDef.origin,
      normal: planeDef.normal,
      xDir: planeDef.xDir,
      name: customPlane.name,
    };
  }

  const fallback = getSketchPlaneFromId('plane-top', document);
  return {
    origin: fallback.origin,
    normal: fallback.normal,
    xDir: fallback.xDir,
    name: '上基準面',
  };
}
