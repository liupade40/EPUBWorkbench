import React from 'react';
import { AlertTriangle, Trash2, X, ZoomIn } from 'lucide-react';
import { PendingDeleteAction, WorkspaceChapter } from '../types/epub';
import { LightboxImageItem, useImageLightbox } from './ImageLightbox';

interface DeleteConfirmModalProps {
  pendingAction: PendingDeleteAction | null;
  chapters: WorkspaceChapter[];
  translatingChapterIds: Set<string>;
  onConfirm: () => void;
  onCancel: () => void;
}

const PARA_TYPE_TEXT: Record<number, string> = {
  1: '文本段落',
  2: '图片段落',
  3: '音频段落',
  4: '视频段落',
};

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  pendingAction,
  chapters,
  translatingChapterIds,
  onConfirm,
  onCancel,
}) => {
  const { openImage, openGallery } = useImageLightbox();
  if (!pendingAction) return null;

  let title = '确认执行删除操作？';
  let confirmLabel = '确认删除';
  let previewBlock: React.ReactNode = null;
  let impacts: React.ReactNode[] = [];

  if (pendingAction.kind === 'chapters') {
    const idSet = new Set(pendingAction.chapterIds);
    const chaptersToDelete = chapters.filter((c) => idSet.has(c.id));
    if (chaptersToDelete.length === 0) return null;

    const isBatch = chaptersToDelete.length > 1;
    const hasTranslating = chaptersToDelete.some((c) => translatingChapterIds.has(c.id));
    const pendingMediaCount = chaptersToDelete.reduce(
      (sum, c) =>
        sum +
        c.Paragraphs.filter((p) => p.Type === 2 && (!p.MediaUrl || p.MediaUrl.startsWith('blob:'))).length,
      0
    );

    title = isBatch
      ? `确认删除选中的 ${chaptersToDelete.length} 个章节？`
      : `确认删除章节「${chaptersToDelete[0].Name || '未命名章节'}」？`;

    if (isBatch) {
      previewBlock = (
        <div className="max-h-28 overflow-y-auto border border-[#E5DFD3] rounded-md bg-[#FBF9F5] px-3 py-2 space-y-1 text-xs text-[#1C1917]">
          {chaptersToDelete.map((c, idx) => (
            <div key={c.id} className="truncate">
              {idx + 1}. {c.Name || '未命名章节'}
            </div>
          ))}
        </div>
      );
    }

    impacts = [
      <li key="1">章节目录立即移除并重新排列顺序，当前编辑区将自动切换至相邻章节；</li>,
      <li key="2">
        结构化 JSON 中的 <code className="font-mono text-[#1C1917]">Chapters</code> 将同步剔除对应内容，后续重新提取不会恢复已删除章节；
      </li>,
      <li key="3">已删除章节的翻译状态与翻译记录将被清除，整体翻译进度按现存章节重新计算；</li>,
      ...(hasTranslating
        ? [
            <li key="translating" className="text-[#B91C1C] font-medium">
              所选章节当前正在执行大模型翻译，确认删除将立即中止该章节的网络翻译请求；
            </li>,
          ]
        : []),
      <li key="4">
        该章节段落中尚未上传的图片引用（{pendingMediaCount} 项）将不再进入上传队列和最终 JSON；已上传到服务器的图片不会自动删除；
      </li>,
      <li key="5">其他章节已编辑的正文内容与已完成的翻译记录不会受到影响。</li>,
    ];
  } else if (pendingAction.kind === 'media_cover') {
    title = '确认移除书籍封面图片？';
    if (pendingAction.previewUrl) {
      const coverUrl = pendingAction.previewUrl;
      previewBlock = (
        <div className="flex items-center gap-3 p-2.5 rounded-md border border-[#E5DFD3] bg-[#FBF9F5]">
          <button
            type="button"
            onClick={() =>
              openImage({
                src: coverUrl,
                title: '书籍封面 (Cover)',
                subtitle: pendingAction.sourceLabel,
              })
            }
            title="点击查看大图"
            aria-label="点击放大查看待移除封面"
            className="group relative w-12 h-16 rounded border border-[#D6CEBE] overflow-hidden shrink-0 cursor-zoom-in"
          >
            <img
              src={coverUrl}
              alt="待移除封面预览"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/30 transition-colors flex items-center justify-center">
              <ZoomIn className="w-3.5 h-3.5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
            </span>
          </button>
          <div className="text-xs text-[#44403C] min-w-0">
            <div className="font-medium text-[#1C1917]">书籍封面 (Cover)</div>
            <div className="text-[#78716C] truncate">{pendingAction.sourceLabel}</div>
          </div>
        </div>
      );
    }
    impacts = [
      <li key="1">封面本地预览与远程地址将被移除；</li>,
      <li key="2">
        目标 JSON 中的 <code className="font-mono text-[#1C1917]">Cover</code> 字段将同步清空（已上传至远端服务器的文件不会被物理删除）。
      </li>,
    ];
  } else if (pendingAction.kind === 'media_paragraph') {
    title = '确认删除图片及对应的 JSON 段落？';
    const paraPreviewUrl = pendingAction.previewUrl;
    previewBlock = (
      <div className="flex items-center gap-3 p-2.5 rounded-md border border-[#E5DFD3] bg-[#FBF9F5]">
        {paraPreviewUrl && (
          <button
            type="button"
            onClick={() =>
              openImage({
                src: paraPreviewUrl,
                title: pendingAction.label,
              })
            }
            title="点击查看大图"
            aria-label={`点击放大查看：${pendingAction.label}`}
            className="group relative w-14 h-14 rounded border border-[#D6CEBE] bg-white overflow-hidden shrink-0 cursor-zoom-in"
          >
            <img
              src={paraPreviewUrl}
              alt="待删除图片预览"
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain"
            />
            <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/30 transition-colors flex items-center justify-center">
              <ZoomIn className="w-3.5 h-3.5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
            </span>
          </button>
        )}
        <div className="text-xs text-[#44403C] min-w-0">
          <div className="font-medium text-[#1C1917] break-words">{pendingAction.label}</div>
        </div>
      </div>
    );
    impacts = [
      <li key="1">该图片项将从图片上传列表中移除；</li>,
      <li key="2">
        对应章节中的该图片段落（<code className="font-mono text-[#1C1917]">Type: 2</code>）及结构化 JSON 段落将同步删除。
      </li>,
    ];
  } else if (pendingAction.kind === 'media_batch') {
    const totalSelected =
      (pendingAction.includeCover ? 1 : 0) + pendingAction.paragraphTargets.length;
    title = `确认批量删除选中的 ${totalSelected} 项图片？`;
    const batchGallery: Array<{ key: string; item: LightboxImageItem }> = [];
    if (pendingAction.includeCover && pendingAction.coverPreviewUrl) {
      batchGallery.push({
        key: '__cover__',
        item: {
          src: pendingAction.coverPreviewUrl,
          title: '书籍封面 (Cover)',
          subtitle: pendingAction.coverLabel,
        },
      });
    }
    pendingAction.paragraphTargets.forEach((t, idx) => {
      if (t.previewUrl) {
        batchGallery.push({
          key: `${t.chapterId}_${t.paragraphId}_${idx}`,
          item: {
            src: t.previewUrl,
            title: t.label,
          },
        });
      }
    });
    const openBatchThumb = (key: string) => {
      const idx = batchGallery.findIndex((g) => g.key === key);
      if (idx >= 0) {
        openGallery(
          batchGallery.map((g) => g.item),
          idx
        );
      }
    };
    previewBlock = (
      <div className="max-h-40 overflow-y-auto border border-[#E5DFD3] rounded-md bg-[#FBF9F5] p-2.5 space-y-2 text-xs text-[#1C1917]">
        {pendingAction.includeCover && (
          <div className="flex items-center gap-2.5">
            {pendingAction.coverPreviewUrl && (
              <button
                type="button"
                onClick={() => openBatchThumb('__cover__')}
                title="点击查看大图"
                aria-label="点击放大查看封面预览"
                className="group relative w-9 h-9 rounded border border-[#D6CEBE] bg-white overflow-hidden shrink-0 cursor-zoom-in"
              >
                <img
                  src={pendingAction.coverPreviewUrl}
                  alt="封面预览"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/30 transition-colors flex items-center justify-center">
                  <ZoomIn className="w-3 h-3 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                </span>
              </button>
            )}
            <div className="min-w-0 truncate">
              <span className="font-medium">书籍封面 (Cover)</span>
              {pendingAction.coverLabel && (
                <span className="text-[#78716C] ml-1.5">{pendingAction.coverLabel}</span>
              )}
            </div>
          </div>
        )}
        {pendingAction.paragraphTargets.map((item, idx) => {
          const thumbKey = `${item.chapterId}_${item.paragraphId}_${idx}`;
          return (
            <div key={thumbKey} className="flex items-center gap-2.5">
              {item.previewUrl && (
                <button
                  type="button"
                  onClick={() => openBatchThumb(thumbKey)}
                  title="点击查看大图"
                  aria-label={`点击放大查看：${item.label}`}
                  className="group relative w-9 h-9 rounded border border-[#D6CEBE] bg-white overflow-hidden shrink-0 cursor-zoom-in"
                >
                  <img
                    src={item.previewUrl}
                    alt={item.label}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                  <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/30 transition-colors flex items-center justify-center">
                    <ZoomIn className="w-3 h-3 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                  </span>
                </button>
              )}
              <div className="min-w-0 truncate">{item.label}</div>
            </div>
          );
        })}
      </div>
    );
    impacts = [
      ...(pendingAction.includeCover
        ? [
            <li key="cover">
              书籍封面预览与远程地址将被移除，目标 JSON 中的{' '}
              <code className="font-mono text-[#1C1917]">Cover</code> 字段同步清空；
            </li>,
          ]
        : []),
      ...(pendingAction.paragraphTargets.length > 0
        ? [
            <li key="paras">
              选中的 {pendingAction.paragraphTargets.length} 项正文章节图片段落（
              <code className="font-mono text-[#1C1917]">Type: 2</code>
              ）将从对应章节及结构化 JSON 中同步删除；
            </li>,
          ]
        : []),
      <li key="remote">
        已上传到远端服务器的文件不会被物理删除，仅移除本书工作区与 JSON 中的引用。
      </li>,
    ];
  } else if (pendingAction.kind === 'paragraph') {
    title = `确认删除「${pendingAction.chapterName || '未命名章节'}」第 ${pendingAction.paragraphIndex + 1} 段？`;
    previewBlock = (
      <div className="p-3 rounded-md border border-[#E5DFD3] bg-[#FBF9F5] text-xs space-y-1">
        <div className="font-medium text-[#1C1917]">
          段落 #{pendingAction.paragraphIndex + 1} · {PARA_TYPE_TEXT[pendingAction.paragraphType] || '段落'}
        </div>
        <div className="text-[#57534E] line-clamp-3 break-words">
          {pendingAction.previewText || '（空段落）'}
        </div>
      </div>
    );
    impacts = [
      <li key="1">该段落包含的全部句子或媒体链接将从本章节中删除；</li>,
      <li key="2">结构化 JSON 与章节预览内容将同步更新。</li>,
    ];
  } else if (pendingAction.kind === 'sentence') {
    title = `确认删除第 ${pendingAction.paragraphIndex + 1} 段第 ${pendingAction.sentenceIndex + 1} 句？`;
    previewBlock = (
      <div className="p-3 rounded-md border border-[#E5DFD3] bg-[#FBF9F5] text-xs space-y-1.5">
        <div className="text-[#57534E]">
          所属章节：{pendingAction.chapterName || '未命名章节'}
        </div>
        <div className="text-[#1C1917] break-words">
          <span className="font-medium text-[#78716C]">原文：</span>
          {pendingAction.textPreview || '（空）'}
        </div>
        {pendingAction.translationPreview && (
          <div className="text-[#44403C] break-words">
            <span className="font-medium text-[#78716C]">译文：</span>
            {pendingAction.translationPreview}
          </div>
        )}
      </div>
    );
    impacts = [
      <li key="1">该句原文及译文将从所在段落及结构化 JSON 中移除；</li>,
      <li key="2">章节句数统计与翻译进度将同步更新。</li>,
    ];
  } else if (pendingAction.kind === 'book_record') {
    title = `确认从书库删除《${pendingAction.titleDisplay || pendingAction.fileName}》记录？`;
    previewBlock = (
      <div className="p-3 rounded-md border border-[#E5DFD3] bg-[#FBF9F5] text-xs space-y-1">
        <div className="font-medium text-[#1C1917]">
          {pendingAction.titleDisplay || '未命名书籍'}
        </div>
        <div className="font-mono text-[#78716C] truncate">{pendingAction.fileName}</div>
      </div>
    );
    impacts = [
      <li key="1">将从本地「EPUB 书库与流程记录」中删除该书籍档案与历史提交快照；</li>,
      <li key="2">若需保留请勿删除，或删除后 15 秒内点击撤销恢复。</li>,
    ];
  } else if (pendingAction.kind === 'category') {
    title = `确认删除分类「${pendingAction.value || `分类 ${pendingAction.index + 1}`}」？`;
    impacts = [
      <li key="1">该分类项将从名著分类 (Category) 列表中移除并同步更新 JSON；</li>,
      <li key="2">后续仍可在元数据区随时手动添加。</li>,
    ];
  } else if (pendingAction.kind === 'clear_draft') {
    title = '确认清空当前工作区草稿？';
    confirmLabel = '确认清空';
    impacts = [
      <li key="1">
        将清空当前工作区中的《{pendingAction.bookTitle || '未命名书籍'}》（共 {pendingAction.chaptersCount} 章）草稿视图与暂存媒体；
      </li>,
      <li key="2">已自动归档在「EPUB 书库」中的记录及接口配置不会被清除；</li>,
    ];
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/40 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-modal-title"
    >
      <div className="w-full max-w-lg bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg shadow-lg overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5DFD3] bg-[#FBF9F5]">
          <div className="flex items-center gap-2.5 text-[#B91C1C] min-w-0">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h3 id="delete-modal-title" className="text-base font-semibold text-[#1C1917] break-words">
              {title}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 text-[#57534E] hover:text-[#1C1917] rounded-md hover:bg-[#EBE6DF]/60 transition-colors shrink-0"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4 text-sm text-[#44403C]">
          {previewBlock}

          <p className="font-medium text-[#1C1917]">执行后将同步产生以下影响：</p>
          <ul className="space-y-2 text-xs leading-relaxed text-[#57534E] list-disc pl-4">
            {impacts}
          </ul>

          <p className="text-xs text-[#1E3A8A] bg-[#1E3A8A]/5 border border-[#1E3A8A]/20 rounded-md px-3 py-2">
            提示：确认后 15 秒内可通过页面底部的提示条点击「撤销恢复」还原。
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-[#E5DFD3] bg-[#FBF9F5]">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-[#1C1917] bg-white border border-[#D6CEBE] rounded-md hover:bg-[#F4F0E8] transition-colors whitespace-nowrap shrink-0"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-4 h-4" />
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
