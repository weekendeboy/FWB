/**
 * SolidWorks 風格多導引線、中心脊線與首尾相切約束共用區塊
 * File: FreeWebCad/src/ui/LeftPanel/components/LoftGuideAndConstraintSection.tsx
 *
 * 共用於 LoftPropertyManager.tsx 與 SurfaceLoftPropertyManager.tsx：
 * - 多導引線 (guideCurves: SKETCH / HELIX / EDGES)
 * - 中心脊線 (centerlineRef)
 * - 首端 / 尾端相切約束 (NONE / NORMAL_TO_PROFILE / DIRECTION_VECTOR / TANGENT_TO_FACE / CURVATURE_TO_FACE)
 * - 安全夾限權重滑桿 [0.6, 2.5]
 */

import React, { useState } from 'react';
import { Plus, Trash2, Sliders } from 'lucide-react';
import { useCadStore } from '../../../store/useCadStore';
import { useUIStore } from '../../../store/useUIStore';
import type {
  FeatureNode,
  HelixCurveFeature,
  LoftEndConstraint,
  LoftGuideCurveRef,
  LoftTangencyType,
  SketchFeature,
} from '../../../types/features';

export const LOFT_WEIGHT_MIN = 0.6;
export const LOFT_WEIGHT_MAX = 2.5;

export function clampLoftTangencyWeight(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Number(Math.max(LOFT_WEIGHT_MIN, Math.min(LOFT_WEIGHT_MAX, value)).toFixed(2));
}

export interface LoftGuideAndConstraintSectionProps {
  availableSketches: SketchFeature[];
  availableHelices: HelixCurveFeature[];
  upstreamFeatures?: FeatureNode[];
  guideCurves: LoftGuideCurveRef[];
  onGuideCurvesChange: (next: LoftGuideCurveRef[]) => void;
  centerlineRef: LoftGuideCurveRef | undefined;
  onCenterlineChange: (next: LoftGuideCurveRef | undefined) => void;
  startConstraint: LoftEndConstraint;
  onStartConstraintChange: (next: LoftEndConstraint) => void;
  endConstraint: LoftEndConstraint;
  onEndConstraintChange: (next: LoftEndConstraint) => void;
}

const TANGENCY_LABELS: Array<{ value: LoftTangencyType; label: string }> = [
  { value: 'NONE', label: '無約束 (None)' },
  { value: 'NORMAL_TO_PROFILE', label: '垂直於輪廓 (Normal to Profile)' },
  { value: 'DIRECTION_VECTOR', label: '指定方向向量 (Direction Vector)' },
  { value: 'TANGENT_TO_FACE', label: '與相鄰面相切 (Tangent to Face)' },
  { value: 'CURVATURE_TO_FACE', label: '與相鄰面曲率連續 (G2)' },
];

export const LoftGuideAndConstraintSection: React.FC<
  LoftGuideAndConstraintSectionProps
