/**
 * FreeCAD .FCStd 參數化特徵映射器 (ParametricMapper)
 * File: FreeWebCad/src/io/fcstd/ParametricMapper.ts
 *
 * 將 FreeCAD Sketcher / PartDesign 物件樹映射為 FreeWebCAD 原生可編輯 DocumentTree；
 * 對尚不支援之特徵安全降級為 IMPORTED_BREP，並回傳結構化統計報告。
 */

import type { DocumentTree } from '../../types/document';
import type { FeatureNode, FeatureType } from '../../types/features';
import type { ParsedFreeCADObject } from './DocumentXmlParser';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';

export interface ParametricMappingReport {
  document: DocumentTree;
  mappedFeatureCount: number;
  fallbackCount: number;
  warnings: string[];
}

function mapFreeCADTypeToFeatureType(fcType: string): FeatureType | null {
  switch (fcType) {
    case 'Sketcher::SketchObject':
      return 'SKETCH';
    case 'PartDesign::Pad':
      return 'PAD';
    case 'PartDesign::Pocket':
      return 'POCKET';
    case 'PartDesign::Revolution':
      return 'REVOLVE';
    case 'PartDesign::Groove':
      return 'GROOVE';
    case 'PartDesign::Fillet':
      return 'FILLET';
    case 'PartDesign::Chamfer':
      return 'CHAMFER';
    case 'PartDesign::Thickness':
      return 'THICK_SOLID';
    case 'PartDesign::Hole':
      return 'HOLE';
    case 'PartDesign::LinearPattern':
      return 'LINEAR_PATTERN';
    case 'PartDesign::PolarPattern':
      return 'CIRCULAR_PATTERN';
    case 'PartDesign::Mirrored':
      return 'MIRRORED';
    default:
      return null;
  }
}

function readNum(props: Record<string, unknown>, key: string, fallback: number): number {
  const raw = props[key];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const n = parseFloat(raw);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function readBool(props: Record<string, unknown>, key: string, fallback = false): boolean {
  const raw = props[key];
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return raw.toLowerCase() === 'true' || raw === '1';
  return fallback;
}

export function mapFreeCADObjectsToDocument(
  documentName: string,
  objects: ParsedFreeCADObject[]
): ParametricMappingReport {
  const features: FeatureNode[] = [];
  const warnings: string[] = [];
  let mappedFeatureCount = 0;
  let fallbackCount = 0;

  for (const obj of objects) {
    if (
      obj.type === 'App::Origin' ||
      obj.type === 'App::Plane' ||
      obj.type === 'App::Line' ||
      obj.type === 'App::Part' ||
      obj.type === 'PartDesign::Body'
    ) {
      continue;
    }

    const mapped = mapFreeCADTypeToFeatureType(obj.type);
    if (!mapped) {
      fallbackCount += 1;
      warnings.push(`不支援之 FreeCAD 特徵類型 ${obj.type} (${obj.label})，已降級為 IMPORTED_BREP`);
      features.push({
        id: obj.name,
        name: obj.label,
        type: 'IMPORTED_SOLID',
        isSuppressed: false,
        isVisible: obj.isVisible,
        dependencies: obj.baseFeature ? [obj.baseFeature] : [],
        params: {
          sourceType: obj.type,
          placement: obj.placement,
        },
      } as unknown as FeatureNode);
      continue;
    }

    mappedFeatureCount += 1;
    const deps = obj.baseFeature ? [obj.baseFeature] : [];

    if (mapped === 'SKETCH') {
      const plane = getSketchPlaneFromId('XY');
      features.push({
        id: obj.name,
        name: obj.label,
        type: 'SKETCH',
        isSuppressed: false,
        isVisible: obj.isVisible,
        dependencies: deps,
        params: {
          plane,
          entities: {},
          constraints: {},
          dof: 0,
        },
      } as unknown as FeatureNode);
    } else if (mapped === 'PAD' || mapped === 'POCKET') {
      features.push({
        id: obj.name,
        name: obj.label,
        type: mapped,
        isSuppressed: false,
        isVisible: obj.isVisible,
        dependencies: deps,
        params: {
          sketchId: typeof obj.properties.Profile === 'string' ? obj.properties.Profile : deps[0] ?? '',
          depth: readNum(obj.properties, 'Length', 10),
          isReversed: readBool(obj.properties, 'Reversed', false),
          isSymmetric: readBool(obj.properties, 'Midplane', false),
        },
      } as unknown as FeatureNode);
    } else if (mapped === 'REVOLVE' || mapped === 'GROOVE') {
      features.push({
        id: obj.name,
        name: obj.label,
        type: mapped,
        isSuppressed: false,
        isVisible: obj.isVisible,
        dependencies: deps,
        params: {
          sketchId: typeof obj.properties.Profile === 'string' ? obj.properties.Profile : deps[0] ?? '',
          angleDeg: readNum(obj.properties, 'Angle', 360),
          axisDir: { x: 0, y: 1, z: 0 },
          axisOrigin: { x: 0, y: 0, z: 0 },
          isReversed: readBool(obj.properties, 'Reversed', false),
        },
      } as unknown as FeatureNode);
    } else if (mapped === 'FILLET' || mapped === 'CHAMFER') {
      features.push({
        id: obj.name,
        name: obj.label,
        type: mapped,
        isSuppressed: false,
        isVisible: obj.isVisible,
        dependencies: deps,
        params: {
          radius: readNum(obj.properties, 'Radius', 2),
          distance: readNum(obj.properties, 'Size', 2),
          edges: [],
        },
      } as unknown as FeatureNode);
    } else if (mapped === 'THICK_SOLID') {
      features.push({
        id: obj.name,
        name: obj.label,
        type: 'THICK_SOLID',
        isSuppressed: false,
        isVisible: obj.isVisible,
        dependencies: deps,
        params: {
          thickness: readNum(obj.properties, 'Value', 2),
          facesToRemove: [],
        },
      } as unknown as FeatureNode);
    } else {
      features.push({
        id: obj.name,
        name: obj.label,
        type: mapped,
        isSuppressed: false,
        isVisible: obj.isVisible,
        dependencies: deps,
        params: { ...obj.properties },
      } as unknown as FeatureNode);
    }
  }

  const document: DocumentTree = {
    id: `fcstd-mapped-${Date.now().toString(36)}`,
    name: documentName,
    activeBodyId: 'body-fcstd-1',
    rollbackIndex: -1,
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-fcstd-1',
        name: 'Body',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: features.length > 0 ? features[features.length - 1].id : null,
        features,
      },
    ],
  };

  return {
    document,
    mappedFeatureCount,
    fallbackCount,
    warnings,
  };
}
