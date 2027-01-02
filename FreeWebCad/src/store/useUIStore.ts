import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { ViewportStyle } from '../types/viewport';
import { FeatureType } from '../types/features';
import { Vector3D } from '../types/math';
import {
  UILayoutMode,
  InputPreference,
  getInitialLayoutModeOverride,
  isTabletLayout,
  readCurrentDeviceLayout,
} from '../utils/deviceProfile';
import {
  type StatusSeverity,
  shouldApplyStatusMessage,
} from '../utils/sketchToolPrompts';

export type RibbonTab = 'FEATURES' | 'SKETCH' | 'SURFACES' | 'ASSEMBLY' | 'EVALUATE';

export type LeftPanelMode =
  | 'FEATURE_MANAGER'
  | 'PROPERTY_MANAGER'
  | 'CONFIGURATION_MANAGER'
  | 'DISPLAY_MANAGER';

export type DialogType =
  | 'OPEN_FILE'
  | 'EXPORT'
  | 'INSERT_COMPONENT'
  | 'MEASURE'
  | 'INTERFERENCE'
  | 'MASS_PROPERTIES'
  | 'BOM'
  | 'EQUATIONS'
  | 'ORIENTATION';

export type CameraProjection = 'PERSPECTIVE' | 'ORTHOGRAPHIC';

export interface PropertyManagerConfig {
  title: string;
  featureType?: FeatureType;
  editingFeatureId?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
  data?: Record<string, unknown>;
}

export interface ConfirmDialogState {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
}

export interface ConfirmDialogConfig {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}

export interface SketchPlanePickerState {
  isOpen: boolean;
  requestedTool: string;
}

export interface NumericKeypadState {
  isOpen: boolean;
  label: string;
  unit: string;
  value: string;
  replaceAllOnFirstDigit: boolean;
  useSystemKeyboard: boolean;
}

export interface NumericKeypadOpenConfig {
  label: string;
  unit?: string;
  value: string;
  replaceAllOnFirstDigit?: boolean;
  useSystemKeyboard?: boolean;
  onChange?: (value: string) => void;
  onConfirm?: (value: string) => void;
  onCancel?: () => void;
  onRequestSystemKeyboard?: () => void;
}

export interface UIState {
  activeRibbonTab: RibbonTab;
  leftPanelMode: LeftPanelMode;
  activePropertyManager: PropertyManagerConfig | null;
  viewportStyle: ViewportStyle;
  cameraProjection: CameraProjection;
  projectionBeforeSketch: CameraProjection | null;
  activeDialog: DialogType | null;
  statusCoordinates: Vector3D;
  statusMessage: string;
  statusSeverity: StatusSeverity;
  statusLockedUntilMs: number;
  isWaitingForSketchPlane: boolean;
  activeSketchId: string | null;

  // SolidWorks UI / 次級工具委派與視埠懸浮狀態 (Task 3.17)
  hasSecondaryToolCallbacks: boolean;
  confirmationCornerPos: { x: number; y: number } | null;
  shortcutBarVisible: boolean;
  shortcutBarPos: { x: number; y: number } | null;
  isOrientationDialogOpen: boolean;
  isSectionViewActive: boolean;
  visibleItems: {
    datumPlanes: boolean;
    axes: boolean;
    datumPoints: boolean;
    coordSystems: boolean;
    origin: boolean;
    sketches: boolean;
  };

  // 平板 Adaptive UI 版面與輸入偏好
  layoutMode: UILayoutMode;
  layoutModeOverride: UILayoutMode | null;
  isLeftDrawerOpen: boolean;
  mateBottomSheetHeightPx: number;
  inputPreference: InputPreference;

  // 平板觸控修飾狀態（桌機永遠維持預設 false）
  isMultiSelectMode: boolean;
  isBoxSelectMode: boolean;

  // 平板內建浮動 CAD 數字小鍵盤狀態
  numericKeypad: NumericKeypadState | null;

  // 共用防誤觸確認對話框與草圖基準面選擇卡
  confirmDialog: ConfirmDialogState | null;
  sketchPlanePicker: SketchPlanePickerState | null;
}

