/**
 * SolidWorks 風格草圖圖元幾何參數精確編輯區 (EntityParametersSection)
 * File: FreeWebCad/src/ui/LeftPanel/sketchRelations/EntityParametersSection.tsx
 */

import React, { useState, useEffect } from 'react';
import { Sliders, Check, AlertTriangle } from 'lucide-react';
import { useSketchStore } from '../../../store/useSketchStore';
import { useUIStore } from '../../../store/useUIStore';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { CadNumberInput } from '../components/CadNumberInput';
import type {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
} from '../../../types/sketch';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const LINEAR_EPS = 0.05;
const ANGLE_EPS_DEG = 0.25;

function fmtNum(v: number): string {
  return Number.isFinite(v) ? String(Number(v.toFixed(2))) : '0';
}

export interface AtomicEntityParamValidation {
  ok: boolean;
  updates?: Partial<SketchEntity>;
  expected?: Record<string, number>;
  errorMessage?: string;
}

/**
 * 原子化驗證草圖圖元幾何參數欄位（支援算式），任一欄位無效即整批拒絕並回報具體欄位名稱。
 */
export function validateEntityParamFields(
  entity: SketchLineEntity | SketchArcEntity | SketchCircleEntity,
  fields: Record<string, string>
): AtomicEntityParamValidation {
  const parseRequired = (
    key: string,
    label: string,
    unit: 'mm' | 'deg' = 'mm'
  ): { ok: true; value: number } | { ok: false; label: string } => {
    const raw = (fields[key] ?? '').trim();
    if (!raw) return { ok: false, label };
    const parsed = parseMathExpression(raw, unit);
    if (!parsed.success || !Number.isFinite(parsed.value)) {
      return { ok: false, label };
    }
    return { ok: true, value: parsed.value };
  };

  if (entity.type === 'LINE') {
    const rX1 = parseRequired('x1', '起點 X');
    const rY1 = parseRequired('y1', '起點 Y');
    const rX2 = parseRequired('x2', '終點 X');
    const rY2 = parseRequired('y2', '終點 Y');
    const bad = [rX1, rY1, rX2, rY2].filter((r) => !r.ok).map((r) => (r as { ok: false; label: string }).label);
    if (bad.length > 0) {
      return { ok: false, errorMessage: `數值格式無效，未套用：${bad.join('、')}` };
    }
    const x1 = (rX1 as { ok: true; value: number }).value;
    const y1 = (rY1 as { ok: true; value: number }).value;
    const x2 = (rX2 as { ok: true; value: number }).value;
    const y2 = (rY2 as { ok: true; value: number }).value;
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-4) {
      return { ok: false, errorMessage: '起點與終點不可重合（線段長度須大於 0），未套用任何欄位' };
    }
    return {
      ok: true,
      updates: { start: { x: x1, y: y1 }, end: { x: x2, y: y2 } } as Partial<SketchLineEntity>,
      expected: { x1, y1, x2, y2 },
    };
  }

  if (entity.type === 'CIRCLE') {
    const rCx = parseRequired('cx', '圓心 X');
    const rCy = parseRequired('cy', '圓心 Y');
    const rRad = parseRequired('r', '半徑 R');
    const bad = [rCx, rCy, rRad].filter((r) => !r.ok).map((r) => (r as { ok: false; label: string }).label);
    if (bad.length > 0) {
      return { ok: false, errorMessage: `數值格式無效，未套用：${bad.join('、')}` };
    }
    const cx = (rCx as { ok: true; value: number }).value;
    const cy = (rCy as { ok: true; value: number }).value;
    const r = (rRad as { ok: true; value: number }).value;
    if (r <= 1e-4) {
      return { ok: false, errorMessage: '半徑 R 必須大於 0，未套用任何欄位' };
    }
    return {
      ok: true,
      updates: { center: { x: cx, y: cy }, radius: r } as Partial<SketchCircleEntity>,
      expected: { cx, cy, r },
    };
  }

  const rCx = parseRequired('cx', '圓心 X');
  const rCy = parseRequired('cy', '圓心 Y');
  const rRad = parseRequired('r', '半徑 R');
  const rS = parseRequired('startDeg', '起始角', 'deg');
  const rE = parseRequired('endDeg', '終止角', 'deg');
  const bad = [rCx, rCy, rRad, rS, rE]
    .filter((r) => !r.ok)
    .map((r) => (r as { ok: false; label: string }).label);
  if (bad.length > 0) {
    return { ok: false, errorMessage: `數值格式無效，未套用：${bad.join('、')}` };
  }
  const cx = (rCx as { ok: true; value: number }).value;
  const cy = (rCy as { ok: true; value: number }).value;
  const r = (rRad as { ok: true; value: number }).value;
  const startDeg = (rS as { ok: true; value: number }).value;
  const endDeg = (rE as { ok: true; value: number }).value;
  if (r <= 1e-4) {
    return { ok: false, errorMessage: '圓弧半徑 R 必須大於 0，未套用任何欄位' };
  }
  if (Math.abs(endDeg - startDeg) < 1e-3) {
    return { ok: false, errorMessage: '圓弧起始角與終止角不可相同，未套用任何欄位' };
  }
  return {
    ok: true,
    updates: {
      center: { x: cx, y: cy },
      radius: r,
      startAngle: startDeg * DEG_TO_RAD,
      endAngle: endDeg * DEG_TO_RAD,
    } as Partial<SketchArcEntity>,
    expected: { cx, cy, r, startDeg, endDeg },
  };
}

