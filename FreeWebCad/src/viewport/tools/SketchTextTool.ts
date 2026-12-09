/**
 * 2D 草圖向量文字互動配置工具狀態管家 (SketchTextTool)
 * File: FreeWebCad/src/viewport/tools/SketchTextTool.ts
 *
 * 職責：
 * 1. 管理草圖文字屬性面板 (SketchTextPropertyPanel) 與視埠疊加層之間的即時草稿狀態。
 * 2. 提供訂閱機制 (subscribeTextDraft) 讓 Canvas 預覽與右側/左側面板即時連動。
 * 3. 提供雙擊文字線段反查所屬 SketchTextGroup 之輔助函式 (findTextGroupForEntity)。
 */

import type {
  Point2D,
  SketchEntity,
  SketchTextAlignment,
  SketchTextFontSource,
  SketchTextGroup,
} from '../../types/sketch';

export interface SketchTextDraftState {
  editingGroupId: string | null;
  text: string;
  origin: Point2D;
  height: number;
  charSpacingFactor: number;
  italicAngleDeg: number;
  alignment: SketchTextAlignment;
  angleDeg: number;
  guideEntityId?: string;
  reversePath: boolean;
  offsetFromGuide: number;
  fontSource: SketchTextFontSource;
  customFontName?: string;
  customFontBase64?: string;
  pickingGuide: boolean;
}

const DEFAULT_DRAFT: SketchTextDraftState = {
  editingGroupId: null,
  text: 'ABC-123',
  origin: { x: 0, y: 0 },
  height: 10,
  charSpacingFactor: 1.0,
  italicAngleDeg: 0,
  alignment: 'LEFT',
  angleDeg: 0,
  guideEntityId: undefined,
  reversePath: false,
  offsetFromGuide: 0,
  fontSource: 'BUILTIN_ISO_SANS',
  customFontName: undefined,
  customFontBase64: undefined,
  pickingGuide: false,
};

let currentDraft: SketchTextDraftState = { ...DEFAULT_DRAFT, origin: { ...DEFAULT_DRAFT.origin } };
const listeners = new Set<(draft: SketchTextDraftState) => void>();

function notifyListeners(): void {
  const snapshot: SketchTextDraftState = {
    ...currentDraft,
    origin: { ...currentDraft.origin },
  };
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export class SketchTextTool {
  public static getDraft(): SketchTextDraftState {
    return {
      ...currentDraft,
      origin: { ...currentDraft.origin },
    };
  }

  public static updateDraft(patch: Partial<SketchTextDraftState>): SketchTextDraftState {
    currentDraft = {
      ...currentDraft,
      ...patch,
      origin: patch.origin ? { ...patch.origin } : { ...currentDraft.origin },
    };
    notifyListeners();
    return SketchTextTool.getDraft();
  }

  public static resetDraft(): SketchTextDraftState {
    currentDraft = {
      ...DEFAULT_DRAFT,
      origin: { ...DEFAULT_DRAFT.origin },
    };
    notifyListeners();
    return SketchTextTool.getDraft();
  }

  public static loadTextGroup(group: SketchTextGroup): SketchTextDraftState {
    currentDraft = {
      editingGroupId: group.id,
      text: group.text,
      origin: { ...group.origin },
      height: group.height,
      charSpacingFactor: group.charSpacingFactor ?? 1.0,
      italicAngleDeg: group.italicAngleDeg ?? 0,
      alignment: group.alignment ?? 'LEFT',
      angleDeg: group.angleDeg ?? 0,
      guideEntityId: group.guideEntityId,
      reversePath: Boolean(group.reversePath),
      offsetFromGuide: group.offsetFromGuide ?? 0,
      fontSource: group.fontSource ?? 'BUILTIN_ISO_SANS',
      customFontName: group.customFontName,
      customFontBase64: group.customFontBase64,
      pickingGuide: false,
    };
    notifyListeners();
    return SketchTextTool.getDraft();
  }

  public static subscribeDraft(listener: (draft: SketchTextDraftState) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
}

/**
 * 依點選之草圖圖元反查所屬的非破壞性參數化文字群組
 */
export function findTextGroupForEntity(
  entityId: string,
  entities: Record<string, SketchEntity>,
  textGroups: SketchTextGroup[]
): SketchTextGroup | null {
  const ent = entities[entityId];
  if (!ent) return null;
  if (ent.textGroupId) {
    const direct = textGroups.find((g) => g.id === ent.textGroupId);
    if (direct) return direct;
  }
  return textGroups.find((g) => g.generatedEntityIds.includes(entityId)) ?? null;
}