export interface UIActions {
  setActiveRibbonTab: (tab: RibbonTab) => void;
  setLeftPanelMode: (mode: LeftPanelMode) => void;
  openPropertyManager: (config: PropertyManagerConfig) => void;
  registerPropertyManagerCallbacks: (callbacks: { onConfirm?: () => void; onCancel?: () => void }) => void;
  triggerPropertyManagerConfirm: () => void;
  triggerPropertyManagerCancel: () => void;
  closePropertyManager: () => void;

  // 次級工具委派 (Offset, Mirror, Pattern, Fillet, Polygon, etc.)
  registerSecondaryToolCallbacks: (callbacks: { onConfirm: () => void; onCancel: () => void } | null) => void;
  triggerSecondaryToolConfirm: () => void;
  triggerSecondaryToolCancel: () => void;

  // Confirmation Corner 瞬移定位
  setConfirmationCornerPos: (pos: { x: number; y: number } | null) => void;

  // S 鍵快捷列
  toggleShortcutBar: (pos?: { x: number; y: number }) => void;
  closeShortcutBar: () => void;

  // Space 鍵視角對齊面板
  toggleOrientationDialog: () => void;
  setOrientationDialogOpen: (open: boolean) => void;

  // 剖面檢視
  toggleSectionView: () => void;
  setSectionViewActive: (active: boolean) => void;

  // 隱藏/顯示項目
  toggleVisibleItem: (key: keyof UIState['visibleItems']) => void;
  setVisibleItems: (items: Partial<UIState['visibleItems']>) => void;

  setViewportStyle: (style: ViewportStyle) => void;
  setCameraProjection: (proj: CameraProjection) => void;
  toggleCameraProjection: () => void;
  enterSketchProjection: () => void;
  restoreSketchProjection: () => void;
  openDialog: (dialog: DialogType | null) => void;
  closeDialog: () => void;
  setStatusCoordinates: (coords: Vector3D) => void;
  setStatusMessage: (
    msg: string,
    options?: { severity?: StatusSeverity; lockMs?: number }
  ) => void;
  setIsWaitingForSketchPlane: (val: boolean) => void;
  setActiveSketchId: (id: string | null) => void;

  // 平板 Adaptive UI actions
  setLayoutMode: (mode: UILayoutMode) => void;
  setLayoutModeOverride: (mode: UILayoutMode | null) => void;
  setLeftDrawerOpen: (open: boolean) => void;
  toggleLeftDrawer: () => void;
  setMateBottomSheetHeightPx: (heightPx: number) => void;
  setInputPreference: (pref: InputPreference) => void;

  // 平板觸控修飾 actions
  setMultiSelectMode: (enabled: boolean) => void;
  toggleMultiSelectMode: () => void;
  setBoxSelectMode: (enabled: boolean) => void;
  toggleBoxSelectMode: () => void;

  // 平板內建浮動 CAD 數字小鍵盤 actions
  openNumericKeypad: (config: NumericKeypadOpenConfig) => void;
  updateNumericKeypadValue: (
    value: string,
    options?: { replaceAllOnFirstDigit?: boolean; silent?: boolean }
  ) => void;
  setNumericKeypadSystemKeyboard: (useSys: boolean) => void;
  confirmNumericKeypad: () => void;
  cancelNumericKeypad: () => void;
  closeNumericKeypad: () => void;

  // 共用防誤觸確認對話框 actions
  openConfirmDialog: (config: ConfirmDialogConfig) => void;
  confirmActiveDialog: () => void;
  cancelActiveDialog: () => void;

  // 草圖基準面選擇卡 actions
  openSketchPlanePicker: (requestedTool: string) => void;
  closeSketchPlanePicker: (options?: { keepWaitingForFace?: boolean }) => void;
}

// 模組作用域非 Immer 凍結回呼容器，徹底杜絕 Object.freeze 導致之 TypeError: Cannot add property onConfirm
const activePMCallbacks: {
  onConfirm?: () => void;
  onCancel?: () => void;
} = {};

const secondaryToolCallbacks: {
  onConfirm?: () => void;
  onCancel?: () => void;
} = {};

const numericKeypadCallbacks: {
  onChange?: (value: string) => void;
  onConfirm?: (value: string) => void;
  onCancel?: () => void;
  onRequestSystemKeyboard?: () => void;
} = {};

const confirmDialogCallbacks: {
  onConfirm?: () => void;
  onCancel?: () => void;
} = {};

