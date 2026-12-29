/**
 * 三視圖組合件零件表 (BOM) 對話框 (支援 UTF-8 BOM CSV / JSON 匯出)
 * File: FreeWebCad/src/ui/Dialogs/AssemblyBomModal.tsx
 */

import React, { useMemo, useState } from 'react';
import { Download, Table, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import type { AssemblyBomMode } from '../../types/assembly';
import { exportBomToCsv, exportBomToJson, generateAssemblyBom } from '../../utils/assemblyBom';

const BOM_MODES: Array<{ mode: AssemblyBomMode; label: string }> = [
  { mode: 'TOP_LEVEL', label: '頂層 (Top-Level)' },
  { mode: 'PARTS_ONLY', label: '僅零件 (Parts Only)' },
  { mode: 'INDENTED', label: '階層縮排 (Indented)' },
];

function triggerDownload(content: string, mime: string, filename: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const AssemblyBomModal: React.FC = () => {
  const activeDialog = useUIStore((s) => s.activeDialog);
  const closeDialog = useUIStore((s) => s.closeDialog);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const toAssemblyDocument = useAssemblyStore((s) => s.toAssemblyDocument);
  const prototypes = useAssemblyStore((s) => s.prototypes);
  const version = useAssemblyStore((s) => s.version);

  const [mode, setMode] = useState<AssemblyBomMode>('PARTS_ONLY');

  const report = useMemo(() => {
    void version;
    const doc = toAssemblyDocument();
    return generateAssemblyBom(doc, prototypes, mode);
  }, [toAssemblyDocument, prototypes, mode, version]);

  if (activeDialog !== 'BOM') return null;

  return (
    <div
      data-testid="assembly-bom-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
    >
      <div className="w-[680px] max-w-[95vw] max-h-[85vh] flex flex-col rounded-lg bg-slate-900 border border-slate-700 shadow-2xl text-slate-200 text-xs">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
          <div className="flex items-center gap-2 font-semibold text-sm text-sky-300">
            <Table className="w-4 h-4" />
            <span>零件表 (BOM) — {report.assemblyName}</span>
          </div>
          <button
            type="button"
            data-testid="bom-close-btn"
            onClick={closeDialog}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switch & Export */}
        <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-800">
          <div className="flex gap-1">
            {BOM_MODES.map((m) => (
              <button
                key={m.mode}
                type="button"
                data-testid={`bom-mode-${m.mode}`}
                onClick={() => setMode(m.mode)}
                className={`px-2.5 py-1 rounded border transition-colors ${
                  mode === m.mode
                    ? 'bg-sky-600/30 border-sky-400 text-sky-200'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="bom-export-csv"
              onClick={() => {
                triggerDownload(
                  exportBomToCsv(report),
                  'text/csv;charset=utf-8',
                  `${report.assemblyName}-BOM-${mode}.csv`
                );
                setStatusMessage('已匯出 UTF-8 BOM CSV 零件表');
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-600 text-white"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              data-testid="bom-export-json"
              onClick={() => {
                triggerDownload(
                  exportBomToJson(report),
                  'application/json;charset=utf-8',
                  `${report.assemblyName}-BOM-${mode}.json`
                );
                setStatusMessage('已匯出 JSON 零件表');
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-600 text-white"
            >
              <Download className="w-3.5 h-3.5" />
              <span>JSON</span>
            </button>
          </div>
        </div>

        {/* Table Body */}
        <div className="flex-1 overflow-auto px-4 py-2">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-700 text-slate-400">
                <th className="py-1.5 px-2 w-16">項次</th>
                <th className="py-1.5 px-2">類型</th>
                <th className="py-1.5 px-2">名稱</th>
                <th className="py-1.5 px-2 text-right w-16">數量</th>
                <th className="py-1.5 px-2 text-right w-24">單重 (kg)</th>
                <th className="py-1.5 px-2 text-right w-24">總重 (kg)</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-6 text-slate-500">
                    無可列出之有效零件
                  </td>
                </tr>
              ) : (
                report.rows.map((row) => (
                  <tr
                    key={`${row.itemNumber}-${row.id}`}
                    className="border-b border-slate-800/80 hover:bg-slate-800/40"
                  >
                    <td className="py-1.5 px-2 font-mono text-slate-300">{row.itemNumber}</td>
                    <td className="py-1.5 px-2">
                      {row.kind === 'SUBASSEMBLY' ? (
                        <span className="text-amber-300">子組裝</span>
                      ) : (
                        <span className="text-sky-300">零件</span>
                      )}
                    </td>
                    <td
                      className="py-1.5 px-2 font-medium"
                      style={{ paddingLeft: `${8 + row.level * 16}px` }}
                    >
                      {row.name}
                    </td>
                    <td className="py-1.5 px-2 text-right font-mono">{row.quantity}</td>
                    <td className="py-1.5 px-2 text-right font-mono text-slate-400">
                      {row.unitMassKg !== undefined ? row.unitMassKg.toFixed(4) : '—'}
                    </td>
                    <td className="py-1.5 px-2 text-right font-mono text-slate-200">
                      {row.totalMassKg !== undefined ? row.totalMassKg.toFixed(4) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Footer Summary */}
        <div className="flex items-center justify-between px-4 py-2 border-t border-slate-800 text-[11px] text-slate-400">
          <span>
            納入零件總數: <strong className="text-slate-100">{report.totalPartCount}</strong>
          </span>
          <span>
            已排除抑制: {report.excludedSuppressedCount} ／ 已排除參考包絡:{' '}
            {report.excludedEnvelopeCount}
          </span>
        </div>
      </div>
    </div>
  );
};
