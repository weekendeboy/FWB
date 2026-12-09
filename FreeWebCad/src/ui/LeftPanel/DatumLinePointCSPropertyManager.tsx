/**
 * SolidWorks 風格參考基準幾何屬性面板 (DatumLinePointCSPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DatumLinePointCSPropertyManager.tsx
 *
 * 支援三大工程參考幾何：
 * 1. 基準軸 (DATUM_LINE)：TWO_POINTS / TWO_PLANES / CYLINDER_AXIS / POINT_NORMAL / EDGE
 * 2. 基準點 (DATUM_POINT)：COORDINATES / CENTER_OF_MASS / ON_CURVE_RATIO / THREE_PLANES / MIDPOINT
 * 3. 局部座標系 (COORDINATE_SYSTEM)：ORIGIN_AXES / OFFSET_EULER
 */

import React from 'react';
import {
  AlertCircle,
  MoveDiagonal,
  Crosshair,
  Compass,
} from 'lucide-react';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import { useDatumLinePointCSController } from './datumLinePointCS/useDatumLinePointCSController';
import { DatumLineSection } from './datumLinePointCS/DatumLineSection';
import { DatumPointSection } from './datumLinePointCS/DatumPointSection';
import { CoordinateSystemSection } from './datumLinePointCS/CoordinateSystemSection';

export const DatumLinePointCSPropertyManager: React.FC = () => {
  const ctrl = useDatumLinePointCSController();
  const { headerTitle, handleConfirm, handleCancel, editingFeatureId, setCategory, category, previewError } = ctrl;

  const headerIcon =
    category === 'DATUM_LINE' ? (
      <MoveDiagonal className="w-4 h-4 text-amber-400" />
    ) : category === 'DATUM_POINT' ? (
      <Crosshair className="w-4 h-4 text-amber-300" />
    ) : (
      <Compass className="w-4 h-4 text-emerald-400" />
    );

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={headerTitle}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="datum-geo-confirm-btn"
        cancelTestId="datum-geo-cancel-btn"
        icon={headerIcon}
      />

      <div className="p-3 space-y-3">
        {/* 類型切換頁籤（建立模式時顯示） */}
        {!editingFeatureId && (
          <div className="grid grid-cols-3 gap-1 p-0.5 bg-slate-900 rounded border border-slate-750">
            {(
              [
                { id: 'DATUM_LINE', label: '基準軸' },
                { id: 'DATUM_POINT', label: '基準點' },
                { id: 'COORDINATE_SYSTEM', label: '座標系' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`datum-tab-${tab.id}`}
                onClick={() => setCategory(tab.id)}
                className={`py-1.5 rounded text-[11px] font-medium transition-colors ${
                  category === tab.id
                    ? 'bg-amber-600 text-white shadow'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {previewError && (
          <div className="p-2 rounded bg-rose-950/50 border border-rose-500/40 text-rose-300 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{previewError}</span>
          </div>
        )}

        <DatumLineSection ctrl={ctrl} />
        <DatumPointSection ctrl={ctrl} />
        <CoordinateSystemSection ctrl={ctrl} />
      </div>
    </div>
  );
};