const initialLayoutModeOverride = getInitialLayoutModeOverride();
const initialLayoutMode = readCurrentDeviceLayout(initialLayoutModeOverride);

export const useUIStore = create<UIState & UIActions>()(
  immer((set, get) => ({
    activeRibbonTab: 'FEATURES',
    leftPanelMode: 'FEATURE_MANAGER',
    activePropertyManager: null,
    viewportStyle: 'SHADED_EDGES',
    cameraProjection: 'PERSPECTIVE',
    projectionBeforeSketch: null,
    activeDialog: null,
    statusCoordinates: { x: 0, y: 0, z: 0 },
    statusMessage: 'Ready',
    statusSeverity: 'info',
    statusLockedUntilMs: 0,
    isWaitingForSketchPlane: false,
    activeSketchId: null,

    hasSecondaryToolCallbacks: false,
    confirmationCornerPos: null,
    shortcutBarVisible: false,
    shortcutBarPos: null,
    isOrientationDialogOpen: false,
    isSectionViewActive: false,
    visibleItems: {
      datumPlanes: true,
      axes: true,
      datumPoints: true,
      coordSystems: true,
      origin: true,
      sketches: true,
    },

    layoutMode: initialLayoutMode,
    layoutModeOverride: initialLayoutModeOverride,
    isLeftDrawerOpen: !isTabletLayout(initialLayoutMode),
    mateBottomSheetHeightPx: 0,
    inputPreference: 'AUTO',
    isMultiSelectMode: false,
    isBoxSelectMode: false,
    numericKeypad: null,
    confirmDialog: null,
    sketchPlanePicker: null,

    setActiveSketchId: (id) =>
      set((state) => {
        state.activeSketchId = id;
      }),
    setIsWaitingForSketchPlane: (val) =>
      set((state) => {
        state.isWaitingForSketchPlane = val;
      }),

    setActiveRibbonTab: (tab) =>
      set((state) => {
        state.activeRibbonTab = tab;
      }),

    setLeftPanelMode: (mode) =>
      set((state) => {
        state.leftPanelMode = mode;
      }),

    openPropertyManager: (config) => {
      activePMCallbacks.onConfirm = config.onConfirm;
      activePMCallbacks.onCancel = config.onCancel;
      set((state) => {
        state.activePropertyManager = {
          title: config.title,
          featureType: config.featureType,
          editingFeatureId: config.editingFeatureId,
          data: config.data,
          onConfirm: () => {
            if (activePMCallbacks.onConfirm) {
              activePMCallbacks.onConfirm();
            } else {
              config.onConfirm?.();
            }
          },
          onCancel: () => {
            if (activePMCallbacks.onCancel) {
              activePMCallbacks.onCancel();
            } else {
              config.onCancel?.();
            }
          },
        };
        state.leftPanelMode = 'PROPERTY_MANAGER';
        if (isTabletLayout(state.layoutMode)) {
          // 平板／窄螢幕標準結合改用底部精簡結合面板，不強開左側抽屜遮擋視埠
          state.isLeftDrawerOpen = config.data?.assemblyPanel !== 'MATE';
        }
      });
    },

    registerPropertyManagerCallbacks: (callbacks) => {
      activePMCallbacks.onConfirm = callbacks.onConfirm;
      activePMCallbacks.onCancel = callbacks.onCancel;
    },

    triggerPropertyManagerConfirm: () => {
      const prevTitle = get().activePropertyManager?.title;
      const prevStatus = get().statusMessage;
      try {
        if (activePMCallbacks.onConfirm) {
          activePMCallbacks.onConfirm();
        } else if (get().activePropertyManager?.onConfirm) {
          get().activePropertyManager?.onConfirm?.();
        }
      } finally {
        get().closePropertyManager();
        const cur = get();
        if (
          prevTitle &&
          cur.statusMessage === prevStatus &&
          cur.statusSeverity === 'info' &&
          Date.now() >= cur.statusLockedUntilMs
        ) {
          cur.setStatusMessage(`已完成 ${prevTitle}`);
        }
      }
    },

    triggerPropertyManagerCancel: () => {
      const prevTitle = get().activePropertyManager?.title;
      const prevStatus = get().statusMessage;
      try {
        if (activePMCallbacks.onCancel) {
          activePMCallbacks.onCancel();
        } else if (get().activePropertyManager?.onCancel) {
          get().activePropertyManager?.onCancel?.();
        }
      } finally {
        get().closePropertyManager();
        const cur = get();
        if (
          prevTitle &&
          cur.statusMessage === prevStatus &&
          cur.statusSeverity === 'info' &&
          Date.now() >= cur.statusLockedUntilMs
        ) {
          cur.setStatusMessage(`已取消 ${prevTitle}`);
        }
      }
    },

    closePropertyManager: () => {
      const prevTitle = get().activePropertyManager?.title;
      activePMCallbacks.onConfirm = undefined;
      activePMCallbacks.onCancel = undefined;
      set((state) => {
        state.activePropertyManager = null;
        state.leftPanelMode = 'FEATURE_MANAGER';
        if (isTabletLayout(state.layoutMode)) {
          state.isLeftDrawerOpen = false;
        }
        // 避免特徵完成後狀態列仍殘留「已完成草圖，可選擇伸長填料…」等過期提示
        if (
          prevTitle &&
          state.statusSeverity === 'info' &&
          Date.now() >= state.statusLockedUntilMs &&
          (state.statusMessage.includes('已完成草圖') ||
            state.statusMessage.includes('請設定') ||
            state.statusMessage.includes('草圖'))
        ) {
          state.statusMessage = `已關閉 ${prevTitle}`;
        }
      });
    },

    registerSecondaryToolCallbacks: (callbacks) => {
      if (callbacks) {
        secondaryToolCallbacks.onConfirm = callbacks.onConfirm;
        secondaryToolCallbacks.onCancel = callbacks.onCancel;
        set((state) => {
          state.hasSecondaryToolCallbacks = true;
        });
      } else {
        secondaryToolCallbacks.onConfirm = undefined;
        secondaryToolCallbacks.onCancel = undefined;
        set((state) => {
          state.hasSecondaryToolCallbacks = false;
        });
      }
    },

    triggerSecondaryToolConfirm: () => {
      secondaryToolCallbacks.onConfirm?.();
    },

    triggerSecondaryToolCancel: () => {
      secondaryToolCallbacks.onCancel?.();
    },

    setConfirmationCornerPos: (pos) =>
      set((state) => {
        state.confirmationCornerPos = pos;
      }),

    toggleShortcutBar: (pos) =>
      set((state) => {
        state.shortcutBarVisible = !state.shortcutBarVisible;
        if (state.shortcutBarVisible && pos) {
          state.shortcutBarPos = pos;
        } else if (!state.shortcutBarVisible) {
          state.shortcutBarPos = null;
        }
      }),

    closeShortcutBar: () =>
      set((state) => {
        state.shortcutBarVisible = false;
        state.shortcutBarPos = null;
      }),

    toggleOrientationDialog: () =>
      set((state) => {
        state.isOrientationDialogOpen = !state.isOrientationDialogOpen;
      }),

    setOrientationDialogOpen: (open) =>
      set((state) => {
        state.isOrientationDialogOpen = open;
      }),

    toggleSectionView: () =>
      set((state) => {
        state.isSectionViewActive = !state.isSectionViewActive;
      }),

    setSectionViewActive: (active) =>
      set((state) => {
        state.isSectionViewActive = active;
      }),

    toggleVisibleItem: (key) =>
      set((state) => {
        state.visibleItems[key] = !state.visibleItems[key];
      }),

    setVisibleItems: (items) =>
      set((state) => {
        Object.assign(state.visibleItems, items);
      }),

    setViewportStyle: (style) =>
      set((state) => {
        state.viewportStyle = style;
      }),

    setCameraProjection: (proj) =>
      set((state) => {
        state.cameraProjection = proj;
        // 手動切換投影模式後，退出草圖時保留使用者選擇
        if (state.projectionBeforeSketch !== null) {
          state.projectionBeforeSketch = null;
        }
      }),

    toggleCameraProjection: () =>
      set((state) => {
        state.cameraProjection =
          state.cameraProjection === 'PERSPECTIVE' ? 'ORTHOGRAPHIC' : 'PERSPECTIVE';
        // 手動切換投影模式後，退出草圖時保留使用者選擇
        if (state.projectionBeforeSketch !== null) {
          state.projectionBeforeSketch = null;
        }
      }),

    enterSketchProjection: () =>
      set((state) => {
        if (state.projectionBeforeSketch === null) {
          state.projectionBeforeSketch = state.cameraProjection;
        }
        state.cameraProjection = 'ORTHOGRAPHIC';
      }),

    restoreSketchProjection: () =>
      set((state) => {
        if (state.projectionBeforeSketch !== null) {
          state.cameraProjection = state.projectionBeforeSketch;
          state.projectionBeforeSketch = null;
        }
      }),

    openDialog: (dialog) =>
      set((state) => {
        state.activeDialog = dialog;
      }),

    closeDialog: () =>
      set((state) => {
        state.activeDialog = null;
      }),

    setStatusCoordinates: (coords) =>
      set((state) => {
        state.statusCoordinates = coords;
      }),

    setStatusMessage: (msg, options) =>
      set((state) => {
        const nextSeverity: StatusSeverity = options?.severity ?? 'info';
        const nowMs = Date.now();
        if (
          !shouldApplyStatusMessage(
            {
              currentSeverity: state.statusSeverity,
              lockedUntilMs: state.statusLockedUntilMs,
              activeSketchId: state.activeSketchId,
            },
            msg,
            nextSeverity,
            nowMs
          )
        ) {
          return;
        }
        state.statusMessage = msg;
        state.statusSeverity = nextSeverity;
        const lockMs = options?.lockMs ?? (nextSeverity !== 'info' ? 5000 : 0);
        state.statusLockedUntilMs = lockMs > 0 ? nowMs + lockMs : 0;
      }),

    setLayoutMode: (mode) =>
      set((state) => {
        const wasTablet = isTabletLayout(state.layoutMode);
        const nextIsTablet = isTabletLayout(mode);
        state.layoutMode = mode;
        if (!wasTablet && nextIsTablet) {
          // 進入平板模式預設收合抽屜以騰出畫布（若正在編輯屬性則維持展開）
          state.isLeftDrawerOpen = state.activePropertyManager !== null;
        } else if (wasTablet && !nextIsTablet) {
          state.isLeftDrawerOpen = true;
        }
      }),

    setLayoutModeOverride: (mode) =>
      set((state) => {
        state.layoutModeOverride = mode;
        const resolvedMode = readCurrentDeviceLayout(mode);
        const wasTablet = isTabletLayout(state.layoutMode);
        const nextIsTablet = isTabletLayout(resolvedMode);
        state.layoutMode = resolvedMode;
        if (!wasTablet && nextIsTablet) {
          state.isLeftDrawerOpen = state.activePropertyManager !== null;
        } else if (wasTablet && !nextIsTablet) {
          state.isLeftDrawerOpen = true;
        }
      }),

    setLeftDrawerOpen: (open) =>
      set((state) => {
        state.isLeftDrawerOpen = open;
      }),

    toggleLeftDrawer: () =>
      set((state) => {
        state.isLeftDrawerOpen = !state.isLeftDrawerOpen;
      }),

    setMateBottomSheetHeightPx: (heightPx) =>
      set((state) => {
        state.mateBottomSheetHeightPx = Math.max(0, Math.round(heightPx));
      }),

    setInputPreference: (pref) =>
      set((state) => {
        state.inputPreference = pref;
      }),

    setMultiSelectMode: (enabled) =>
      set((state) => {
        state.isMultiSelectMode = enabled;
      }),

    toggleMultiSelectMode: () =>
      set((state) => {
        state.isMultiSelectMode = !state.isMultiSelectMode;
      }),

    setBoxSelectMode: (enabled) =>
      set((state) => {
        state.isBoxSelectMode = enabled;
      }),

    toggleBoxSelectMode: () =>
      set((state) => {
        state.isBoxSelectMode = !state.isBoxSelectMode;
      }),

    openNumericKeypad: (config) => {
      numericKeypadCallbacks.onChange = config.onChange;
      numericKeypadCallbacks.onConfirm = config.onConfirm;
      numericKeypadCallbacks.onCancel = config.onCancel;
      numericKeypadCallbacks.onRequestSystemKeyboard = config.onRequestSystemKeyboard;
      set((state) => {
        state.numericKeypad = {
          isOpen: true,
          label: config.label,
          unit: config.unit ?? 'mm',
          value: config.value,
          replaceAllOnFirstDigit: config.replaceAllOnFirstDigit ?? true,
          useSystemKeyboard: config.useSystemKeyboard ?? false,
        };
      });
    },

    updateNumericKeypadValue: (value, options) => {
      const hasOpen = get().numericKeypad !== null;
      if (!hasOpen) return;
      set((state) => {
        if (!state.numericKeypad) return;
        state.numericKeypad.value = value;
        if (options?.replaceAllOnFirstDigit !== undefined) {
          state.numericKeypad.replaceAllOnFirstDigit = options.replaceAllOnFirstDigit;
        }
      });
      if (!options?.silent) {
        numericKeypadCallbacks.onChange?.(value);
      }
    },

    setNumericKeypadSystemKeyboard: (useSys) => {
      const hasOpen = get().numericKeypad !== null;
      if (!hasOpen) return;
      set((state) => {
        if (!state.numericKeypad) return;
        state.numericKeypad.useSystemKeyboard = useSys;
      });
      if (useSys) {
        numericKeypadCallbacks.onRequestSystemKeyboard?.();
      }
    },

    confirmNumericKeypad: () => {
      const current = get().numericKeypad;
      const onConfirm = numericKeypadCallbacks.onConfirm;
      const val = current?.value ?? '';
      try {
        onConfirm?.(val);
      } finally {
        numericKeypadCallbacks.onChange = undefined;
        numericKeypadCallbacks.onConfirm = undefined;
        numericKeypadCallbacks.onCancel = undefined;
        numericKeypadCallbacks.onRequestSystemKeyboard = undefined;
        set((state) => {
          state.numericKeypad = null;
        });
      }
    },

    cancelNumericKeypad: () => {
      const onCancel = numericKeypadCallbacks.onCancel;
      try {
        onCancel?.();
      } finally {
        numericKeypadCallbacks.onChange = undefined;
        numericKeypadCallbacks.onConfirm = undefined;
        numericKeypadCallbacks.onCancel = undefined;
        numericKeypadCallbacks.onRequestSystemKeyboard = undefined;
        set((state) => {
          state.numericKeypad = null;
        });
      }
    },

    closeNumericKeypad: () => {
      numericKeypadCallbacks.onChange = undefined;
      numericKeypadCallbacks.onConfirm = undefined;
      numericKeypadCallbacks.onCancel = undefined;
      numericKeypadCallbacks.onRequestSystemKeyboard = undefined;
      set((state) => {
        state.numericKeypad = null;
      });
    },

    openConfirmDialog: (config) => {
      confirmDialogCallbacks.onConfirm = config.onConfirm;
      confirmDialogCallbacks.onCancel = config.onCancel;
      set((state) => {
        state.confirmDialog = {
          isOpen: true,
          title: config.title,
          message: config.message,
          confirmLabel: config.confirmLabel ?? '確定',
          cancelLabel: config.cancelLabel ?? '取消',
          destructive: config.destructive ?? false,
        };
      });
    },

    confirmActiveDialog: () => {
      const onConfirm = confirmDialogCallbacks.onConfirm;
      confirmDialogCallbacks.onConfirm = undefined;
      confirmDialogCallbacks.onCancel = undefined;
      set((state) => {
        state.confirmDialog = null;
      });
      onConfirm?.();
    },

    cancelActiveDialog: () => {
      const onCancel = confirmDialogCallbacks.onCancel;
      confirmDialogCallbacks.onConfirm = undefined;
      confirmDialogCallbacks.onCancel = undefined;
      set((state) => {
        state.confirmDialog = null;
      });
      onCancel?.();
    },

    openSketchPlanePicker: (requestedTool) =>
      set((state) => {
        state.sketchPlanePicker = {
          isOpen: true,
          requestedTool,
        };
      }),

    closeSketchPlanePicker: (options) =>
      set((state) => {
        state.sketchPlanePicker = null;
        if (
          !options?.keepWaitingForFace &&
          state.isWaitingForSketchPlane &&
          state.activeSketchId === null
        ) {
          state.isWaitingForSketchPlane = false;
        }
      }),
  }))
);
