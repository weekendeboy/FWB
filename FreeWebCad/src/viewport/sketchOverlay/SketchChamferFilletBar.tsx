/**
 * 2D 草圖倒角／圓角浮動參數條 (SketchChamferFilletBar)
 * File: FreeWebCad/src/viewport/sketchOverlay/SketchChamferFilletBar.tsx
 *
 * 當草圖工具切換為 CHAMFER（倒角）或 FILLET（圓角）時，於視埠頂端非阻斷顯示，
 * 讓平板（左側抽屜預設收合）與桌機使用者在點選角點前即可直接設定距離／半徑／模式，
 * 並支援快速預設值晶片（2 / 5 / 10 mm）與平板 CAD 數字小鍵盤。
 */

import React, { useEffect, useState } from 'react';
import { CornerUpRight, Scissors } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';

const QUICK_PRESETS = [2, 5, 10];

export const SketchChamferFilletBar: React.FC = () => {
  const isSketching = useSketchStore((s) => s.isSketching);
  const activeTool = useSketchStore((s) => s.activeTool);
  const filletRadius = useSketchStore((s) => s.filletRadius);
  const setFilletRadius = useSketchStore((s) => s.setFilletRadius);
  const chamferMode = useSketchStore((s) => s.chamferMode);
  const setChamferMode = useSketchStore((s) => s.setChamferMode);
  const chamferDistance = useSketchStore((s) => s.chamferDistance);
  const setChamferDistance = useSketchStore((s) => s.setChamferDistance);
  const chamferAngle = useSketchStore((s) => s.chamferAngle);
  const setChamferAngle = useSketchStore((s) => s.setChamferAngle);

  const layoutMode = useUIStore((s) => s.layoutMode);
  const openNumericKeypad = useUIStore((s) => s.openNumericKeypad);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const isTablet = isTabletLayout(layoutMode);

  const [radiusText, setRadiusText] = useState<string>(String(filletRadius));
  const [distText, setDistText] = useState<string>(String(chamferDistance));
  const [angleText, setAngleText] = useState<string>(String(chamferAngle));

  useEffect(() => {
    setRadiusText(String(filletRadius));
  }, [filletRadius]);

  useEffect(() => {
    setDistText(String(chamferDistance));
  }, [chamferDistance]);

  useEffect(() => {
    setAngleText(String(chamferAngle));
  }, [chamferAngle]);

  if (!isSketching || (activeTool !== 'FILLET' && activeTool !== 'CHAMFER')) {
    return null;
  }

  const isFillet = activeTool === 'FILLET';
  const stopEvent = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
  };

  const commitFilletRadius = (raw: string) => {
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      setFilletRadius(parsed);
      setRadiusText(String(parsed));
      setStatusMessage(`草圖圓角半徑已設為 R=${parsed} mm，請點選角點或兩條相交線段`);
    } else {
      setRadiusText(String(filletRadius));
    }
  };

  const commitChamferDistance = (raw: string) => {
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      setChamferDistance(parsed);
      setDistText(String(parsed));
      setStatusMessage(`草圖倒角距離已設為 D=${parsed} mm，請點選角點或兩條相交線段`);
    } else {
      setDistText(String(chamferDistance));
    }
  };

  const commitChamferAngle = (raw: string) => {
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 90) {
      setChamferAngle(parsed);
      setAngleText(String(parsed));
      setStatusMessage(`草圖倒角角度已設為 ${parsed}°，請點選角點或兩條相交線段`);
    } else {
      setAngleText(String(chamferAngle));
    }
  };

  const openKeypadForField = (
    label: string,
    unit: string,
    currentVal: number,
    onCommit: (v: string) => void
  ) => {
    openNumericKeypad({
      label,
      unit,
      value: String(currentVal),
      replaceAllOnFirstDigit: true,
      useSystemKeyboard: false,
      onConfirm: (nextVal) => onCommit(nextVal),
    });
  };

  return (
    <aside
      data-testid="sketch-chamfer-fillet-bar"
      aria-label={isFillet ? '草圖圓角參數列' : '草圖倒角參數列'}
      onPointerDown={stopEvent}
      onPointerUp={stopEvent}
      onPointerMove={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
      className={`absolute ${
        layoutMode === 'TABLET_PORTRAIT' ? 'top-[116px]' : 'top-14'
      } left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-24px)] rounded-xl bg-slate-900/95 border border-sky-500/60 shadow-2xl px-3 py-2 text-xs text-slate-100 backdrop-blur-sm`}
    >
      <div className="flex flex-wrap items-center justify-center gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-sky-300 shrink-0">
          {isFillet ? (
            <CornerUpRight className="w-4 h-4 shrink-0" />
          ) : (
            <Scissors className="w-4 h-4 shrink-0" />
          )}
          <span>{isFillet ? '草圖圓角' : '草圖倒角'}</span>
        </div>

        {!isFillet && (
          <div className="flex items-center rounded-lg bg-slate-800/90 border border-slate-700 p-0.5 shrink-0">
            <button
              type="button"
              data-testid="chamfer-mode-equal"
              onClick={() => setChamferMode('EQUAL_DISTANCE')}
              className={`min-h-[32px] px-2 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                chamferMode === 'EQUAL_DISTANCE'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              等距
            </button>
            <button
              type="button"
              data-testid="chamfer-mode-angle"
              onClick={() => setChamferMode('ANGLE_DISTANCE')}
              className={`min-h-[32px] px-2 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                chamferMode === 'ANGLE_DISTANCE'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              距離×角度
            </button>
          </div>
        )}

        {/* 主距離 / 半徑輸入欄位 */}
        <div className="flex items-center gap-1 shrink-0">
          <span className="text-[11px] text-slate-400 font-mono">
            {isFillet ? 'R' : 'D'}
          </span>
          <input
            type="number"
            inputMode="decimal"
            min="0.1"
            step="1"
            data-testid={isFillet ? 'sketch-fillet-radius-input' : 'sketch-chamfer-distance-input'}
            aria-label={isFillet ? '草圖圓角半徑' : '草圖倒角距離'}
            readOnly={isTablet}
            value={isFillet ? radiusText : distText}
            onClick={() => {
              if (isTablet) {
                if (isFillet) {
                  openKeypadForField('草圖圓角半徑', 'mm', filletRadius, commitFilletRadius);
                } else {
                  openKeypadForField('草圖倒角距離', 'mm', chamferDistance, commitChamferDistance);
                }
              }
            }}
            onChange={(e) => {
              const val = e.target.value;
              if (isFillet) {
                setRadiusText(val);
                const parsed = parseFloat(val);
                if (Number.isFinite(parsed) && parsed > 0) setFilletRadius(parsed);
              } else {
                setDistText(val);
                const parsed = parseFloat(val);
                if (Number.isFinite(parsed) && parsed > 0) setChamferDistance(parsed);
              }
            }}
            onBlur={(e) => {
              if (isFillet) commitFilletRadius(e.target.value);
              else commitChamferDistance(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (isFillet) commitFilletRadius(radiusText);
                else commitChamferDistance(distText);
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            className="w-16 min-h-[36px] px-2 rounded-lg bg-slate-950 border border-slate-600 focus:border-sky-400 text-right font-mono text-xs text-white focus:outline-none"
          />
          <span className="text-[10px] text-slate-400 font-mono">mm</span>
        </div>

        {/* 角度輸入 (僅 ANGLE_DISTANCE 倒角模式) */}
        {!isFillet && chamferMode === 'ANGLE_DISTANCE' && (
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-[11px] text-slate-400 font-mono">A</span>
            <input
              type="number"
              inputMode="decimal"
              min="1"
              max="89"
              step="5"
              data-testid="sketch-chamfer-angle-input"
              aria-label="草圖倒角角度"
              readOnly={isTablet}
              value={angleText}
              onClick={() => {
                if (isTablet) {
                  openKeypadForField('草圖倒角角度', '°', chamferAngle, commitChamferAngle);
                }
              }}
              onChange={(e) => {
                setAngleText(e.target.value);
                const parsed = parseFloat(e.target.value);
                if (Number.isFinite(parsed) && parsed > 0 && parsed < 90) {
                  setChamferAngle(parsed);
                }
              }}
              onBlur={(e) => commitChamferAngle(e.target.value)}
              className="w-14 min-h-[36px] px-2 rounded-lg bg-slate-950 border border-slate-600 focus:border-sky-400 text-right font-mono text-xs text-white focus:outline-none"
            />
            <span className="text-[10px] text-slate-400 font-mono">°</span>
          </div>
        )}

        {/* 快速數值預設晶片 (2 / 5 / 10 mm) */}
        <div className="flex items-center gap-1 shrink-0">
          {QUICK_PRESETS.map((preset) => {
            const current = isFillet ? filletRadius : chamferDistance;
            const isActive = Math.abs(current - preset) < 1e-4;
            return (
              <button
                key={preset}
                type="button"
                data-testid={
                  isFillet ? `fillet-preset-${preset}` : `chamfer-preset-${preset}`
                }
                onClick={() => {
                  if (isFillet) commitFilletRadius(String(preset));
                  else commitChamferDistance(String(preset));
                }}
                className={`min-w-[36px] min-h-[36px] px-2 rounded-lg border text-[11px] font-mono font-semibold cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-sky-600 border-sky-400 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-white'
                }`}
              >
                {preset}
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
};
