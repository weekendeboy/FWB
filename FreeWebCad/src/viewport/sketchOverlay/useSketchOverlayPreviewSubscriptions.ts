import React, { useState, useEffect } from 'react';
import type { LinearPatternConfig, CircularPatternConfig } from '../../types/sketch';
import { PatternEntitiesTool } from '../tools/PatternEntitiesTool';
import { OffsetEntitiesTool, type OffsetPreviewConfig } from '../tools/OffsetEntitiesTool';
import { FilletChamferTool, type FilletChamferPreviewState } from '../tools/FilletChamferTool';
import { SketchTextTool, type SketchTextDraftState } from '../tools/SketchTextTool';

export function useSketchOverlayPreviewSubscriptions(
  activeTool: string | null,
  containerRef: React.RefObject<HTMLDivElement | null>
) {
  const [patternPreviewConfig, setPatternPreviewConfig] = useState<
    LinearPatternConfig | CircularPatternConfig | null
  >(() => PatternEntitiesTool.getActivePatternPreview());

  useEffect(() => {
    return PatternEntitiesTool.subscribePatternPreview((cfg) => {
      setPatternPreviewConfig(cfg);
    });
  }, []);

  const [offsetPreviewConfig, setOffsetPreviewConfig] = useState<OffsetPreviewConfig | null>(
    () => OffsetEntitiesTool.getActiveOffsetPreview()
  );

  useEffect(() => {
    return OffsetEntitiesTool.subscribeOffsetPreview((cfg) => {
      setOffsetPreviewConfig(cfg);
    });
  }, []);

  const [filletPreviewState, setFilletPreviewState] = useState<FilletChamferPreviewState | null>(
    () => FilletChamferTool.getActiveFilletPreview()
  );

  useEffect(() => {
    return FilletChamferTool.subscribeFilletPreview((state) => {
      setFilletPreviewState(state);
    });
  }, []);

  const [textDraftState, setTextDraftState] = useState<SketchTextDraftState>(
    () => SketchTextTool.getDraft()
  );

  useEffect(() => {
    return SketchTextTool.subscribeDraft((draft) => {
      setTextDraftState(draft);
    });
  }, []);

  useEffect(() => {
    if (activeTool !== 'OFFSET') {
      OffsetEntitiesTool.setActiveOffsetPreview(null);
    }
    if (activeTool !== 'FILLET' && activeTool !== 'CHAMFER') {
      FilletChamferTool.setActiveFilletPreview(null);
    }
  }, [activeTool]);

  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: 800,
    height: 600,
  });

  useEffect(() => {
    const updateSize = () => {
      if (containerRef.current) {
        setDimensions({
          width: containerRef.current.clientWidth || 800,
          height: containerRef.current.clientHeight || 600,
        });
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, [containerRef]);

  return {
    patternPreviewConfig,
    offsetPreviewConfig,
    filletPreviewState,
    textDraftState,
    dimensions,
  };
}
