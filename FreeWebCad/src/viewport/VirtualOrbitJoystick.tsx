/**
 * 觸控虛擬旋轉搖桿 (VirtualOrbitJoystick)
 * File: FreeWebCad/src/viewport/VirtualOrbitJoystick.tsx
 *
 * 規格：
 * - 常駐於觸控模式視埠左下角，提供單手流暢旋轉 3D 視角能力
 * - rAF 僅在按住拖曳期間運行，鬆手立即取消（零閒置迴圈消耗）
 * - 雙擊搖桿中心重置為等角視角並最適縮放
 * - 不使用 backdrop-blur，維持純實心深色工程面板與 tabular-nums 角度讀數
 */

import React, { useRef, useState, useEffect, useCallback } from 'react';
import { computeJoystickVelocity } from './interaction/touchNavMath';
import type { ViewportController } from './ViewportController';

export interface VirtualOrbitJoystickProps {
  controllerRef: React.RefObject<ViewportController | null>;
}

const PAD_SIZE_PX = 92;
const MAX_TRAVEL_PX = 28;
const MAX_ORBIT_RAD_PER_SEC = 2.1;

export const VirtualOrbitJoystick: React.FC<VirtualOrbitJoystickProps> = ({
  controllerRef,
}) => {
  const padRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const velocityRef = useRef<{ vx: number; vy: number }>({ vx: 0, vy: 0 });
  const rafIdRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef<number>(0);
  const lastTapMsRef = useRef<number>(0);

  const [isDragging, setIsDragging] = useState(false);
  const [angles, setAngles] = useState<{ azimuth: number; polar: number }>({
    azimuth: 45,
    polar: 55,
  });

  const stopLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    velocityRef.current = { vx: 0, vy: 0 };
  }, []);

  const setKnobOffset = useCallback((x: number, y: number) => {
    if (knobRef.current) {
      knobRef.current.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    }
  }, []);

  const stepLoop = useCallback(
    (nowMs: number) => {
      if (activePointerIdRef.current === null) {
        rafIdRef.current = null;
        return;
      }
      const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMsRef.current) / 1000));
      lastFrameMsRef.current = nowMs;

      const { vx, vy } = velocityRef.current;
      const controller = controllerRef.current;
      if (controller && (vx !== 0 || vy !== 0)) {
        const dAz = -vx * MAX_ORBIT_RAD_PER_SEC * dtSec;
        const dPol = -vy * MAX_ORBIT_RAD_PER_SEC * dtSec;
        controller.orbitByDelta(dAz, dPol);
        setAngles(controller.getOrbitAnglesDeg());
      }

      rafIdRef.current = requestAnimationFrame(stepLoop);
    },
    [controllerRef]
  );

  useEffect(() => {
    return () => {
      stopLoop();
    };
  }, [stopLoop]);

  const updateFromClientPoint = (clientX: number, clientY: number) => {
    const pad = padRef.current;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const res = computeJoystickVelocity(clientX - cx, clientY - cy, MAX_TRAVEL_PX);
    velocityRef.current = { vx: res.vx, vy: res.vy };
    setKnobOffset(res.normX * MAX_TRAVEL_PX, res.normY * MAX_TRAVEL_PX);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();

    const now = performance.now();
    if (now - lastTapMsRef.current < 280) {
      lastTapMsRef.current = 0;
      const controller = controllerRef.current;
      if (controller) {
        controller.resetViewOrientation();
        setAngles(controller.getOrbitAnglesDeg());
      }
      return;
    }
    lastTapMsRef.current = now;

    if (activePointerIdRef.current !== null) return;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    setIsDragging(true);
    const controller = controllerRef.current;
    if (controller) {
      setAngles(controller.getOrbitAnglesDeg());
    }
    updateFromClientPoint(e.clientX, e.clientY);
    lastFrameMsRef.current = performance.now();
    if (rafIdRef.current === null) {
      rafIdRef.current = requestAnimationFrame(stepLoop);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    e.preventDefault();
    updateFromClientPoint(e.clientX, e.clientY);
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    stopLoop();
    setKnobOffset(0, 0);
    setIsDragging(false);
  };

  return (
    <div className="relative flex flex-col items-center select-none pointer-events-auto">
      {isDragging && (
        <div
          data-testid="joystick-angle-readout"
          className="absolute -top-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md bg-slate-900/95 border border-sky-500/60 text-[10px] font-mono tabular-nums text-sky-200 whitespace-nowrap shadow-lg pointer-events-none"
        >
          {angles.azimuth}° / {angles.polar}°
        </div>
      )}
      <div
        ref={padRef}
        data-testid="virtual-orbit-joystick"
        role="application"
        aria-label="虛擬旋轉搖桿（雙擊重置視角）"
        title="拖曳旋轉視角；雙擊重置為等角視角"
        style={{ width: PAD_SIZE_PX, height: PAD_SIZE_PX }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className={`relative rounded-full border-2 touch-none flex items-center justify-center shadow-2xl transition-colors duration-150 ${
          isDragging
            ? 'bg-slate-900/95 border-sky-400/90'
            : 'bg-slate-900/88 border-slate-600/85 hover:border-slate-500'
        }`}
      >
        {/* 十字方向刻度環 */}
        <div className="pointer-events-none absolute inset-2 rounded-full border border-dashed border-slate-600/60" />
        <div className="pointer-events-none absolute top-1.5 text-[8px] font-mono text-slate-400">
          ▲
        </div>
        <div className="pointer-events-none absolute bottom-1.5 text-[8px] font-mono text-slate-400">
          ▼
        </div>
        <div className="pointer-events-none absolute left-1.5 text-[8px] font-mono text-slate-400">
          ◀
        </div>
        <div className="pointer-events-none absolute right-1.5 text-[8px] font-mono text-slate-400">
          ▶
        </div>

        {/* 搖桿內圈把手 (44×44px 舒適拇指熱區，僅 transform 動畫) */}
        <div
          ref={knobRef}
          data-testid="virtual-orbit-joystick-knob"
          style={{ transform: 'translate3d(0px, 0px, 0)' }}
          className={`w-11 h-11 rounded-full border shadow-lg flex items-center justify-center pointer-events-none ${
            isDragging
              ? 'bg-sky-500/90 border-sky-200 text-white'
              : 'bg-slate-700/95 border-slate-400/80 text-slate-200'
          } ${isDragging ? '' : 'transition-transform duration-150 ease-out'}`}
        >
          <span className="text-[9px] font-mono font-bold tracking-tight">3D</span>
        </div>
      </div>
    </div>
  );
};
