/**
 * 3D 陣列與鏡射專用輔助常數與函式 (pattern3dUtils)
 * File: FreeWebCad/src/ui/LeftPanel/pattern3d/pattern3dUtils.ts
 */

import { Vector3D } from '../../../types/math';
import { TopoSubShapeRef } from '../../../types/tnp';
import {
  FeatureScopeMode,
  LinearPatternFeature,
  CircularPatternFeature,
  MirroredFeature,
} from '../../../types/features';

export type Pattern3DType = 'LINEAR_PATTERN' | 'CIRCULAR_PATTERN' | 'MIRRORED';
export type AxisPreset = 'X' | 'Y' | 'Z';
export type PickTarget = 'DIR1' | 'DIR2' | 'CIRC_AXIS' | 'MIRROR_FACE';

export function presetToVector(preset: AxisPreset): Vector3D {
  if (preset === 'X') return { x: 1, y: 0, z: 0 };
  if (preset === 'Y') return { x: 0, y: 1, z: 0 };
  return { x: 0, y: 0, z: 1 };
}

export function inferAxisPresetAndReverse(
  dir: Vector3D | undefined,
  explicitReversed?: boolean
): { preset: AxisPreset; isReversed: boolean } {
  const d = dir ?? { x: 1, y: 0, z: 0 };
  let preset: AxisPreset = 'X';
  let dominant = d.x;
  if (Math.abs(d.y) > Math.abs(dominant) && Math.abs(d.y) >= Math.abs(d.z)) {
    preset = 'Y';
    dominant = d.y;
  } else if (Math.abs(d.z) > Math.abs(d.x) && Math.abs(d.z) > Math.abs(d.y)) {
    preset = 'Z';
    dominant = d.z;
  }
  const isReversed = explicitReversed !== undefined ? explicitReversed : dominant < 0;
  return { preset, isReversed };
}

export function formatSubShapeRefLabel(ref: string | TopoSubShapeRef | null | undefined): string {
  if (!ref) return '';
  if (typeof ref === 'string') {
    if (ref === 'axis-x') return 'X 軸';
    if (ref === 'axis-y') return 'Y 軸';
    if (ref === 'axis-z') return 'Z 軸';
    return ref;
  }
  if (ref.subType === 'FACE') {
    return `3D 表面: ${ref.sourceFeatureId} (#${ref.localIndex})`;
  }
  if (ref.persistentId && !ref.persistentId.includes(':Edge:')) {
    return `草圖直線: ${ref.persistentId}`;
  }
  return `3D 邊線: ${ref.sourceFeatureId} (#${ref.localIndex})`;
}

export function parseSkippedInstances(text: string): string[] {
  const parts = text
    .split(/[;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && /^\d+(?:,\d+)?$/.test(s));
  return Array.from(new Set(parts));
}

export interface PatternFeatureBuildOptions {
  id: string;
  name: string;
  patternType: Pattern3DType;
  effectiveSourceFeatureIds: string[];
  mergeSolids: boolean;
  baseLinearDirection1: Vector3D;
  linearDirectionRef: string | TopoSubShapeRef | null;
  linearIsReversed: boolean;
  linearCount: number;
  parsedLinearSpacing: number;
  enableDirection2: boolean;
  baseLinearDirection2: Vector3D;
  linearDirection2Ref: string | TopoSubShapeRef | null;
  linearCount2: number;
  parsedLinearSpacing2: number;
  linearIsReversed2: boolean;
  parsedSkippedInstances: string[];
  circularAxisRef: string;
  circularAxisSubShapeRef: TopoSubShapeRef | null;
  circularIsReversed: boolean;
  circularCount: number;
  parsedCircularAngle: number;
  circularIsEqualSpacing: boolean;
  mirrorFaceRef: TopoSubShapeRef | null;
  mirrorPlanePreset: string;
  bodyScopeMode?: FeatureScopeMode;
  targetSolidKeys?: string[];
}

export function buildPatternFeature(
  opts: PatternFeatureBuildOptions
): LinearPatternFeature | CircularPatternFeature | MirroredFeature {
  const scopePatch =
    opts.bodyScopeMode &&
    opts.bodyScopeMode !== 'ALL_BODIES' &&
    (opts.effectiveSourceFeatureIds.length === 0 || opts.mergeSolids !== false)
      ? {
          scopeMode: opts.bodyScopeMode,
          targetSolidKeys:
            opts.bodyScopeMode === 'SELECTED_BODIES' ? [...(opts.targetSolidKeys ?? [])] : undefined,
        }
      : {};

  if (opts.patternType === 'LINEAR_PATTERN') {
    return {
      id: opts.id,
      name: opts.name,
      type: 'LINEAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: opts.effectiveSourceFeatureIds,
      direction: opts.baseLinearDirection1,
      directionRef: opts.linearDirectionRef ?? undefined,
      isReversed: opts.linearIsReversed,
      count: Math.max(1, opts.linearCount),
      spacing: opts.parsedLinearSpacing,
      ...(opts.enableDirection2
        ? {
            direction2: opts.baseLinearDirection2,
            direction2Ref: opts.linearDirection2Ref ?? undefined,
            count2: Math.max(1, opts.linearCount2),
            spacing2: opts.parsedLinearSpacing2,
            isReversed2: opts.linearIsReversed2,
          }
        : {}),
      skippedInstances: opts.parsedSkippedInstances,
      mergeSolids: opts.mergeSolids,
      ...scopePatch,
    };
  }

  if (opts.patternType === 'CIRCULAR_PATTERN') {
    return {
      id: opts.id,
      name: opts.name,
      type: 'CIRCULAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: opts.effectiveSourceFeatureIds,
      axisRef: opts.circularAxisRef,
      axisSubShapeRef: opts.circularAxisSubShapeRef ?? undefined,
      isReversed: opts.circularIsReversed,
      count: Math.max(1, opts.circularCount),
      totalAngle: opts.parsedCircularAngle,
      isEqualSpacing: opts.circularIsEqualSpacing,
      skippedInstances: opts.parsedSkippedInstances,
      mergeSolids: opts.mergeSolids,
      ...scopePatch,
    };
  }

  return {
    id: opts.id,
    name: opts.name,
    type: 'MIRRORED',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: opts.effectiveSourceFeatureIds,
    mirrorPlaneRef: opts.mirrorFaceRef ?? opts.mirrorPlanePreset,
    mergeSolids: opts.mergeSolids,
    ...scopePatch,
  };
}
