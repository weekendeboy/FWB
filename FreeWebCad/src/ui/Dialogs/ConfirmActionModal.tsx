/**
 * 共用防誤觸確認對話框 (ConfirmActionModal)
 * File: FreeWebCad/src/ui/Dialogs/ConfirmActionModal.tsx
 */

import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';

export const ConfirmActionModal: React.FC = () => {
  const confirmDialog = useUIStore((s) => s.confirmDialog);
  const confirmActiveDialog = useUIStore((s) => s.confirmActiveDialog);
  const cancelActiveDialog = useUIStore((s) => s.cancelActiveDialog);

  useEffect(() => {
    if (!confirmDialog?.isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelActiveDialog();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        confirmActiveDialog();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmDialog?.isOpen, confirmActiveDialog, cancelActiveDialog]);

  if (!confirmDialog?.isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-4"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          cancelActiveDialog();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-action-title"
        data-testid="confirm-action-modal"
        className="w-full max-w-sm rounded-xl border border-slate-600 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700 bg-slate-800/90">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <AlertTriangle
              className={`w-4 h-4 shrink-0 ${
                confirmDialog.destructive ? 'text-rose-400' : 'text-amber-400'
              }`}
            />
            <span id="confirm-action-title">{confirmDialog.title}</span>
          </div>
          <button
            type="button"
            onClick={cancelActiveDialog}
            aria-label="關閉確認視窗"
            className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-700/80 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-4 text-sm text-slate-300 leading-relaxed">
          {confirmDialog.message}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-700/80 bg-slate-900/95">
          <button
            type="button"
            data-testid="confirm-modal-cancel"
            onClick={cancelActiveDialog}
            className="min-h-[44px] px-4 rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 text-sm font-medium text-slate-200 transition-colors cursor-pointer"
          >
            {confirmDialog.cancelLabel}
          </button>
          <button
            type="button"
            data-testid="confirm-modal-ok"
            onClick={confirmActiveDialog}
            className={`min-h-[44px] px-4 rounded-lg border text-sm font-semibold text-white transition-colors cursor-pointer ${
              confirmDialog.destructive
                ? 'border-rose-400/80 bg-rose-600 hover:bg-rose-500'
                : 'border-sky-400/80 bg-sky-600 hover:bg-sky-500'
            }`}
          >
            {confirmDialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
