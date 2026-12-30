/**
 * 2D 草圖視埠 Canvas 2D 疊加主渲染管線 (SketchOverlayCanvasRenderer)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchOverlayCanvasRenderer.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchConstraint,
  LinearPatternConfig,
  CircularPatternConfig,
} from '../../types/sketch';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import { SnapInference } from '../../store/useSketchStore';
import { computeSketchDiagnostics } from '../../utils/sketchDiagnostics';
import { OffsetPreviewConfig } from '../tools/OffsetEntitiesTool';
import { FilletChamferPreviewState } from '../tools/FilletChamferTool';
import {
  computeConstraintBadgePositions,
} from './sketchConstraintBadges';
import {
  drawShadedSketchContours,
} from './sketchClosedLoops';
import {
  drawSketchGrid,
  drawSketchPlaneAxes,
  drawEntity,
} from './sketchEntityRenderer';
import {
  drawSnapIndicator,
  drawOpenVertexWarning,
  drawSelfIntersectionWarning,
} from './sketchSnapIndicator';
import {
  drawRubberBandPreview,
  RubberBandPreviewState,
  drawPatternPreview,
} from './sketchPreviewRenderer';
import {
  drawOffsetPreview,
  drawFilletChamferPreview,
} from './sketchOffsetFilletPreview';
import {
  computeTouchLoupeAnchor,
  type TouchLoupeState,
} from './sketchTouchHelpers';

export interface SketchOverlayRenderParams {
  ctx: CanvasRenderingContext2D;
  dimensions: { width: number; height: number };
  effectivePlane: SketchPlaneDefinition;
  showGrid: boolean;
  gridSize: number;
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null;
  screenToSketch: (sx: number, sy: number) => Point2D | null;
  entities: Record<string, SketchEntity>;
  selectedEntityIds: string[];
  selectedTargets?: { entityId: string; subIndex?: number }[];
  constraints: Record<string, SketchConstraint>;
  solverStatus: string;
  entityDofMap?: Record<string, boolean>;
  conflictingConstraintIds: string[];
  redundantConstraintIds: string[];
  partiallyRedundantConstraintIds: string[];
  showConstraintIcons?: boolean;
  selectedConstraintId: string | null;
  activeSnapState: SnapInference | null;
  currentCursor: Point2D | null;
  activeTool: string | null;
  rubberBandState: RubberBandPreviewState;
  trimTrail: Point2D[];
  patternPreviewConfig: LinearPatternConfig | CircularPatternConfig | null;
  offsetPreviewConfig: OffsetPreviewConfig | null;
  filletPreviewState: FilletChamferPreviewState | null;
  touchLoupe?: TouchLoupeState | null;
}

export function renderSketchOverlayCanvas(params: SketchOverlayRenderParams) {
  const {
    ctx,
    dimensions,
    effectivePlane,
    showGrid,
    gridSize,
    sketchToScreen,
    screenToSketch,
    entities,
    selectedEntityIds,
    selectedTargets,
    constraints,
    solverStatus,
    entityDofMap,
    conflictingConstraintIds,
    redundantConstraintIds,
    partiallyRedundantConstraintIds,
    showConstraintIcons,
    selectedConstraintId,
    activeSnapState,
    currentCursor,
    activeTool,
    rubberBandState,
    trimTrail,
    patternPreviewConfig,
    offsetPreviewConfig,
    filletPreviewState,
    touchLoupe,
  } = params;

  ctx.clearRect(0, 0, dimensions.width, dimensions.height);

  if (showGrid) {
    drawSketchGrid(ctx, effectivePlane, sketchToScreen, screenToSketch, dimensions, gridSize);
  }

  drawSketchPlaneAxes(ctx, effectivePlane, sketchToScreen);

  const diagnosticReport = computeSketchDiagnostics(entities);

  drawShadedSketchContours(ctx, entities, sketchToScreen, diagnosticReport);

  for (const entity of Object.values(entities)) {
    const isSelected = selectedEntityIds.includes(entity.id);
    const isConflicting = conflictingConstraintIds.some((cId) => {
      const c = constraints[cId];
      return c?.targets.some((t) => t.entityId === entity.id);
    });
    const isRedundant = redundantConstraintIds.some((cId) => {
      const c = constraints[cId];
      return c?.targets.some((t) => t.entityId === entity.id);
    });

    const targetsForEntity = (selectedTargets ?? []).filter((t) => t.entityId === entity.id);
    const selectedSubIndices = targetsForEntity.map((t) => t.subIndex ?? -1);

    drawEntity(
      ctx,
      entity,
      isSelected,
      selectedSubIndices,
      solverStatus,
      isConflicting,
      isRedundant,
      sketchToScreen,
      entityDofMap?.[entity.id]
    );
  }

  if (diagnosticReport.openVertices.length > 0) {
    for (const openV of diagnosticReport.openVertices) {
      const ptScr = sketchToScreen(openV);
      if (ptScr) {
        drawOpenVertexWarning(ctx, ptScr.x, ptScr.y);
      }
    }
  }

  if (diagnosticReport.selfIntersections.length > 0) {
    for (const interPt of diagnosticReport.selfIntersections) {
      const ptScr = sketchToScreen(interPt);
      if (ptScr) {
        drawSelfIntersectionWarning(ctx, ptScr.x, ptScr.y);
      }
    }
  }

  if (showConstraintIcons !== false) {
    const badges = computeConstraintBadgePositions(entities, constraints);
    const BADGE_SIZE = 16;
    const GAP = 3;

    for (const badge of badges) {
      const scr = sketchToScreen(badge.baseAnchor);
      if (!scr) continue;

      const bx = scr.x + 8 + badge.offsetIndex * (BADGE_SIZE + GAP);
      const by = scr.y - BADGE_SIZE - 4;

      const isSelected = badge.constraintId === selectedConstraintId;
      const isConflicting = conflictingConstraintIds.includes(badge.constraintId);
      const isRedundant =
        redundantConstraintIds.includes(badge.constraintId) ||
        partiallyRedundantConstraintIds.includes(badge.constraintId);

      ctx.save();
      ctx.beginPath();
      const r = 3;
      ctx.roundRect(bx, by, BADGE_SIZE, BADGE_SIZE, r);

      if (isSelected) {
        ctx.fillStyle = '#f59e0b';
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#0f172a';
      } else if (isConflicting) {
        ctx.fillStyle = '#f43f5e';
        ctx.strokeStyle = '#be123c';
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
      } else if (isRedundant) {
        ctx.fillStyle = '#f97316';
        ctx.strokeStyle = '#c2410c';
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
      } else if (!badge.isActive) {
        ctx.fillStyle = '#475569';
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1;
        ctx.globalAlpha = 0.6;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#94a3b8';
      } else {
        ctx.fillStyle = '#059669';
        ctx.strokeStyle = '#047857';
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
      }

      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge.symbol, bx + BADGE_SIZE / 2, by + BADGE_SIZE / 2 + 0.5);
      ctx.restore();
    }
  }

  if (activeSnapState) {
    drawSnapIndicator(ctx, activeSnapState, sketchToScreen);
  }

  if (currentCursor) {
    drawRubberBandPreview(
      ctx,
      activeTool,
      currentCursor,
      rubberBandState,
      sketchToScreen
    );
  }

  if (activeTool === 'TRIM' && trimTrail.length > 1) {
    ctx.save();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let first = true;
    for (const p of trimTrail) {
      const scr = sketchToScreen(p);
      if (scr) {
        if (first) {
          ctx.moveTo(scr.x, scr.y);
          first = false;
        } else {
          ctx.lineTo(scr.x, scr.y);
        }
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  if (activeTool === 'PATTERN' && patternPreviewConfig) {
    drawPatternPreview(ctx, patternPreviewConfig, entities, sketchToScreen);
  }

  if (activeTool === 'OFFSET' && offsetPreviewConfig) {
    drawOffsetPreview(ctx, offsetPreviewConfig, sketchToScreen);
  }

  if ((activeTool === 'FILLET' || activeTool === 'CHAMFER') && filletPreviewState) {
    drawFilletChamferPreview(ctx, filletPreviewState, sketchToScreen);
  }

  if (touchLoupe) {
    const anchor = computeTouchLoupeAnchor(
      touchLoupe.screenPt,
      dimensions.width,
      dimensions.height,
      52
    );
    const { x: tx, y: ty } = touchLoupe.screenPt;

    ctx.save();
    // 1. 觸點標記圈與向上導引虛線
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(anchor.x, anchor.y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(tx, ty, 5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(14, 165, 233, 0.35)';
    ctx.fill();
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // 2. 高對比十字瞄準準星
    const arm = 10;
    ctx.beginPath();
    ctx.arc(anchor.x, anchor.y, 6, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(anchor.x - arm, anchor.y);
    ctx.lineTo(anchor.x + arm, anchor.y);
    ctx.moveTo(anchor.x, anchor.y - arm);
    ctx.lineTo(anchor.x, anchor.y + arm);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // 3. 浮動座標／鎖點徽章（防溢位）
    const coordText = `(${touchLoupe.sketchPt.x.toFixed(1)}, ${touchLoupe.sketchPt.y.toFixed(1)})`;
    const badgeText = touchLoupe.snapType ? `${coordText} · ${touchLoupe.snapType}` : coordText;
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    const textWidth = ctx.measureText(badgeText).width;
    const padX = 8;
    const badgeW = textWidth + padX * 2;
    const badgeH = 22;
    const rawBadgeX = anchor.x - badgeW / 2;
    const rawBadgeY = anchor.y >= ty ? anchor.y + 14 : anchor.y - badgeH - 12;
    const bx = Math.min(Math.max(8, rawBadgeX), Math.max(8, dimensions.width - badgeW - 8));
    const by = Math.min(Math.max(8, rawBadgeY), Math.max(8, dimensions.height - badgeH - 8));

    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.strokeStyle = touchLoupe.snapType ? '#10b981' : '#38bdf8';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.roundRect(bx, by, badgeW, badgeH, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = touchLoupe.snapType ? '#a7f3d0' : '#f1f5f9';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, bx + badgeW / 2, by + badgeH / 2 + 0.5);
    ctx.restore();
  }
}
