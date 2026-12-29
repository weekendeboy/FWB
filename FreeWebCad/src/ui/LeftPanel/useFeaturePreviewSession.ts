/**
 * PropertyManager 統一特徵預覽排程與生命週期防護 Hook
 * File: FreeWebCad/src/ui/LeftPanel/useFeaturePreviewSession.ts
 *
 * Wave 3B-2:
 * 1. 所有 3D/曲面/曲線屬性面板統一經由 workerPool.scheduleFeaturePreview() 排程並防抖。
 * 2. 區分排隊中 (pending) 取消與已進入 Worker (in-flight) 之過期結果捨棄。
 * 3. 在確認 (beginCommit)、取消 (cancel) 與卸載 (unmount) 時立即取消排隊預覽並推進本地世代序號，
 *    確保晚到的 in-flight 結果絕不會覆蓋最新預覽或於關閉面板後殘留黃色預覽網格。
 * 4. 針對 React 19 StrictMode 雙重掛載安全處理 mountedRef。
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useCadStore } from '../../store/useCadStore';
import type { DocumentTree } from '../../types/document';
import type { FeatureNode } from '../../types/features';
import type { TransferableMeshPayload } from '../../types/worker-rpc';
import { workerPool } from '../../workers/workerPool';

export interface FeaturePreviewScheduleOptions {
  debounceMs?: number;
  onResult: (payload: TransferableMeshPayload | null) => void;
  onError?: (err: unknown) => void;
}

export interface FeaturePreviewCancelOptions {
  clearMesh?: boolean;
  cancelWorker?: boolean;
}

export interface FeaturePreviewSession {
  schedule: (
    doc: DocumentTree,
    buildFeature: () => FeatureNode,
    options: FeaturePreviewScheduleOptions
  ) => () => void;
  cancel: (options?: FeaturePreviewCancelOptions) => void;
  beginCommit: () => void;
  endCommit: () => void;
}

export function useFeaturePreviewSession(): FeaturePreviewSession {
  const timerRef = useRef<number | null>(null);
  const tokenRef = useRef(0);
  const mountedRef = useRef(true);
  const inFlightCountRef = useRef(0);
  const committingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      tokenRef.current += 1;
      workerPool.cancelPendingPreviews();
      useCadStore.getState().setPreviewMeshPayload(null);
    };
  }, []);

  const cancel = useCallback((options?: FeaturePreviewCancelOptions) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    tokenRef.current += 1;
    if (options?.cancelWorker !== false) {
      workerPool.cancelPendingPreviews();
    }
    if (options?.clearMesh !== false) {
      useCadStore.getState().setPreviewMeshPayload(null);
    }
  }, []);

  const beginCommit = useCallback(() => {
    committingRef.current = true;
    cancel({ clearMesh: true, cancelWorker: true });
  }, [cancel]);

  const endCommit = useCallback(() => {
    committingRef.current = false;
  }, []);

  const schedule = useCallback(
    (
      doc: DocumentTree,
      buildFeature: () => FeatureNode,
      options: FeaturePreviewScheduleOptions
    ): (() => void) => {
      if (!mountedRef.current || committingRef.current) {
        return () => {};
      }
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      const myToken = ++tokenRef.current;
      const delay = Math.max(1, options.debounceMs ?? 120);

      const timerId = window.setTimeout(() => {
        if (timerRef.current === timerId) {
          timerRef.current = null;
        }
        if (!mountedRef.current || committingRef.current || tokenRef.current !== myToken) {
          return;
        }

        let feature: FeatureNode;
        try {
          feature = buildFeature();
        } catch (err) {
          if (mountedRef.current && !committingRef.current && tokenRef.current === myToken) {
            if (options.onError) {
              options.onError(err);
            } else {
              console.warn('Feature preview build failed:', err);
            }
          }
          return;
        }

        inFlightCountRef.current += 1;
        const promise = workerPool.scheduleFeaturePreview(doc, feature);
        const dispatchedSeq = workerPool.getLatestPreviewSeq();

        promise.then(
          (payload) => {
            inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
            if (!mountedRef.current || committingRef.current || tokenRef.current !== myToken) {
              return;
            }
            if (payload === null && workerPool.getLatestPreviewSeq() !== dispatchedSeq) {
              return;
            }
            options.onResult(payload);
          },
          (err: unknown) => {
            inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
            if (!mountedRef.current || committingRef.current || tokenRef.current !== myToken) {
              return;
            }
            if (options.onError) {
              options.onError(err);
            } else {
              console.warn('Feature preview failed:', err);
            }
          }
        );
      }, delay);

      timerRef.current = timerId;

      return () => {
        if (timerRef.current === timerId) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        tokenRef.current += 1;
        if (inFlightCountRef.current > 0) {
          workerPool.cancelPendingPreviews();
        }
      };
    },
    []
  );

  return useMemo(
    () => ({
      schedule,
      cancel,
      beginCommit,
      endCommit,
    }),
    [schedule, cancel, beginCommit, endCommit]
  );
}
