import React, { useEffect, useState } from 'react';
import { Loader2, RefreshCw, X } from 'lucide-react';

export interface ReparseEpubOptions {
  preserveMetadata: boolean;
  preserveTranslationsAndMedia: boolean;
}

interface ReparseEpubModalProps {
  isOpen: boolean;
  fileName: string;
  currentChapterCount: number;
  translatedSentenceCount: number;
  isReparsing: boolean;
  onConfirm: (options: ReparseEpubOptions) => void;
  onCancel: () => void;
}

export const ReparseEpubModal: React.FC<ReparseEpubModalProps> = ({
  isOpen,
  fileName,
  currentChapterCount,
  translatedSentenceCount,
  isReparsing,
  onConfirm,
  onCancel,
}) => {
  const [preserveMetadata, setPreserveMetadata] = useState(true);
  const [preserveTranslationsAndMedia, setPreserveTranslationsAndMedia] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isReparsing) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isReparsing, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reparse-epub-modal-title"
      onClick={() => {
        if (!isReparsing) onCancel();
      }}
    >
      <div
        className="w-full max-w-lg bg-[#FFFFFF] border border-[#D6CEBE] rounded-lg shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E5DFD3] bg-[#F4F0E8]/70 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw className="w-4 h-4 text-[#1E3A8A] shrink-0" />
            <h2
              id="reparse-epub-modal-title"
              className="text-sm font-semibold text-[#1C1917] truncate"
            >
              重新提取原 EPUB 内容
            </h2>
          </div>
          <button
            type="button"
            disabled={isReparsing}
            onClick={onCancel}
            aria-label="关闭弹窗"
            className="p-1 text-[#78716C] hover:text-[#1C1917] rounded disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs text-[#44403C]">
          <div className="p-3 rounded-md bg-[#FBF9F5] border border-[#E5DFD3] space-y-1">
            <p className="text-sm font-medium text-[#1C1917] break-all">
              {fileName || '当前 EPUB 文件'}
            </p>
            <p className="text-[11px] text-[#57534E] font-mono tabular-nums">
              当前工作区：共 {currentChapterCount} 章 · 已译 {translatedSentenceCount} 句
            </p>
          </div>

          <p className="leading-relaxed">
            将直接使用本地已保存的原 <span className="font-mono">.epub</span>{' '}
            二进制包，按最新解析规则重新提取所有章节、段落、拆句与内嵌图片。此前手工增删的章节或段落排版会被新提取结果替换。
          </p>

          <div className="space-y-2.5 pt-1">
            <label className="flex items-start gap-2.5 p-2.5 rounded border border-[#E5DFD3] bg-[#FBF9F5] cursor-pointer hover:border-[#D6CEBE]">
              <input
                type="checkbox"
                checked={preserveMetadata}
                disabled={isReparsing}
                onChange={(e) => setPreserveMetadata(e.target.checked)}
                className="mt-0.5 accent-[#1E3A8A]"
              />
              <div className="space-y-0.5">
                <div className="font-medium text-[#1C1917]">
                  保留已填写的书籍元数据与已上传封面图链
                </div>
                <p className="text-[11px] text-[#57534E]">
                  保留中文书名、作者简介、名著分类、难度/蓝思值、主题背景色以及已上传至图床的线上封面 URL。
                </p>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded border border-[#E5DFD3] bg-[#FBF9F5] cursor-pointer hover:border-[#D6CEBE]">
              <input
                type="checkbox"
                checked={preserveTranslationsAndMedia}
                disabled={isReparsing}
                onChange={(e) => setPreserveTranslationsAndMedia(e.target.checked)}
                className="mt-0.5 accent-[#1E3A8A]"
              />
              <div className="space-y-0.5">
                <div className="font-medium text-[#1C1917]">
                  自动继承已翻译的同句译文与已上传图床链接
                </div>
                <p className="text-[11px] text-[#57534E]">
                  按原英文句子精确匹配保留已有中文译文，按原图片路径保留已上传图床 URL，避免重复消耗翻译额度与重新传图。
                </p>
              </div>
            </label>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#E5DFD3] bg-[#FBF9F5] flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={isReparsing}
            onClick={onCancel}
            className="px-4 py-1.5 text-xs font-medium text-[#44403C] bg-white border border-[#D6CEBE] rounded-md hover:bg-[#F4F0E8] disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            取消
          </button>
          <button
            type="button"
            disabled={isReparsing}
            onClick={() =>
              onConfirm({
                preserveMetadata,
                preserveTranslationsAndMedia,
              })
            }
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {isReparsing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                正在重新提取...
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                确认重新提取
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
