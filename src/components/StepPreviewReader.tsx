import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  BookText,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Columns2,
  Copy,
  Eye,
  Image as ImageIcon,
  Layers,
  Loader2,
  Merge,
  Music,
  Pencil,
  Plus,
  Search,
  Trash2,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  TargetBookJson,
  TargetParagraphJson,
  WorkspaceChapter,
} from '../types/epub';
import {
  loadPreviewPreferences,
  savePreviewPreferences,
} from '../utils/storage';
import {
  createEpubSourceRenderer,
  EpubSourceRenderer,
} from '../utils/epubRenderer';
import { LightboxImageItem, useImageLightbox } from './ImageLightbox';

interface StepPreviewReaderProps {
  targetJson: TargetBookJson;
  chapters: WorkspaceChapter[];
  activeChapterId: string | null;
  epubBlob?: Blob;
  onSelectChapter: (chapterId: string) => void;
  onRenameChapter: (chapterId: string, newName: string) => void;
  onReorderChapter: (chapterId: string, direction: -1 | 1) => void;
  onAddChapter: () => void;
  onRequestDeleteChapters: (chapterIds: string[]) => void;
  onUpdateSentence: (
    chapterId: string,
    paragraphId: string,
    sentenceIndex: number,
    field: 'Text' | 'Translation',
    value: string
  ) => void;
  onDeleteSentence: (
    chapterId: string,
    paragraphId: string,
    sentenceIndex: number
  ) => void;
  onMergeSentenceWithPrevious: (
    chapterId: string,
    paragraphId: string,
    sentenceIndex: number
  ) => void;
  onAddSentence: (chapterId: string, paragraphId: string) => void;
  onUpdateParagraphMediaUrl: (
    chapterId: string,
    paragraphId: string,
    url: string
  ) => void;
  onDeleteParagraph: (chapterId: string, paragraphId: string) => void;
  onAddParagraph: (chapterId: string, type: 1 | 2) => void;
  onPrevStep: () => void;
  onNextStep: () => void;
}

type RangeMode = 'head_tail' | 'all';
type ReadingLangMode = 'bilingual' | 'en' | 'cn';

interface PairedChapterItem {
  index: number;
  id: string;
  wsChapter: WorkspaceChapter;
  jsonChapter: TargetBookJson['Chapters'][number];
}

interface VisibleParagraphItem {
  actualIndex: number;
  paragraphId: string;
  jsonPara: TargetParagraphJson;
}

const PARA_TYPE_LABELS: Record<number, string> = {
  1: '文本段落',
  2: '图片段落',
  3: '音频段落',
  4: '视频段落',
};

