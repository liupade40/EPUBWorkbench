import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookText,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  Layers,
  Music,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Video,
  ZoomIn,
} from 'lucide-react';
import {
  ChapterTranslationState,
  MediaAssetRecord,
  ParagraphType,
  WorkspaceChapter,
  WorkspaceParagraph,
} from '../types/epub';
import { ChapterBoundaryCheckResult, countChapterWords } from '../utils/jsonTransform';
import { buildSentencesPreservingTranslations } from '../utils/sentenceSplitter';
import { LightboxImageItem, useImageLightbox } from './ImageLightbox';

interface StepChapterManagerProps {
  chapters: WorkspaceChapter[];
  activeChapterId: string | null;
  translationStates: Record<string, ChapterTranslationState>;
  mediaAssets: Record<string, MediaAssetRecord>;
  boundaryChecks?: ChapterBoundaryCheckResult[];
  onSelectChapter: (chapterId: string) => void;
  onUpdateChapter: (chapterId: string, updater: (prev: WorkspaceChapter) => WorkspaceChapter) => void;
  onAddChapter: () => void;
  onRequestDeleteChapters: (chapterIds: string[]) => void;
  onRequestDeleteParagraph: (chapterId: string, paragraphId: string) => void;
  onAttachParagraphImage: (chapterId: string, paragraphId: string, file: File) => void;
  onAcknowledgeChapterBoundary?: (chapterId: string) => void;
  onExtractAllJson: () => void;
  onPrevStep: () => void;
  onNextStep: () => void;
}

const TYPE_LABELS: Record<ParagraphType, string> = {
  1: '1 · 文本段落',
  2: '2 · 图片段落',
  3: '3 · 音频段落',
  4: '4 · 视频段落',
};

