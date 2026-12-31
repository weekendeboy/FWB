/**
 * 插入零組件對話框 (InsertComponentDialog)
 * File: FreeWebCad/src/ui/Dialogs/InsertComponentDialog.tsx
 *
 * 支援四種插入來源：
 * 1. 標準範本零件 (方塊 / 帶孔底板 / 圓柱銷)
 * 2. 當前開啟之零件文件
 * 3. 已載入原型快速複用 (零重複計算)
 * 4. 本機 STEP (.step / .stp) 檔案
 */

import React, { useRef, useState } from 'react';
import { Box, Circle, Layers, UploadCloud, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import type { AssemblyPrimitiveSpec } from '../../types/assembly';
import { assemblyController } from '../../utils/assemblyController';
import {
  computeAutoInsertOffsetX,
  estimatePrimitiveHalfWidth,
} from '../../utils/assemblyPlacementUtils';

interface PresetItem {
  id: string;
  label: string;
  desc: string;
  spec: AssemblyPrimitiveSpec;
  defaultColor: [number, number, number];
}

const PRESET_PARTS: PresetItem[] = [
  {
    id: 'plate-bore-20',
    label: '帶孔底板 (80×60×15, Ø20)',
    desc: '含中央 Ø20 通孔，適合作為固定基準件 (f)',
    spec: { kind: 'plateWithHole', width: 80, height: 60, thickness: 15, holeRadius: 10 },
    defaultColor: [0.68, 0.74, 0.8],
  },
  {
    id: 'pin-d20-50',
    label: '圓柱銷 (Ø20×50)',
    desc: '配合 Ø20 孔洞，驗證栓孔同軸與貼合結合',
    spec: { kind: 'cylinder', radius: 10, height: 50 },
    defaultColor: [0.85, 0.65, 0.3],
  },
  {
    id: 'block-60-20-40',
    label: '標準墊塊 (60×20×40)',
    desc: '六面基準方塊，適用重合/平行/垂直/距離結合',
    spec: { kind: 'box', width: 60, height: 20, depth: 40 },
    defaultColor: [0.55, 0.72, 0.85],
  },
  {
    id: 'small-block-25',
    label: '定位塊 (25×15×25)',
    desc: '小型滑塊或限位塊',
    spec: { kind: 'box', width: 25, height: 15, depth: 25 },
    defaultColor: [0.6, 0.8, 0.65],
  },
];

export const InsertComponentDialog: React.FC = () => {
  const activeDialog = useUIStore((s) => s.activeDialog);
  const closeDialog = useUIStore((s) => s.closeDialog);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const partDoc = useCadStore((s) => s.document);
  const prototypes = useAssemblyStore((s) => s.prototypes);
  const instances = useAssemblyStore((s) => s.instances);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (activeDialog !== 'INSERT_COMPONENT') {
    return null;
  }

  const handleInsertPreset = async (preset: PresetItem) => {
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const halfWidth = estimatePrimitiveHalfWidth(preset.spec);
      const offsetX = computeAutoInsertOffsetX(instances, prototypes, halfWidth, 20);
      await assemblyController.insertComponentFromPrimitive(preset.spec, {
        initialTransform: {
          position: { x: offsetX, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        color: preset.defaultColor,
      });
      closeDialog();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleInsertCurrentPart = async () => {
    if (!partDoc) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const offsetX = computeAutoInsertOffsetX(instances, prototypes, 25, 20);
      await assemblyController.insertComponentFromDocument(partDoc, {
        name: partDoc.name,
        initialTransform: {
          position: { x: offsetX, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
      });
      closeDialog();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  };

  const handleInsertExisting = (contentHash: string) => {
    const proto = prototypes[contentHash];
    const bbox = proto?.boundingBox;
    const halfWidth = bbox ? Math.max(0, (bbox.max.x - bbox.min.x) / 2) : 25;
    const offsetX = computeAutoInsertOffsetX(instances, prototypes, halfWidth, 20);
    const res = assemblyController.insertExistingPrototype(contentHash, {
      initialTransform: {
        position: { x: offsetX, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      },
    });
    if (res.ok) {
      closeDialog();
    } else {
      setErrorMsg(res.error ?? '插入既有原型失敗');
    }
  };

  const handleStepUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const buf = await file.arrayBuffer();
      await assemblyController.insertComponentFromStepBuffer(file.name, buf);
      closeDialog();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStatusMessage(`匯入組件失敗: ${msg}`);
    } finally {
      setIsBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const protoList = Object.values(prototypes);

  return (
    <div
      data-testid="insert-component-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
    >
      <div className="w-[460px] max-h-[80vh] bg-slate-850 border border-slate-600 rounded-lg shadow-2xl flex flex-col overflow-hidden text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 bg-slate-900 border-b border-slate-700">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Layers className="w-4 h-4 text-blue-400" />
            <span>插入零組件 (Insert Component)</span>
          </div>
          <button
            type="button"
            onClick={closeDialog}
            className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 flex flex-col gap-4 overflow-y-auto text-xs">
          {/* 1. 標準範本零件 */}
          <section>
            <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-2">
              標準工程範本零件 (OCCT B-Rep)
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              {PRESET_PARTS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isBusy}
                  data-testid={`insert-preset-${preset.id}`}
                  onClick={() => {
                    void handleInsertPreset(preset);
                  }}
                  className="flex items-center gap-3 p-2 rounded border border-slate-700 bg-slate-800/80 hover:bg-slate-700/80 hover:border-blue-500/60 transition-colors text-left disabled:opacity-50"
                >
                  {preset.spec.kind === 'cylinder' ? (
                    <Circle className="w-4 h-4 text-amber-400 shrink-0" />
                  ) : (
                    <Box className="w-4 h-4 text-sky-400 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-slate-100">{preset.label}</div>
                    <div className="text-[11px] text-slate-400 truncate">{preset.desc}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>

          {/* 2. 當前開啟零件 */}
          {partDoc && (
            <section>
              <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-2">
                目前開啟之零件
              </div>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  void handleInsertCurrentPart();
                }}
                className="w-full flex items-center justify-between p-2 rounded border border-slate-700 bg-slate-800/80 hover:bg-slate-700/80 hover:border-emerald-500/60 text-left disabled:opacity-50"
              >
                <span className="font-medium text-emerald-300">{partDoc.name}</span>
                <span className="text-[10px] text-slate-400">
                  {partDoc.bodies[0]?.features.length ?? 0} 特徵
                </span>
              </button>
            </section>
          )}

          {/* 3. 已載入原型複用 */}
          {protoList.length > 0 && (
            <section>
              <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-2">
                複用已載入原型 (共享記憶體)
              </div>
              <div className="flex flex-col gap-1">
                {protoList.map((proto) => (
                  <button
                    key={proto.contentHash}
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleInsertExisting(proto.contentHash)}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded border border-slate-700 bg-slate-800/60 hover:bg-slate-700/70 text-left"
                  >
                    <span className="truncate">{proto.name}</span>
                    <span className="text-[10px] font-mono text-slate-400">
                      #{proto.contentHash.slice(0, 6)}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* 4. 本機 STEP */}
          <section>
            <div className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-2">
              從本機匯入 STEP 實體
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".step,.stp"
              onChange={(e) => {
                void handleStepUpload(e);
              }}
              className="hidden"
            />
            <button
              type="button"
              disabled={isBusy}
              onClick={() => fileInputRef.current?.click()}
              className="w-full flex items-center justify-center gap-2 py-2 rounded border border-dashed border-slate-600 hover:border-blue-500 text-slate-300 hover:text-white transition-colors"
            >
              <UploadCloud className="w-4 h-4" />
              <span>選擇 .step / .stp 檔案</span>
            </button>
          </section>

          {errorMsg && (
            <div className="p-2 rounded bg-rose-950/60 border border-rose-700/70 text-rose-300 text-[11px]">
              {errorMsg}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
