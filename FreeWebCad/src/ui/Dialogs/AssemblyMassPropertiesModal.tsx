/**
 * 組合件質量特性與平行軸慣性張量面板 (AssemblyMassPropertiesModal)
 * File: FreeWebCad/src/ui/Dialogs/AssemblyMassPropertiesModal.tsx
 */

import React, { useMemo, useState } from 'react';
import { Scale, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import {
  MATERIAL_DENSITY_PRESETS,
  computeAssemblyMassProperties,
} from '../../utils/assemblyMassProperties';

type MaterialKey = keyof typeof MATERIAL_DENSITY_PRESETS;

export const AssemblyMassPropertiesModal: React.FC = () => {
  const activeDialog = useUIStore((s) => s.activeDialog);
  const closeDialog = useUIStore((s) => s.closeDialog);
  const instances = useAssemblyStore((s) => s.instances);
  const prototypes = useAssemblyStore((s) => s.prototypes);

  const [materialKey, setMaterialKey] = useState<MaterialKey>('STEEL');

  const report = useMemo(() => {
    if (activeDialog !== 'MASS_PROPERTIES') return null;
    const density = MATERIAL_DENSITY_PRESETS[materialKey].densityKgPerMm3;
    return computeAssemblyMassProperties(Object.values(instances), prototypes, density);
  }, [activeDialog, instances, prototypes, materialKey]);

  if (activeDialog !== 'MASS_PROPERTIES' || !report) return null;

  const [Ixx, Iyy, Izz, Ixy, Ixz, Iyz] = report.inertiaTensorAtCom;

  return (
    <div
      data-testid="mass-properties-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs"
    >
      <div className="w-[460px] rounded-lg bg-slate-900 border border-slate-700 shadow-2xl text-slate-200 text-xs">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
          <div className="flex items-center gap-2 font-semibold text-sm text-sky-300">
            <Scale className="w-4 h-4" />
            <span>組合件質量特性與慣性張量</span>
          </div>
          <button
            type="button"
            onClick={closeDialog}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <label className="flex items-center justify-between">
            <span className="text-slate-300">預設材質密度</span>
            <select
              value={materialKey}
              onChange={(e) => setMaterialKey(e.target.value as MaterialKey)}
              className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-xs"
            >
              {(Object.keys(MATERIAL_DENSITY_PRESETS) as MaterialKey[]).map((k) => (
                <option key={k} value={k}>
                  {MATERIAL_DENSITY_PRESETS[k].label}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-2 font-mono text-[11px] bg-slate-950/70 p-3 rounded border border-slate-800">
            <div>
              <div className="text-slate-400">總質量 (kg)</div>
              <div className="text-emerald-300 font-semibold">{report.totalMassKg.toFixed(6)}</div>
            </div>
            <div>
              <div className="text-slate-400">總體積 (mm³)</div>
              <div>{report.totalVolumeMm3.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-slate-400">總表面積 (mm²)</div>
              <div>{report.totalSurfaceAreaMm2.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-slate-400">納入實例數</div>
              <div>{report.includedInstanceCount}</div>
            </div>
          </div>

          <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px]">
            <div className="text-slate-400 mb-1">合成質心 (mm)</div>
            <div>
              X: {report.centerOfMassMm.x.toFixed(4)} &nbsp; Y: {report.centerOfMassMm.y.toFixed(4)} &nbsp; Z: {report.centerOfMassMm.z.toFixed(4)}
            </div>
          </div>

          <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px] space-y-1">
            <div className="text-slate-400">平行軸合成慣性張量 @ COM (kg·mm²)</div>
            <div className="grid grid-cols-3 gap-1 text-right">
              <span>{Ixx.toFixed(4)}</span><span>{Ixy.toFixed(4)}</span><span>{Ixz.toFixed(4)}</span>
              <span>{Ixy.toFixed(4)}</span><span>{Iyy.toFixed(4)}</span><span>{Iyz.toFixed(4)}</span>
              <span>{Ixz.toFixed(4)}</span><span>{Iyz.toFixed(4)}</span><span>{Izz.toFixed(4)}</span>
            </div>
          </div>

          <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px]">
            <div className="text-slate-400 mb-1">主慣性矩 (kg·mm²)</div>
            <div>
              I1: {report.principalMoments[0].toFixed(4)} &nbsp; I2: {report.principalMoments[1].toFixed(4)} &nbsp; I3: {report.principalMoments[2].toFixed(4)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
