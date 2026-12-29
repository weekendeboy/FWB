/**
 * SolidWorks 風格多截面放樣屬性面板 (LoftPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列（支援 Enter / Esc 與 ConfirmationCorner 同步）
 * 2. 操作模式切換：放樣填料 (ADD / AdditiveLoft) ⇄ 放樣除料 (SUBTRACT / SubtractiveLoft)
 * 3. 有序截面清單盒 (Profile Sections Order List)：
 *    - 支援從下拉清單或特徵樹點選加入 2D 草圖 (`SKETCH`) 與參考基準點 (`DATUM_POINT`)
 *    - 提供 ↑ 上移 / ↓ 下移 / ✕ 移除 按鈕精確控制放樣連接順序
 * 4. 放樣選項：直紋曲面 (`Ruled`)、首尾閉環 (`Closed`)、平滑過渡 (`Smoothing`)、實體封閉 (`Solid`) 與合併結果 (`Merge Result`)
 * 5. 即時產生黃色半透明預覽網格 (CADWorker.generateFeaturePreview) 與 S5-5/S5-6 三態幾何診斷回饋
 * 6. 確認套用前執行重算驗證；若失敗或未完成檢查則保留所有截面與導引欄位並反白定位異常項目
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Blend,
  Layers,
  Sliders,
  Plus,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Crosshair,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  FeatureScopeMode,
  HelixCurveFeature,
  LoftEndConstraint,
  LoftFeature,
  LoftGuideCurveRef,
  LoftOperation,
  LoftSectionRef,
  SketchFeature,
  DatumPointFeature,
  FeatureNode,
  SurfaceLoftSectionRef,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type {
  FeatureCheckStatus,
  FeatureValidationDiagnostic,
  TransferableMeshPayload,
} from '../../types/worker-rpc';
import { workerPool } from '../../workers/workerPool';
import { useFeaturePreviewSession } from './useFeaturePreviewSession';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import {
  FeatureScopeSection,
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from './components/FeatureScopeSection';
import {
  LoftGuideAndConstraintSection,
  clampLoftTangencyWeight,
} from './components/LoftGuideAndConstraintSection';
import {
  type CandidateSectionItem,
  type LoftSectionOrderListProps,
  LoftSectionOrderList,
} from './loft/LoftSectionOrderList';
import {
  collectConsumedSketchIds,
  resolveDefaultLoftSections,
} from './loft/loftSectionHelpers';

export {
  type CandidateSectionItem,
  type LoftSectionOrderListProps,
  LoftSectionOrderList,
  collectConsumedSketchIds,
  resolveDefaultLoftSections,
};

export const LOFT_INCOMPLETE_BADGE_LABEL = '未完成檢查（提交前會補做）';

export interface LoftDiagnosticFeedback {
  checkStatus: FeatureCheckStatus;
  failureType?: string;
  displayGuideNumber?: number;
  zeroBasedGuideIndex?: number;
  segmentNumber?: number;
  sectionNumber?: number;
  zeroBasedSectionIndex?: number;
  pathParameter?: number;
  worstDeviationMm?: number;
  holeNumber?: number;
  isCenterlineIssue: boolean;
  isInnerLoopIssue: boolean;
  badgeLabel: string;
  title: string;
  summary: string;
  detail: string;
  incompleteBadgeText: string | null;
  offendingGuideRef?: LoftGuideCurveRef;
  offendingGuideLabel?: string;
  offendingSectionRef?: LoftSectionRef | SurfaceLoftSectionRef;
  offendingSectionLabel?: string;
  offendingFeatureId?: string;
  offendingEdgeRef?: TopoSubShapeRef;
}

export interface FormatLoftDiagnosticContext {
  sections: ReadonlyArray<LoftSectionRef | SurfaceLoftSectionRef>;
  guideCurves: ReadonlyArray<LoftGuideCurveRef>;
  centerlineRef?: LoftGuideCurveRef;
  resolveFeatureName?: (id: string) => string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFeatureCheckStatus(value: unknown): value is FeatureCheckStatus {
  return value === 'PASSED' || value === 'FAILED' || value === 'INCOMPLETE';
}

function isLoftDiagnosticObject(value: unknown): value is FeatureValidationDiagnostic {
  return (
    isRecord(value) &&
    (value.featureType === 'LOFT' || value.featureType === 'SURFACE_LOFT') &&
    (value.mode === 'PREVIEW' || value.mode === 'COMMIT') &&
    isFeatureCheckStatus(value.checkStatus)
  );
}

interface ParsedLoftMetrics {
  guideNumber?: number;
  segmentNumber?: number;
  sectionNumber?: number;
  pathParameter?: number;
  worstDeviationMm?: number;
  holeNumber?: number;
}

function parseLoftMetricsFromText(msg: string): ParsedLoftMetrics {
  const guideMatch = msg.match(/(?:導引線|導引曲線|導引|guide)\s*#?(\d+)/i);
  const guideNumber = guideMatch ? Number(guideMatch[1]) : undefined;

  const segmentMatch = msg.match(/(?:區段|段|segment)\s*#?(\d+)/i);
  const segmentNumber = segmentMatch ? Number(segmentMatch[1]) : undefined;

  const sectionMatch = msg.match(/(?:截面|輪廓|section)\s*#?(\d+)/i);
  const sectionNumber = sectionMatch ? Number(sectionMatch[1]) : undefined;

  const paramMatch = msg.match(/(?:參數\s*t|\bt)\s*=\s*([0-9]+(?:\.[0-9]+)?)/i);
  const pathParameter = paramMatch ? Number(paramMatch[1]) : undefined;

  const devMatch = msg.match(
    /(?:最大偏差|最差偏差|偏差|殘差|最小距離)[^\d+-]*([0-9]+(?:\.[0-9]+)?)\s*mm/i
  );
  const worstDeviationMm = devMatch ? Number(devMatch[1]) : undefined;

  const holeMatch = msg.match(/(?:內孔|內環|孔洞|hole|inner\s*loop)\s*#?(\d+)/i);
  const holeNumber = holeMatch ? Number(holeMatch[1]) : undefined;

  return {
    ...(guideNumber !== undefined && Number.isFinite(guideNumber) ? { guideNumber } : {}),
    ...(segmentNumber !== undefined && Number.isFinite(segmentNumber)
      ? { segmentNumber }
      : {}),
    ...(sectionNumber !== undefined && Number.isFinite(sectionNumber)
      ? { sectionNumber }
      : {}),
    ...(pathParameter !== undefined && Number.isFinite(pathParameter)
      ? { pathParameter }
      : {}),
    ...(worstDeviationMm !== undefined && Number.isFinite(worstDeviationMm)
      ? { worstDeviationMm }
      : {}),
    ...(holeNumber !== undefined && Number.isFinite(holeNumber) ? { holeNumber } : {}),
  };
}

function inferLoftFailureTypeFromText(msg: string): string {
  if (/導引線全長殘差超標|GUIDE_RESIDUAL_EXCEEDED|GUIDE_DEVIATION_EXCEEDED/i.test(msg)) {
    return 'GUIDE_RESIDUAL_EXCEEDED';
  }
  if (/導引線全長殘差驗證未完成|殘差驗證未完成|GUIDE_RESIDUAL_INCOMPLETE/i.test(msg)) {
    return 'GUIDE_RESIDUAL_INCOMPLETE';
  }
  if (/未穿刺|穿刺順序|GUIDE_PIERCING_FAILED|GUIDE_ORDER_INVALID/i.test(msg)) {
    return 'GUIDE_PIERCING_FAILED';
  }
  if (/INVALID_GUIDE_CURVE_REF|導引線.*(?:無效|找不到|不存在)/i.test(msg)) {
    return 'INVALID_GUIDE_CURVE_REF';
  }
  if (
    /內孔|內環|外環|內外環|同心孔|防實心封口|INNER_LOOP|MULTI_LOOP|HOLE_PRESERVATION|HOLLOW_LOFT|CAPPING_BLOCKED/i.test(
      msg
    )
  ) {
    return 'INNER_LOOP_PRESERVATION_FAILED';
  }
  if (/中心線|中心脊線|脊線|CENTERLINE/i.test(msg)) {
    return 'CENTERLINE_CONSTRAINT_FAILED';
  }
  if (/SILENT_DEGRADATION|靜默降級/i.test(msg)) {
    return 'SILENT_DEGRADATION_BLOCKED';
  }
  if (/無縫閉環|閉環|SEAMLESS_CLOSED|CLOSED_LOFT/i.test(msg)) {
    return 'CLOSED_LOFT_FAILED';
  }
  if (/導引線|導引/i.test(msg)) {
    return 'GUIDE_CURVE_FAILED';
  }
  if (/截面|輪廓|基準點/i.test(msg)) {
    return 'SECTION_GEOMETRY_INVALID';
  }
  return 'LOFT_GEOMETRY_FAILED';
}

export function extractLoftValidationDiagnostic(
  source: unknown,
  featureType: 'LOFT' | 'SURFACE_LOFT',
  featureId?: string,
  mode: 'PREVIEW' | 'COMMIT' = 'PREVIEW'
): FeatureValidationDiagnostic | null {
  if (!source) return null;
  if (isLoftDiagnosticObject(source)) {
    return source.featureType === featureType ? source : null;
  }
  if (isRecord(source) && isLoftDiagnosticObject(source.diagnostic)) {
    return source.diagnostic.featureType === featureType ? source.diagnostic : null;
  }

  const msg =
    typeof source === 'string'
      ? source.trim()
      : source instanceof Error
      ? source.message.trim()
      : isRecord(source) && typeof source.message === 'string'
      ? source.message.trim()
      : '';

  if (!msg) return null;

  const isIncomplete =
    /\[INCOMPLETE\]|未完成檢查|殘差驗證未完成|驗證未完成|SKIPPED_GLOBAL_CHECK|INCOMPLETE_VERIFICATION/i.test(
      msg
    );
  const metrics = parseLoftMetricsFromText(msg);
  const failureType = inferLoftFailureTypeFromText(msg);

  return {
    featureId,
    featureType,
    mode,
    checkStatus: isIncomplete ? 'INCOMPLETE' : 'FAILED',
    failureType,
    ...(metrics.guideNumber !== undefined ? { guideIndex: metrics.guideNumber } : {}),
    ...(metrics.segmentNumber !== undefined
      ? { stationIndex: metrics.segmentNumber }
      : metrics.sectionNumber !== undefined
      ? { stationIndex: metrics.sectionNumber }
      : {}),
    ...(metrics.pathParameter !== undefined ? { pathParameter: metrics.pathParameter } : {}),
    ...(metrics.worstDeviationMm !== undefined
      ? { worstDeviation: metrics.worstDeviationMm }
      : {}),
    ...(isIncomplete ? { incompleteReason: msg } : {}),
    reason: msg,
  };
}

function describeGuideRef(
  guide: LoftGuideCurveRef,
  indexZeroBased: number,
  resolveFeatureName?: (id: string) => string | undefined
): string {
  const num = indexZeroBased + 1;
  if (guide.refType === 'SKETCH' && guide.sketchId) {
    return `導引線 #${num}（草圖：${resolveFeatureName?.(guide.sketchId) ?? guide.sketchId}）`;
  }
  if (guide.refType === 'HELIX' && guide.helixId) {
    return `導引線 #${num}（螺旋線：${resolveFeatureName?.(guide.helixId) ?? guide.helixId}）`;
  }
  if (guide.refType === 'EDGES') {
    return `導引線 #${num}（3D 邊線鏈，${guide.edgeRefs?.length ?? 0} 條）`;
  }
  return `導引線 #${num}`;
}

function describeSectionRef(
  sec: LoftSectionRef | SurfaceLoftSectionRef,
  indexZeroBased: number,
  resolveFeatureName?: (id: string) => string | undefined
): string {
  const num = indexZeroBased + 1;
  if (sec.refType === 'SKETCH' && sec.refId) {
    return `截面 #${num}（草圖：${resolveFeatureName?.(sec.refId) ?? sec.refId}）`;
  }
  if (sec.refType === 'DATUM_POINT' && sec.refId) {
    return `截面 #${num}（基準點：${resolveFeatureName?.(sec.refId) ?? sec.refId}）`;
  }
  const edgeCount = 'edgeRefs' in sec ? sec.edgeRefs?.length ?? 0 : 0;
  return `截面 #${num}（邊線鏈，${edgeCount} 條）`;
}

function normalizeGuideIndex(
  diag: FeatureValidationDiagnostic,
  parsed: ParsedLoftMetrics,
  guideCount: number,
  rawText: string
): { displayGuideNumber?: number; zeroBasedGuideIndex?: number } {
  if (diag.guideIndex !== undefined && Number.isFinite(diag.guideIndex)) {
    const rawIdx = Math.trunc(diag.guideIndex);
    if (rawIdx < 0) return {};
    if (rawIdx === 0) {
      return { displayGuideNumber: 1, zeroBasedGuideIndex: 0 };
    }
    const explicitlyMentionsSame1Based =
      new RegExp(`(?:導引線|導引曲線|導引|guide)\\s*#?${rawIdx}(?!\\d)`, 'i').test(rawText) &&
      !/(?:導引線|guide)\s*#0(?!\d)/i.test(rawText);
    const isZeroBasedAdapterFailure =
      diag.failureType === 'INVALID_GUIDE_CURVE_REF' ||
      diag.failureType === 'SILENT_DEGRADATION_BLOCKED' ||
      /(?:導引線|guide)\s*#0(?!\d)/i.test(rawText);
    const isOneBasedPipeline =
      explicitlyMentionsSame1Based ||
      /導引線全長殘差|放樣導引線未穿刺|穿刺順序/i.test(rawText) ||
      (guideCount > 0 && rawIdx === guideCount);

    if (isOneBasedPipeline && !isZeroBasedAdapterFailure) {
      return { displayGuideNumber: rawIdx, zeroBasedGuideIndex: rawIdx - 1 };
    }
    if (isZeroBasedAdapterFailure) {
      return { displayGuideNumber: rawIdx + 1, zeroBasedGuideIndex: rawIdx };
    }
    if (guideCount > 0 && rawIdx >= guideCount) {
      return { displayGuideNumber: rawIdx, zeroBasedGuideIndex: rawIdx - 1 };
    }
    return { displayGuideNumber: rawIdx + 1, zeroBasedGuideIndex: rawIdx };
  }

  if (parsed.guideNumber !== undefined && parsed.guideNumber >= 1) {
    return {
      displayGuideNumber: parsed.guideNumber,
      zeroBasedGuideIndex: parsed.guideNumber - 1,
    };
  }
  return {};
}

export function formatLoftDiagnosticFeedback(
  diag: FeatureValidationDiagnostic | null,
  context: FormatLoftDiagnosticContext
): LoftDiagnosticFeedback | null {
  if (!diag) return null;

  const rawText = (diag.reason ?? diag.incompleteReason ?? '').trim();
  const parsed = parseLoftMetricsFromText(rawText);
  const failureType = diag.failureType ?? (rawText ? inferLoftFailureTypeFromText(rawText) : undefined);

  const { displayGuideNumber, zeroBasedGuideIndex } = normalizeGuideIndex(
    diag,
    parsed,
    context.guideCurves.length,
    rawText
  );

  const isInnerLoopIssue =
    failureType === 'INNER_LOOP_PRESERVATION_FAILED' ||
    /內孔|內環|外環|內外環|同心孔|防實心封口|INNER_LOOP|MULTI_LOOP|HOLE_PRESERVATION|HOLLOW_LOFT|CAPPING/i.test(
      `${failureType ?? ''} ${rawText}`
    );

  const isCenterlineIssue =
    failureType === 'CENTERLINE_CONSTRAINT_FAILED' ||
    /中心線|中心脊線|脊線|CENTERLINE/i.test(`${failureType ?? ''} ${rawText}`);

  const isGuideIssue =
    displayGuideNumber !== undefined ||
    /GUIDE/i.test(failureType ?? '') ||
    /導引線|導引曲線/i.test(rawText);

  const segmentNumber =
    parsed.segmentNumber ??
    (isGuideIssue && diag.stationIndex !== undefined && Number.isFinite(diag.stationIndex)
      ? diag.stationIndex === 0
        ? 1
        : Math.trunc(diag.stationIndex)
      : undefined);

  let sectionNumber = parsed.sectionNumber;
  let zeroBasedSectionIndex: number | undefined;
  if (sectionNumber !== undefined && sectionNumber >= 1) {
    zeroBasedSectionIndex = sectionNumber - 1;
  } else if (
    !isGuideIssue &&
    diag.stationIndex !== undefined &&
    Number.isFinite(diag.stationIndex) &&
    diag.stationIndex >= 0
  ) {
    const rawSec = Math.trunc(diag.stationIndex);
    if (context.sections.length > 0 && rawSec < context.sections.length) {
      zeroBasedSectionIndex = rawSec;
      sectionNumber = rawSec + 1;
    } else if (rawSec >= 1) {
      sectionNumber = rawSec;
      zeroBasedSectionIndex = rawSec - 1;
    }
  }

  const pathParameter = diag.pathParameter ?? parsed.pathParameter;
  const worstDeviationMm = diag.worstDeviation ?? parsed.worstDeviationMm;
  const holeNumber = parsed.holeNumber;

  const offendingGuideRef =
    zeroBasedGuideIndex !== undefined &&
    zeroBasedGuideIndex >= 0 &&
    zeroBasedGuideIndex < context.guideCurves.length
      ? context.guideCurves[zeroBasedGuideIndex]
      : undefined;

  const offendingGuideLabel = offendingGuideRef && zeroBasedGuideIndex !== undefined
    ? describeGuideRef(offendingGuideRef, zeroBasedGuideIndex, context.resolveFeatureName)
    : displayGuideNumber !== undefined
    ? `導引線 #${displayGuideNumber}`
    : undefined;

  const offendingSectionRef =
    zeroBasedSectionIndex !== undefined &&
    zeroBasedSectionIndex >= 0 &&
    zeroBasedSectionIndex < context.sections.length
      ? context.sections[zeroBasedSectionIndex]
      : undefined;

  const offendingSectionLabel =
    offendingSectionRef && zeroBasedSectionIndex !== undefined
      ? describeSectionRef(offendingSectionRef, zeroBasedSectionIndex, context.resolveFeatureName)
      : sectionNumber !== undefined
      ? `截面 #${sectionNumber}`
      : undefined;

  let offendingFeatureId: string | undefined;
  let offendingEdgeRef: TopoSubShapeRef | undefined;

  if (offendingGuideRef) {
    if (offendingGuideRef.refType === 'SKETCH' && offendingGuideRef.sketchId) {
      offendingFeatureId = offendingGuideRef.sketchId;
    } else if (offendingGuideRef.refType === 'HELIX' && offendingGuideRef.helixId) {
      offendingFeatureId = offendingGuideRef.helixId;
    } else if (offendingGuideRef.refType === 'EDGES' && offendingGuideRef.edgeRefs?.[0]) {
      offendingEdgeRef = offendingGuideRef.edgeRefs[0];
    }
  } else if (isCenterlineIssue && context.centerlineRef) {
    if (context.centerlineRef.refType === 'SKETCH' && context.centerlineRef.sketchId) {
      offendingFeatureId = context.centerlineRef.sketchId;
    } else if (context.centerlineRef.refType === 'HELIX' && context.centerlineRef.helixId) {
      offendingFeatureId = context.centerlineRef.helixId;
    } else if (context.centerlineRef.refType === 'EDGES' && context.centerlineRef.edgeRefs?.[0]) {
      offendingEdgeRef = context.centerlineRef.edgeRefs[0];
    }
  } else if (offendingSectionRef) {
    if (
      (offendingSectionRef.refType === 'SKETCH' ||
        offendingSectionRef.refType === 'DATUM_POINT') &&
      offendingSectionRef.refId
    ) {
      offendingFeatureId = offendingSectionRef.refId;
    } else if ('edgeRefs' in offendingSectionRef && offendingSectionRef.edgeRefs?.[0]) {
      offendingEdgeRef = offendingSectionRef.edgeRefs[0];
    }
  }

  if (diag.checkStatus === 'PASSED') {
    const label = diag.featureType === 'SURFACE_LOFT' ? '曲面放樣' : '實體放樣';
    return {
      checkStatus: 'PASSED',
      failureType,
      displayGuideNumber,
      zeroBasedGuideIndex,
      segmentNumber,
      sectionNumber,
      zeroBasedSectionIndex,
      pathParameter,
      worstDeviationMm,
      holeNumber,
      isCenterlineIssue: false,
      isInnerLoopIssue: false,
      badgeLabel: '驗證通過 (PASSED)',
      title: `${label}幾何與導引驗證通過`,
      summary:
        rawText ||
        `${label}已完成截面拓撲、導引殘差與曲面有效性檢查，可安心套用。`,
      detail: rawText || '',
      incompleteBadgeText: null,
    };
  }

  if (diag.checkStatus === 'INCOMPLETE') {
    const locationParts: string[] = [];
    if (offendingGuideLabel) locationParts.push(offendingGuideLabel);
    if (segmentNumber !== undefined) locationParts.push(`區段 #${segmentNumber}`);
    if (offendingSectionLabel) locationParts.push(offendingSectionLabel);
    if (pathParameter !== undefined) locationParts.push(`參數 t=${pathParameter.toFixed(3)}`);

    const incompleteReason =
      diag.incompleteReason ||
      rawText ||
      '預覽階段略過高成本全長導引殘差／全局自交檢查，提交前會補做完整幾何驗證。';

    return {
      checkStatus: 'INCOMPLETE',
      failureType,
      displayGuideNumber,
      zeroBasedGuideIndex,
      segmentNumber,
      sectionNumber,
      zeroBasedSectionIndex,
      pathParameter,
      worstDeviationMm,
      holeNumber,
      isCenterlineIssue,
      isInnerLoopIssue,
      badgeLabel: LOFT_INCOMPLETE_BADGE_LABEL,
      title: locationParts.length > 0
        ? `放樣檢查尚未完成（${locationParts.join('，')}）`
        : '放樣幾何檢查尚未完成（提交前會補做）',
      summary: `${LOFT_INCOMPLETE_BADGE_LABEL}：${incompleteReason}`,
      detail: rawText || incompleteReason,
      incompleteBadgeText: LOFT_INCOMPLETE_BADGE_LABEL,
      offendingGuideRef,
      offendingGuideLabel,
      offendingSectionRef,
      offendingSectionLabel,
      offendingFeatureId,
      offendingEdgeRef,
    };
  }

  // FAILED
  let title = '放樣幾何驗證失敗';
  let summary = '';

  if (isGuideIssue && !isCenterlineIssue && !isInnerLoopIssue) {
    const parts: string[] = [];
    parts.push(offendingGuideLabel ?? '指定導引線');
    if (segmentNumber !== undefined) parts.push(`區段 #${segmentNumber}`);
    if (offendingSectionLabel) parts.push(`交會 ${offendingSectionLabel}`);
    if (pathParameter !== undefined) parts.push(`參數 t=${pathParameter.toFixed(3)}`);
    if (worstDeviationMm !== undefined) {
      parts.push(`最差偏差 ${worstDeviationMm.toFixed(4)} mm`);
    }

    if (failureType === 'GUIDE_PIERCING_FAILED') {
      title = '導引線未穿刺／接觸放樣截面';
      summary = `${parts.join('，')}；導引線必須與所有截面輪廓維持穿刺接觸且依截面順序單調前進。`;
    } else if (failureType === 'INVALID_GUIDE_CURVE_REF') {
      title = '導引線參照無效或找不到曲線';
      summary = `${parts.join('，')}；請確認對應導引草圖、螺旋線或 3D 邊線仍有效且未受抑制。`;
    } else {
      title = '導引線全長殘差偏離超標';
      summary = `${parts.join('，')}；放樣曲面無法在公差內貼合該導引線，請調整導引曲率或增加中間截面。`;
    }
  } else if (isInnerLoopIssue) {
    const targetParts: string[] = [];
    if (offendingSectionLabel) targetParts.push(offendingSectionLabel);
    if (holeNumber !== undefined) targetParts.push(`內環／孔洞 #${holeNumber}`);
    const prefix = targetParts.length > 0 ? `${targetParts.join('，')}：` : '';
    title = '內外環（孔洞）拓撲無法保留';
    summary = `${prefix}各截面之內外環數量、巢狀包覆關係或布林減去條件不一致，系統已拒絕靜默退化為實心封口。`;
  } else if (isCenterlineIssue) {
    const clName = context.centerlineRef
      ? context.centerlineRef.refType === 'SKETCH' && context.centerlineRef.sketchId
        ? context.resolveFeatureName?.(context.centerlineRef.sketchId) ?? context.centerlineRef.sketchId
        : context.centerlineRef.refType === 'HELIX' && context.centerlineRef.helixId
        ? context.resolveFeatureName?.(context.centerlineRef.helixId) ?? context.centerlineRef.helixId
        : '3D 邊線中心脊線'
      : '中心線';
    title = '中心線（脊線）約束無法保留';
    summary = `中心線「${clName}」無法滿足所有截面穿刺／單調性或與目前閉環／約束設定衝突，系統已拒絕靜默退化。`;
  } else if (failureType === 'SILENT_DEGRADATION_BLOCKED') {
    title = '進階放樣約束無法滿足（已阻斷靜默降級）';
    summary =
      rawText ||
      '放樣無法同時滿足目前導引線、中心線或端面相切／曲率約束，系統已保留原欄位供修正。';
  } else if (failureType === 'CLOSED_LOFT_FAILED') {
    title = '首尾閉環放樣無法封閉';
    summary =
      rawText ||
      '首尾閉環或無縫週期放樣產生接縫反摺／退化，請檢查至少 3 個截面方向與排列順序。';
  } else {
    title = offendingSectionLabel
      ? `放樣截面異常（${offendingSectionLabel}）`
      : '放樣幾何建構失敗';
    summary =
      rawText ||
      '無法完成放樣，請確認相鄰截面未重疊共面、輪廓方向一致且導引條件相容。';
  }

  return {
    checkStatus: 'FAILED',
    failureType,
    displayGuideNumber,
    zeroBasedGuideIndex,
    segmentNumber,
    sectionNumber,
    zeroBasedSectionIndex,
    pathParameter,
    worstDeviationMm,
    holeNumber,
    isCenterlineIssue,
    isInnerLoopIssue,
    badgeLabel: '檢查失敗 (FAILED)',
    title,
    summary,
    detail: rawText || summary,
    incompleteBadgeText: null,
    offendingGuideRef,
    offendingGuideLabel,
    offendingSectionRef,
    offendingSectionLabel,
    offendingFeatureId,
    offendingEdgeRef,
  };
}

export const LoftPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
    previewMeshPayload,
    featureErrors,
    select,
    setHoveredSubShape,
    addFeature,
    updateFeature,
    removeFeature,
    consumeSketchFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is LoftFeature => f.id === editingFeatureId && f.type === 'LOFT'
    );
  }, [editingFeatureId, document]);

  const activeBodyFeatures = useMemo<FeatureNode[]>(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features ?? [];
  }, [document]);

  const featureNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of activeBodyFeatures) {
      map.set(f.id, f.name);
    }
    return map;
  }, [activeBodyFeatures]);

  const availableSketches = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is SketchFeature => f.type === 'SKETCH' && !f.isSuppressed
    );
  }, [activeBodyFeatures]);

  const availableDatumPoints = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter(
      (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && !f.isSuppressed
    );
  }, [document]);

  const availableHelices = useMemo(
    () =>
      activeBodyFeatures.filter(
        (f): f is HelixCurveFeature => f.type === 'HELIX' && !f.isSuppressed
      ),
    [activeBodyFeatures]
  );

  const allCandidates = useMemo<CandidateSectionItem[]>(() => {
    const items: CandidateSectionItem[] = [];
    for (const sk of availableSketches) {
      items.push({
        refType: 'SKETCH',
        refId: sk.id,
        name: sk.name,
        detail: `${Object.keys(sk.entities).length} 圖元`,
      });
    }
    for (const dpt of availableDatumPoints) {
      items.push({
        refType: 'DATUM_POINT',
        refId: dpt.id,
        name: dpt.name,
        detail: `(${dpt.position.x.toFixed(1)}, ${dpt.position.y.toFixed(1)}, ${dpt.position.z.toFixed(1)})`,
      });
    }
    return items;
  }, [availableSketches, availableDatumPoints]);

  const candidateById = useMemo(() => {
    const map = new Map<string, CandidateSectionItem>();
    for (const item of allCandidates) {
      map.set(item.refId, item);
    }
    return map;
  }, [allCandidates]);

  const initialOperation: LoftOperation =
    editingFeature?.operation ??
    (activePropertyManager?.data?.operation === 'SUBTRACT' ? 'SUBTRACT' : 'ADD');

  const initialSections = useMemo<LoftSectionRef[]>(() => {
    if (editingFeature) {
      return editingFeature.sections.map((s) => ({ ...s }));
    }
    return resolveDefaultLoftSections(
      activeBodyFeatures,
      availableSketches,
      candidateById,
      selectedIds
    );
  }, [editingFeature, activeBodyFeatures, availableSketches, candidateById, selectedIds]);

  const [operation, setOperation] = useState<LoftOperation>(initialOperation);
  const [sections, setSections] = useState<LoftSectionRef[]>(initialSections);
  const [pickerValue, setPickerValue] = useState<string>('');
  const [isSolid, setIsSolid] = useState<boolean>(editingFeature?.isSolid !== false);
  const [isRuled, setIsRuled] = useState<boolean>(Boolean(editingFeature?.isRuled));
  const [isClosed, setIsClosed] = useState<boolean>(Boolean(editingFeature?.isClosed));
  const [seamlessClosed, setSeamlessClosed] = useState<boolean>(
    () => editingFeature?.seamlessClosed !== false
  );
  const [useSmoothing, setUseSmoothing] = useState<boolean>(Boolean(editingFeature?.useSmoothing));
  const [mergeSolids, setMergeSolids] = useState<boolean>(editingFeature?.mergeSolids !== false);
  const [guideCurves, setGuideCurves] = useState<LoftGuideCurveRef[]>(() =>
    editingFeature?.guideCurves ? editingFeature.guideCurves.map((g) => ({ ...g })) : []
  );
  const [centerlineRef, setCenterlineRef] = useState<LoftGuideCurveRef | undefined>(
    () => editingFeature?.centerlineRef
  );
  const [startConstraint, setStartConstraint] = useState<LoftEndConstraint>(
    () =>
      editingFeature?.startConstraint ?? {
        type: 'NONE',
        weight: 1.0,
      }
  );
  const [endConstraint, setEndConstraint] = useState<LoftEndConstraint>(
    () =>
      editingFeature?.endConstraint ?? {
        type: 'NONE',
        weight: 1.0,
      }
  );
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    editingFeature?.scopeMode ?? getDefaultScopeMode(initialOperation === 'ADD')
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );
  const [localErrorMessage, setLocalErrorMessage] = useState<string | null>(null);
  const [runtimeDiagnostic, setRuntimeDiagnostic] =
    useState<FeatureValidationDiagnostic | null>(null);

  const lastSelectedIdsKeyRef = useRef<string>(selectedIds.join(','));
  const pendingCommitFeatureIdRef = useRef<string | null>(null);

  // 卸載時清除預覽網格與暫時高亮
  useEffect(() => {
    return () => {
      setPreviewMeshPayload(null);
      setHoveredSubShape(null);
    };
  }, [setPreviewMeshPayload, setHoveredSubShape]);

  // 編輯既有特徵時回填所有欄位
  useEffect(() => {
    if (!editingFeature) return;
    setOperation(editingFeature.operation);
    setSections(editingFeature.sections.map((s) => ({ ...s })));
    setIsSolid(editingFeature.isSolid !== false);
    setIsRuled(Boolean(editingFeature.isRuled));
    setIsClosed(Boolean(editingFeature.isClosed));
    setSeamlessClosed(editingFeature.seamlessClosed !== false);
    setUseSmoothing(Boolean(editingFeature.useSmoothing));
    setMergeSolids(editingFeature.mergeSolids !== false);
    setGuideCurves(
      editingFeature.guideCurves ? editingFeature.guideCurves.map((g) => ({ ...g })) : []
    );
    setCenterlineRef(editingFeature.centerlineRef);
    setStartConstraint(
      editingFeature.startConstraint ?? { type: 'NONE', weight: 1.0 }
    );
    setEndConstraint(
      editingFeature.endConstraint ?? { type: 'NONE', weight: 1.0 }
    );
    setScopeMode(
      editingFeature.scopeMode ??
        getDefaultScopeMode(editingFeature.operation === 'ADD')
    );
    setTargetSolidKeys(
      editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
    );
  }, [editingFeature]);

  // 未編輯模式切換建立類型時同步 operation
  useEffect(() => {
    if (editingFeature) return;
    const op = activePropertyManager?.data?.operation;
    if (op === 'ADD' || op === 'SUBTRACT') {
      setOperation(op);
      setScopeMode((prev) =>
        prev === 'SELECTED_BODIES' ? prev : getDefaultScopeMode(op === 'ADD')
      );
    }
  }, [editingFeature, activePropertyManager?.data?.operation]);

  // 監聽特徵樹/視埠點選草圖或基準點，自動加入有序截面清單
  useEffect(() => {
    const key = selectedIds.join(',');
    if (key === lastSelectedIdsKeyRef.current) return;
    lastSelectedIdsKeyRef.current = key;

    const latestId = selectedIds[selectedIds.length - 1];
    if (!latestId) return;
    const cand = candidateById.get(latestId);
    if (!cand) return;

    setSections((prev) => {
      if (prev.some((s) => s.refId === cand.refId)) return prev;
      return [...prev, { refType: cand.refType, refId: cand.refId }];
    });
  }, [selectedIds, candidateById]);

  const middleDatumPointError = useMemo(() => {
    for (let i = 1; i < sections.length - 1; i++) {
      if (sections[i].refType === 'DATUM_POINT') {
        const name = candidateById.get(sections[i].refId)?.name ?? sections[i].refId;
        return `基準點「${name}」僅可位於放樣首段或末段，請調整截面順序`;
      }
    }
    return null;
  }, [sections, candidateById]);

  const activeDiagnostic = useMemo<FeatureValidationDiagnostic | null>(() => {
    if (runtimeDiagnostic) return runtimeDiagnostic;
    const injectedDiag = extractLoftValidationDiagnostic(
      activePropertyManager?.data?.diagnostic,
      'LOFT',
      editingFeatureId,
      'COMMIT'
    );
    if (injectedDiag) return injectedDiag;

    const previewDiag = extractLoftValidationDiagnostic(
      previewMeshPayload?.previewDiagnostic,
      'LOFT',
      editingFeatureId,
      'PREVIEW'
    );
    if (previewDiag) return previewDiag;

    const trackedId = editingFeatureId ?? pendingCommitFeatureIdRef.current ?? undefined;
    if (trackedId && featureErrors[trackedId]) {
      return extractLoftValidationDiagnostic(
        featureErrors[trackedId],
        'LOFT',
        trackedId,
        'COMMIT'
      );
    }
    return null;
  }, [
    runtimeDiagnostic,
    activePropertyManager?.data?.diagnostic,
    previewMeshPayload?.previewDiagnostic,
    editingFeatureId,
    featureErrors,
  ]);

  const diagnosticFeedback = useMemo<LoftDiagnosticFeedback | null>(
    () =>
      formatLoftDiagnosticFeedback(activeDiagnostic, {
        sections,
        guideCurves,
        centerlineRef,
        resolveFeatureName: (id) => featureNameById.get(id),
      }),
    [activeDiagnostic, sections, guideCurves, centerlineRef, featureNameById]
  );

  // 高亮定位異常導引線、中心線或截面（絕不修改現有截面清單）
  const highlightOffendingTarget = useCallback(
    (fb: LoftDiagnosticFeedback | null) => {
      if (!fb || fb.checkStatus === 'PASSED') return;
      if (fb.offendingEdgeRef) {
        setHoveredSubShape(fb.offendingEdgeRef);
      }
      if (fb.offendingFeatureId) {
        // 先同步 lastSelectedIdsKeyRef，避免 selectedIds effect 把高亮特徵重複加入 sections
        lastSelectedIdsKeyRef.current = fb.offendingFeatureId;
        select(fb.offendingFeatureId);
      }
    },
    [select, setHoveredSubShape]
  );

  const lastAutoHighlightKeyRef = useRef<string>('');
  useEffect(() => {
    if (!diagnosticFeedback || diagnosticFeedback.checkStatus === 'PASSED') {
      lastAutoHighlightKeyRef.current = '';
      return;
    }
    const key = [
      diagnosticFeedback.checkStatus,
      diagnosticFeedback.failureType ?? '',
      diagnosticFeedback.offendingFeatureId ?? '',
      diagnosticFeedback.offendingEdgeRef?.persistentId ?? '',
    ].join('|');
    if (!key || key === lastAutoHighlightKeyRef.current) return;
    lastAutoHighlightKeyRef.current = key;
    if (diagnosticFeedback.offendingEdgeRef || diagnosticFeedback.offendingFeatureId) {
      highlightOffendingTarget(diagnosticFeedback);
    }
  }, [diagnosticFeedback, highlightOffendingTarget]);

  const remainingCandidates = useMemo(() => {
    const usedIds = new Set(sections.map((s) => s.refId));
    return allCandidates.filter((c) => !usedIds.has(c.refId));
  }, [allCandidates, sections]);

  const handleAddSectionById = (refId: string) => {
    if (!refId) return;
    const cand = candidateById.get(refId);
    if (!cand) return;
    setSections((prev) => {
      if (prev.some((s) => s.refId === cand.refId)) return prev;
      return [...prev, { refType: cand.refType, refId: cand.refId }];
    });
    setPickerValue('');
  };

  const handleMoveSection = (index: number, delta: -1 | 1) => {
    setSections((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const temp = next[index];
      next[index] = next[target];
      next[target] = temp;
      return next;
    });
  };

  const handleRemoveSection = (index: number) => {
    setSections((prev) => prev.filter((_, idx) => idx !== index));
  };

  const buildLoftPayload = (id: string, name: string): LoftFeature => ({
    id,
    name,
    type: 'LOFT',
    isVisible: true,
    isSuppressed: false,
    operation,
    sections: sections.map((s) => ({ ...s })),
    isSolid: operation === 'SUBTRACT' ? true : isSolid,
    isRuled,
    isClosed: isClosed && sections.length >= 3,
    seamlessClosed: isClosed && sections.length >= 3 ? seamlessClosed : undefined,
    useSmoothing,
    mergeSolids: operation === 'ADD' ? mergeSolids : undefined,
    guideCurves: guideCurves.length > 0 ? guideCurves.map((g) => ({ ...g })) : undefined,
    centerlineRef,
    startConstraint:
      startConstraint.type !== 'NONE'
        ? { ...startConstraint, weight: clampLoftTangencyWeight(startConstraint.weight) }
        : undefined,
    endConstraint:
      endConstraint.type !== 'NONE'
        ? { ...endConstraint, weight: clampLoftTangencyWeight(endConstraint.weight) }
        : undefined,
    ...buildFeatureScopeFields(
      operation === 'ADD',
      operation === 'ADD' ? mergeSolids : undefined,
      scopeMode,
      targetSolidKeys
    ),
  });

  const previewSession = useFeaturePreviewSession();

  // 即時產生黃色半透明放樣預覽網格與三態診斷（統一走防抖 + 搶佔取消 + 過期結果防護）
  useEffect(() => {
    if (!document || sections.length < 2) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      setLocalErrorMessage(null);
      setRuntimeDiagnostic(null);
      return;
    }

    if (middleDatumPointError) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      setLocalErrorMessage(middleDatumPointError);
      setRuntimeDiagnostic({
        featureId: editingFeatureId,
        featureType: 'LOFT',
        mode: 'PREVIEW',
        checkStatus: 'FAILED',
        failureType: 'SECTION_GEOMETRY_INVALID',
        reason: middleDatumPointError,
      });
      return;
    }

    return previewSession.schedule(
      document,
      () =>
        buildLoftPayload(
          editingFeatureId ?? `loft-preview-${Date.now()}`,
          editingFeature ? editingFeature.name : '放樣預覽'
        ),
      {
        debounceMs: 150,
        onResult: (payload: TransferableMeshPayload | null) => {
          if (payload) {
            setPreviewMeshPayload(payload);
            setLocalErrorMessage(null);
            const structuredDiag = extractLoftValidationDiagnostic(
              payload.previewDiagnostic,
              'LOFT',
              editingFeatureId,
              'PREVIEW'
            );
            setRuntimeDiagnostic(structuredDiag);
          } else {
            const msg = '無法產生放樣預覽，請確認相鄰截面未重疊共面且皆為合法封閉輪廓';
            setPreviewMeshPayload(null);
            setLocalErrorMessage(msg);
            setRuntimeDiagnostic(
              extractLoftValidationDiagnostic(msg, 'LOFT', editingFeatureId, 'PREVIEW')
            );
          }
        },
        onError: (err: unknown) => {
          const diag = extractLoftValidationDiagnostic(
            err,
            'LOFT',
            editingFeatureId,
            'PREVIEW'
          );
          setRuntimeDiagnostic(diag);
          setLocalErrorMessage(
            diag?.reason ?? (err instanceof Error ? err.message : String(err))
          );
          setPreviewMeshPayload(null);
        },
      }
    );
  }, [
    document,
    editingFeatureId,
    editingFeature,
    operation,
    sections,
    isSolid,
    isRuled,
    isClosed,
    seamlessClosed,
    useSmoothing,
    mergeSolids,
    guideCurves,
    centerlineRef,
    startConstraint,
    endConstraint,
    scopeMode,
    targetSolidKeys,
    middleDatumPointError,
    previewSession,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) {
      closePropertyManager();
      return;
    }

    if (sections.length < 2) {
      const msg = '請至少加入 2 個有序截面（草圖或首尾基準點）以執行放樣';
      setLocalErrorMessage(msg);
      setRuntimeDiagnostic(
        extractLoftValidationDiagnostic(msg, 'LOFT', editingFeatureId, 'COMMIT')
      );
      setStatusMessage(msg);
      return;
    }

    if (middleDatumPointError) {
      setLocalErrorMessage(middleDatumPointError);
      setRuntimeDiagnostic(
        extractLoftValidationDiagnostic(
          middleDatumPointError,
          'LOFT',
          editingFeatureId,
          'COMMIT'
        )
      );
      setStatusMessage(middleDatumPointError);
      return;
    }

    previewSession.beginCommit();

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const prefix = operation === 'SUBTRACT' ? '放樣除料' : '放樣填料';

    let targetFeatureId: string;
    let targetFeatureName: string;

    if (editingFeatureId && editingFeature) {
      targetFeatureId = editingFeatureId;
      targetFeatureName = editingFeature.name;
      const updated = buildLoftPayload(editingFeatureId, editingFeature.name);
      updateFeature(editingFeatureId, updated);
    } else if (pendingCommitFeatureIdRef.current) {
      targetFeatureId = pendingCommitFeatureIdRef.current;
      const existingPending = activeBody?.features.find((f) => f.id === targetFeatureId);
      targetFeatureName = existingPending?.name ?? `${prefix}1`;
      const updated = buildLoftPayload(targetFeatureId, targetFeatureName);
      updateFeature(targetFeatureId, updated);
    } else {
      const loftCount =
        (activeBody?.features.filter((f) => f.type === 'LOFT').length ?? 0) + 1;
      targetFeatureId = `loft-${Date.now()}`;
      targetFeatureName = `${prefix}${loftCount}`;
      const newLoft = buildLoftPayload(targetFeatureId, targetFeatureName);
      pendingCommitFeatureIdRef.current = targetFeatureId;
      addFeature(newLoft);
    }

    try {
      await recomputeDocument();
      const latestState = useCadStore.getState();
      let metaDiag: FeatureValidationDiagnostic | null = null;
      try {
        const cadWorker = workerPool.getCADWorker();
        if (typeof cadWorker.getLastRecomputeMetadata === 'function') {
          const meta = await cadWorker.getLastRecomputeMetadata();
          const candidate = meta?.featureDiagnostics?.[targetFeatureId];
          if (candidate && candidate.featureType === 'LOFT') {
            metaDiag = candidate;
          }
        }
      } catch {
        // 忽略無 metadata 查詢能力之測試環境
      }

      const featureErr = latestState.featureErrors[targetFeatureId];
      const featureStatus = latestState.featureStatuses[targetFeatureId];
      const commitDiag =
        metaDiag ??
        (featureErr
          ? extractLoftValidationDiagnostic(featureErr, 'LOFT', targetFeatureId, 'COMMIT')
          : null);

      if (
        featureErr ||
        featureStatus === 'FAILED' ||
        (commitDiag && commitDiag.checkStatus !== 'PASSED')
      ) {
        const resolvedDiag: FeatureValidationDiagnostic =
          commitDiag ?? {
            featureId: targetFeatureId,
            featureType: 'LOFT',
            mode: 'COMMIT',
            checkStatus: 'FAILED',
            failureType: 'LOFT_GEOMETRY_FAILED',
            reason: featureErr ?? '放樣提交驗證未通過，請檢視截面順序與導引設定',
          };
        setRuntimeDiagnostic(resolvedDiag);
        setLocalErrorMessage(resolvedDiag.reason ?? featureErr ?? null);
        const formatted = formatLoftDiagnosticFeedback(resolvedDiag, {
          sections,
          guideCurves,
          centerlineRef,
          resolveFeatureName: (id) => featureNameById.get(id),
        });
        setStatusMessage(formatted?.summary ?? resolvedDiag.reason ?? '放樣驗證未通過');
        // 保留面板開啟與原有截面／導引欄位供使用者修正
        previewSession.endCommit();
        return;
      }

      // 驗證通過：消費被放樣引用之草圖並關閉面板
      for (const sec of sections) {
        if (sec.refType === 'SKETCH') {
          consumeSketchFeature(sec.refId);
        }
      }
      pendingCommitFeatureIdRef.current = null;
      setRuntimeDiagnostic(null);
      setLocalErrorMessage(null);
      closePropertyManager();
      setStatusMessage(
        editingFeature
          ? `已更新放樣特徵「${targetFeatureName}」`
          : `已建立${prefix}「${targetFeatureName}」`
      );
    } catch (err) {
      const diag = extractLoftValidationDiagnostic(err, 'LOFT', targetFeatureId, 'COMMIT');
      setRuntimeDiagnostic(diag);
      setLocalErrorMessage(diag?.reason ?? (err instanceof Error ? err.message : String(err)));
      setStatusMessage(diag?.reason ?? '放樣驗證失敗，已保留原欄位');
      previewSession.endCommit();
    }
  };

  const handleCancel = () => {
    if (pendingCommitFeatureIdRef.current && !editingFeature) {
      removeFeature(pendingCommitFeatureIdRef.current);
      pendingCommitFeatureIdRef.current = null;
      void recomputeDocument();
    }
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
    setHoveredSubShape(null);
    closePropertyManager();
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

  const hasSectionIssue =
    diagnosticFeedback !== null &&
    diagnosticFeedback.checkStatus !== 'PASSED' &&
    (diagnosticFeedback.zeroBasedSectionIndex !== undefined ||
      diagnosticFeedback.isInnerLoopIssue);

  const hasGuideOrCenterlineIssue =
    diagnosticFeedback !== null &&
    diagnosticFeedback.checkStatus !== 'PASSED' &&
    (diagnosticFeedback.displayGuideNumber !== undefined ||
      diagnosticFeedback.isCenterlineIssue);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={
          activePropertyManager?.title ||
          (operation === 'SUBTRACT' ? '放樣除料 (Loft Cut)' : '放樣填料 (Loft Boss)')
        }
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="loft-pm-confirm"
        cancelTestId="loft-pm-cancel"
        icon={
          <Blend
            className={`w-3.5 h-3.5 ${
              operation === 'SUBTRACT' ? 'text-rose-400' : 'text-amber-300'
            }`}
          />
        }
      />

      <div className="p-3 space-y-3">
        {/* S5-5 / S5-6 三態幾何診斷回饋卡片（置頂立即顯示） */}
        {diagnosticFeedback ? (
          <div
            data-testid="loft-diagnostic-banner"
            data-check-status={diagnosticFeedback.checkStatus}
            className={`p-2.5 rounded border text-[11px] space-y-1.5 ${
              diagnosticFeedback.checkStatus === 'PASSED'
                ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                : diagnosticFeedback.checkStatus === 'INCOMPLETE'
                ? 'bg-amber-950/60 border-amber-500/50 text-amber-200'
                : 'bg-rose-950/65 border-rose-500/50 text-rose-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold">
                {diagnosticFeedback.checkStatus === 'PASSED' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                ) : diagnosticFeedback.checkStatus === 'INCOMPLETE' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                )}
                <span>{diagnosticFeedback.title}</span>
              </div>
              <span
                data-testid={
                  diagnosticFeedback.checkStatus === 'INCOMPLETE'
                    ? 'loft-incomplete-badge'
                    : 'loft-status-badge'
                }
                className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                  diagnosticFeedback.checkStatus === 'PASSED'
                    ? 'bg-emerald-900/60 border-emerald-400/50 text-emerald-200'
                    : diagnosticFeedback.checkStatus === 'INCOMPLETE'
                    ? 'bg-amber-900/70 border-amber-400/60 text-amber-100'
                    : 'bg-rose-900/70 border-rose-400/60 text-rose-100'
                }`}
              >
                {diagnosticFeedback.badgeLabel}
              </span>
            </div>

            <div className="leading-snug">{diagnosticFeedback.summary}</div>

            {diagnosticFeedback.detail &&
              diagnosticFeedback.detail !== diagnosticFeedback.summary && (
                <div className="text-[10px] opacity-85 leading-snug border-t border-current/20 pt-1">
                  原始診斷：{diagnosticFeedback.detail}
                </div>
              )}

            {diagnosticFeedback.checkStatus !== 'PASSED' && (
              <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px] opacity-90">
                <span>已保留原截面與導引欄位，請修正後重新預覽或套用。</span>
                {(diagnosticFeedback.offendingFeatureId ||
                  diagnosticFeedback.offendingEdgeRef) && (
                  <button
                    type="button"
                    data-testid="loft-diagnostic-highlight-btn"
                    onClick={() => highlightOffendingTarget(diagnosticFeedback)}
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 border border-current/40"
                  >
                    <Crosshair className="w-3 h-3" />
                    定位高亮
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          localErrorMessage && (
            <div className="flex items-start gap-1.5 p-2 rounded bg-rose-950/60 border border-rose-500/40 text-[11px] text-rose-300">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
              <span className="leading-snug">{localErrorMessage}</span>
            </div>
          )
        )}

        {/* 操作模式切換 (AdditiveLoft vs SubtractiveLoft) */}
        <div className="grid grid-cols-2 gap-1.5 bg-slate-900 p-1 rounded border border-slate-750">
          <button
            type="button"
            onClick={() => setOperation('ADD')}
            className={`py-1.5 rounded text-[11px] font-medium transition-colors ${
              operation === 'ADD'
                ? 'bg-amber-600/30 border border-amber-500/60 text-amber-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            放樣填料 (Add)
          </button>
          <button
            type="button"
            onClick={() => setOperation('SUBTRACT')}
            className={`py-1.5 rounded text-[11px] font-medium transition-colors ${
              operation === 'SUBTRACT'
                ? 'bg-rose-600/30 border border-rose-500/60 text-rose-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            放樣除料 (Cut)
          </button>
        </div>

        {/* 有序截面清單盒 (Profile Sections Order List) */}
        <div
          className={`rounded p-2.5 bg-slate-800/80 space-y-2 border transition-colors ${
            hasSectionIssue
              ? diagnosticFeedback?.checkStatus === 'INCOMPLETE'
                ? 'border-amber-400/80 ring-1 ring-amber-400/40'
                : 'border-rose-500/80 ring-1 ring-rose-500/40'
              : 'border-blue-500/60'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              輪廓截面順序 (Profile Sections)
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {sections.length} 個截面
            </span>
          </div>

          {hasSectionIssue && diagnosticFeedback && (
            <div
              data-testid="loft-offending-section-highlight"
              className={`flex items-center justify-between gap-2 px-2 py-1 rounded text-[10px] border ${
                diagnosticFeedback.checkStatus === 'INCOMPLETE'
                  ? 'bg-amber-950/60 border-amber-500/50 text-amber-200'
                  : 'bg-rose-950/70 border-rose-500/60 text-rose-200'
              }`}
            >
              <span className="leading-snug">
                {diagnosticFeedback.offendingSectionLabel
                  ? `異常定位：${diagnosticFeedback.offendingSectionLabel}`
                  : '異常定位：內外環／截面拓撲不相容'}
                {diagnosticFeedback.holeNumber !== undefined
                  ? `（內環 #${diagnosticFeedback.holeNumber}）`
                  : ''}
              </span>
              {(diagnosticFeedback.offendingFeatureId ||
                diagnosticFeedback.offendingEdgeRef) && (
                <button
                  type="button"
                  onClick={() => highlightOffendingTarget(diagnosticFeedback)}
                  className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 border border-current/40 text-[10px]"
                >
                  <Crosshair className="w-3 h-3" />
                  高亮定位
                </button>
              )}
            </div>
          )}

          {/* 截面順序列表 */}
          <div
            data-testid="loft-sections-list"
            className="min-h-[68px] max-h-44 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1"
          >
            <LoftSectionOrderList
              sections={sections}
              candidateById={candidateById}
              onMoveSection={handleMoveSection}
              onRemoveSection={handleRemoveSection}
            />
          </div>

          {/* 新增截面選取器 */}
          {allCandidates.length === 0 ? (
            <div className="text-[11px] text-amber-400/90 italic p-1.5 bg-amber-950/30 rounded border border-amber-500/30">
              尚無可用草圖或基準點，請先在不同基準面建立至少 2 張封閉截面草圖。
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="加入放樣截面"
                value={pickerValue}
                onChange={(e) => {
                  const val = e.target.value;
                  setPickerValue(val);
                  if (val) {
                    handleAddSectionById(val);
                  }
                }}
                disabled={remainingCandidates.length === 0}
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500 disabled:opacity-50"
              >
                <option value="">
                  {remainingCandidates.length === 0
                    ? '-- 所有可用截面均已加入 --'
                    : '-- 點選加入草圖或基準點 --'}
                </option>
                {remainingCandidates.map((cand) => (
                  <option key={cand.refId} value={cand.refId}>
                    [{cand.refType === 'DATUM_POINT' ? '基準點' : '草圖'}] {cand.name} ({cand.detail})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!pickerValue}
                onClick={() => handleAddSectionById(pickerValue)}
                className="p-1.5 rounded bg-blue-600/80 hover:bg-blue-500 text-white disabled:opacity-40 disabled:cursor-not-allowed"
                title="加入選取截面"
                aria-label="加入選取截面"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="text-[10px] text-slate-400 leading-relaxed">
            提示：亦可直接點擊左側特徵樹中的草圖或基準點加入順序清單；基準點僅可置於首段或末段。
          </div>
        </div>

        {/* 放樣過渡與曲面選項 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            放樣曲面與封閉選項 (Options)
          </div>

          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isRuled}
              onChange={(e) => setIsRuled(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
            />
            <span>直紋曲面 (Ruled Surface)</span>
          </label>

          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isClosed}
              disabled={sections.length < 3}
              onChange={(e) => setIsClosed(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0 disabled:opacity-40"
            />
            <span className={sections.length < 3 ? 'text-slate-500' : ''}>
              首尾閉環 (Closed Loop{sections.length < 3 ? '，需 ≥ 3 截面' : ''})
            </span>
          </label>

          {isClosed && sections.length >= 3 && (
            <label className="flex items-center space-x-2 text-[11px] font-medium text-cyan-200 cursor-pointer pl-4">
              <input
                type="checkbox"
                data-testid="loft-seamless-closed"
                checked={seamlessClosed}
                onChange={(e) => setSeamlessClosed(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
              />
              <span>無縫週期閉環 (Seamless Closed)</span>
            </label>
          )}

          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={useSmoothing}
              onChange={(e) => setUseSmoothing(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
            />
            <span>平滑過渡 (Smoothing)</span>
          </label>

          {operation === 'ADD' && (
            <>
              <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isSolid}
                  onChange={(e) => setIsSolid(e.target.checked)}
                  className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
                />
                <span>生成封閉實體 (Create Solid)</span>
              </label>

              <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mergeSolids}
                  onChange={(e) => setMergeSolids(e.target.checked)}
                  className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
                />
                <span>合併結果 (Merge Result)</span>
              </label>
              {!mergeSolids && (
                <div className="text-[10px] text-amber-300/90 pl-5">
                  將保留獨立多本體複合形體，不與上游實體執行布林聯集。
                </div>
              )}
            </>
          )}
        </div>

        {/* 多導引線、中心脊線與首尾相切約束（含異常反白定位提示） */}
        <div
          className={
            hasGuideOrCenterlineIssue
              ? `rounded p-1 -m-1 transition-colors border ${
                  diagnosticFeedback?.checkStatus === 'INCOMPLETE'
                    ? 'border-amber-400/80 bg-amber-950/20'
                    : 'border-rose-500/80 bg-rose-950/20'
                }`
              : undefined
          }
        >
          {hasGuideOrCenterlineIssue && diagnosticFeedback && (
            <div
              data-testid="loft-offending-guide-highlight"
              className={`mb-2 flex items-center justify-between gap-2 px-2 py-1.5 rounded text-[10px] border ${
                diagnosticFeedback.checkStatus === 'INCOMPLETE'
                  ? 'bg-amber-950/70 border-amber-500/50 text-amber-200'
                  : 'bg-rose-950/75 border-rose-500/60 text-rose-200'
              }`}
            >
              <span className="leading-snug">
                {diagnosticFeedback.isCenterlineIssue
                  ? '異常定位：中心脊線約束衝突'
                  : `異常定位：${diagnosticFeedback.offendingGuideLabel ?? '導引線'}`}
                {diagnosticFeedback.segmentNumber !== undefined
                  ? ` · 區段 #${diagnosticFeedback.segmentNumber}`
                  : ''}
                {diagnosticFeedback.worstDeviationMm !== undefined
                  ? ` · 最差偏差 ${diagnosticFeedback.worstDeviationMm.toFixed(4)} mm`
                  : ''}
              </span>
              {(diagnosticFeedback.offendingFeatureId ||
                diagnosticFeedback.offendingEdgeRef) && (
                <button
                  type="button"
                  onClick={() => highlightOffendingTarget(diagnosticFeedback)}
                  className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 border border-current/40 text-[10px]"
                >
                  <Crosshair className="w-3 h-3" />
                  高亮定位
                </button>
              )}
            </div>
          )}

          <LoftGuideAndConstraintSection
            availableSketches={availableSketches}
            availableHelices={availableHelices}
            guideCurves={guideCurves}
            onGuideCurvesChange={setGuideCurves}
            centerlineRef={centerlineRef}
            onCenterlineChange={setCenterlineRef}
            startConstraint={startConstraint}
            onStartConstraintChange={setStartConstraint}
            endConstraint={endConstraint}
            onEndConstraintChange={setEndConstraint}
          />
        </div>

        {/* 特徵範圍 (Feature Scope) */}
        <FeatureScopeSection
          isAdditive={operation === 'ADD'}
          mergeSolids={operation === 'ADD' ? mergeSolids : undefined}
          scopeMode={scopeMode}
          onScopeModeChange={setScopeMode}
          targetSolidKeys={targetSolidKeys}
          onTargetSolidKeysChange={setTargetSolidKeys}
        />
      </div>
    </div>
  );
};
