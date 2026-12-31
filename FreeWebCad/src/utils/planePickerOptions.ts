/**
 * 草圖基準面選擇器選項分組與去重純函式 (planePickerOptions)
 * File: FreeWebCad/src/utils/planePickerOptions.ts
 */

import type { DatumPlaneFeature, FeatureNode } from '../types/features';

export interface SketchPlaneOption {
  id: string;
  label: string;
  subtitle: string;
  axisHint: string;
  isDefault: boolean;
}

export const DEFAULT_SKETCH_PLANE_OPTIONS: SketchPlaneOption[] = [
  {
    id: 'plane-front',
    label: '前基準面',
    subtitle: 'Front (XY 平面)',
    axisHint: 'Z 法向',
    isDefault: true,
  },
  {
    id: 'plane-top',
    label: '上基準面',
    subtitle: 'Top (XZ 平面)',
    axisHint: 'Y 法向',
    isDefault: true,
  },
  {
    id: 'plane-right',
    label: '右基準面',
    subtitle: 'Right (YZ 平面)',
    axisHint: 'X 法向',
    isDefault: true,
  },
];

const DEFAULT_PLANE_ID_SET = new Set(DEFAULT_SKETCH_PLANE_OPTIONS.map((p) => p.id));

export function buildSketchPlanePickerGroups(features: FeatureNode[] | undefined): {
  defaultPlanes: SketchPlaneOption[];
  customPlanes: SketchPlaneOption[];
} {
  const seenIds = new Set<string>(DEFAULT_PLANE_ID_SET);
  const customPlanes: SketchPlaneOption[] = [];

  for (const feat of features ?? []) {
    if (feat.type !== 'DATUM_PLANE') continue;
    const datum = feat as DatumPlaneFeature;
    if (seenIds.has(datum.id)) continue;
    seenIds.add(datum.id);
    customPlanes.push({
      id: datum.id,
      label: datum.name,
      subtitle: '自訂基準面',
      axisHint: 'Datum',
      isDefault: false,
    });
  }

  return {
    defaultPlanes: DEFAULT_SKETCH_PLANE_OPTIONS,
    customPlanes,
  };
}
