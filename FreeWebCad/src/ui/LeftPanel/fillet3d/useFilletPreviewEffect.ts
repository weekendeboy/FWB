import { useEffect, useRef } from 'react';
import { useCadStore } from '../../../store/useCadStore';
import {
  VARIABLE_SETBACK_UNLOCKED,
  type FilletFeature,
  type FilletMode,
  type VariableFilletEdgeSpec,
  type SetbackVertexSpec,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import { workerPool } from '../../../workers/workerPool';
import {
  hasTrueAlongEdgeVariableSpecs,
  validateFilletSpecGuard,
} from '../components/setbackUiUtils';

export interface UseFilletPreviewEffectParams {
  document: ReturnType<typeof useCadStore.getState>['document'];
  filletMode: FilletMode;
  targetEdges: TopoSubShapeRef[];
  parsedRadius: number;
  parsedVariableSpecs: { specs: VariableFilletEdgeSpec[]; validationError: string | null };
  parsedSetbackSpecs: { specs: SetbackVertexSpec[]; validationError: string | null };
  hasSetbackDrafts?: boolean;
  edgeLengths?: Record<string, number>;
  tangentPropagation: boolean;
  editingFeatureId?: string | null;
  editingFeature: FilletFeature | undefined;
  setPreviewMeshPayload: (payload: TransferableMeshPayload | null) => void;
  setErrorMessage: (msg: string | null) => void;
  previewTokenRef: React.MutableRefObject<number>;
}

export function useFilletPreviewEffect({
  document,
  filletMode,
  targetEdges,
  parsedRadius,
  parsedVariableSpecs,
  parsedSetbackSpecs,
  hasSetbackDrafts = false,
  edgeLengths,
  tangentPropagation,
  editingFeatureId,
  editingFeature,
  setPreviewMeshPayload,
  setErrorMessage,
  previewTokenRef,
}: UseFilletPreviewEffectParams): void {
  const mountedRef = useRef(true);
  const inFlightCountRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      useCadStore.getState().setPreviewMeshPayload(null);
    };
  }, [previewTokenRef]);

  // 5. 即時更新黃色半透明預覽（統一防抖 + 搶佔取消 + in-flight 過期防護）
  useEffect(() => {
    if (!document || targetEdges.length === 0) {
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      setPreviewMeshPayload(null);
      setErrorMessage(null);
      return;
    }

    if (filletMode === 'CONSTANT' && parsedRadius <= 0) {
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      setPreviewMeshPayload(null);
      setErrorMessage(null);
      return;
    }

    if (filletMode === 'VARIABLE') {
      if (parsedVariableSpecs.validationError) {
        previewTokenRef.current += 1;
        workerPool.cancelPendingPreviews();
        setPreviewMeshPayload(null);
        setErrorMessage(parsedVariableSpecs.validationError);
        return;
      }
      if (parsedVariableSpecs.specs.length === 0) {
        previewTokenRef.current += 1;
        workerPool.cancelPendingPreviews();
        setPreviewMeshPayload(null);
        setErrorMessage(null);
        return;
      }
    }

    if (
      !VARIABLE_SETBACK_UNLOCKED &&
      filletMode === 'VARIABLE' &&
      hasSetbackDrafts &&
      hasTrueAlongEdgeVariableSpecs(parsedVariableSpecs.specs)
    ) {
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      setPreviewMeshPayload(null);
      setErrorMessage(
        '同邊變半徑與退縮接角組合尚未啟用（F01 驗收通過前已停用；每邊固定常數半徑仍可搭配退縮接角）。'
      );
      return;
    }

    const guardResult = validateFilletSpecGuard({
      mode: filletMode,
      radius:
        filletMode === 'VARIABLE'
          ? parsedVariableSpecs.specs[0]?.startRadius
          : parsedRadius,
      variableSpecs: filletMode === 'VARIABLE' ? parsedVariableSpecs.specs : undefined,
      setbackVertices: parsedSetbackSpecs.specs,
      edgeLengths,
      variableSetbackUnlocked: VARIABLE_SETBACK_UNLOCKED,
    });
    if (!guardResult.valid) {
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      setPreviewMeshPayload(null);
      setErrorMessage(guardResult.message ?? '圓角參數不合法或包含尚未支援的組合。');
      return;
    }

    if (parsedSetbackSpecs.validationError) {
      previewTokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      setPreviewMeshPayload(null);
      setErrorMessage(parsedSetbackSpecs.validationError);
      return;
    }

    const currentToken = ++previewTokenRef.current;

    const setbackVerticesPayload =
      parsedSetbackSpecs.specs.length > 0 ? parsedSetbackSpecs.specs : undefined;

    const tempFillet: FilletFeature =
      filletMode === 'VARIABLE'
        ? {
            id: editingFeatureId ?? `fillet-preview-${Date.now()}`,
            name: editingFeature ? editingFeature.name : '變化半徑圓角預覽',
            type: 'FILLET',
            isVisible: true,
            isSuppressed: false,
            mode: 'VARIABLE',
            radius: parsedVariableSpecs.specs[0]?.startRadius ?? 2,
            targetEdges: parsedVariableSpecs.specs.map((s) => s.edgeRef),
            variableSpecs: parsedVariableSpecs.specs,
            tangentPropagation,
            setbackVertices: setbackVerticesPayload,
          }
        : {
            id: editingFeatureId ?? `fillet-preview-${Date.now()}`,
            name: editingFeature ? editingFeature.name : '圓角預覽',
            type: 'FILLET',
            isVisible: true,
            isSuppressed: false,
            mode: 'CONSTANT',
            radius: parsedRadius,
            targetEdges,
            tangentPropagation,
            setbackVertices: setbackVerticesPayload,
          };

    const timer = window.setTimeout(() => {
      if (!mountedRef.current || previewTokenRef.current !== currentToken) return;
      inFlightCountRef.current += 1;
      const promise = workerPool.scheduleFeaturePreview(document, tempFillet);
      const dispatchedSeq = workerPool.getLatestPreviewSeq();
      promise.then(
        (payload: TransferableMeshPayload | null) => {
          inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
          if (!mountedRef.current || previewTokenRef.current !== currentToken) return;
          if (payload === null && workerPool.getLatestPreviewSeq() !== dispatchedSeq) return;
          if (payload) {
            setPreviewMeshPayload(payload);
            setErrorMessage(null);
          } else {
            setPreviewMeshPayload(null);
            setErrorMessage('圓角半徑可能超出相鄰表面邊界或產生拓撲交疊');
          }
        },
        (err: unknown) => {
          inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
          if (!mountedRef.current || previewTokenRef.current !== currentToken) return;
          const msg = err instanceof Error ? err.message : String(err);
          setErrorMessage(msg);
          setPreviewMeshPayload(null);
        }
      );
    }, 200);

    return () => {
      window.clearTimeout(timer);
      previewTokenRef.current += 1;
      if (inFlightCountRef.current > 0) {
        workerPool.cancelPendingPreviews();
      }
    };
  }, [
    document,
    filletMode,
    targetEdges,
    parsedRadius,
    parsedVariableSpecs,
    parsedSetbackSpecs,
    hasSetbackDrafts,
    edgeLengths,
    tangentPropagation,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
    setErrorMessage,
    previewTokenRef,
  ]);
}