export const StepChapterManager: React.FC<StepChapterManagerProps> = ({
  chapters,
  activeChapterId,
  translationStates,
  mediaAssets,
  boundaryChecks = [],
  onSelectChapter,
  onUpdateChapter,
  onAddChapter,
  onRequestDeleteChapters,
  onRequestDeleteParagraph,
  onAttachParagraphImage,
  onAcknowledgeChapterBoundary,
  onExtractAllJson,
  onPrevStep,
  onNextStep,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedSentences, setExpandedSentences] = useState<Set<string>>(new Set());
  const [showBoundaryCompare, setShowBoundaryCompare] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [pendingImageTarget, setPendingImageTarget] = useState<{
    chapterId: string;
    paragraphId: string;
  } | null>(null);

  const { openGallery } = useImageLightbox();

  const activeChapter = useMemo(
    () => chapters.find((c) => c.id === activeChapterId) || chapters[0] || null,
    [chapters, activeChapterId]
  );

  const chapterImageGallery = useMemo<
    { paragraphId: string; item: LightboxImageItem }[]
  >(() => {
    if (!activeChapter) return [];
    const result: { paragraphId: string; item: LightboxImageItem }[] = [];
    activeChapter.Paragraphs.forEach((p, idx) => {
      if (p.Type !== 2) return;
      const asset = p.AssetId ? mediaAssets[p.AssetId] : undefined;
      const src = asset?.previewUrl || p.MediaUrl;
      if (!src) return;
      result.push({
        paragraphId: p.id,
        item: {
          src,
          title: `${activeChapter.Name} · 第 ${idx + 1} 段插图`,
          subtitle: asset?.fileName,
          fileSizeBytes: asset?.size,
        },
      });
    });
    return result;
  }, [activeChapter, mediaAssets]);

  const boundaryByChapterId = useMemo(() => {
    const map = new Map<string, ChapterBoundaryCheckResult>();
    for (const b of boundaryChecks) {
      map.set(b.chapterId, b);
    }
    return map;
  }, [boundaryChecks]);

  const activeBoundary = activeChapter ? boundaryByChapterId.get(activeChapter.id) : undefined;

  const filteredChapters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((c) => c.Name.toLowerCase().includes(q));
  }, [chapters, searchQuery]);

  // Keep selectedIds valid if chapters were deleted
  const validSelectedIds = useMemo(() => {
    const existing = new Set(chapters.map((c) => c.id));
    return Array.from(selectedIds).filter((id) => existing.has(id));
  }, [chapters, selectedIds]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    const allFilteredSelected =
      filteredChapters.length > 0 && filteredChapters.every((c) => validSelectedIds.includes(c.id));
    if (allFilteredSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filteredChapters.forEach((c) => next.delete(c.id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filteredChapters.forEach((c) => next.add(c.id));
        return next;
      });
    }
  };

  const toggleSentenceAccordion = (paraId: string) => {
    setExpandedSentences((prev) => {
      const next = new Set(prev);
      if (next.has(paraId)) next.delete(paraId);
      else next.add(paraId);
      return next;
    });
  };

  const handleParagraphTextChange = (chapterId: string, paraId: string, rawText: string) => {
    onUpdateChapter(chapterId, (chap) => ({
      ...chap,
      Paragraphs: chap.Paragraphs.map((p) => {
        if (p.id !== paraId) return p;
        return {
          ...p,
          RawText: rawText,
          Sentences:
            p.Type === 1 ? buildSentencesPreservingTranslations(rawText, p.Sentences) : p.Sentences,
        };
      }),
    }));
  };

  const handleParagraphTypeChange = (chapterId: string, paraId: string, nextType: ParagraphType) => {
    onUpdateChapter(chapterId, (chap) => ({
      ...chap,
      Paragraphs: chap.Paragraphs.map((p) => {
        if (p.id !== paraId) return p;
        return {
          ...p,
          Type: nextType,
          Sentences:
            nextType === 1
              ? buildSentencesPreservingTranslations(p.RawText, p.Sentences)
              : [],
        };
      }),
    }));
  };

  const handleMoveParagraph = (chapterId: string, index: number, direction: -1 | 1) => {
    onUpdateChapter(chapterId, (chap) => {
      const target = index + direction;
      if (target < 0 || target >= chap.Paragraphs.length) return chap;
      const copy = [...chap.Paragraphs];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return { ...chap, Paragraphs: copy };
    });
  };

  const handleDeleteParagraph = (chapterId: string, paraId: string) => {
    onRequestDeleteParagraph(chapterId, paraId);
  };

  const handleAddParagraph = (chapterId: string, type: ParagraphType) => {
    const newPara: WorkspaceParagraph = {
      id: `para_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      Type: type,
      MediaUrl: '',
      RawText: '',
      Sentences: [],
    };
    onUpdateChapter(chapterId, (chap) => ({
      ...chap,
      Paragraphs: [...chap.Paragraphs, newPara],
    }));
  };

  const handleSentenceFieldChange = (
    chapterId: string,
    paraId: string,
    sentIdx: number,
    field: 'Text' | 'Translation',
    value: string
  ) => {
    onUpdateChapter(chapterId, (chap) => ({
      ...chap,
      Paragraphs: chap.Paragraphs.map((p) => {
        if (p.id !== paraId) return p;
        const nextSentences = p.Sentences.map((s, idx) =>
          idx === sentIdx ? { ...s, [field]: value } : s
        );
        return {
          ...p,
          Sentences: nextSentences,
          RawText:
            field === 'Text'
              ? nextSentences.map((s) => s.Text).filter(Boolean).join(' ')
              : p.RawText,
        };
      }),
    }));
  };

  const handleImageFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && pendingImageTarget) {
      onAttachParagraphImage(pendingImageTarget.chapterId, pendingImageTarget.paragraphId, file);
    }
    setPendingImageTarget(null);
    e.target.value = '';
  };

  return (
    <div className="max-w-[1440px] mx-auto px-6 py-6 space-y-5">
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        onChange={handleImageFilePicked}
        className="hidden"
      />

      {/* Step Header & Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD3] pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-[#57534E]">步骤 02 / 章节目录与正文校对</p>
          <h1 className="text-2xl font-semibold text-[#1C1917] mt-0.5">
            章节浏览、正文编辑与章节删除
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onPrevStep}
            className="px-4 py-2 text-sm font-medium text-[#44403C] bg-white border border-[#D6CEBE] rounded-md hover:bg-[#F4F0E8] transition-colors whitespace-nowrap shrink-0"
          >
            上一步
          </button>
          <button
            type="button"
            disabled={chapters.length === 0}
            onClick={() => {
              onExtractAllJson();
              onNextStep();
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-4 h-4" />
            提取内容并前往翻译
          </button>
        </div>
      </div>

      {/* Main Split Publishing Desk */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Chapter Directory Rail */}
        <aside className="lg:col-span-4 xl:col-span-3 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden">
          <div className="p-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1C1917] font-mono tabular-nums">
                章节目录 ({chapters.length})
              </span>
              <button
                type="button"
                onClick={onAddChapter}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A] hover:underline whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                新建章节
              </button>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#78716C] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选章节标题..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>

            {chapters.length > 0 && (
              <div className="flex items-center justify-between pt-0.5 text-xs">
                <label className="inline-flex items-center gap-1.5 text-[#57534E] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={
                      filteredChapters.length > 0 &&
                      filteredChapters.every((c) => validSelectedIds.includes(c.id))
                    }
                    onChange={toggleSelectAllFiltered}
                    className="rounded border-[#D6CEBE]"
                  />
                  <span>全选当前</span>
                </label>

                {validSelectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onRequestDeleteChapters(validSelectedIds)}
                    className="inline-flex items-center gap-1 text-[#B91C1C] font-medium hover:underline whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    批量删除 ({validSelectedIds.length})
                  </button>
                )}
              </div>
            )}
          </div>

          {chapters.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#57534E] space-y-3">
              <p>当前没有剩余章节。</p>
              <button
                type="button"
                onClick={onAddChapter}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1E3A8A] border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5"
              >
                <Plus className="w-3.5 h-3.5" />
                手动新建章节
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#E5DFD3] max-h-[640px] overflow-y-auto">
              {filteredChapters.map((chap) => {
                const actualIndex = chapters.findIndex((c) => c.id === chap.id);
                const isActive = activeChapter?.id === chap.id;
                const isChecked = validSelectedIds.includes(chap.id);
                const sentCount = chap.Paragraphs.reduce(
                  (sum, p) => sum + (p.Type === 1 ? p.Sentences.length : 0),
                  0
                );
                const wordCount = countChapterWords(chap);
                const tState = translationStates[chap.id];
                const isTranslating = tState?.status === 'translating';

                return (
                  <div
                    key={chap.id}
                    className={`group flex items-start gap-2 px-3 py-2.5 transition-colors ${
                      isActive ? 'bg-[#1E3A8A]/6' : 'hover:bg-[#FBF9F5]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleSelect(chap.id)}
                      aria-label={`选择章节 ${chap.Name}`}
                      className="mt-1 rounded border-[#D6CEBE] shrink-0 cursor-pointer"
                    />

                    <button
                      type="button"
                      onClick={() => onSelectChapter(chap.id)}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-mono tabular-nums text-[#78716C] shrink-0">
                          {String(actualIndex + 1).padStart(2, '0')}
                        </span>
                        <span
                          className={`text-sm truncate ${
                            isActive ? 'font-semibold text-[#1E3A8A]' : 'font-medium text-[#1C1917]'
                          }`}
                          title={chap.Name}
                        >
                          {chap.Name || '未命名章节'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#57534E] font-mono tabular-nums">
                        <span>{chap.Paragraphs.length} 段</span>
                        <span aria-hidden="true">·</span>
                        <span>{sentCount} 句</span>
                        <span aria-hidden="true">·</span>
                        <span>{wordCount.toLocaleString()} 词</span>
                        {isTranslating && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#1E3A8A] font-sans font-medium">翻译中</span>
                          </>
                        )}
                        {tState?.status === 'completed' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#15803D] font-sans">已译</span>
                          </>
                        )}
                        {(() => {
                          const bCheck = boundaryByChapterId.get(chap.id);
                          if (bCheck?.hasSourceBaseline && !bCheck.passed) {
                            return (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#B91C1C] font-sans font-medium">首尾不一致</span>
                              </>
                            );
                          }
                          return null;
                        })()}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onRequestDeleteChapters([chap.id])}
                      title="删除此章节"
                      aria-label={`删除章节 ${chap.Name}`}
                      className="p-1.5 text-[#78716C] hover:text-[#B91C1C] hover:bg-[#B91C1C]/10 rounded transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right Chapter Manuscript Editor */}
        <section className="lg:col-span-8 xl:col-span-9 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg min-h-[540px]">
          {!activeChapter ? (
            <div className="h-[460px] flex flex-col items-center justify-center p-8 text-center space-y-3">
              <Layers className="w-10 h-10 text-[#A8A29E]" />
              <h2 className="text-lg font-semibold text-[#1C1917]">暂无可编辑的章节</h2>
              <p className="text-sm text-[#57534E] max-w-md">
                所有章节已被删除或尚未导入 EPUB 文件。您可以返回上一步重新上传 EPUB，或手动新建章节。
              </p>
              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={onPrevStep}
                  className="px-4 py-2 text-sm font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF]"
                >
                  返回导入 EPUB
                </button>
                <button
                  type="button"
                  onClick={onAddChapter}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90"
                >
                  <Plus className="w-4 h-4" />
                  手动新建章节
                </button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[#E5DFD3]">
              {/* Chapter Title Header */}
              <div className="p-5 bg-[#FBF9F5] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex-1 min-w-[260px]">
                    <label className="block text-[11px] font-medium text-[#57534E] mb-1">
                      章节名称 (Name)
                    </label>
                    <input
                      type="text"
                      value={activeChapter.Name}
                      onChange={(e) =>
                        onUpdateChapter(activeChapter.id, (c) => ({ ...c, Name: e.target.value }))
                      }
                      placeholder="输入章节标题..."
                      className="w-full px-3 py-2 text-base font-editorial font-semibold text-[#1C1917] bg-white border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
                    />
                  </div>

                  <div className="flex items-center gap-3 self-end">
                    <span className="text-xs font-mono tabular-nums text-[#57534E]">
                      {activeChapter.Paragraphs.length} 段 ·{' '}
                      {activeChapter.Paragraphs.reduce(
                        (s, p) => s + (p.Type === 1 ? p.Sentences.length : 0),
                        0
                      )}{' '}
                      句 · {countChapterWords(activeChapter).toLocaleString()} 词
                    </span>
                    <button
                      type="button"
                      onClick={() => onRequestDeleteChapters([activeChapter.id])}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#B91C1C] bg-white border border-[#B91C1C]/30 rounded-md hover:bg-[#B91C1C]/5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      删除当前章节
                    </button>
                  </div>
                </div>

                {activeBoundary?.hasSourceBaseline && (
                  <div
                    className={`rounded-md border px-3.5 py-2.5 text-xs space-y-2 ${
                      activeBoundary.passed
                        ? 'bg-[#15803D]/5 border-[#15803D]/20 text-[#15803D]'
                        : 'bg-[#B91C1C]/5 border-[#B91C1C]/25 text-[#B91C1C]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-medium">
                        {activeBoundary.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>
                          {activeBoundary.passed
                            ? 'EPUB 首尾一致性校验通过（章节开头与结尾均与原 EPUB 一致）'
                            : `EPUB 首尾一致性校验未通过：${[
                                !activeBoundary.startMatched && '开头不一致',
                                !activeBoundary.endMatched && '结尾不一致',
                              ]
                                .filter(Boolean)
                                .join('、')}`}
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setShowBoundaryCompare((v) => !v)}
                          className="underline hover:opacity-80 whitespace-nowrap"
                        >
                          {showBoundaryCompare ? '收起首尾对比' : '查看首尾对比'}
                        </button>
                        {!activeBoundary.passed && onAcknowledgeChapterBoundary && (
                          <button
                            type="button"
                            onClick={() => onAcknowledgeChapterBoundary(activeChapter.id)}
                            className="px-2.5 py-1 bg-white text-[#1C1917] border border-[#D6CEBE] rounded hover:bg-[#F4F0E8] whitespace-nowrap"
                          >
                            采纳当前人工修改为新基准
                          </button>
                        )}
                      </div>
                    </div>

                    {showBoundaryCompare && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-current/15 text-[#1C1917]">
                        <div className="bg-white/90 p-2.5 rounded border border-[#E5DFD3] space-y-1">
                          <div className="text-[11px] font-medium text-[#57534E]">
                            开头对比（{activeBoundary.startMatched ? '一致' : '不一致'}）
                          </div>
                          <div className="text-[11px]">
                            <span className="text-[#78716C]">EPUB：</span>
                            <span className="font-mono break-all">
                              {activeBoundary.epubStartText || '（空）'}
                            </span>
                          </div>
                          <div className="text-[11px]">
                            <span className="text-[#78716C]">JSON：</span>
                            <span className="font-mono break-all">
                              {activeBoundary.jsonStartText || '（空）'}
                            </span>
                          </div>
                        </div>

                        <div className="bg-white/90 p-2.5 rounded border border-[#E5DFD3] space-y-1">
                          <div className="text-[11px] font-medium text-[#57534E]">
                            结尾对比（{activeBoundary.endMatched ? '一致' : '不一致'}）
                          </div>
                          <div className="text-[11px]">
                            <span className="text-[#78716C]">EPUB：</span>
                            <span className="font-mono break-all">
                              {activeBoundary.epubEndText || '（空）'}
                            </span>
                          </div>
                          <div className="text-[11px]">
                            <span className="text-[#78716C]">JSON：</span>
                            <span className="font-mono break-all">
                              {activeBoundary.jsonEndText || '（空）'}
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Paragraphs List */}
              <div className="p-5 space-y-5">
                {activeChapter.Paragraphs.length === 0 ? (
                  <div className="py-12 text-center text-sm text-[#57534E] border border-dashed border-[#D6CEBE] rounded-md">
                    本章暂无段落，请点击下方按钮添加文本或媒体段落。
                  </div>
                ) : (
                  activeChapter.Paragraphs.map((para, pIdx) => {
                    const asset = para.AssetId ? mediaAssets[para.AssetId] : undefined;
                    const displayMediaUrl = asset?.remoteUrl || asset?.previewUrl || para.MediaUrl;
                    const isExpanded = expandedSentences.has(para.id);

                    return (
                      <div
                        key={para.id}
                        className="border border-[#E5DFD3] rounded-md bg-[#FBF9F5]/60 overflow-hidden"
                      >
                        {/* Paragraph Control Strip */}
                        <div className="px-4 py-2.5 bg-[#F4F0E8]/70 border-b border-[#E5DFD3] flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <span className="text-xs font-mono tabular-nums text-[#57534E]">
                              段落 #{pIdx + 1}
                            </span>
                            <select
                              value={para.Type}
                              onChange={(e) =>
                                handleParagraphTypeChange(
                                  activeChapter.id,
                                  para.id,
                                  Number(e.target.value) as ParagraphType
                                )
                              }
                              className="px-2.5 py-1 text-xs bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                            >
                              <option value={1}>{TYPE_LABELS[1]}</option>
                              <option value={2}>{TYPE_LABELS[2]}</option>
                              <option value={3}>{TYPE_LABELS[3]}</option>
                              <option value={4}>{TYPE_LABELS[4]}</option>
                            </select>
                            {para.Type === 1 && (
                              <span className="text-xs text-[#57534E] font-mono tabular-nums">
                                已拆 {para.Sentences.length} 句
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={pIdx === 0}
                              onClick={() => handleMoveParagraph(activeChapter.id, pIdx, -1)}
                              className="p-1.5 text-[#57534E] hover:text-[#1C1917] disabled:opacity-30 rounded"
                              title="上移段落"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={pIdx === activeChapter.Paragraphs.length - 1}
                              onClick={() => handleMoveParagraph(activeChapter.id, pIdx, 1)}
                              className="p-1.5 text-[#57534E] hover:text-[#1C1917] disabled:opacity-30 rounded"
                              title="下移段落"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteParagraph(activeChapter.id, para.id)}
                              className="p-1.5 text-[#78716C] hover:text-[#B91C1C] rounded"
                              title="删除段落"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Paragraph Body */}
                        <div className="p-4 space-y-3 bg-white">
                          {para.Type === 1 ? (
                            <>
                              <textarea
                                rows={3}
                                value={para.RawText}
                                onChange={(e) =>
                                  handleParagraphTextChange(activeChapter.id, para.id, e.target.value)
                                }
                                placeholder="编辑英文正文段落，修改后将自动重新拆句并保留匹配句子的已有译文..."
                                className="w-full px-3 py-2 text-sm text-[#1C1917] bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A] leading-relaxed"
                              />

                              <div className="flex items-center justify-between">
                                <button
                                  type="button"
                                  onClick={() => toggleSentenceAccordion(para.id)}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A] hover:underline"
                                >
                                  {isExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  )}
                                  {isExpanded
                                    ? '收起拆分句子列表'
                                    : `展开查看与微调拆句 (${para.Sentences.length} 句)`}
                                </button>
                              </div>

                              {isExpanded && (
                                <div className="border-t border-[#E5DFD3] pt-3 space-y-2">
                                  {para.Sentences.length === 0 ? (
                                    <p className="text-xs text-[#78716C]">当前段落为空文本，暂无拆分句子。</p>
                                  ) : (
                                    para.Sentences.map((sent, sIdx) => (
                                      <div
                                        key={sIdx}
                                        className="grid grid-cols-1 md:grid-cols-2 gap-2.5 p-2.5 bg-[#FBF9F5] border border-[#E5DFD3] rounded"
                                      >
                                        <div>
                                          <span className="block text-[10px] font-mono text-[#78716C] mb-1">
                                            句 {sIdx + 1} 原文 (Text)
                                          </span>
                                          <input
                                            type="text"
                                            value={sent.Text}
                                            onChange={(e) =>
                                              handleSentenceFieldChange(
                                                activeChapter.id,
                                                para.id,
                                                sIdx,
                                                'Text',
                                                e.target.value
                                              )
                                            }
                                            className="w-full px-2.5 py-1 text-xs bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                                          />
                                        </div>
                                        <div>
                                          <span className="block text-[10px] font-mono text-[#78716C] mb-1">
                                            句 {sIdx + 1} 译文 (Translation)
                                          </span>
                                          <input
                                            type="text"
                                            value={sent.Translation}
                                            onChange={(e) =>
                                              handleSentenceFieldChange(
                                                activeChapter.id,
                                                para.id,
                                                sIdx,
                                                'Translation',
                                                e.target.value
                                              )
                                            }
                                            placeholder="尚未翻译"
                                            className="w-full px-2.5 py-1 text-xs bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                                          />
                                        </div>
                                      </div>
                                    ))
                                  )}
                                </div>
                              )}
                            </>
                          ) : (
                            <div className="flex flex-col sm:flex-row gap-4 items-start">
                              {para.Type === 2 &&
                                (displayMediaUrl ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const idx = chapterImageGallery.findIndex(
                                        (entry) => entry.paragraphId === para.id
                                      );
                                      if (idx >= 0) {
                                        openGallery(
                                          chapterImageGallery.map((entry) => entry.item),
                                          idx
                                        );
                                      }
                                    }}
                                    title="点击查看大图"
                                    aria-label={`点击放大查看第 ${pIdx + 1} 段图片`}
                                    className="group relative w-28 h-24 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden flex items-center justify-center shrink-0 cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A8A]"
                                  >
                                    <img
                                      src={displayMediaUrl}
                                      alt="章节图片预览"
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-contain transition-transform duration-150 group-hover:scale-105"
                                    />
                                    <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/25 transition-colors flex items-center justify-center">
                                      <ZoomIn className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
                                    </span>
                                  </button>
                                ) : (
                                  <div className="w-28 h-24 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden flex items-center justify-center shrink-0">
                                    <ImageIcon className="w-6 h-6 text-[#A8A29E]" />
                                  </div>
                                ))}
                              {para.Type === 3 && (
                                <div className="w-12 h-12 rounded border border-[#D6CEBE] bg-[#F4F0E8] flex items-center justify-center shrink-0 text-[#57534E]">
                                  <Music className="w-5 h-5" />
                                </div>
                              )}
                              {para.Type === 4 && (
                                <div className="w-12 h-12 rounded border border-[#D6CEBE] bg-[#F4F0E8] flex items-center justify-center shrink-0 text-[#57534E]">
                                  <Video className="w-5 h-5" />
                                </div>
                              )}

                              <div className="flex-1 w-full space-y-2">
                                <label className="block text-[11px] font-medium text-[#57534E]">
                                  媒体地址 (MediaUrl)
                                </label>
                                <input
                                  type="text"
                                  value={para.MediaUrl}
                                  onChange={(e) =>
                                    onUpdateChapter(activeChapter.id, (c) => ({
                                      ...c,
                                      Paragraphs: c.Paragraphs.map((p) =>
                                        p.id === para.id ? { ...p, MediaUrl: e.target.value } : p
                                      ),
                                    }))
                                  }
                                  placeholder="输入媒体 URL，或从本地选择图片上传"
                                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                                />
                                {para.Type === 2 && (
                                  <div className="flex items-center gap-3">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPendingImageTarget({
                                          chapterId: activeChapter.id,
                                          paragraphId: para.id,
                                        });
                                        imageInputRef.current?.click();
                                      }}
                                      className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded hover:bg-[#EBE6DF]"
                                    >
                                      <Upload className="w-3.5 h-3.5" />
                                      {displayMediaUrl ? '更换本地图片' : '选择本地图片'}
                                    </button>
                                    {asset?.status === 'uploaded' && asset.remoteUrl && (
                                      <span className="text-xs text-[#15803D]">已上传并回填</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}

                {/* Add paragraph bar */}
                <div className="pt-2 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleAddParagraph(activeChapter.id, 1)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <BookText className="w-3.5 h-3.5" />
                    添加文本段落
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddParagraph(activeChapter.id, 2)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    添加图片段落
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddParagraph(activeChapter.id, 3)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Music className="w-3.5 h-3.5" />
                    添加音频段落
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddParagraph(activeChapter.id, 4)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Video className="w-3.5 h-3.5" />
                    添加视频段落
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