function buildFieldsFromEntity(
  entity: SketchLineEntity | SketchArcEntity | SketchCircleEntity
): Record<string, string> {
  if (entity.type === 'LINE') {
    return {
      x1: fmtNum(entity.start.x),
      y1: fmtNum(entity.start.y),
      x2: fmtNum(entity.end.x),
      y2: fmtNum(entity.end.y),
    };
  }
  if (entity.type === 'CIRCLE') {
    return {
      cx: fmtNum(entity.center.x),
      cy: fmtNum(entity.center.y),
      r: fmtNum(entity.radius),
    };
  }
  return {
    cx: fmtNum(entity.center.x),
    cy: fmtNum(entity.center.y),
    r: fmtNum(entity.radius),
    startDeg: fmtNum(entity.startAngle * RAD_TO_DEG),
    endDeg: fmtNum(entity.endAngle * RAD_TO_DEG),
  };
}

function detectDivergedFields(
  solved: SketchLineEntity | SketchArcEntity | SketchCircleEntity,
  expected: Record<string, number>
): string[] {
  const diverged: string[] = [];
  if (solved.type === 'LINE') {
    if (Math.abs(solved.start.x - expected.x1) > LINEAR_EPS) diverged.push('起點 X');
    if (Math.abs(solved.start.y - expected.y1) > LINEAR_EPS) diverged.push('起點 Y');
    if (Math.abs(solved.end.x - expected.x2) > LINEAR_EPS) diverged.push('終點 X');
    if (Math.abs(solved.end.y - expected.y2) > LINEAR_EPS) diverged.push('終點 Y');
  } else if (solved.type === 'CIRCLE') {
    if (Math.abs(solved.center.x - expected.cx) > LINEAR_EPS) diverged.push('圓心 X');
    if (Math.abs(solved.center.y - expected.cy) > LINEAR_EPS) diverged.push('圓心 Y');
    if (Math.abs(solved.radius - expected.r) > LINEAR_EPS) diverged.push('半徑 R');
  } else if (solved.type === 'ARC') {
    if (Math.abs(solved.center.x - expected.cx) > LINEAR_EPS) diverged.push('圓心 X');
    if (Math.abs(solved.center.y - expected.cy) > LINEAR_EPS) diverged.push('圓心 Y');
    if (Math.abs(solved.radius - expected.r) > LINEAR_EPS) diverged.push('半徑 R');
    if (Math.abs(solved.startAngle * RAD_TO_DEG - expected.startDeg) > ANGLE_EPS_DEG) {
      diverged.push('起始角');
    }
    if (Math.abs(solved.endAngle * RAD_TO_DEG - expected.endDeg) > ANGLE_EPS_DEG) {
      diverged.push('終止角');
    }
  }
  return diverged;
}