> = ({
  availableSketches,
  availableHelices,
  guideCurves,
  onGuideCurvesChange,
  centerlineRef,
  onCenterlineChange,
  startConstraint,
  onStartConstraintChange,
  endConstraint,
  onEndConstraintChange,
}) => {
  const { selectedSubShapes, setSelectionMode } = useCadStore();
  const { setStatusMessage } = useUIStore();
  const [guidePicker, setGuidePicker] = useState<string>('');

  const handleAddGuide = () => {
    if (!guidePicker) return;
    if (guidePicker === '__EDGES__') {
      const edges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
      if (edges.length === 0) {
        setStatusMessage('請先在 3D 視埠點選邊線 (EDGE) 作為導引線');
        return;
      }
      onGuideCurvesChange([
        ...guideCurves,
        {
          id: `guide-${Date.now()}`,
          refType: 'EDGES',
          edgeRefs: edges.map((e) => ({ ...e })),
        },
      ]);
      setGuidePicker('');
      return;
    }

    const [kind, id] = guidePicker.split(':');
    if (kind === 'SKETCH') {
      onGuideCurvesChange([
        ...guideCurves,
        { id: `guide-${Date.now()}`, refType: 'SKETCH', sketchId: id },
      ]);
    } else if (kind === 'HELIX') {
      onGuideCurvesChange([
        ...guideCurves,
        { id: `guide-${Date.now()}`, refType: 'HELIX', helixId: id },
      ]);
    }
    setGuidePicker('');
  };

  const renderConstraintEditor = (
    side: 'start' | 'end',
    title: string,
    constraint: LoftEndConstraint,
    onChange: (next: LoftEndConstraint) => void
  ) => {
    const needsVector = constraint.type === 'DIRECTION_VECTOR';
    const needsSupportFace =
      constraint.type === 'TANGENT_TO_FACE' || constraint.type === 'CURVATURE_TO_FACE';
    const vec = constraint.directionVector ?? { x: 0, y: 1, z: 0 };

    return (
      <div
        data-testid={`loft-${side}-constraint-card`}
        className="p-2 rounded bg-slate-900/90 border border-slate-700/80 space-y-1.5"
      >
        <div className="text-[10px] font-semibold text-slate-300">{title}</div>
        <select
          aria-label={title}
          data-testid={`loft-${side}-constraint-type`}
          value={constraint.type}
          onChange={(e) =>
            onChange({
              ...constraint,
              type: e.target.value as LoftTangencyType,
              weight: clampLoftTangencyWeight(constraint.weight),
            })
          }
          className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-100"
        >
          {TANGENCY_LABELS.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>

        {constraint.type !== 'NONE' && (
          <>
            <div className="space-y-0.5 pt-0.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>相切影響權重 [0.60 - 2.50]</span>
                <span
                  data-testid={`loft-${side}-weight-value`}
                  className="font-mono text-cyan-300"
                >
                  {clampLoftTangencyWeight(constraint.weight).toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={LOFT_WEIGHT_MIN}
                max={LOFT_WEIGHT_MAX}
                step={0.05}
                aria-label={`${title} 權重`}
                data-testid={`loft-${side}-weight-slider`}
                value={clampLoftTangencyWeight(constraint.weight)}
                onChange={(e) =>
                  onChange({
                    ...constraint,
                    weight: clampLoftTangencyWeight(parseFloat(e.target.value)),
                  })
                }
                className="w-full accent-cyan-500"
              />
            </div>

            {needsVector && (
              <div className="grid grid-cols-3 gap-1">
                {(['x', 'y', 'z'] as const).map((axis) => (
                  <input
                    key={axis}
                    type="number"
                    step="0.1"
                    aria-label={`${title} 方向 ${axis.toUpperCase()}`}
                    value={vec[axis]}
                    onChange={(e) =>
                      onChange({
                        ...constraint,
                        directionVector: {
                          ...vec,
                          [axis]: parseFloat(e.target.value) || 0,
                        },
                      })
                    }
                    className="bg-slate-800 border border-slate-700 rounded px-1.5 py-0.5 font-mono text-[10px]"
                  />
                ))}
              </div>
            )}

            {needsSupportFace && (
              <div className="flex items-center justify-between text-[10px] pt-0.5">
                <span className="text-slate-400">
                  支撐面：{constraint.supportFaceRefs?.length ?? 0} 張
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectionMode('FACE');
                    const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
                    if (faces.length > 0) {
                      onChange({
                        ...constraint,
                        supportFaceRefs: faces.map((f) => ({ ...f })),
                      });
                    } else {
                      setStatusMessage('請先於視埠點選相鄰支撐面 (FACE)');
                    }
                  }}
                  className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-600 text-cyan-300 hover:bg-slate-700"
                >
                  綁定已選面
                </button>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <>
      {/* 多導引線與中心脊線 */}
      <div
        data-testid="loft-guides-section"
        className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
      >
        <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
          <span>導引線與中心脊線 (Guides & Centerline)</span>
          <span className="text-[10px] text-cyan-400">{guideCurves.length} 條導引</span>
        </div>

        <div className="space-y-1 max-h-24 overflow-y-auto">
          {guideCurves.map((g, idx) => (
            <div
              key={g.id}
              data-testid={`loft-guide-item-${idx}`}
              className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[10px] text-cyan-200"
            >
              <span>
                導引 #{idx + 1}:{' '}
                {g.refType === 'SKETCH'
                  ? availableSketches.find((s) => s.id === g.sketchId)?.name ?? g.sketchId
                  : g.refType === 'HELIX'
                  ? availableHelices.find((h) => h.id === g.helixId)?.name ?? g.helixId
                  : `${g.edgeRefs?.length ?? 0} 條邊線`}
              </span>
              <button
                type="button"
                onClick={() =>
                  onGuideCurvesChange(guideCurves.filter((item) => item.id !== g.id))
                }
                className="text-slate-500 hover:text-rose-400"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <select
            aria-label="加入放樣導引線"
            value={guidePicker}
            onChange={(e) => setGuidePicker(e.target.value)}
            className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px]"
          >
            <option value="">-- 加入導引線 (草圖/螺旋線/視埠邊線) --</option>
            {availableSketches.map((sk) => (
              <option key={sk.id} value={`SKETCH:${sk.id}`}>
                [草圖] {sk.name}
              </option>
            ))}
            {availableHelices.map((hx) => (
              <option key={hx.id} value={`HELIX:${hx.id}`}>
                [螺旋線] {hx.name}
              </option>
            ))}
            <option value="__EDGES__">[視埠已選邊線]</option>
          </select>
          <button
            type="button"
            disabled={!guidePicker}
            onClick={handleAddGuide}
            className="p-1.5 rounded bg-cyan-600/80 hover:bg-cyan-500 text-white disabled:opacity-40"
            aria-label="新增導引線"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div>
          <label className="block text-[10px] text-slate-400 mb-0.5">
            中心脊線 (Centerline，選填)
          </label>
          <select
            aria-label="放樣中心脊線"
            data-testid="loft-centerline-select"
            value={centerlineRef?.sketchId ?? centerlineRef?.helixId ?? ''}
            onChange={(e) => {
              const val = e.target.value;
              if (!val) {
                onCenterlineChange(undefined);
                return;
              }
              if (availableHelices.some((h) => h.id === val)) {
                onCenterlineChange({
                  id: `center-${val}`,
                  refType: 'HELIX',
                  helixId: val,
                });
              } else {
                onCenterlineChange({
                  id: `center-${val}`,
                  refType: 'SKETCH',
                  sketchId: val,
                });
              }
            }}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px]"
          >
            <option value="">-- 不指定中心脊線 --</option>
            {availableSketches.map((sk) => (
              <option key={sk.id} value={sk.id}>
                [草圖] {sk.name}
              </option>
            ))}
            {availableHelices.map((hx) => (
              <option key={hx.id} value={hx.id}>
                [螺旋線] {hx.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 首尾相切約束與權重夾限 */}
      <div
        data-testid="loft-constraints-section"
        className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
      >
        <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
          <Sliders className="w-3.5 h-3.5 text-cyan-400" />
          <span>起終截面相切約束 (Start / End Constraints)</span>
        </div>
        {renderConstraintEditor(
          'start',
          '起始約束 (Start Constraint)',
          startConstraint,
          onStartConstraintChange
        )}
        {renderConstraintEditor(
          'end',
          '終止約束 (End Constraint)',
          endConstraint,
          onEndConstraintChange
        )}
      </div>
    </>
  );
};
