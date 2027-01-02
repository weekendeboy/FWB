import React from 'react';
import { Check, X } from 'lucide-react';

export interface PropertyManagerHeaderProps {
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmTitle?: string;
  cancelTitle?: string;
  confirmTestId?: string;
  cancelTestId?: string;
  icon?: React.ReactNode;
}

export const PropertyManagerHeader: React.FC<PropertyManagerHeaderProps> = ({
  title,
  onConfirm,
  onCancel,
  confirmTitle = '確認套用 (Enter / ✓)',
  cancelTitle = '放棄取消 (Esc / ✗)',
  confirmTestId,
  cancelTestId,
  icon,
}) => {
  return (
    <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
      <div className="flex items-center space-x-1.5">
        <button
          type="button"
          data-testid={confirmTestId}
          onClick={onConfirm}
          className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
          title={confirmTitle}
          aria-label="確認套用"
        >
          <Check className="w-5 h-5 stroke-[2.5]" />
        </button>
        <button
          type="button"
          data-testid={cancelTestId}
          onClick={onCancel}
          className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
          title={cancelTitle}
          aria-label="放棄取消"
        >
          <X className="w-5 h-5 stroke-[2.5]" />
        </button>
      </div>

      <div className="font-semibold text-slate-200 text-xs min-w-0 flex-1 pl-2 flex items-center justify-end gap-1.5">
        {icon}
        <span className="truncate" title={title}>
          {title}
        </span>
      </div>
    </div>
  );
};
