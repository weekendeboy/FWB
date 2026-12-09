import { useEffect, useRef } from 'react';
import { useCadStore } from '../../../store/useCadStore';
import { TransferableMeshPayload } from '../../../types/worker-rpc';

export interface UseFeaturePreviewOptions {
  enabled?: boolean;
  debounceMs?: number;
}

export function useFeaturePreview(
  generatePreview: () => Promise<TransferableMeshPayload | null | undefined>,
  deps: React.DependencyList,
  options?: UseFeaturePreviewOptions
): void {
  const setPreviewMeshPayload = useCadStore((state) => state.setPreviewMeshPayload);
  const enabled = options?.enabled !== false;
  const generateRef = useRef(generatePreview);
  generateRef.current = generatePreview;

  useEffect(() => {
    if (!enabled) {
      setPreviewMeshPayload(null);
      return;
    }

    let isMounted = true;
    const timer = setTimeout(async () => {
      try {
        const payload = await generateRef.current();
        if (isMounted) {
          setPreviewMeshPayload(payload ?? null);
        }
      } catch (err) {
        if (isMounted) {
          console.warn('Feature preview generation failed:', err);
          setPreviewMeshPayload(null);
        }
      }
    }, options?.debounceMs ?? 50);

    return () => {
      isMounted = false;
      clearTimeout(timer);
    };
  }, [...deps, enabled, setPreviewMeshPayload, options?.debounceMs]);

  // 面板卸載時強制清除預覽網格
  useEffect(() => {
    return () => {
      setPreviewMeshPayload(null);
    };
  }, [setPreviewMeshPayload]);
}
