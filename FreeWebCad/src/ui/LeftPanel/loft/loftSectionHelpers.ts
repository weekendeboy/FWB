import type { FeatureNode, LoftSectionRef, SketchFeature } from '../../../types/features';
import type { CandidateSectionItem } from './LoftSectionOrderList';

export function collectConsumedSketchIds(bodyFeatures: FeatureNode[]): Set<string> {
  const consumed = new Set<string>();
  for (const feat of bodyFeatures) {
    if (feat.isSuppressed) continue;
    if ('sketchId' in feat && typeof feat.sketchId === 'string' && feat.sketchId) {
      consumed.add(feat.sketchId);
    }
    if ('trimmerSketchId' in feat && typeof feat.trimmerSketchId === 'string' && feat.trimmerSketchId) {
      consumed.add(feat.trimmerSketchId);
    }
    if (feat.type === 'SWEEP') {
      if (feat.profileSketchId) consumed.add(feat.profileSketchId);
      if (feat.pathSketchId) consumed.add(feat.pathSketchId);
    } else if (feat.type === 'LOFT') {
      for (const sec of feat.sections) {
        if (sec.refType === 'SKETCH') {
          consumed.add(sec.refId);
        }
      }
    }
  }
  return consumed;
}

/**
 * 計算新建放樣特徵時的預設截面清單（依特徵樹建立正序選取未消耗之草圖）。
 */
export function resolveDefaultLoftSections(
  bodyFeatures: FeatureNode[],
  availableSketches: SketchFeature[],
  candidateById: ReadonlyMap<string, CandidateSectionItem>,
  selectedIds: string[]
): LoftSectionRef[] {
  const fromSelection: LoftSectionRef[] = [];
  for (const id of selectedIds) {
    const cand = candidateById.get(id);
    if (cand && !fromSelection.some((s) => s.refId === cand.refId)) {
      fromSelection.push({ refType: cand.refType, refId: cand.refId });
    }
  }
  if (fromSelection.length >= 2) {
    return fromSelection;
  }
  const consumedSketchIds = collectConsumedSketchIds(bodyFeatures);
  const unconsumedSketches = availableSketches.filter((sk) => !consumedSketchIds.has(sk.id));

  if (fromSelection.length === 1) {
    if (
      fromSelection[0].refType === 'SKETCH' &&
      unconsumedSketches.length >= 2 &&
      unconsumedSketches.some((sk) => sk.id === fromSelection[0].refId)
    ) {
      return unconsumedSketches.map((sk) => ({ refType: 'SKETCH', refId: sk.id }));
    }
    const selIdx = availableSketches.findIndex((s) => s.id === fromSelection[0].refId);
    if (selIdx > 0) {
      return [
        { refType: 'SKETCH', refId: availableSketches[selIdx - 1].id },
        fromSelection[0],
      ];
    }
    const otherSketch = availableSketches.find((s) => s.id !== fromSelection[0].refId);
    if (otherSketch) {
      return [fromSelection[0], { refType: 'SKETCH', refId: otherSketch.id }];
    }
    return fromSelection;
  }

  if (unconsumedSketches.length >= 2) {
    return unconsumedSketches.map((sk) => ({ refType: 'SKETCH', refId: sk.id }));
  }

  if (availableSketches.length >= 2) {
    return [
      { refType: 'SKETCH', refId: availableSketches[availableSketches.length - 2].id },
      { refType: 'SKETCH', refId: availableSketches[availableSketches.length - 1].id },
    ];
  }
  if (availableSketches.length === 1) {
    return [{ refType: 'SKETCH', refId: availableSketches[0].id }];
  }
  return [];
}