export const EntityParametersSection: React.FC = () => {
  const entities = useSketchStore((s) => s.entities);
  const selectedEntityIds = useSketchStore((s) => s.selectedEntityIds);
  const updateEntity = useSketchStore((s) => s.updateEntity);
  const pushSketchSnapshot = useSketchStore((s) => s.pushSketchSnapshot);
  const solveSketch = useSketchStore((s) => s.solveSketch);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);

  const selectedEntity =
    selectedEntityIds.length === 1 ? entities[selectedEntityIds[0]] : undefined;
  const supported =
    selectedEntity &&
    (selectedEntity.type === 'LINE' ||
      selectedEntity.type === 'ARC' ||
      selectedEntity.type === 'CIRCLE')
      ? (selectedEntity as SketchLineEntity | SketchArcEntity | SketchCircleEntity)
      : null;

  const [fields, setFields] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'warning'; text: string } | null>(
    null
  );
  const lastEntityIdRef = React.useRef<string | null>(null);
  const isDirtyRef = React.useRef<boolean>(false);

  useEffect(() => {
    if (!supported) {
      lastEntityIdRef.current = null;
      isDirtyRef.current = false;
      setFeedback(null);
      return;
    }
    const entityChanged = lastEntityIdRef.current !== supported.id;
    if (!entityChanged && isDirtyRef.current) {
      return;
    }
    lastEntityIdRef.current = supported.id;
    isDirtyRef.current = false;
    if (entityChanged) {
      setFeedback(null);
    }
    setFields(buildFieldsFromEntity(supported));
  }, [supported]);

  if (!supported) return null;

  const handleApply = async () => {
    const validation = validateEntityParamFields(supported, fields);
    if (!validation.ok || !validation.updates || !validation.expected) {
      const msg = validation.errorMessage ?? '參數驗證失敗，未套用變更';
      setFeedback({ kind: 'error', text: msg });
      setStatusMessage(msg, { severity: 'warning', lockMs: 2800 });
      return;
    }

    setFeedback(null);
    isDirtyRef.current = false;
    pushSketchSnapshot();
    updateEntity(supported.id, validation.updates);

    try {
      await solveSketch();
      const postEntity = useSketchStore.getState().entities[supported.id] as
        | SketchLineEntity
        | SketchArcEntity
        | SketchCircleEntity
        | undefined;
      if (postEntity) {
        setFields(buildFieldsFromEntity(postEntity));
        const diverged = detectDivergedFields(postEntity, validation.expected);
        if (diverged.length > 0) {
          const warnMsg = `受既有約束限制，以下欄位被求解器拉回：${diverged.join('、')}（請先解除衝突約束或直接編輯尺寸）`;
          setFeedback({ kind: 'warning', text: warnMsg });
          setStatusMessage(warnMsg, { severity: 'warning', lockMs: 3200 });
          return;
        }
      }
      setStatusMessage(`已原子套用全部幾何參數 (${supported.type})`);
    } catch {
      const errMsg = '幾何求解失敗，請檢查約束是否衝突或改編既有尺寸';
      setFeedback({ kind: 'error', text: errMsg });
      setStatusMessage(errMsg, { severity: 'error', lockMs: 3200 });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleApply();
    }
  };

  const renderInput = (key: string, label: string, testId: string, unit: string = 'mm') => (
    <div key={key}>
      <label className="text-[10px] text-slate-400 mb-0.5 block">{label}</label>
      <CadNumberInput
        type="text"
        aria-label={label}
        data-testid={testId}
        keypadLabel={label}
        keypadUnit={unit}
        value={fields[key] ?? ''}
        onChange={(e) => {
          isDirtyRef.current = true;
          if (feedback) setFeedback(null);
          setFields((prev) => ({ ...prev, [key]: e.target.value }));
        }}
        onKeyDown={handleKeyDown}
        className="w-full bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 font-mono text-[11px] focus:outline-none focus:border-blue-500"
      />
    </div>
  );

  return (
    <div
      data-testid="sketch-entity-params-card"
      className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2"
    >
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
        <span className="flex items-center gap-1.5">
          <Sliders className="w-3.5 h-3.5 text-sky-400" />
          幾何參數 (Parameters)
        </span>
        <button
          type="button"
          data-testid="entity-param-apply"
          onClick={() => void handleApply()}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-medium cursor-pointer"
        >
          <Check className="w-3 h-3" />
          套用參數
        </button>
      </div>

      {supported.type === 'LINE' && (
        <div className="grid grid-cols-2 gap-1.5">
          {renderInput('x1', '起點 X', 'entity-param-x1')}
          {renderInput('y1', '起點 Y', 'entity-param-y1')}
          {renderInput('x2', '終點 X', 'entity-param-x2')}
          {renderInput('y2', '終點 Y', 'entity-param-y2')}
        </div>
      )}

      {supported.type === 'CIRCLE' && (
        <div className="grid grid-cols-3 gap-1.5">
          {renderInput('cx', '圓心 X', 'entity-param-cx')}
          {renderInput('cy', '圓心 Y', 'entity-param-cy')}
          {renderInput('r', '半徑 R', 'entity-param-r')}
        </div>
      )}

      {supported.type === 'ARC' && (
        <div className="space-y-1.5">
          <div className="grid grid-cols-3 gap-1.5">
            {renderInput('cx', '圓心 X', 'entity-param-cx')}
            {renderInput('cy', '圓心 Y', 'entity-param-cy')}
            {renderInput('r', '半徑 R', 'entity-param-r')}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {renderInput('startDeg', '起始角 (°)', 'entity-param-start-deg', 'deg')}
            {renderInput('endDeg', '終止角 (°)', 'entity-param-end-deg', 'deg')}
          </div>
        </div>
      )}

      {feedback && (
        <div
          data-testid="entity-param-feedback"
          className={`flex items-start gap-1.5 rounded px-2 py-1.5 text-[10px] leading-snug border ${
            feedback.kind === 'error'
              ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
              : 'bg-amber-950/60 border-amber-500/40 text-amber-200'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{feedback.text}</span>
        </div>
      )}
    </div>
  );
};
