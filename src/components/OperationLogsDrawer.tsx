import React, { useEffect, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { OperationLog } from '../types/epub';

interface OperationLogsDrawerProps {
  isOpen: boolean;
  logs: OperationLog[];
  onClose: () => void;
  onClearLogs: () => void;
}

export const OperationLogsDrawer: React.FC<OperationLogsDrawerProps> = ({
  isOpen,
  logs,
  onClose,
  onClearLogs,
}) => {
  const [confirmingClear, setConfirmingClear] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setConfirmingClear(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#1C1917]/30 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="操作记录与异常日志"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-[#FFFFFF] h-full border-l border-[#E5DFD3] flex flex-col shadow-xl">
        <div className="px-5 py-4 border-b border-[#E5DFD3] bg-[#FBF9F5] flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-[#1C1917]">操作记录与异常日志</h3>
            <p className="text-xs text-[#57534E]">记录解析、删章、翻译、上传及接口提交实时状态</p>
          </div>
          <div className="flex items-center gap-2">
            {logs.length > 0 &&
              (confirmingClear ? (
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      onClearLogs();
                      setConfirmingClear(false);
                    }}
                    className="px-2 py-1 font-medium text-white bg-[#B91C1C] rounded hover:bg-[#991B1B] whitespace-nowrap"
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(false)}
                    className="px-2 py-1 text-[#57534E] bg-[#F4F0E8] rounded hover:bg-[#EBE6DF] whitespace-nowrap"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingClear(true)}
                  className="p-1.5 text-[#78716C] hover:text-[#B91C1C] rounded"
                  title="清空日志"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              ))}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-[#57534E] hover:text-[#1C1917] rounded"
              aria-label="关闭日志面板"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#E5DFD3]">
          {logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#78716C]">暂无操作记录</div>
          ) : (
            logs.map((log) => (
              <div key={log.id} className="px-5 py-3 space-y-1 text-xs">
                <div className="flex items-center justify-between text-[#78716C] font-mono tabular-nums">
                  <span>{log.stage}</span>
                  <span>{new Date(log.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                </div>
                <p
                  className={
                    log.level === 'error'
                      ? 'text-[#B91C1C]'
                      : log.level === 'warning'
                        ? 'text-[#B45309]'
                        : log.level === 'success'
                          ? 'text-[#15803D]'
                          : 'text-[#1C1917]'
                  }
                >
                  {log.message}
                </p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
