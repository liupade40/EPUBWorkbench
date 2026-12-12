import React from 'react';
import { AlertTriangle, FileText, RotateCcw, Upload, X } from 'lucide-react';
import { EpubLibraryRecord } from '../types/epub';
import { EPUB_STATUS_META } from '../utils/jsonTransform';

interface DuplicateEpubModalProps {
  pendingFile: File | null;
  existingRecord: EpubLibraryRecord | null;
  isSameHash: boolean;
  onOverwrite: () => void;
  onLoadExisting: () => void;
  onCancel: () => void;
}

export const DuplicateEpubModal: React.FC<DuplicateEpubModalProps> = ({
  pendingFile,
  existingRecord,
  isSameHash,
  onOverwrite,
  onLoadExisting,
  onCancel,
}) => {
  if (!pendingFile || !existingRecord) return null;

  const statusMeta = EPUB_STATUS_META[existingRecord.status] || EPUB_STATUS_META.parsed;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="duplicate-epub-title"
    >
      <div className="w-full max-w-lg bg-[#FFFFFF] border border-[#D6CEBE] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E5DFD3] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-[#B45309] shrink-0" />
            <h2 id="duplicate-epub-title" className="text-base font-semibold text-[#1C1917]">
              检测到重复的 EPUB 上传记录
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-[#78716C] hover:text-[#1C1917] rounded"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm text-[#44403C]">
          <p className="leading-relaxed">
            书库中已存在
            <span className="font-semibold text-[#1C1917]">
              {isSameHash ? '文件内容完全一致' : '同文件名的 EPUB'}
            </span>
            记录。是否要覆盖现有记录并重新解析？若不覆盖，本次上传将被取消。
          </p>

          <div className="bg-[#FBF9F5] border border-[#E5DFD3] rounded-md p-3.5 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#1C1917]">
              <FileText className="w-4 h-4 text-[#1E3A8A] shrink-0" />
              <span className="truncate">{existingRecord.titleDisplay || existingRecord.fileName}</span>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[#57534E]">
              <div className="truncate">
                原文件：<span className="font-mono text-[#1C1917]">{existingRecord.fileName}</span>
              </div>
              <div>
                当前状态：
                <span className={`font-semibold ${statusMeta.toneClass}`}>{statusMeta.label}</span>
              </div>
              <div className="font-mono tabular-nums">
                进度：{existingRecord.chaptersCount} 章 · {existingRecord.translatedSentences}/
                {existingRecord.totalSentences} 句
              </div>
              <div className="font-mono tabular-nums">
                更新：{new Date(existingRecord.updatedAt).toLocaleString('zh-CN', { hour12: false })}
              </div>
            </div>
            <div className="pt-1 border-t border-[#E5DFD3] text-[#57534E] font-mono tabular-nums">
              本次待传：{pendingFile.name}（{(pendingFile.size / 1024 / 1024).toFixed(2)} MB）
            </div>
          </div>

          <p className="text-xs text-[#B45309]">
            提示：选择「覆盖并重新解析」会重置该书目前的章节删改、译文与图片状态；如需保留原有进度，请取消上传或直接载入原记录。
          </p>
        </div>

        <div className="px-5 py-3.5 bg-[#F4F0E8] border-t border-[#E5DFD3] flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 text-xs font-medium text-[#44403C] bg-white border border-[#D6CEBE] rounded-md hover:bg-[#FBF9F5] whitespace-nowrap shrink-0"
          >
            不覆盖，取消上传
          </button>
          <button
            type="button"
            onClick={onLoadExisting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded-md hover:bg-[#1E3A8A]/5 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            载入原记录继续编辑
          </button>
          <button
            type="button"
            onClick={onOverwrite}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            覆盖并重新解析
          </button>
        </div>
      </div>
    </div>
  );
};
