import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export interface RibbonDropdownItem {
  key: string;
  label: string;
  description?: string;
  icon: React.ReactNode;
  active?: boolean;
  onClick: () => void;
}

export interface RibbonDropdownButtonProps {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  title?: string;
  dropdownTitle?: string;
  onClick: () => void;
  items: RibbonDropdownItem[];
  menuWidth?: string;
}

export const RibbonDropdownButton: React.FC<RibbonDropdownButtonProps> = ({
  label,
  icon,
  active = false,
  title,
  dropdownTitle = '選擇類型',
  onClick,
  items,
  menuWidth = 'w-44',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  return (
    <div ref={containerRef} className="relative flex items-center h-[60px] shrink-0">
      <button
        type="button"
        onClick={onClick}
        className={`flex flex-col items-center justify-center px-1.5 py-1 min-w-[50px] h-full rounded-l transition-colors text-xs select-none ${
          active
            ? 'bg-blue-600/30 text-blue-300 border-y border-l border-blue-500/50 hover:bg-blue-600/40'
            : 'text-slate-300 hover:bg-slate-700/60 hover:text-white'
        }`}
        title={title || label}
      >
        <div className="w-6 h-6 flex items-center justify-center mb-1">{icon}</div>
        <span className="leading-tight text-[11px] text-center font-medium whitespace-nowrap">
          {label}
        </span>
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        className={`flex items-center justify-center w-4 h-full rounded-r transition-colors border-l ${
          active
            ? 'bg-blue-600/30 text-blue-300 border-y border-r border-l-blue-500/30 border-blue-500/50 hover:bg-blue-600/40'
            : 'text-slate-400 hover:bg-slate-700/60 hover:text-white border-transparent'
        }`}
        title={dropdownTitle}
      >
        <ChevronDown className="w-3 h-3" />
      </button>

      {isOpen && (
        <div
          className={`absolute top-[62px] left-0 z-50 ${menuWidth} bg-slate-900 border border-slate-700 rounded-md shadow-xl py-1 text-xs`}
          onClick={() => setIsOpen(false)}
        >
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.onClick}
              className={`flex items-center w-full px-2.5 py-2 text-left gap-2 hover:bg-slate-800 transition-colors ${
                item.active ? 'text-blue-400 font-semibold bg-slate-800/60' : 'text-slate-300'
              }`}
            >
              <div className="w-5 h-5 flex items-center justify-center shrink-0">
                {item.icon}
              </div>
              <div className="flex-1">
                <div className="text-xs">{item.label}</div>
                {item.description && (
                  <div className="text-[10px] text-slate-500">{item.description}</div>
                )}
              </div>
              {item.active && <Check className="w-3.5 h-3.5 text-blue-400" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
