/**
 * 零件與組合件質量特性與慣性張量面板 (AssemblyMassPropertiesModal)
 * File: FreeWebCad/src/ui/Dialogs/AssemblyMassPropertiesModal.tsx
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Scale, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useCadStore } from '../../store/useCadStore';
import {
  MATERIAL_DENSITY_PRESETS,
  computeAssemblyMassProperties,
} from '../../utils/assemblyMassProperties';
import { workerPool } from '../../workers/workerPool';
import type { SolidCatalogEntry } from '../../types/features';
import type { BRepMassProperties, TransferableMeshPayload } from '../../types/worker-rpc';
import type { Vector3D } from '../../types/math';

type MaterialKey = keyof typeof MATERIAL_DENSITY_PRESETS;

export interface PartMassPropertiesSummary {
  hasSolid: boolean;
  bodyCount: number;
  volumeMm3: number;
  surfaceAreaMm2: number;
  massKg: number;
  centerOfMassMm: Vector3D;
  boundingSizeMm: Vector3D;
  source: 'BREP_EXACT' | 'MESH_ESTIMATE';
}

/**
 * 純 TypeScript 零件質量屬性彙整器（由 solidCatalog / meshPayloads 立即估算，
 * 若 Worker OCCT BRepGProp 回傳精確積分值則以 B-Rep 數值覆寫體積與表面積）。
 */
export function computePartMassPropertiesFromState(
  meshPayloads: TransferableMeshPayload[],
  solidCatalog: Record<string, SolidCatalogEntry[]>,
  densityKgPerMm3: number,
  brepOverride?: BRepMassProperties | null
): PartMassPropertiesSummary {
  const catalogEntries: SolidCatalogEntry[] = [];
  for (const entries of Object.values(solidCatalog)) {
    for (const e of entries) {
      if (Number.isFinite(e.volume) && e.volume > 0) {
        catalogEntries.push(e);
      }
    }
  }

  let meshVolume = 0;
  let meshArea = 0;
  let weightedCx = 0;
  let weightedCy = 0;
  let weightedCz = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let solidMeshCount = 0;

  for (const p of meshPayloads) {
    if (p.bodyKind === 'SURFACE' || p.bodyKind === 'CURVE') continue;
    if (!p.facePositions || p.faceIndices.length < 3) continue;
    solidMeshCount += 1;

    if (p.boundingBox) {
      minX = Math.min(minX, p.boundingBox.min.x);
      minY = Math.min(minY, p.boundingBox.min.y);
      minZ = Math.min(minZ, p.boundingBox.min.z);
      maxX = Math.max(maxX, p.boundingBox.max.x);
      maxY = Math.max(maxY, p.boundingBox.max.y);
      maxZ = Math.max(maxZ, p.boundingBox.max.z);
    }

    const pos = p.facePositions;
    const idx = p.faceIndices;
    let signedVol = 0;
    let subCx = 0;
    let subCy = 0;
    let subCz = 0;

    for (let i = 0; i + 2 < idx.length; i += 3) {
      const i0 = idx[i] * 3;
      const i1 = idx[i + 1] * 3;
      const i2 = idx[i + 2] * 3;
      const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
      const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
      const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];

      // 三角形面積
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      meshArea += 0.5 * Math.hypot(nx, ny, nz);

      // 有號四面體體積 (原點至三角形)
      const v6 =
        ax * (by * cz - bz * cy) +
        ay * (bz * cx - bx * cz) +
        az * (bx * cy - by * cx);
      const tetVol = v6 / 6;
      signedVol += tetVol;
      subCx += tetVol * (ax + bx + cx) * 0.25;
      subCy += tetVol * (ay + by + cy) * 0.25;
      subCz += tetVol * (az + bz + cz) * 0.25;
    }

    const absVol = Math.abs(signedVol);
    if (absVol > 1e-9) {
      const sign = signedVol >= 0 ? 1 : -1;
      meshVolume += absVol;
      weightedCx += sign * subCx;
      weightedCy += sign * subCy;
      weightedCz += sign * subCz;
    }
  }

  let catalogVolume = 0;
  let catCx = 0;
  let catCy = 0;
  let catCz = 0;
  for (const entry of catalogEntries) {
    catalogVolume += entry.volume;
    catCx += entry.volume * entry.centroid.x;
    catCy += entry.volume * entry.centroid.y;
    catCz += entry.volume * entry.centroid.z;
    if (entry.boundingBox) {
      minX = Math.min(minX, entry.boundingBox.min.x);
      minY = Math.min(minY, entry.boundingBox.min.y);
      minZ = Math.min(minZ, entry.boundingBox.min.z);
      maxX = Math.max(maxX, entry.boundingBox.max.x);
      maxY = Math.max(maxY, entry.boundingBox.max.y);
      maxZ = Math.max(maxZ, entry.boundingBox.max.z);
    }
  }

  const hasBrep = Boolean(
    brepOverride && Number.isFinite(brepOverride.volume) && brepOverride.volume > 0
  );
  const volumeMm3 = hasBrep
    ? brepOverride!.volume
    : catalogVolume > 0
    ? catalogVolume
    : meshVolume;
  const surfaceAreaMm2 = hasBrep
    ? brepOverride!.surfaceArea
    : meshArea;
  const hasSolid = volumeMm3 > 1e-6 || solidMeshCount > 0 || catalogEntries.length > 0;

  const centerOfMassMm: Vector3D =
    catalogVolume > 1e-9
      ? { x: catCx / catalogVolume, y: catCy / catalogVolume, z: catCz / catalogVolume }
      : meshVolume > 1e-9
      ? { x: weightedCx / meshVolume, y: weightedCy / meshVolume, z: weightedCz / meshVolume }
      : { x: 0, y: 0, z: 0 };

  const boundingSizeMm: Vector3D =
    Number.isFinite(minX) && Number.isFinite(maxX)
      ? {
          x: Math.max(0, maxX - minX),
          y: Math.max(0, maxY - minY),
          z: Math.max(0, maxZ - minZ),
        }
      : { x: 0, y: 0, z: 0 };

  return {
    hasSolid,
    bodyCount: Math.max(catalogEntries.length, solidMeshCount),
    volumeMm3,
    surfaceAreaMm2,
    massKg: volumeMm3 * densityKgPerMm3,
    centerOfMassMm,
    boundingSizeMm,
    source: hasBrep ? 'BREP_EXACT' : 'MESH_ESTIMATE',
  };
}

