/**
 * SolidWorks 風格草圖圖元幾何參數精確編輯區 (EntityParametersSection)
 * File: FreeWebCad/src/ui/LeftPanel/sketchRelations/EntityParametersSection.tsx
 */

import React, { useState, useEffect } from 'react';
import { Sliders, Check } from 'lucide-react';
import { useSketchStore } from '../../../store/useSketchStore';
import { useUIStore } from '../../../store/useUIStore';
import type {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
} from '../../../types/sketch';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function fmtNum(v: number): string {
  return Number.isFinite(v) ? String(Number(v.toFixed(10))) : '0';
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
  const lastEntityIdRef = React.useRef<string | null>(null);
  const isDirtyRef = React.useRef<boolean>(false);

  useEffect(() => {
    if (!supported) {
      lastEntityIdRef.current = null;
      isDirtyRef.current = false;
      return;
    }
    const entityChanged = lastEntityIdRef.current !== supported.id;
    if (!entityChanged && isDirtyRef.current) {
      return;
    }
    lastEntityIdRef.current = supported.id;
    isDirtyRef.current = false;

    if (supported.type === 'LINE') {
      setFields({
        x1: fmtNum(supported.start.x),
        y1: fmtNum(supported.start.y),
        x2: fmtNum(supported.end.x),
        y2: fmtNum(supported.end.y),
      });
    } else if (supported.type === 'CIRCLE') {
      setFields({
        cx: fmtNum(supported.center.x),
        cy: fmtNum(supported.center.y),
        r: fmtNum(supported.radius),
      });
    } else if (supported.type === 'ARC') {
      setFields({
        cx: fmtNum(supported.center.x),
        cy: fmtNum(supported.center.y),
        r: fmtNum(supported.radius),
        startDeg: fmtNum(supported.startAngle * RAD_TO_DEG),
        endDeg: fmtNum(supported.endAngle * RAD_TO_DEG),
      });
    }
  }, [supported]);

  if (!supported) return null;

  const parseField = (key: string, fallback: number): number => {
    const v = parseFloat(fields[key] ?? '');
    return Number.isFinite(v) ? v : fallback;
  };

  const handleApply = async () => {
    let updates: Partial<SketchEntity> | null = null;
    if (supported.type === 'LINE') {
      updates = {
        start: {
          x: parseField('x1', supported.start.x),
          y: parseField('y1', supported.start.y),
        },
        end: {
          x: parseField('x2', supported.end.x),
          y: parseField('y2', supported.end.y),
        },
      } as Partial<SketchLineEntity>;
    } else if (supported.type === 'CIRCLE') {
      const r = Math.max(1e-4, parseField('r', supported.radius));
      updates = {
        center: {
          x: parseField('cx', supported.center.x),
          y: parseField('cy', supported.center.y),
        },
        radius: r,
      } as Partial<SketchCircleEntity>;
    } else if (supported.type === 'ARC') {
      const r = Math.max(1e-4, parseField('r', supported.radius));
      updates = {
        center: {
          x: parseField('cx', supported.center.x),
          y: parseField('cy', supported.center.y),
        },
        radius: r,
        startAngle: parseField('startDeg', supported.startAngle * RAD_TO_DEG) * DEG_TO_RAD,
        endAngle: parseField('endDeg', supported.endAngle * RAD_TO_DEG) * DEG_TO_RAD,
      } as Partial<SketchArcEntity>;
    }

    if (!updates) return;
    isDirtyRef.current = false;
    pushSketchSnapshot();
    updateEntity(supported.id, updates);
    try {
      await solveSketch();
      setStatusMessage(`已更新圖元幾何參數 (${supported.type})`);
    } catch {
      // solver errors are surfaced via store diagnostics
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleApply();
    }
  };

  const renderInput = (key: string, label: string, testId: string) => (
    <div key={key}>
      <label className="text-[10px] text-slate-400 mb-0.5 block">{label}</label>
      <input
        type="number"
        step="any"
        aria-label={label}
        data-testid={testId}
        value={fields[key] ?? ''}
        onChange={(e) => {
          isDirtyRef.current = true;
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
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-medium"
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
            {renderInput('startDeg', '起始角 (°)', 'entity-param-start-deg')}
            {renderInput('endDeg', '終止角 (°)', 'entity-param-end-deg')}
          </div>
        </div>
      )}
    </div>
  );
};
