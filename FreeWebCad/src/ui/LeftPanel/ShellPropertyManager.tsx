/**
 * SolidWorks 風格 3D 薄殼掏空屬性面板 (ShellPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/ShellPropertyManager.tsx
 *
 * 規格：
 * 1. 綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 表面選取清單：即時同步視埠中 selectedSubShapes (FACE)，做為移除之開口面
 * 3. 特殊面厚度 (Multi-Thickness)：支援新增多組特殊面群組各自指定獨立壁厚
 * 4. 薄殼壁厚輸入框：支援全域變數與純手寫 mathExpressionParser 算式解析
 * 5. 支援「向內掏空 (預設)」與「向外薄殼 (Shell Outward)」
 * 6. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 * 7. 自動將視埠切換至 'FACE' 選取模式，卸載時安全復原
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Check, X, Box, Trash2, Layers, AlertCircle, Clock, RefreshCw, Info, Plus } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { ThickSolidFeature, ThickSolidFaceOverride } from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import {
  SHELL_RISK_FLAGS,
  ShellSandboxFailureReason,
  TransferableMeshPayload,
} from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { ShellSandboxError, workerPool } from '../../workers/workerPool';
import { CadNumberInput } from './components/CadNumberInput';

export interface ShellOverrideDraft {
  id: string;
  thicknessExpr: string;
  faces: TopoSubShapeRef[];
}

export type ShellActivePickSlot = { kind: 'OPENING' } | { kind: 'OVERRIDE'; id: string };

type OverrideDraft = ShellOverrideDraft;
type ActivePickSlot = ShellActivePickSlot;

export function removeOverrideFaceFromDrafts(
  overrides: ShellOverrideDraft[],
  ovId: string,
  persistentId: string,
  activeSlot: ShellActivePickSlot
): {
  nextOverrides: ShellOverrideDraft[];
  nextSelectedFaces: TopoSubShapeRef[] | null;
} {
  const targetOv = overrides.find((ov) => ov.id === ovId);
  const nextFaces = targetOv
    ? targetOv.faces.filter((f) => f.persistentId !== persistentId)
    : [];
  const nextOverrides = overrides.map((ov) =>
    ov.id === ovId
      ? { ...ov, faces: ov.faces.filter((f) => f.persistentId !== persistentId) }
      : ov
  );
  const nextSelectedFaces =
    activeSlot.kind === 'OVERRIDE' && activeSlot.id === ovId ? nextFaces : null;
  return { nextOverrides, nextSelectedFaces };
}

type ShellErrorCategory =
  | 'INIT_FAILURE'
  | 'EXEC_TIMEOUT'
  | 'UNSUPPORTED_GEOMETRY'
  | 'CANCELLED';

interface ShellErrorState {
  category: ShellErrorCategory;
  rawReason: ShellSandboxFailureReason | 'UNKNOWN';
  title: string;
  description: string;
  detail: string;
  riskFlags: number;
  statusHint: string;
  isNeutral: boolean;
}

function formatRiskFlagLabels(riskFlags: number): string[] {
  if (!riskFlags) return [];
  const labels: string[] = [];
  if (riskFlags & SHELL_RISK_FLAGS.NONCOPLANAR_CREASE_OPENING) {
    labels.push('非共面開口邊界');
  }
  if (riskFlags & SHELL_RISK_FLAGS.SHARP_SMOOTH_CHAIN) {
    labels.push('銳利／平滑圓角鏈');
  }
  if (riskFlags & SHELL_RISK_FLAGS.SINGLE_FACE_OFFSET_COLLAPSE) {
    labels.push('單面偏移潰縮風險');
  }
  if (riskFlags & SHELL_RISK_FLAGS.MULTI_SHELL_CAVITY) {
    labels.push('多殼空腔拓撲');
  }
  if (riskFlags & SHELL_RISK_FLAGS.NON_FINITE_BSPLINE) {
    labels.push('異常 BSpline 曲面');
  }
  if (riskFlags & SHELL_RISK_FLAGS.CHECK_INPUT_DATA_FAILED) {
    labels.push('輸入實體檢查未過');
  }
  if (riskFlags & SHELL_RISK_FLAGS.PERIODIC_REVOLUTION_PRESENT) {
    labels.push('週期迴轉面');
  }
  return labels;
}

function buildShellErrorState(
  rawReason: ShellSandboxFailureReason | 'UNKNOWN',
  detail: string,
  riskFlags = 0
): ShellErrorState {
  if (rawReason === 'INIT_TIMEOUT' || rawReason === 'INIT_FAILED') {
    return {
      category: 'INIT_FAILURE',
      rawReason,
      title: '沙盒初始化失敗／逾時',
      description:
        '隔離幾何沙盒尚未完成啟動，目前不影響您現有的模型與文件。請稍候重試，或重新整理頁面以重建核心沙盒。',
      detail,
      riskFlags,
      statusHint: '稍候重試或重新整理頁面以重建核心沙盒',
      isNeutral: false,
    };
  }
  if (rawReason === 'EXEC_TIMEOUT') {
    return {
      category: 'EXEC_TIMEOUT',
      rawReason,
      title: '運算逾時已安全中止',
      description:
        '已於時間期限內安全終止隔離運算，主畫面與舊模型完好不受影響，原輸入欄位已完整保留。',
      detail,
      riskFlags,
      statusHint: '調小壁厚、移除小圓角、減少非共面開口或改用 CUT',
      isNeutral: false,
    };
  }
  if (rawReason === 'CANCELLED') {
    return {
      category: 'CANCELLED',
      rawReason,
      title: '已取消',
      description: '先前的薄殼預覽已取消，等待較新設定套用，不影響現有模型。',
      detail,
      riskFlags,
      statusHint: '等待新參數預覽',
      isNeutral: true,
    };
  }
  return {
    category: 'UNSUPPORTED_GEOMETRY',
    rawReason,
    title: '幾何不支援或壁厚造成自交／面無法唯一對應',
    description:
      '目前的壁厚、圓角或開口面組合可能造成偏移曲面自交、潰縮或拓撲面無法唯一對應，原輸入欄位已完整保留。',
    detail,
    riskFlags,
    statusHint: '調整壁厚／先移除小圓角、減少非共面開口或改用 A1 布林差集（CUT）',
    isNeutral: false,
  };
}

function classifyShellErrorMessage(message: string): ShellErrorState {
  const normalized = message.toUpperCase();
  if (
    normalized.includes('INIT_TIMEOUT') ||
    message.includes('初始化超過上限')
  ) {
    return buildShellErrorState('INIT_TIMEOUT', message);
  }
  if (
    normalized.includes('INIT_FAILED') ||
    message.includes('初始化失敗') ||
    normalized.includes('FAILED TO INITIALIZE WASM')
  ) {
    return buildShellErrorState('INIT_FAILED', message);
  }
  if (
    normalized.includes('EXEC_TIMEOUT') ||
    message.includes('運算超過硬上限') ||
    message.includes('逾時') ||
    normalized.includes('WATCHDOG')
  ) {
    return buildShellErrorState('EXEC_TIMEOUT', message);
  }
  if (
    normalized.includes('CANCELLED') ||
    message.includes('已取消')
  ) {
    return buildShellErrorState('CANCELLED', message);
  }
  return buildShellErrorState('UNSUPPORTED_GEOMETRY', message);
}

function classifyShellError(err: unknown): ShellErrorState {
  if (err instanceof ShellSandboxError) {
    return buildShellErrorState(err.failureReason, err.message, err.riskFlags);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return classifyShellErrorMessage(msg);
}

function areFaceRefListsEqual(a: TopoSubShapeRef[], b: TopoSubShapeRef[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].persistentId !== b[i].persistentId || a[i].localIndex !== b[i].localIndex) {
      return false;
    }
  }
  return true;
}

export const ShellPropertyManager: React.FC = () => {
  const { activePropertyManager, closePropertyManager, registerPropertyManagerCallbacks, setStatusMessage } = useUIStore();
  const {
    document,
    selectedSubShapes,
    setSelectionMode,
    setSelectedSubShapes,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find((f): f is ThickSolidFeature => f.id === editingFeatureId && f.type === 'THICK_SOLID');
  }, [editingFeatureId, document]);

  const [thicknessExpr, setThicknessExpr] = useState<string>('1.0');
  const [isOutward, setIsOutward] = useState<boolean>(false);
  const [openingFaces, setOpeningFaces] = useState<TopoSubShapeRef[]>([]);
  const [overrides, setOverrides] = useState<OverrideDraft[]>([]);
  const [activeSlot, setActiveSlot] = useState<ActivePickSlot>({ kind: 'OPENING' });
  const [shellError, setShellError] = useState<ShellErrorState | null>(null);
  const [previewRetryNonce, setPreviewRetryNonce] = useState<number>(0);

  const activeSlotRef = useRef<ActivePickSlot>(activeSlot);
  activeSlotRef.current = activeSlot;
  const suppressSyncRef = useRef(false);

  const switchActiveSlot = useCallback(
    (nextSlot: ActivePickSlot, slotFaces: TopoSubShapeRef[]) => {
      activeSlotRef.current = nextSlot;
      setActiveSlot(nextSlot);
      suppressSyncRef.current = true;
      setSelectedSubShapes([...slotFaces]);
    },
    [setSelectedSubShapes]
  );

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      setThicknessExpr(String(Math.abs(editingFeature.thickness)));
      setIsOutward(Boolean(editingFeature.isOutward));
      const nextOpening = editingFeature.openingFaces ? [...editingFeature.openingFaces] : [];
      setOpeningFaces(nextOpening);
      const nextOverrides: OverrideDraft[] = (editingFeature.faceThicknessOverrides ?? []).map((ov) => ({
        id: ov.id,
        thicknessExpr: String(Math.abs(ov.thickness)),
        faces: [...ov.faces],
      }));
      setOverrides(nextOverrides);
      switchActiveSlot({ kind: 'OPENING' }, nextOpening);
    }
  }, [editingFeature, switchActiveSlot]);

  const mountedRef = useRef(true);
  const inFlightCountRef = useRef(0);

  // 1. 切換至表面選取模式，卸載時安全復原（僅當已無活躍 PropertyManager 時復原，消除面板切換競態 P3-06）
  useEffect(() => {
    mountedRef.current = true;
    const currentMode = useCadStore.getState().selectionMode;
    const prevMode = currentMode === 'EDGE' ? 'FACE' : currentMode;
    setSelectionMode('FACE');
    return () => {
      mountedRef.current = false;
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode);
      }
      setPreviewMeshPayload(null);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 2. 將視埠選取之 3D 表面同步到目前啟用的選面槽位
  useEffect(() => {
    if (suppressSyncRef.current) {
      suppressSyncRef.current = false;
      return;
    }
    const faceSelection = selectedSubShapes.filter((s) => s.subType === 'FACE');
    const slot = activeSlotRef.current;
    if (slot.kind === 'OPENING') {
      setOpeningFaces((prev) => (areFaceRefListsEqual(prev, faceSelection) ? prev : faceSelection));
    } else {
      const targetId = slot.id;
      setOverrides((prev) =>
        prev.map((ov) =>
          ov.id === targetId
            ? areFaceRefListsEqual(ov.faces, faceSelection)
              ? ov
              : { ...ov, faces: faceSelection }
            : ov
        )
      );
    }
  }, [selectedSubShapes]);

  // 3. 變數表字典映射
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  // 4. 解析數值
  const parsedThickness = useMemo(() => {
    const res = parseMathExpression(thicknessExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 0;
  }, [thicknessExpr, variableMap]);

  const parsedOverrides = useMemo(() => {
    return overrides.map((ov) => {
      const res = parseMathExpression(ov.thicknessExpr, 'mm', variableMap);
      return {
        id: ov.id,
        thickness: res.success && res.value > 0 ? res.value : 0,
        faces: ov.faces,
      };
    });
  }, [overrides, variableMap]);

  const effectiveOverrides: ThickSolidFaceOverride[] | undefined = useMemo(() => {
    const valid = parsedOverrides
      .filter((ov) => ov.faces.length > 0 && ov.thickness > 0)
      .map((ov) => ({ id: ov.id, thickness: ov.thickness, faces: ov.faces }));
    return valid.length > 0 ? valid : undefined;
  }, [parsedOverrides]);

  // 移除單一開口表面
  const handleRemoveOpeningFace = (persistentId: string) => {
    const next = openingFaces.filter((s) => s.persistentId !== persistentId);
    setOpeningFaces(next);
    if (activeSlot.kind === 'OPENING') {
      suppressSyncRef.current = true;
      setSelectedSubShapes(next);
    }
  };

  // 清除全部開口表面
  const handleClearOpeningFaces = () => {
    setOpeningFaces([]);
    if (activeSlot.kind === 'OPENING') {
      suppressSyncRef.current = true;
      setSelectedSubShapes([]);
    }
  };

  // 快捷復原：僅保留首個開口表面（保留其餘壁厚與方向設定）
  const handleKeepFirstOpeningFace = () => {
    if (openingFaces.length <= 1) return;
    const next = [openingFaces[0]];
    setOpeningFaces(next);
    if (activeSlot.kind === 'OPENING') {
      suppressSyncRef.current = true;
      setSelectedSubShapes(next);
    }
  };

  // 新增特殊面厚度群組
  const handleAddOverride = () => {
    const newId = `shell-ov-${Date.now()}-${overrides.length + 1}`;
    const defaultVal = parsedThickness > 0 ? String(parsedThickness) : '2.0';
    const nextOv: OverrideDraft = {
      id: newId,
      thicknessExpr: defaultVal,
      faces: [],
    };
    setOverrides((prev) => [...prev, nextOv]);
    switchActiveSlot({ kind: 'OVERRIDE', id: newId }, []);
  };

  const handleRemoveOverrideGroup = (ovId: string) => {
    setOverrides((prev) => prev.filter((ov) => ov.id !== ovId));
    if (activeSlot.kind === 'OVERRIDE' && activeSlot.id === ovId) {
      switchActiveSlot({ kind: 'OPENING' }, openingFaces);
    }
  };

  const handleOverrideThicknessChange = (ovId: string, expr: string) => {
    setOverrides((prev) =>
      prev.map((ov) => (ov.id === ovId ? { ...ov, thicknessExpr: expr } : ov))
    );
  };

  const handleRemoveOverrideFace = (ovId: string, persistentId: string) => {
    const { nextOverrides, nextSelectedFaces } = removeOverrideFaceFromDrafts(
      overrides,
      ovId,
      persistentId,
      activeSlot
    );
    setOverrides(nextOverrides);
    if (nextSelectedFaces !== null) {
      suppressSyncRef.current = true;
      setSelectedSubShapes(nextSelectedFaces);
    }
  };

  const handleClearOverrideFaces = (ovId: string) => {
    setOverrides((prev) =>
      prev.map((ov) => (ov.id === ovId ? { ...ov, faces: [] } : ov))
    );
    if (activeSlot.kind === 'OVERRIDE' && activeSlot.id === ovId) {
      suppressSyncRef.current = true;
      setSelectedSubShapes([]);
    }
  };

  const previewTokenRef = useRef(0);

  // 取消態僅短暫顯示中性提示後自動清空
  useEffect(() => {
    if (shellError?.category !== 'CANCELLED') return;
    const timer = window.setTimeout(() => {
      setShellError((prev) => (prev?.category === 'CANCELLED' ? null : prev));
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [shellError]);

  // 5. 即時更新黃色半透明預覽（快速連改時主動搶佔取消舊沙盒預覽）
  useEffect(() => {
    if (!document || parsedThickness <= 0) {
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      setPreviewMeshPayload(null);
      setShellError(null);
      return;
    }

    const currentToken = ++previewTokenRef.current;

    const tempShell: ThickSolidFeature = {
      id: editingFeatureId ?? `shell-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '薄殼預覽',
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      thickness: parsedThickness,
      isOutward,
      openingFaces,
      ...(effectiveOverrides ? { faceThicknessOverrides: effectiveOverrides } : {}),
    };

    const timer = window.setTimeout(() => {
      if (!mountedRef.current || previewTokenRef.current !== currentToken) return;
      inFlightCountRef.current += 1;
      const promise = workerPool.scheduleFeaturePreview(document, tempShell);
      const dispatchedSeq = workerPool.getLatestPreviewSeq();
      promise.then(
        (payload: TransferableMeshPayload | null) => {
          inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
          if (!mountedRef.current || previewTokenRef.current !== currentToken) return;
          if (payload === null && workerPool.getLatestPreviewSeq() !== dispatchedSeq) return;
          if (payload) {
            setPreviewMeshPayload(payload);
            setShellError(null);
          } else {
            setPreviewMeshPayload(null);
            setShellError((prev) => (prev?.category === 'CANCELLED' ? prev : null));
          }
        },
        (err: unknown) => {
          inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
          if (!mountedRef.current || previewTokenRef.current !== currentToken) return;
          const classified = classifyShellError(err);
          setPreviewMeshPayload(null);
          setShellError(classified);
        }
      );
    }, 150);

    return () => {
      window.clearTimeout(timer);
      previewTokenRef.current += 1;
      if (inFlightCountRef.current > 0) {
        workerPool.cancelPendingPreviews();
      }
    };
  }, [
    document,
    openingFaces,
    parsedThickness,
    isOutward,
    effectiveOverrides,
    editingFeature,
    editingFeatureId,
    previewRetryNonce,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 6. 確認套用 (✓ / Enter)
  const handleConfirm = async () => {
    if (!document || parsedThickness <= 0) {
      setStatusMessage('薄殼厚度必須為大於 0 之正數');
      return;
    }

    for (let i = 0; i < parsedOverrides.length; i++) {
      if (parsedOverrides[i].faces.length > 0 && parsedOverrides[i].thickness <= 0) {
        setStatusMessage(`特殊面群組 #${i + 1} 之壁厚必須為大於 0 之正數`);
        return;
      }
    }

    previewTokenRef.current += 1;
    workerPool.cancelPendingPreviews();
    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      const targetFeatureId = editingFeatureId;
      const targetFeatureName = editingFeature.name;
      updateFeature(targetFeatureId, {
        thickness: parsedThickness,
        isOutward,
        openingFaces,
        faceThicknessOverrides: effectiveOverrides,
      });
      closePropertyManager();
      setSelectedSubShapes([]);
      try {
        await recomputeDocument();
        const latestState = useCadStore.getState();
        const featErr = latestState.featureErrors[targetFeatureId];
        const featStatus = latestState.featureStatuses[targetFeatureId];
        if (featErr || featStatus === 'FAILED') {
          const classified = classifyShellErrorMessage(featErr ?? '薄殼特徵重算失敗');
          setStatusMessage(
            `3D 薄殼「${targetFeatureName}」${classified.title}：${classified.detail}（建議：${classified.statusHint}）`
          );
        } else {
          setStatusMessage(`已成功更新 3D 薄殼「${targetFeatureName}」 (t=${parsedThickness} mm)`);
        }
      } catch (err) {
        const classified = classifyShellError(err);
        setStatusMessage(
          `3D 薄殼「${targetFeatureName}」${classified.title}：${classified.detail}（建議：${classified.statusHint}）`
        );
      }
      return;
    }

    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const shellCount = activeBody ? activeBody.features.filter((f) => f.type === 'THICK_SOLID').length + 1 : 1;

    const newShell: ThickSolidFeature = {
      id: `shell-${Date.now()}`,
      name: `薄殼${shellCount}`,
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      thickness: parsedThickness,
      isOutward,
      openingFaces,
      ...(effectiveOverrides ? { faceThicknessOverrides: effectiveOverrides } : {}),
    };

    addFeature(newShell);
    closePropertyManager();
    setSelectedSubShapes([]);

    try {
      await recomputeDocument();
      const latestState = useCadStore.getState();
      const featErr = latestState.featureErrors[newShell.id];
      const featStatus = latestState.featureStatuses[newShell.id];
      if (featErr || featStatus === 'FAILED') {
        const classified = classifyShellErrorMessage(featErr ?? '薄殼特徵重算失敗');
        setStatusMessage(
          `3D 薄殼「${newShell.name}」${classified.title}：${classified.detail}（建議：${classified.statusHint}）`
        );
      } else {
        setStatusMessage(`已成功套用 3D 薄殼 (t=${parsedThickness} mm)`);
      }
    } catch (err) {
      const classified = classifyShellError(err);
      setStatusMessage(
        `3D 薄殼「${newShell.name}」${classified.title}：${classified.detail}（建議：${classified.statusHint}）`
      );
    }
  };

  // 7. 取消放棄 (✗ / Esc)
  const handleCancel = () => {
    previewTokenRef.current += 1;
    workerPool.cancelPendingPreviews();
    setPreviewMeshPayload(null);
    setShellError(null);
    setStatusMessage('已取消薄殼操作');
    closePropertyManager();
    setSelectedSubShapes([]);
  };

  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => {
      registerPropertyManagerCallbacks({});
    };
  }, [registerPropertyManagerCallbacks]);

  const isOpeningActive = activeSlot.kind === 'OPENING';

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 經典綠勾 ✓ / 紅叉 ✗ 確認控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            data-testid="shell-confirm-btn"
            onClick={handleConfirm}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
            aria-label="確認套用"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            data-testid="shell-cancel-btn"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄取消 (Esc / ✗)"
            aria-label="放棄取消"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div className="font-semibold text-slate-200 text-xs truncate max-w-[170px] flex items-center gap-1.5">
          <Box className="w-4 h-4 text-indigo-400" />
          <span>{activePropertyManager?.title || '薄殼 (Shell)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 開口表面選取清單 (Faces to Remove) */}
        <div
          data-testid="shell-opening-faces-slot"
          onClick={() => switchActiveSlot({ kind: 'OPENING' }, openingFaces)}
          className={`border rounded p-2.5 bg-slate-800/80 cursor-pointer transition-colors ${
            isOpeningActive ? 'border-indigo-500 ring-1 ring-indigo-500/40' : 'border-slate-750 hover:border-slate-600'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-indigo-400" />
              移除表面 (開口)
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-indigo-400">{openingFaces.length} 個已選取</span>
              {openingFaces.length > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleClearOpeningFaces();
                  }}
                  className="text-slate-400 hover:text-rose-400 text-[10px] underline"
                >
                  清除
                </button>
              )}
            </div>
          </div>

          <div className="min-h-[56px] max-h-32 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {openingFaces.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1.5 leading-relaxed text-center">
                點選要移除的表面形成開口；若不選則保留為封閉中空掏空
              </div>
            ) : (
              openingFaces.map((face) => (
                <div
                  key={face.persistentId}
                  className="flex items-center justify-between px-2 py-1 bg-slate-800 hover:bg-slate-750 rounded text-slate-300 text-[11px] group"
                >
                  <span className="font-mono text-indigo-300">表面 &lt;{face.localIndex}&gt;</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveOpeningFace(face.persistentId);
                    }}
                    className="text-slate-500 hover:text-rose-400 opacity-60 group-hover:opacity-100 transition-opacity"
                    title="移除此開口面"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 薄殼壁厚參數 (Shell Parameters) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>壁厚參數</span>
            <label className="flex items-center gap-1.5 cursor-pointer text-[10px] text-slate-400 hover:text-slate-200">
              <input
                type="checkbox"
                checked={isOutward}
                onChange={(e) => setIsOutward(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-indigo-500 focus:ring-0"
              />
              <span>向外增厚 (Shell Outward)</span>
            </label>
          </div>

          <div>
            <div className="flex justify-between text-slate-400 text-[11px] mb-1">
              <span>壁厚 (Thickness t)</span>
              <span className="text-indigo-400 font-mono">{parsedThickness.toFixed(2)} mm</span>
            </div>
            <div className="flex items-center space-x-1.5">
              <CadNumberInput
                type="text"
                data-testid="shell-thickness-input"
                keypadLabel="壁厚"
                keypadUnit="mm"
                value={thicknessExpr}
                onChange={(e) => setThicknessExpr(e.target.value)}
                placeholder="1.0 mm"
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-indigo-500 font-mono"
              />
              <span className="text-slate-400 text-xs shrink-0">mm</span>
            </div>
          </div>
        </div>

        {/* 特殊面厚度 (Multi-Thickness Settings) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>特殊面厚度 (Multi-Thickness)</span>
            <button
              type="button"
              data-testid="shell-add-override-btn"
              onClick={handleAddOverride}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-600/80 hover:bg-indigo-500 text-white text-[10px] transition-colors"
            >
              <Plus className="w-3 h-3" />
              <span>新增特殊面厚度</span>
            </button>
          </div>

          {overrides.length === 0 ? (
            <div className="text-[11px] text-slate-500 italic leading-relaxed">
              可依需求為局部表面指定不同壁厚（如底面與凸緣 5 mm）
            </div>
          ) : (
            <div className="space-y-2.5">
              {overrides.map((ov, idx) => {
                const isSlotActive = activeSlot.kind === 'OVERRIDE' && activeSlot.id === ov.id;
                const parsedOvVal = parsedOverrides[idx]?.thickness ?? 0;
                return (
                  <div
                    key={ov.id}
                    data-testid={`shell-override-row-${idx}`}
                    className={`rounded border p-2 bg-slate-900/60 space-y-2 ${
                      isSlotActive ? 'border-amber-500 ring-1 ring-amber-500/40' : 'border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-amber-300">
                        特殊厚度 #{idx + 1} ({parsedOvVal.toFixed(2)} mm)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <CadNumberInput
                          type="text"
                          data-testid={`shell-override-thickness-${idx}`}
                          keypadLabel={`特殊厚度 #${idx + 1}`}
                          keypadUnit="mm"
                          value={ov.thicknessExpr}
                          onChange={(e) => handleOverrideThicknessChange(ov.id, e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          className="w-16 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 text-[11px] font-mono focus:outline-none focus:border-amber-500"
                        />
                        <span className="text-[10px] text-slate-400">mm</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveOverrideGroup(ov.id);
                          }}
                          className="text-slate-500 hover:text-rose-400 p-0.5"
                          title="刪除此特殊面群組"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div
                      data-testid={`shell-override-faces-slot-${idx}`}
                      onClick={() => switchActiveSlot({ kind: 'OVERRIDE', id: ov.id }, ov.faces)}
                      className="rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1 cursor-pointer"
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className={isSlotActive ? 'text-amber-300 font-semibold' : ''}>
                          {isSlotActive ? '● 選面中：點擊 3D 表面加入' : '點擊此處切換選取特殊面'}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-amber-400">{ov.faces.length} 個已選取</span>
                          {ov.faces.length > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleClearOverrideFaces(ov.id);
                              }}
                              className="text-slate-400 hover:text-rose-400 underline"
                            >
                              清除
                            </button>
                          )}
                        </div>
                      </div>

                      {ov.faces.length > 0 && (
                        <div className="max-h-24 overflow-y-auto space-y-1 pt-0.5">
                          {ov.faces.map((face) => (
                            <div
                              key={face.persistentId}
                              className="flex items-center justify-between px-2 py-0.5 bg-slate-800 rounded text-slate-300 text-[11px] group"
                            >
                              <span className="font-mono text-amber-300">表面 &lt;{face.localIndex}&gt;</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveOverrideFace(ov.id, face.persistentId);
                                }}
                                className="text-slate-500 hover:text-rose-400 opacity-70 group-hover:opacity-100"
                                title="移除此表面"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 分類錯誤警告與復原建議卡片 */}
        {shellError && (() => {
          const isNeutral = shellError.isNeutral;
          const isWarning =
            shellError.category === 'INIT_FAILURE' || shellError.category === 'EXEC_TIMEOUT';
          const riskLabels = formatRiskFlagLabels(shellError.riskFlags);
          const bannerClasses = isNeutral
            ? 'bg-slate-800/80 border-slate-600/80 text-slate-200'
            : isWarning
              ? 'bg-amber-950/60 border-amber-700/80 text-amber-100'
              : 'bg-rose-950/60 border-rose-800/80 text-rose-100';
          const headingClasses = isNeutral
            ? 'text-slate-200'
            : isWarning
              ? 'text-amber-300'
              : 'text-rose-300';
          const subTextClasses = isNeutral
            ? 'text-slate-400'
            : isWarning
              ? 'text-amber-200/85'
              : 'text-rose-200/85';
          const IconComp = isNeutral
            ? Info
            : shellError.category === 'EXEC_TIMEOUT'
              ? Clock
              : AlertCircle;

          return (
            <div
              data-testid="shell-error-banner"
              data-error-category={shellError.category}
              data-failure-reason={shellError.rawReason}
              role={isNeutral ? 'status' : 'alert'}
              className={`rounded border p-2.5 space-y-2 text-[11px] leading-relaxed ${bannerClasses}`}
            >
              <div className="flex items-start gap-2">
                <IconComp className={`w-4 h-4 shrink-0 mt-0.5 ${headingClasses}`} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div
                    data-testid="shell-error-category"
                    className={`font-semibold ${headingClasses}`}
                  >
                    {shellError.title}
                  </div>
                  <p className={subTextClasses}>{shellError.description}</p>
                </div>
              </div>

              {!isNeutral && shellError.detail && (
                <div
                  data-testid="shell-error-detail"
                  className="rounded bg-slate-950/50 border border-slate-700/60 px-2 py-1 text-[10px] font-mono text-slate-300 break-words"
                >
                  {shellError.detail}
                </div>
              )}

              {!isNeutral && riskLabels.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {riskLabels.map((label) => (
                    <span
                      key={label}
                      className="px-1.5 py-0.5 rounded bg-slate-900/70 border border-slate-700 text-[10px] text-amber-200"
                    >
                      {label}
                    </span>
                  ))}
                </div>
              )}

              {!isNeutral && (
                <div
                  data-testid="shell-recovery-hints"
                  className="pt-1.5 border-t border-slate-700/60 space-y-1.5"
                >
                  <div className="text-[10px] font-semibold text-slate-200">
                    建議復原方式（已保留全部輸入欄位）
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-[10px] text-slate-300">
                    <li>調整壁厚數值，或先以分組方式移除小圓角後再執行抽殼。</li>
                    <li>減少非共面開口面（移除容易產生自交的側邊開口面）。</li>
                    <li>
                      複雜導流槽或非共面開口難例：改用 A1 路線，建立內腔工具體後執行布林差集（CUT）。
                    </li>
                  </ul>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {isWarning && (
                      <button
                        type="button"
                        data-testid="shell-retry-preview-btn"
                        onClick={() => setPreviewRetryNonce((n) => n + 1)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-700/70 hover:bg-amber-600 text-white text-[10px] font-medium transition-colors"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>重新預覽</span>
                      </button>
                    )}
                    {openingFaces.length > 1 && (
                      <button
                        type="button"
                        data-testid="shell-keep-first-opening-btn"
                        onClick={handleKeepFirstOpeningFace}
                        className="px-2 py-1 rounded bg-indigo-700/80 hover:bg-indigo-600 text-white text-[10px] font-medium transition-colors"
                      >
                        僅保留首個開口面
                      </button>
                    )}
                    {openingFaces.length > 0 && (
                      <button
                        type="button"
                        data-testid="shell-clear-openings-btn"
                        onClick={handleClearOpeningFaces}
                        className="px-2 py-1 rounded bg-slate-700 hover:bg-rose-700/80 text-slate-100 text-[10px] font-medium transition-colors"
                      >
                        清除全部開口面
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
};
