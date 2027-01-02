/**
 * 特徵 PropertyManager 預設草圖解析器
 * File: FreeWebCad/src/ui/LeftPanel/defaultSketchResolver.ts
 *
 * 確保伸長填料、除料、旋轉、肋材、異型孔等特徵面板在建立新特徵時，
 * 預設優先選取「最新建立且尚未被其他特徵消耗」的草圖，避免殘留選取指向舊草圖。
 */

import type { FeatureNode, SketchFeature } from '../../types/features';

/**
 * 收集特徵樹中已被既有（未抑制）特徵引用消耗的草圖 ID 集合
 */
export function getConsumedSketchIds(features: readonly FeatureNode[]): Set<string> {
  const consumed = new Set<string>();
  for (const feat of features) {
    if (feat.type === 'SKETCH' || feat.isSuppressed) continue;
    const record = feat as unknown as Record<string, unknown>;
    if (typeof record.sketchId === 'string' && record.sketchId) {
      consumed.add(record.sketchId);
    }
    if (typeof record.profileSketchId === 'string' && record.profileSketchId) {
      consumed.add(record.profileSketchId);
    }
    if (typeof record.pathSketchId === 'string' && record.pathSketchId) {
      consumed.add(record.pathSketchId);
    }
    if (Array.isArray(record.profileIds)) {
      for (const id of record.profileIds) {
        if (typeof id === 'string' && id) consumed.add(id);
      }
    }
    if (Array.isArray(record.guideCurveIds)) {
      for (const id of record.guideCurveIds) {
        if (typeof id === 'string' && id) consumed.add(id);
      }
    }
  }
  return consumed;
}

/**
 * 推斷特徵建立面板的預設草圖 ID：
 * 1) 優先選取目前被選取（selectedIds / activeFeatureId）且「未被其他特徵消耗」的草圖；
 * 2) 其次選取「最新建立且未被其他特徵消耗」的草圖（優先可見者）；
 * 3) 若全部草圖皆已被消耗，才退回目前被選取的草圖，或最後一個草圖。
 */
export function resolveDefaultSketchId(
  features: readonly FeatureNode[],
  selectedIds: readonly string[],
  activeFeatureId: string | null,
  candidateSketches?: readonly SketchFeature[]
): string {
  const sketches =
    candidateSketches ??
    features.filter((f): f is SketchFeature => f.type === 'SKETCH');
  if (sketches.length === 0) return '';

  const consumedIds = getConsumedSketchIds(features);
  const unconsumedAll = sketches.filter((s) => !consumedIds.has(s.id));
  const unconsumedVisible = unconsumedAll.filter((s) => s.isVisible !== false);

  const isSelected = (s: SketchFeature): boolean =>
    selectedIds.includes(s.id) || s.id === activeFeatureId;

  // 1. 被明確選取且尚未被消耗的草圖（由新到舊）
  for (let i = unconsumedAll.length - 1; i >= 0; i -= 1) {
    if (isSelected(unconsumedAll[i])) {
      return unconsumedAll[i].id;
    }
  }

  // 2. 最新建立且尚未被消耗的草圖（優先可見草圖）
  if (unconsumedVisible.length > 0) {
    return unconsumedVisible[unconsumedVisible.length - 1].id;
  }
  if (unconsumedAll.length > 0) {
    return unconsumedAll[unconsumedAll.length - 1].id;
  }

  // 3. 若所有草圖均已被消耗，才退回被選取者或最後一個草圖
  for (let i = sketches.length - 1; i >= 0; i -= 1) {
    if (isSelected(sketches[i])) {
      return sketches[i].id;
    }
  }
  return sketches[sketches.length - 1].id;
}