export const StepPreviewReader: React.FC<StepPreviewReaderProps> = ({
  targetJson,
  chapters,
  activeChapterId,
  epubBlob,
  onSelectChapter,
  onRenameChapter,
  onReorderChapter,
  onAddChapter,
  onRequestDeleteChapters,
  onUpdateSentence,
  onDeleteSentence,
  onMergeSentenceWithPrevious,
  onAddSentence,
  onUpdateParagraphMediaUrl,
  onDeleteParagraph,
  onAddParagraph,
  onPrevStep,
  onNextStep,
}) => {
  const [initialPrefs] = useState(() => loadPreviewPreferences());
  const [searchQuery, setSearchQuery] = useState('');
  const [isEditMode, setIsEditMode] = useState(false);
  const [rangeMode, setRangeMode] = useState<RangeMode>(initialPrefs.rangeMode);
  const [edgeParagraphCount, setEdgeParagraphCount] = useState<number>(
    initialPrefs.edgeParagraphCount
  );
  const [readingLang, setReadingLang] = useState<ReadingLangMode>(
    initialPrefs.readingLang
  );
  const [showOriginalEpub, setShowOriginalEpub] = useState<boolean>(
    Boolean(initialPrefs.showOriginalEpub)
  );

  // Original EPUB iframe & source viewer state
  const rendererRef = useRef<EpubSourceRenderer | null>(null);
  const [epubChapterHtml, setEpubChapterHtml] = useState<string>('');
  const [epubRawSource, setEpubRawSource] = useState<string>('');
  const [epubViewMode, setEpubViewMode] = useState<'rendered' | 'source'>('rendered');
  const [sourceSearchQuery, setSourceSearchQuery] = useState<string>('');
  const [sourceWrapLines, setSourceWrapLines] = useState<boolean>(true);
  const [copiedSource, setCopiedSource] = useState<boolean>(false);
  const [isRenderingEpub, setIsRenderingEpub] = useState<boolean>(false);
  const [epubRenderError, setEpubRenderError] = useState<string | null>(null);

  // Inline chapter renaming state in left sidebar
  const [editingLeftChapterId, setEditingLeftChapterId] = useState<string | null>(null);
  const [editingLeftName, setEditingLeftName] = useState('');

  const pairedChapters = useMemo<PairedChapterItem[]>(() => {
    return chapters.map((wsChap, idx) => ({
      index: idx,
      id: wsChap.id,
      wsChapter: wsChap,
      jsonChapter: targetJson.Chapters[idx] || {
        Name: wsChap.Name,
        Paragraphs: [],
      },
    }));
  }, [chapters, targetJson.Chapters]);

  const filteredChapters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return pairedChapters;
    return pairedChapters.filter((item) =>
      (item.jsonChapter.Name || '').toLowerCase().includes(q)
    );
  }, [pairedChapters, searchQuery]);

  const { openImage, openGallery } = useImageLightbox();

  const activeItem = useMemo<PairedChapterItem | null>(() => {
    if (pairedChapters.length === 0) return null;
    return pairedChapters.find((item) => item.id === activeChapterId) || pairedChapters[0];
  }, [pairedChapters, activeChapterId]);

  const chapterImageGallery = useMemo<
    { paragraphId: string; item: LightboxImageItem }[]
  >(() => {
    if (!activeItem) return [];
    const jsonParas = activeItem.jsonChapter.Paragraphs || [];
    const wsParas = activeItem.wsChapter.Paragraphs || [];
    const result: { paragraphId: string; item: LightboxImageItem }[] = [];
    jsonParas.forEach((p, idx) => {
      if (p.Type === 2 && p.MediaUrl) {
        const pid = wsParas[idx]?.id || `para_${idx}`;
        result.push({
          paragraphId: pid,
          item: {
            src: p.MediaUrl,
            title: `${activeItem.jsonChapter.Name} · 第 ${idx + 1} 段图片`,
            subtitle: wsParas[idx]?.AssetId || p.MediaUrl,
          },
        });
      }
    });
    return result;
  }, [activeItem]);

  const openChapterImageAt = (paragraphId: string) => {
    const idx = chapterImageGallery.findIndex((entry) => entry.paragraphId === paragraphId);
    if (idx < 0) return;
    openGallery(
      chapterImageGallery.map((entry) => entry.item),
      idx
    );
  };

  const safeEdgeCount = Math.max(1, Math.min(99, Number(edgeParagraphCount) || 3));

  const paragraphSlice = useMemo<{
    head: VisibleParagraphItem[];
    tail: VisibleParagraphItem[];
    isFolded: boolean;
    hiddenCount: number;
    hiddenStartNum: number;
    hiddenEndNum: number;
    totalCount: number;
  }>(() => {
    if (!activeItem) {
      return {
        head: [],
        tail: [],
        isFolded: false,
        hiddenCount: 0,
        hiddenStartNum: 0,
        hiddenEndNum: 0,
        totalCount: 0,
      };
    }

    const jsonParas = activeItem.jsonChapter.Paragraphs || [];
    const wsParas = activeItem.wsChapter.Paragraphs || [];
    const totalCount = jsonParas.length;

    const toItem = (idx: number): VisibleParagraphItem => ({
      actualIndex: idx,
      paragraphId: wsParas[idx]?.id || `para_${idx}`,
      jsonPara: jsonParas[idx],
    });

    if (rangeMode === 'all' || totalCount <= safeEdgeCount * 2) {
      return {
        head: jsonParas.map((_, idx) => toItem(idx)),
        tail: [],
        isFolded: false,
        hiddenCount: 0,
        hiddenStartNum: 0,
        hiddenEndNum: 0,
        totalCount,
      };
    }

    const headIndices = Array.from({ length: safeEdgeCount }, (_, i) => i);
    const tailStart = totalCount - safeEdgeCount;
    const tailIndices = Array.from({ length: safeEdgeCount }, (_, i) => tailStart + i);

    return {
      head: headIndices.map(toItem),
      tail: tailIndices.map(toItem),
      isFolded: true,
      hiddenCount: totalCount - safeEdgeCount * 2,
      hiddenStartNum: safeEdgeCount + 1,
      hiddenEndNum: totalCount - safeEdgeCount,
      totalCount,
    };
  }, [activeItem, rangeMode, safeEdgeCount]);

  const startLeftRename = (item: PairedChapterItem) => {
    setEditingLeftChapterId(item.id);
    setEditingLeftName(item.jsonChapter.Name);
  };

  const commitLeftRename = () => {
    if (!editingLeftChapterId) return;
    onRenameChapter(editingLeftChapterId, editingLeftName);
    setEditingLeftChapterId(null);
  };

  const cancelLeftRename = () => {
    setEditingLeftChapterId(null);
    setEditingLeftName('');
  };

  useEffect(() => {
    if (!epubBlob) {
      rendererRef.current = null;
      return;
    }
    const renderer = createEpubSourceRenderer(epubBlob);
    rendererRef.current = renderer;
    return () => {
      renderer.dispose();
      if (rendererRef.current === renderer) {
        rendererRef.current = null;
      }
    };
  }, [epubBlob]);

  const activeSourceHref = activeItem?.wsChapter.SourceHref || '';

  useEffect(() => {
    if (!showOriginalEpub || !epubBlob || !activeSourceHref || !rendererRef.current) {
      setEpubChapterHtml('');
      setEpubRawSource('');
      setEpubRenderError(null);
      setIsRenderingEpub(false);
      return;
    }

    let cancelled = false;
    setIsRenderingEpub(true);
    setEpubRenderError(null);

    rendererRef.current
      .renderChapter(activeSourceHref)
      .then((res) => {
        if (!cancelled) {
          setEpubChapterHtml(res.html);
          setEpubRawSource(res.rawSource);
          setIsRenderingEpub(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setEpubChapterHtml('');
          setEpubRawSource('');
          setEpubRenderError(
            err instanceof Error ? err.message : '原 EPUB 章节排版还原失败'
          );
          setIsRenderingEpub(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [showOriginalEpub, epubBlob, activeSourceHref]);

  const epubSourceLines = useMemo(() => {
    if (!epubRawSource) return [];
    return epubRawSource.replace(/\r\n/g, '\n').split('\n');
  }, [epubRawSource]);

  const epubSourceByteKb = useMemo(() => {
    if (!epubRawSource) return '0.0';
    return (new Blob([epubRawSource]).size / 1024).toFixed(1);
  }, [epubRawSource]);

  const sourceMatchCount = useMemo(() => {
    const q = sourceSearchQuery.trim().toLowerCase();
    if (!q || !epubRawSource) return 0;
    const lower = epubRawSource.toLowerCase();
    let count = 0;
    let pos = 0;
    while ((pos = lower.indexOf(q, pos)) !== -1) {
      count += 1;
      pos += q.length;
    }
    return count;
  }, [epubRawSource, sourceSearchQuery]);

  const handleCopyEpubSource = () => {
    if (!epubRawSource || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(epubRawSource)
      .then(() => {
        setCopiedSource(true);
        setTimeout(() => setCopiedSource(false), 1800);
      })
      .catch(() => {});
  };

  const renderHighlightedSourceLine = (line: string, query: string): React.ReactNode => {
    const q = query.trim();
    if (!q) return line || ' ';
    const lowerLine = line.toLowerCase();
    const lowerQ = q.toLowerCase();
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    let idx = lowerLine.indexOf(lowerQ, cursor);
    let keyIdx = 0;
    while (idx !== -1) {
      if (idx > cursor) {
        parts.push(line.slice(cursor, idx));
      }
      parts.push(
        <mark
          key={keyIdx++}
          className="bg-[#FEF08A] text-[#1C1917] rounded-xs px-0.5"
        >
          {line.slice(idx, idx + q.length)}
        </mark>
      );
      cursor = idx + q.length;
      idx = lowerLine.indexOf(lowerQ, cursor);
    }
    if (cursor < line.length) {
      parts.push(line.slice(cursor));
    }
    return parts.length > 0 ? parts : ' ';
  };

  const updatePrefs = (next: {
    rangeMode?: RangeMode;
    edgeParagraphCount?: number;
    readingLang?: ReadingLangMode;
    showOriginalEpub?: boolean;
  }) => {
    const merged = {
      rangeMode: next.rangeMode ?? rangeMode,
      edgeParagraphCount: next.edgeParagraphCount ?? edgeParagraphCount,
      readingLang: next.readingLang ?? readingLang,
      showOriginalEpub: next.showOriginalEpub ?? showOriginalEpub,
    };
    savePreviewPreferences(merged);
  };

  const handleToggleOriginalEpub = () => {
    const next = !showOriginalEpub;
    setShowOriginalEpub(next);
    updatePrefs({ showOriginalEpub: next });
  };

  const handleChangeRangeMode = (mode: RangeMode) => {
    setRangeMode(mode);
    updatePrefs({ rangeMode: mode });
  };

  const handleChangeReadingLang = (lang: ReadingLangMode) => {
    setReadingLang(lang);
    updatePrefs({ readingLang: lang });
  };

  const handleEdgeCountInputChange = (rawVal: string) => {
    const parsed = parseInt(rawVal, 10);
    const nextCount = Number.isNaN(parsed)
      ? 1
      : Math.max(1, Math.min(99, parsed));
    setEdgeParagraphCount(nextCount);
    setRangeMode('head_tail');
    updatePrefs({ rangeMode: 'head_tail', edgeParagraphCount: nextCount });
  };

  const renderParagraphBlock = (item: VisibleParagraphItem, chapterId: string) => {
    const { actualIndex, paragraphId, jsonPara } = item;
    const paraNum = actualIndex + 1;
    const sentences = jsonPara.Sentences || [];

    if (!isEditMode) {
      // Read-only Book Preview Mode
      return (
        <article
          key={paragraphId}
          className="py-4 border-b border-[#E5DFD3]/70 last:border-b-0 space-y-2.5"
        >
          <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-[#78716C]">
            <span>#{paraNum}</span>
            {jsonPara.Type !== 1 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-sans">{PARA_TYPE_LABELS[jsonPara.Type] || '媒体'}</span>
              </>
            )}
          </div>

          {jsonPara.Type === 1 ? (
            <div className="space-y-2">
              {sentences.length === 0 ? (
                <p className="text-sm text-[#78716C] italic">（此段落暂无句子内容）</p>
              ) : (
                <>
                  {readingLang !== 'cn' && (
                    <p className="text-[15.5px] leading-[1.8] text-[#1C1917] font-editorial">
                      {sentences
                        .map((s) => s.Text.trim())
                        .filter(Boolean)
                        .join(' ') || '（英文内容为空）'}
                    </p>
                  )}
                  {readingLang !== 'en' && (
                    <p className="text-[14px] leading-[1.75] text-[#57534E]">
                      {sentences
                        .map((s) => s.Translation.trim())
                        .filter(Boolean)
                        .join('') || '（暂无中文译文）'}
                    </p>
                  )}
                </>
              )}
            </div>
          ) : jsonPara.Type === 2 ? (
            <div className="space-y-2">
              <div className="rounded-md border border-[#E5DFD3] bg-[#FBF9F5] p-3 flex items-center justify-center min-h-[120px]">
                {jsonPara.MediaUrl ? (
                  <button
                    type="button"
                    onClick={() => openChapterImageAt(paragraphId)}
                    title="点击查看大图"
                    aria-label={`点击放大查看第 ${paraNum} 段插图`}
                    className="group relative inline-flex items-center justify-center rounded overflow-hidden cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A8A]"
                  >
                    <img
                      src={jsonPara.MediaUrl}
                      alt={`第 ${paraNum} 段插图`}
                      referrerPolicy="no-referrer"
                      className="max-h-80 w-auto rounded object-contain transition-transform duration-150 group-hover:scale-[1.02]"
                    />
                    <span className="pointer-events-none absolute bottom-2 right-2 p-1.5 rounded bg-[#1C1917]/65 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                      <ZoomIn className="w-4 h-4" />
                    </span>
                  </button>
                ) : (
                  <div className="flex flex-col items-center gap-1.5 py-6 text-xs text-[#78716C]">
                    <ImageIcon className="w-6 h-6 text-[#A8A29E]" />
                    <span>尚未设置图片 URL</span>
                  </div>
                )}
              </div>
              {jsonPara.MediaUrl && (
                <p className="text-[11px] font-mono text-[#78716C] break-all">
                  {jsonPara.MediaUrl}
                </p>
              )}
            </div>
          ) : (
            <div className="p-3.5 rounded-md border border-[#E5DFD3] bg-[#FBF9F5] flex items-center gap-3 text-xs text-[#44403C]">
              {jsonPara.Type === 3 ? (
                <Music className="w-4 h-4 text-[#1E3A8A] shrink-0" />
              ) : (
                <Video className="w-4 h-4 text-[#1E3A8A] shrink-0" />
              )}
              <span className="font-medium shrink-0">
                {PARA_TYPE_LABELS[jsonPara.Type] || '媒体'}：
              </span>
              <span className="font-mono break-all text-[#57534E]">
                {jsonPara.MediaUrl || '（未填写媒体地址）'}
              </span>
            </div>
          )}
        </article>
      );
    }

    // Edit Mode: Sentence-by-sentence editing & deletion
    return (
      <div
        key={paragraphId}
        className="border border-[#E5DFD3] rounded-md bg-[#FBF9F5]/60 overflow-hidden"
      >
        <div className="px-4 py-2.5 bg-[#F4F0E8]/75 border-b border-[#E5DFD3] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono tabular-nums font-semibold text-[#1C1917]">
              段落 #{paraNum}
            </span>
            <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
            <span className="text-[#57534E]">
              {PARA_TYPE_LABELS[jsonPara.Type] || `Type ${jsonPara.Type}`}
            </span>
            {jsonPara.Type === 1 && (
              <>
                <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
                <span className="font-mono tabular-nums text-[#57534E]">
                  {sentences.length} 句
                </span>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => onDeleteParagraph(chapterId, paragraphId)}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#B91C1C] bg-white border border-[#B91C1C]/30 rounded hover:bg-[#B91C1C]/5 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除整段
          </button>
        </div>

        <div className="p-4 bg-white space-y-3">
          {jsonPara.Type === 1 ? (
            <>
              {sentences.length === 0 ? (
                <div className="py-4 text-center text-xs text-[#78716C] border border-dashed border-[#D6CEBE] rounded">
                  当前段落暂无句子，可点击下方「添加一句」或删除此空段落。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {sentences.map((sent, sIdx) => (
                    <div
                      key={sIdx}
                      className="p-3 rounded-md border border-[#E5DFD3] bg-[#FBF9F5] space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono tabular-nums font-medium text-[#57534E]">
                          句 {String(sIdx + 1).padStart(2, '0')}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {sIdx > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                onMergeSentenceWithPrevious(chapterId, paragraphId, sIdx)
                              }
                              title="将本句合并到上一句（同步合并译文与 JSON）"
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#1E3A8A] hover:bg-[#1E3A8A]/10 rounded transition-colors whitespace-nowrap shrink-0"
                            >
                              <Merge className="w-3 h-3" />
                              合并到上句
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteSentence(chapterId, paragraphId, sIdx)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#B91C1C] hover:bg-[#B91C1C]/10 rounded transition-colors whitespace-nowrap shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                            删除此句
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-[#57534E] mb-1">
                            原文 (Text)
                          </label>
                          <textarea
                            rows={2}
                            value={sent.Text}
                            onChange={(e) =>
                              onUpdateSentence(
                                chapterId,
                                paragraphId,
                                sIdx,
                                'Text',
                                e.target.value
                              )
                            }
                            className="w-full px-2.5 py-1.5 text-xs text-[#1C1917] bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A] leading-relaxed"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#57534E] mb-1">
                            译文 (Translation)
                          </label>
                          <textarea
                            rows={2}
                            value={sent.Translation}
                            onChange={(e) =>
                              onUpdateSentence(
                                chapterId,
                                paragraphId,
                                sIdx,
                                'Translation',
                                e.target.value
                              )
                            }
                            placeholder="输入中文译文..."
                            className="w-full px-2.5 py-1.5 text-xs text-[#1C1917] bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A] leading-relaxed"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => onAddSentence(chapterId, paragraphId)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1E3A8A] bg-[#F4F0E8] border border-[#D6CEBE] rounded hover:bg-[#EBE6DF] whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  在本段末尾添加一句
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-col sm:flex-row items-start gap-4">
              {jsonPara.Type === 2 &&
                (jsonPara.MediaUrl ? (
                  <button
                    type="button"
                    onClick={() => openChapterImageAt(paragraphId)}
                    title="点击查看大图"
                    aria-label={`点击放大查看第 ${paraNum} 段图片`}
                    className="group relative w-24 h-20 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden flex items-center justify-center shrink-0 cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A8A]"
                  >
                    <img
                      src={jsonPara.MediaUrl}
                      alt={`第 ${paraNum} 段图片`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain transition-transform duration-150 group-hover:scale-105"
                    />
                    <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/25 transition-colors flex items-center justify-center">
                      <ZoomIn className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
                    </span>
                  </button>
                ) : (
                  <div className="w-24 h-20 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden flex items-center justify-center shrink-0">
                    <ImageIcon className="w-5 h-5 text-[#A8A29E]" />
                  </div>
                ))}
              <div className="flex-1 w-full space-y-1">
                <label className="block text-[11px] font-medium text-[#57534E]">
                  媒体地址 (MediaUrl)
                </label>
                <input
                  type="text"
                  value={jsonPara.MediaUrl}
                  onChange={(e) =>
                    onUpdateParagraphMediaUrl(chapterId, paragraphId, e.target.value)
                  }
                  placeholder="输入或修正图片/媒体 URL..."
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-[1440px] mx-auto px-6 py-6 space-y-5">
      {/* Step Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD3] pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-[#57534E]">
            步骤 05 / JSON 内容预览与句级校对
          </p>
          <h1 className="text-2xl font-semibold text-[#1C1917] mt-0.5">
            全书内容预览、章节微调与按句精修
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleToggleOriginalEpub}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showOriginalEpub
                ? 'text-[#1E3A8A] bg-[#1E3A8A]/8 border-[#1E3A8A]/40 hover:bg-[#1E3A8A]/12'
                : 'text-[#1C1917] bg-[#F4F0E8] border-[#D6CEBE] hover:bg-[#EBE6DF]'
            }`}
          >
            <Columns2 className="w-4 h-4" />
            {showOriginalEpub ? '关闭原书对照' : '对照原书 EPUB'}
          </button>
          <button
            type="button"
            onClick={onPrevStep}
            className="px-4 py-2 text-sm font-medium text-[#44403C] bg-white border border-[#D6CEBE] rounded-md hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
          >
            上一步
          </button>
          <button
            type="button"
            onClick={onNextStep}
            className="px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 whitespace-nowrap shrink-0"
          >
            下一步：校验与最终提交
          </button>
        </div>
      </div>

      {/* Book JSON Overview Strip */}
      <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          {targetJson.Cover ? (
            <button
              type="button"
              onClick={() =>
                openImage({
                  src: targetJson.Cover,
                  title: '书籍封面 (Cover)',
                  subtitle: targetJson.TitleCN || targetJson.TitleEN || undefined,
                })
              }
              title="点击查看大图"
              aria-label="点击放大查看书籍封面"
              className="group relative w-9 h-12 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden flex items-center justify-center shrink-0 cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A8A]"
            >
              <img
                src={targetJson.Cover}
                alt={targetJson.TitleCN || targetJson.TitleEN || '书籍封面'}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover transition-transform duration-150 group-hover:scale-105"
              />
              <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/30 transition-colors flex items-center justify-center">
                <ZoomIn className="w-3.5 h-3.5 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
              </span>
            </button>
          ) : (
            <div className="w-9 h-12 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4 text-[#A8A29E]" />
            </div>
          )}
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-semibold text-[#1C1917] truncate">
              {targetJson.TitleCN || targetJson.TitleEN || '未命名书籍'}
              {targetJson.TitleCN && targetJson.TitleEN ? ` · ${targetJson.TitleEN}` : ''}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#57534E]">
              <span>{targetJson.Author || '未知作者'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                共 {targetJson.Chapters.length} 章
              </span>
              {targetJson.Level && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>难度 {targetJson.Level}</span>
                </>
              )}
              {typeof targetJson.Lexile === 'number' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">蓝思 {targetJson.Lexile}</span>
                </>
              )}
              {targetJson.BackgroundColor && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-mono">
                    <span
                      className="inline-block w-3 h-3 rounded-xs border border-[#D6CEBE]"
                      style={{ backgroundColor: targetJson.BackgroundColor }}
                    />
                    {targetJson.BackgroundColor}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {showOriginalEpub && pairedChapters.length > 0 && activeItem ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={activeItem.index <= 0}
              onClick={() => onSelectChapter(pairedChapters[activeItem.index - 1].id)}
              title="上一章"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#44403C] bg-[#FBF9F5] border border-[#D6CEBE] rounded hover:bg-[#F4F0E8] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              上一章
            </button>

            <select
              value={activeItem.id}
              onChange={(e) => onSelectChapter(e.target.value)}
              aria-label="选择对照章节"
              className="px-2.5 py-1.5 text-xs font-medium text-[#1C1917] bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A] max-w-[280px]"
            >
              {pairedChapters.map((item) => (
                <option key={item.id} value={item.id}>
                  {String(item.index + 1).padStart(2, '0')}. {item.jsonChapter.Name || '未命名章节'}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={activeItem.index >= pairedChapters.length - 1}
              onClick={() => onSelectChapter(pairedChapters[activeItem.index + 1].id)}
              title="下一章"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#44403C] bg-[#FBF9F5] border border-[#D6CEBE] rounded hover:bg-[#F4F0E8] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              下一章
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <span className="text-xs text-[#57534E]">
            预览内容直接读取自 JSON · 任何修改与删除均实时回写同步
          </span>
        )}
      </div>

      {/* Main Split Preview & Editor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {!showOriginalEpub ? (
          /* Left: Editable Chapter Directory */
          <aside className="lg:col-span-4 xl:col-span-3 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden">
          <div className="p-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1C1917] font-mono tabular-nums">
                章节列表 ({pairedChapters.length})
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
                placeholder="筛选章节..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>
          </div>

          {pairedChapters.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#57534E] space-y-3">
              <p>当前 JSON 中暂无章节。</p>
              <button
                type="button"
                onClick={onAddChapter}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1E3A8A] border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5"
              >
                <Plus className="w-3.5 h-3.5" />
                新建章节
              </button>
            </div>
          ) : filteredChapters.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#78716C]">
              未找到匹配「{searchQuery}」的章节
            </div>
          ) : (
            <div className="divide-y divide-[#E5DFD3] max-h-[680px] overflow-y-auto">
              {filteredChapters.map((item) => {
                const isActive = activeItem?.id === item.id;
                const isRenaming = editingLeftChapterId === item.id;
                const paras = item.jsonChapter.Paragraphs || [];
                const sentCount = paras.reduce(
                  (sum, p) => sum + (p.Type === 1 ? p.Sentences?.length || 0 : 0),
                  0
                );

                return (
                  <div
                    key={item.id}
                    className={`px-3 py-2.5 transition-colors ${
                      isActive ? 'bg-[#1E3A8A]/6' : 'hover:bg-[#FBF9F5]'
                    }`}
                  >
                    {isRenaming ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          autoFocus
                          value={editingLeftName}
                          onChange={(e) => setEditingLeftName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitLeftRename();
                            if (e.key === 'Escape') cancelLeftRename();
                          }}
                          className="flex-1 min-w-0 px-2 py-1 text-xs bg-white border border-[#1E3A8A] rounded focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={commitLeftRename}
                          title="保存章节名"
                          className="p-1 text-[#15803D] hover:bg-[#15803D]/10 rounded shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={cancelLeftRename}
                          title="取消"
                          className="p-1 text-[#78716C] hover:bg-[#E5DFD3] rounded shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectChapter(item.id)}
                          className="flex-1 min-w-0 text-left"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] font-mono tabular-nums text-[#78716C] shrink-0">
                              {String(item.index + 1).padStart(2, '0')}
                            </span>
                            <span
                              className={`text-sm truncate ${
                                isActive
                                  ? 'font-semibold text-[#1E3A8A]'
                                  : 'font-medium text-[#1C1917]'
                              }`}
                              title={item.jsonChapter.Name}
                            >
                              {item.jsonChapter.Name || '未命名章节'}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#57534E] font-mono tabular-nums">
                            <span>{paras.length} 段</span>
                            <span aria-hidden="true">·</span>
                            <span>{sentCount} 句</span>
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => startLeftRename(item)}
                            title="重命名章节"
                            aria-label={`重命名 ${item.jsonChapter.Name}`}
                            className="p-1 text-[#78716C] hover:text-[#1E3A8A] hover:bg-[#1E3A8A]/10 rounded"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={item.index === 0}
                            onClick={() => onReorderChapter(item.id, -1)}
                            title="上移章节"
                            aria-label={`上移 ${item.jsonChapter.Name}`}
                            className="p-1 text-[#78716C] hover:text-[#1C1917] disabled:opacity-25 rounded"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={item.index === pairedChapters.length - 1}
                            onClick={() => onReorderChapter(item.id, 1)}
                            title="下移章节"
                            aria-label={`下移 ${item.jsonChapter.Name}`}
                            className="p-1 text-[#78716C] hover:text-[#1C1917] disabled:opacity-25 rounded"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRequestDeleteChapters([item.id])}
                            title="删除章节"
                            aria-label={`删除 ${item.jsonChapter.Name}`}
                            className="p-1 text-[#78716C] hover:text-[#B91C1C] hover:bg-[#B91C1C]/10 rounded"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </aside>
        ) : (
          /* Left 50%: Original Untouched EPUB Source Chapter Renderer */
          <section className="lg:col-span-6 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden flex flex-col h-[780px]">
            <div className="px-5 py-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/70 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  {epubViewMode === 'source' ? (
                    <Code2 className="w-4 h-4 text-[#1E3A8A] shrink-0" />
                  ) : (
                    <BookOpen className="w-4 h-4 text-[#1E3A8A] shrink-0" />
                  )}
                  <h3 className="text-sm font-semibold text-[#1C1917]">
                    {epubViewMode === 'source' ? '原版 EPUB 章节源码 (XHTML)' : '原版 EPUB 源文件排版'}
                  </h3>
                </div>
                <p className="text-[11px] font-mono text-[#78716C] truncate mt-0.5">
                  {activeSourceHref
                    ? epubViewMode === 'source'
                      ? `${activeSourceHref} · 原始压缩包内未修改 XHTML 源码`
                      : `${activeSourceHref} · 保留原书 CSS / 字体 / 图片`
                    : '当前章节无原 EPUB 源文件关联'}
                </p>
              </div>
              <div className="flex items-center gap-1 p-0.5 bg-[#EBE6DF] rounded border border-[#D6CEBE] shrink-0">
                <button
                  type="button"
                  onClick={() => setEpubViewMode('rendered')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    epubViewMode === 'rendered'
                      ? 'bg-white text-[#1C1917] shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  排版预览
                </button>
                <button
                  type="button"
                  onClick={() => setEpubViewMode('source')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    epubViewMode === 'source'
                      ? 'bg-white text-[#1E3A8A] shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  查看源码
                </button>
              </div>
            </div>

            <div className="flex-1 bg-white relative overflow-hidden flex flex-col">
              {!epubBlob ? (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-2 text-[#57534E]">
                  <AlertCircle className="w-8 h-8 text-[#A8A29E]" />
                  <p className="text-sm font-medium text-[#1C1917]">当前未加载原 EPUB 二进制文件</p>
                  <p className="text-xs max-w-sm">
                    请重新上传原 `.epub` 文件或从「EPUB 书库」加载含原文件的记录后进行排版对照。
                  </p>
                </div>
              ) : !activeItem ? (
                <div className="h-full flex items-center justify-center p-8 text-sm text-[#57534E]">
                  暂无可对照的章节
                </div>
              ) : !activeSourceHref ? (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-2 text-[#57534E]">
                  <BookText className="w-8 h-8 text-[#A8A29E]" />
                  <p className="text-sm font-medium text-[#1C1917]">手工新建章节无原书文件</p>
                  <p className="text-xs max-w-sm">
                    该章节是你在工作台中手动新建的，原 EPUB 压缩包中不存在对应 XHTML 页面。
                  </p>
                </div>
              ) : isRenderingEpub ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-[#57534E]">
                  <Loader2 className="w-6 h-6 animate-spin text-[#1E3A8A]" />
                  <span>正在从原 EPUB 解析样式表、字体与图片资源...</span>
                </div>
              ) : epubRenderError ? (
                <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-2 text-[#B91C1C]">
                  <AlertCircle className="w-7 h-7" />
                  <p className="text-sm font-medium">原书页面渲染失败</p>
                  <p className="text-xs max-w-md">{epubRenderError}</p>
                </div>
              ) : epubViewMode === 'source' ? (
                <div className="flex-1 min-h-0 flex flex-col bg-[#FBF9F5]">
                  <div className="px-4 py-2 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <div className="relative flex-1 max-w-[240px]">
                        <Search className="w-3.5 h-3.5 text-[#78716C] absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={sourceSearchQuery}
                          onChange={(e) => setSourceSearchQuery(e.target.value)}
                          placeholder="在源码中搜索标签或正文..."
                          className="w-full pl-7 pr-7 py-1 text-xs bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                        />
                        {sourceSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setSourceSearchQuery('')}
                            aria-label="清空源码搜索"
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#78716C] hover:text-[#1C1917]"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      {sourceSearchQuery.trim() && (
                        <span className="font-mono tabular-nums text-[11px] text-[#57534E] whitespace-nowrap">
                          匹配 {sourceMatchCount} 处
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="font-mono tabular-nums text-[11px] text-[#57534E]">
                        {epubSourceLines.length} 行 · {epubSourceByteKb} KB
                      </span>
                      <button
                        type="button"
                        onClick={() => setSourceWrapLines((prev) => !prev)}
                        className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                          sourceWrapLines
                            ? 'text-[#1E3A8A] bg-[#1E3A8A]/8 border-[#1E3A8A]/35'
                            : 'text-[#57534E] bg-white border-[#D6CEBE] hover:bg-[#F4F0E8]'
                        }`}
                      >
                        {sourceWrapLines ? '自动换行：开' : '自动换行：关'}
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyEpubSource}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#1C1917] bg-white border border-[#D6CEBE] rounded hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
                      >
                        {copiedSource ? (
                          <>
                            <Check className="w-3 h-3 text-[#15803D]" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            复制源码
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 min-h-0 overflow-auto p-3 font-mono text-[12px] leading-5 text-[#1C1917]">
                    <table className="w-full border-collapse">
                      <tbody>
                        {epubSourceLines.map((line, idx) => {
                          const hasMatch =
                            sourceSearchQuery.trim().length > 0 &&
                            line.toLowerCase().includes(sourceSearchQuery.trim().toLowerCase());
                          return (
                            <tr
                              key={idx}
                              className={hasMatch ? 'bg-[#FEF9C3]/55' : 'hover:bg-[#F4F0E8]/60'}
                            >
                              <td className="select-none pr-3 pl-1 text-right align-top text-[11px] text-[#A8A29E] tabular-nums w-10 border-r border-[#E5DFD3]/80">
                                {idx + 1}
                              </td>
                              <td
                                className={`pl-3 pr-2 align-top ${
                                  sourceWrapLines
                                    ? 'whitespace-pre-wrap break-all'
                                    : 'whitespace-pre'
                                }`}
                              >
                                {renderHighlightedSourceLine(line, sourceSearchQuery)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <iframe
                  title={`原书排版对照：${activeItem.jsonChapter.Name}`}
                  sandbox="allow-same-origin"
                  srcDoc={epubChapterHtml}
                  onLoad={(e) => {
                    const doc = e.currentTarget.contentDocument;
                    if (!doc) return;
                    const rawElements = Array.from(doc.querySelectorAll('img, svg image'));
                    const zoomTargets: { el: Element; item: LightboxImageItem }[] = [];
                    rawElements.forEach((el) => {
                      const isImg = el.tagName.toLowerCase() === 'img';
                      const src = isImg
                        ? (el as HTMLImageElement).currentSrc ||
                          (el as HTMLImageElement).src ||
                          el.getAttribute('src') ||
                          ''
                        : el.getAttribute('href') ||
                          el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
                          '';
                      if (!src) return;
                      const alt = isImg ? el.getAttribute('alt') || undefined : undefined;
                      zoomTargets.push({
                        el,
                        item: {
                          src,
                          title: `原书插图 · ${activeItem.jsonChapter.Name} (#${zoomTargets.length + 1})`,
                          subtitle: alt,
                        },
                      });
                    });
                    if (zoomTargets.length === 0) return;
                    const galleryItems = zoomTargets.map((t) => t.item);
                    zoomTargets.forEach(({ el }, idx) => {
                      (el as HTMLElement).style.cursor = 'zoom-in';
                      const existingTitle = el.getAttribute('title');
                      el.setAttribute(
                        'title',
                        existingTitle ? `${existingTitle}（点击查看大图）` : '点击查看大图'
                      );
                      el.addEventListener('click', (evt) => {
                        evt.preventDefault();
                        evt.stopPropagation();
                        openGallery(galleryItems, idx);
                      });
                    });
                  }}
                  className="w-full h-full border-0 bg-white"
                />
              )}
            </div>
          </section>
        )}

        {/* Right: Content Reader & Sentence Edit Mode */}
        <section
          className={`${
            showOriginalEpub
              ? 'lg:col-span-6 h-[780px] flex flex-col overflow-hidden'
              : 'lg:col-span-8 xl:col-span-9 min-h-[540px]'
          } bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg`}
        >
          {!activeItem ? (
            <div className="h-[460px] flex flex-col items-center justify-center p-8 text-center space-y-3">
              <Layers className="w-10 h-10 text-[#A8A29E]" />
              <h2 className="text-lg font-semibold text-[#1C1917]">暂无可预览的章节</h2>
              <p className="text-sm text-[#57534E] max-w-md">
                请先导入 EPUB 文件或点击左侧「新建章节」。
              </p>
            </div>
          ) : (
            <div className={`divide-y divide-[#E5DFD3] ${showOriginalEpub ? 'flex-1 min-h-0 flex flex-col' : ''}`}>
              {/* Right Panel Sticky Toolbar */}
              <div className="p-5 bg-[#FBF9F5] space-y-4 shrink-0">
                {/* Chapter Title Row */}
                <div className="flex flex-wrap items-center justify-between gap-4">
                  {isEditMode ? (
                    <div className="flex-1 min-w-[260px]">
                      <label className="block text-[11px] font-medium text-[#57534E] mb-1">
                        章节标题（编辑实时同步至 JSON）
                      </label>
                      <input
                        type="text"
                        value={activeItem.jsonChapter.Name}
                        onChange={(e) => onRenameChapter(activeItem.id, e.target.value)}
                        placeholder="输入章节名称..."
                        className="w-full px-3 py-1.5 text-base font-editorial font-semibold text-[#1C1917] bg-white border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
                      />
                    </div>
                  ) : (
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-mono tabular-nums text-[#78716C]">
                        第 {String(activeItem.index + 1).padStart(2, '0')} 章
                      </div>
                      <h2 className="text-xl font-editorial font-semibold text-[#1C1917] mt-0.5 break-words">
                        {activeItem.jsonChapter.Name || '未命名章节'}
                      </h2>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <span className="text-xs font-mono tabular-nums text-[#57534E]">
                      共 {paragraphSlice.totalCount} 段 ·{' '}
                      {(activeItem.jsonChapter.Paragraphs || []).reduce(
                        (s, p) => s + (p.Type === 1 ? p.Sentences?.length || 0 : 0),
                        0
                      )}{' '}
                      句
                    </span>

                    <button
                      type="button"
                      onClick={() => setIsEditMode((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        isEditMode
                          ? 'bg-[#1C1917] text-white hover:bg-[#1C1917]/90'
                          : 'bg-[#1E3A8A] text-white hover:bg-[#1E3A8A]/90'
                      }`}
                    >
                      {isEditMode ? (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          退出编辑模式（返回阅读）
                        </>
                      ) : (
                        <>
                          <Pencil className="w-3.5 h-3.5" />
                          进入编辑模式
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Controls Strip: Head/Tail Paragraph Switch + Reading Language + Mode Hint */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E5DFD3]/80">
                  <div className="flex flex-wrap items-center gap-3">
                    {/* Segmented Range Switch: Show All first, Head/Tail N second */}
                    <div
                      className="inline-flex items-center p-1 bg-[#EBE6DF] rounded-md"
                      role="group"
                      aria-label="段落显示范围开关"
                    >
                      <button
                        type="button"
                        onClick={() => handleChangeRangeMode('all')}
                        className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          rangeMode === 'all'
                            ? 'bg-white text-[#1C1917] shadow-xs'
                            : 'text-[#57534E] hover:text-[#1C1917]'
                        }`}
                      >
                        显示全部 ({paragraphSlice.totalCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => handleChangeRangeMode('head_tail')}
                        className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          rangeMode === 'head_tail'
                            ? 'bg-white text-[#1C1917] shadow-xs'
                            : 'text-[#57534E] hover:text-[#1C1917]'
                        }`}
                      >
                        前后各 {safeEdgeCount} 段
                      </button>
                    </div>

                    {/* Customizable Edge Paragraph Count */}
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#44403C]">
                      <span>前后各显示</span>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={edgeParagraphCount}
                        onChange={(e) => handleEdgeCountInputChange(e.target.value)}
                        aria-label="前后显示段落数"
                        className="w-14 px-2 py-1 text-xs font-mono tabular-nums text-center bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                      />
                      <span>段</span>
                    </label>
                  </div>

                  {/* Right Side: Reading Language Switch (View Mode) or Edit Indicator */}
                  {!isEditMode ? (
                    <div
                      className="inline-flex items-center p-1 bg-[#EBE6DF] rounded-md"
                      role="group"
                      aria-label="预览语言模式"
                    >
                      <button
                        type="button"
                        onClick={() => handleChangeReadingLang('bilingual')}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          readingLang === 'bilingual'
                            ? 'bg-white text-[#1C1917] shadow-xs'
                            : 'text-[#57534E] hover:text-[#1C1917]'
                        }`}
                      >
                        双语对照
                      </button>
                      <button
                        type="button"
                        onClick={() => handleChangeReadingLang('en')}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          readingLang === 'en'
                            ? 'bg-white text-[#1C1917] shadow-xs'
                            : 'text-[#57534E] hover:text-[#1C1917]'
                        }`}
                      >
                        仅英文
                      </button>
                      <button
                        type="button"
                        onClick={() => handleChangeReadingLang('cn')}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          readingLang === 'cn'
                            ? 'bg-white text-[#1C1917] shadow-xs'
                            : 'text-[#57534E] hover:text-[#1C1917]'
                        }`}
                      >
                        仅中文
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs font-medium text-[#B45309]">
                      当前处于句级编辑模式 · 修改与删除实时同步至 JSON
                    </span>
                  )}
                </div>
              </div>

              {/* Paragraph Content Area */}
              <div className={`p-6 space-y-4 ${showOriginalEpub ? 'flex-1 min-h-0 overflow-y-auto' : ''}`}>
                {paragraphSlice.totalCount === 0 ? (
                  <div className="py-14 text-center text-sm text-[#57534E] border border-dashed border-[#D6CEBE] rounded-md space-y-3">
                    <p>当前章节暂无段落内容。</p>
                    {isEditMode ? (
                      <button
                        type="button"
                        onClick={() => onAddParagraph(activeItem.id, 1)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1E3A8A] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF]"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        新增文本段落
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setIsEditMode(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1E3A8A] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF]"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        进入编辑模式添加内容
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Head / All Paragraphs */}
                    <div className={isEditMode ? 'space-y-4' : 'max-w-[76ch] space-y-1'}>
                      {paragraphSlice.head.map((item) =>
                        renderParagraphBlock(item, activeItem.id)
                      )}
                    </div>

                    {/* Folded Middle Divider */}
                    {paragraphSlice.isFolded && (
                      <div className="my-5 py-3 px-4 rounded-md border border-dashed border-[#D6CEBE] bg-[#F4F0E8]/60 flex flex-wrap items-center justify-between gap-3">
                        <span className="text-xs text-[#57534E] font-mono tabular-nums">
                          已折叠中间 {paragraphSlice.hiddenCount} 段（第 {paragraphSlice.hiddenStartNum} – {paragraphSlice.hiddenEndNum} 段）
                        </span>
                        <button
                          type="button"
                          onClick={() => setRangeMode('all')}
                          className="text-xs font-medium text-[#1E3A8A] hover:underline whitespace-nowrap shrink-0"
                        >
                          展开显示全部 {paragraphSlice.totalCount} 段
                        </button>
                      </div>
                    )}

                    {/* Tail Paragraphs */}
                    {paragraphSlice.tail.length > 0 && (
                      <div className={isEditMode ? 'space-y-4' : 'max-w-[76ch] space-y-1'}>
                        {paragraphSlice.tail.map((item) =>
                          renderParagraphBlock(item, activeItem.id)
                        )}
                      </div>
                    )}

                    {/* Add Paragraph Bar in Edit Mode */}
                    {isEditMode && (
                      <div className="pt-4 border-t border-[#E5DFD3] flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => onAddParagraph(activeItem.id, 1)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] whitespace-nowrap shrink-0"
                        >
                          <BookText className="w-3.5 h-3.5" />
                          新增文本段落
                        </button>
                        <button
                          type="button"
                          onClick={() => onAddParagraph(activeItem.id, 2)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] whitespace-nowrap shrink-0"
                        >
                          <ImageIcon className="w-3.5 h-3.5" />
                          新增图片段落
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