export const AssemblyMassPropertiesModal: React.FC = () => {
  const activeDialog = useUIStore((s) => s.activeDialog);
  const closeDialog = useUIStore((s) => s.closeDialog);
  const isAssemblyMode = useAssemblyStore((s) => s.isAssemblyMode);
  const instances = useAssemblyStore((s) => s.instances);
  const prototypes = useAssemblyStore((s) => s.prototypes);
  const meshPayloads = useCadStore((s) => s.meshPayloads);
  const solidCatalog = useCadStore((s) => s.solidCatalog);

  const [materialKey, setMaterialKey] = useState<MaterialKey>('STEEL');
  const [brepProps, setBrepProps] = useState<BRepMassProperties | null>(null);

  // 零件模式下開啟面板時，向 OCCT Worker 請求精確 B-Rep 解析積分體積與表面積
  useEffect(() => {
    if (activeDialog !== 'MASS_PROPERTIES' || isAssemblyMode) {
      setBrepProps(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const cadWorker = workerPool.getCADWorker();
        if (typeof cadWorker?.getBRepMassProperties === 'function') {
          const exact = await cadWorker.getBRepMassProperties();
          if (!cancelled && exact) {
            setBrepProps(exact);
          }
        }
      } catch {
        // Worker 尚未就緒時自動退回網格／實體目錄估算值
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeDialog, isAssemblyMode, meshPayloads, solidCatalog]);

  const density = MATERIAL_DENSITY_PRESETS[materialKey].densityKgPerMm3;

  const assemblyReport = useMemo(() => {
    if (activeDialog !== 'MASS_PROPERTIES' || !isAssemblyMode) return null;
    return computeAssemblyMassProperties(Object.values(instances), prototypes, density);
  }, [activeDialog, isAssemblyMode, instances, prototypes, density]);

  const partReport = useMemo(() => {
    if (activeDialog !== 'MASS_PROPERTIES' || isAssemblyMode) return null;
    return computePartMassPropertiesFromState(meshPayloads, solidCatalog, density, brepProps);
  }, [activeDialog, isAssemblyMode, meshPayloads, solidCatalog, density, brepProps]);

  if (activeDialog !== 'MASS_PROPERTIES') return null;

  return (
    <div
      data-testid="mass-properties-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3"
      onClick={closeDialog}
    >
      <div
        className="w-[460px] max-w-full rounded-lg bg-slate-900 border border-slate-700 shadow-2xl text-slate-200 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
          <div className="flex items-center gap-2 font-semibold text-sm text-sky-300">
            <Scale className="w-4 h-4" />
            <span>
              {isAssemblyMode ? '組合件質量特性與慣性張量' : '零件質量特性 (Mass Properties)'}
            </span>
          </div>
          <button
            type="button"
            onClick={closeDialog}
            aria-label="關閉質量特性面板"
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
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

          {isAssemblyMode && assemblyReport ? (
            <>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] bg-slate-950/70 p-3 rounded border border-slate-800">
                <div>
                  <div className="text-slate-400">總質量 (kg)</div>
                  <div className="text-emerald-300 font-semibold">
                    {assemblyReport.totalMassKg.toFixed(6)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">總體積 (mm³)</div>
                  <div>{assemblyReport.totalVolumeMm3.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-slate-400">總表面積 (mm²)</div>
                  <div>{assemblyReport.totalSurfaceAreaMm2.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-slate-400">納入實例數</div>
                  <div>{assemblyReport.includedInstanceCount}</div>
                </div>
              </div>

              <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px]">
                <div className="text-slate-400 mb-1">合成質心 (mm)</div>
                <div>
                  X: {assemblyReport.centerOfMassMm.x.toFixed(4)} &nbsp; Y:{' '}
                  {assemblyReport.centerOfMassMm.y.toFixed(4)} &nbsp; Z:{' '}
                  {assemblyReport.centerOfMassMm.z.toFixed(4)}
                </div>
              </div>

              {(() => {
                const [Ixx, Iyy, Izz, Ixy, Ixz, Iyz] = assemblyReport.inertiaTensorAtCom;
                return (
                  <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px] space-y-1">
                    <div className="text-slate-400">平行軸合成慣性張量 @ COM (kg·mm²)</div>
                    <div className="grid grid-cols-3 gap-1 text-right">
                      <span>{Ixx.toFixed(4)}</span>
                      <span>{Ixy.toFixed(4)}</span>
                      <span>{Ixz.toFixed(4)}</span>
                      <span>{Ixy.toFixed(4)}</span>
                      <span>{Iyy.toFixed(4)}</span>
                      <span>{Iyz.toFixed(4)}</span>
                      <span>{Ixz.toFixed(4)}</span>
                      <span>{Iyz.toFixed(4)}</span>
                      <span>{Izz.toFixed(4)}</span>
                    </div>
                  </div>
                );
              })()}

              <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px]">
                <div className="text-slate-400 mb-1">主慣性矩 (kg·mm²)</div>
                <div>
                  I1: {assemblyReport.principalMoments[0].toFixed(4)} &nbsp; I2:{' '}
                  {assemblyReport.principalMoments[1].toFixed(4)} &nbsp; I3:{' '}
                  {assemblyReport.principalMoments[2].toFixed(4)}
                </div>
              </div>
            </>
          ) : partReport && partReport.hasSolid ? (
            <>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] bg-slate-950/70 p-3 rounded border border-slate-800">
                <div>
                  <div className="text-slate-400">總質量 (kg / g)</div>
                  <div
                    data-testid="part-mass-value"
                    className="text-emerald-300 font-semibold"
                  >
                    {partReport.massKg.toFixed(4)} kg ({(partReport.massKg * 1000).toFixed(1)} g)
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">總體積 (mm³)</div>
                  <div data-testid="part-volume-value" className="text-sky-200 font-semibold">
                    {partReport.volumeMm3.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">總表面積 (mm²)</div>
                  <div data-testid="part-surface-area-value">
                    {partReport.surfaceAreaMm2.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">實體本體數</div>
                  <div>{partReport.bodyCount}</div>
                </div>
              </div>

              <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px]">
                <div className="text-slate-400 mb-1">質心座標 (Center of Mass, mm)</div>
                <div data-testid="part-com-value">
                  X: {partReport.centerOfMassMm.x.toFixed(2)} &nbsp; Y:{' '}
                  {partReport.centerOfMassMm.y.toFixed(2)} &nbsp; Z:{' '}
                  {partReport.centerOfMassMm.z.toFixed(2)}
                </div>
              </div>

              <div className="bg-slate-950/70 p-3 rounded border border-slate-800 font-mono text-[11px]">
                <div className="text-slate-400 mb-1">外包圍盒尺寸 (Bounding Box, mm)</div>
                <div data-testid="part-bbox-value">
                  ΔX: {partReport.boundingSizeMm.x.toFixed(2)} &nbsp; ΔY:{' '}
                  {partReport.boundingSizeMm.y.toFixed(2)} &nbsp; ΔZ:{' '}
                  {partReport.boundingSizeMm.z.toFixed(2)}
                </div>
              </div>

              <div className="text-[10px] text-slate-400 flex items-center justify-between">
                <span>
                  精度來源：
                  {partReport.source === 'BREP_EXACT'
                    ? 'OCCT B-Rep 解析積分'
                    : '實體目錄／三角網格即時計算'}
                </span>
              </div>
            </>
          ) : (
            <div
              data-testid="mass-properties-empty"
              className="rounded-lg border border-dashed border-slate-700 bg-slate-950/60 p-4 text-center text-slate-400 leading-relaxed"
            >
              目前零件尚無實體幾何，請先建立伸長填料、旋轉或其他實體特徵後再檢視質量特性。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
