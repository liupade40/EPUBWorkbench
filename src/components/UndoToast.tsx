import React, { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { UndoDeleteSnapshot } from '../types/epub';

interface UndoToastProps {
  snapshot: UndoDeleteSnapshot | null;
  onUndo: () => void;
  onDismiss: () => void;
}

export const UndoToast: React.FC<UndoToastProps> = ({ snapshot, onUndo, onDismiss }) => {
  const [remainingSec, setRemainingSec] = useState(15);

  useEffect(() => {
    if (!snapshot) return;
    const update = () => {
      const left = Math.max(0, Math.ceil((snapshot.expiresAt - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        onDismiss();
      }
    };
    update();
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [snapshot, onDismiss]);

  if (!snapshot) return null;

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 max-w-[92vw] flex items-center gap-4 px-5 py-3 bg-[#1C1917] text-[#FBF9F5] rounded-lg shadow-xl border border-[#44403C]">
      <span className="text-sm truncate">{snapshot.label}</span>
      <span className="text-xs font-mono tabular-nums text-[#D6CEBE] shrink-0">
        {remainingSec}s
      </span>
      <button
        type="button"
        onClick={onUndo}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#FBF9F5] text-[#1C1917] rounded hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
      >
        <RotateCcw className="w-3.5 h-3.5" />
        撤销恢复
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="p-1 text-[#A8A29E] hover:text-white transition-colors shrink-0"
        aria-label="关闭撤销提示"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};
