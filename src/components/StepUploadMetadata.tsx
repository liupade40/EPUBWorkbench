import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Download,
  FileUp,
  ImagePlus,
  Languages,
  Library,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  ZoomIn,
} from 'lucide-react';
import {
  AuthorProfileRecord,
  BookMetadata,
  EpubLibraryRecord,
  EpubWorkflowStatus,
} from '../types/epub';
import { EPUB_STATUS_META } from '../utils/jsonTransform';
import { findAuthorProfile } from '../utils/storage';
import { useImageLightbox } from './ImageLightbox';

interface StepUploadMetadataProps {
  epubFileName: string;
  isParsing: boolean;
  parseProgress: number;
  parseStage: string;
  parseError: string | null;
  parseWarnings: string[];
  metadata: BookMetadata;
  chaptersCount: number;
  activeBookId: string | null;
  activeWorkflowStatus: EpubWorkflowStatus | null;
  bookRecords: EpubLibraryRecord[];
  authorProfiles: AuthorProfileRecord[];
  onUploadEpub: (file: File) => void;
  onBatchUploadEpubs: (files: File[]) => void;
  batchImportStatus?: {
    active: boolean;
    current: number;
    total: number;
    currentFile: string;
  } | null;
  onUpdateMetadata: (next: BookMetadata) => void;
  onSaveAuthorProfile: (author: string, introduction: string) => void;
  onSelectLocalCover: (file: File) => void;
  onLoadBookRecord: (record: EpubLibraryRecord) => void;
  onDeleteBookRecord: (record: EpubLibraryRecord) => void;
  onSendBooksToTranslateQueue: (bookIds: string[]) => void;
  onRequestDeleteCover: () => void;
  onRequestDeleteCategory: (index: number) => void;
  onDownloadBookJson: (record: EpubLibraryRecord) => void;
  onDownloadBookEpub: (record: EpubLibraryRecord) => void;
  onNextStep: () => void;
}

export const StepUploadMetadata: React.FC<StepUploadMetadataProps> = ({
  epubFileName,
  isParsing,
  parseProgress,
  parseStage,
  parseError,
  parseWarnings,
  metadata,
  chaptersCount,
  activeBookId,
  activeWorkflowStatus,
  bookRecords,
  authorProfiles,
  onUploadEpub,
  onBatchUploadEpubs,
  batchImportStatus,
  onUpdateMetadata,
  onSaveAuthorProfile,
  onSelectLocalCover,
  onLoadBookRecord,
  onDeleteBookRecord,
  onSendBooksToTranslateQueue,
  onRequestDeleteCover,
  onRequestDeleteCategory,
  onDownloadBookJson,
  onDownloadBookEpub,
  onNextStep,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const lastAutoFilledIntroRef = useRef<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [selectedLibraryIds, setSelectedLibraryIds] = useState<Set<string>>(new Set());
  const { openImage } = useImageLightbox();

  const filteredBooks = useMemo(() => {
    if (libraryFilter === 'all') return bookRecords;
    if (libraryFilter === 'completed') {
      return bookRecords.filter(
        (b) => b.status === 'completed' || b.status === 'completed_modified'
      );
    }
    return bookRecords.filter(
      (b) => b.status !== 'completed' && b.status !== 'completed_modified'
    );
  }, [bookRecords, libraryFilter]);

  const completedTotal = useMemo(
    () =>
      bookRecords.filter((b) => b.status === 'completed' || b.status === 'completed_modified')
        .length,
    [bookRecords]
  );

  const validSelectedLibraryIds = useMemo(() => {
    const existing = new Set(bookRecords.map((b) => b.id));
    return Array.from(selectedLibraryIds).filter((id) => existing.has(id));
  }, [bookRecords, selectedLibraryIds]);

  const untranslatedBookIds = useMemo(
    () =>
      bookRecords
        .filter((b) => b.totalSentences > 0 && b.translatedSentences < b.totalSentences)
        .map((b) => b.id),
    [bookRecords]
  );

  const toggleSelectLibraryBook = (bookId: string) => {
    setSelectedLibraryIds((prev) => {
      const next = new Set(prev);
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
  };

  const handleFilesSelected = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    if (files.length === 1) {
      onUploadEpub(files[0]);
    } else {
      onBatchUploadEpubs(files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    handleFilesSelected(e.target.files);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    handleFilesSelected(e.dataTransfer.files);
  };

  const handleCoverFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onSelectLocalCover(file);
    }
    e.target.value = '';
  };

  const updateCategory = (index: number, value: string) => {
    const next = [...(metadata.Category || [''])];
    next[index] = value;
    onUpdateMetadata({ ...metadata, Category: next });
  };

  const addCategory = () => {
    onUpdateMetadata({ ...metadata, Category: [...(metadata.Category || []), ''] });
  };

  const matchedAuthorProfile = useMemo(
    () => findAuthorProfile(metadata.Author, authorProfiles),
    [metadata.Author, authorProfiles]
  );

  const handleAuthorInputChange = (nextAuthor: string) => {
    const matched = findAuthorProfile(nextAuthor, authorProfiles);
    const currentIntro = metadata.AuthorIntroduction || '';
    const canAutoReplace =
      !currentIntro.trim() || currentIntro === lastAutoFilledIntroRef.current;

    if (matched && canAutoReplace) {
      lastAutoFilledIntroRef.current = matched.authorIntroduction;
      onUpdateMetadata({
        ...metadata,
        Author: nextAuthor,
        AuthorIntroduction: matched.authorIntroduction,
      });
    } else {
      onUpdateMetadata({ ...metadata, Author: nextAuthor });
    }
  };

  const activeStatusMeta = activeWorkflowStatus
    ? EPUB_STATUS_META[activeWorkflowStatus]
    : null;

  return (
    <div className="max-w-[1440px] mx-auto px-6 py-6 space-y-6">
      {/* Unified Step Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD3] pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-[#57534E]">步骤 01 / 导入、书库状态与编目</p>
          <h1 className="text-2xl font-semibold text-[#1C1917] mt-0.5">
            上传 EPUB 电子书与图书元数据补全
          </h1>
        </div>
        {chaptersCount > 0 && (
          <button
            type="button"
            onClick={onNextStep}
            className="px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 transition-colors whitespace-nowrap shrink-0"
          >
            进入章节管理（共 {chaptersCount} 章）
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left column: EPUB Upload + EPUB Library & Lifecycle Records */}
        <div className="lg:col-span-5 space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`border border-dashed rounded-lg p-6 text-center transition-colors ${
              isDragging
                ? 'border-[#1E3A8A] bg-[#1E3A8A]/5'
                : 'border-[#D6CEBE] bg-[#FFFFFF] hover:border-[#A8A29E]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".epub,application/epub+zip"
              onChange={handleFileChange}
              className="hidden"
            />
            <div className="mx-auto w-11 h-11 rounded-full bg-[#F4F0E8] border border-[#E5DFD3] flex items-center justify-center text-[#1E3A8A] mb-3">
              <FileUp className="w-5 h-5" />
            </div>
            <h2 className="text-base font-semibold text-[#1C1917]">
              拖拽单个或多个 .epub 文件到此处，或点击选择
            </h2>
            <p className="text-xs text-[#57534E] mt-1.5 leading-relaxed">
              支持多本 EPUB 一次批量入库并保留各自流程状态；单本重复上传会提示覆盖，批量导入同名/同内容书籍自动跳过保护已有译文。
            </p>
            <div className="mt-4 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={isParsing || Boolean(batchImportStatus?.active)}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4" />
                {epubFileName ? '上传 / 批量入库 EPUB' : '选择 EPUB 文件（支持多选）'}
              </button>
            </div>

            {epubFileName && !isParsing && !batchImportStatus?.active && !parseError && (
              <div className="mt-4 pt-3.5 border-t border-[#E5DFD3] flex flex-wrap items-center justify-center gap-2 text-xs text-[#57534E]">
                <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" />
                <span className="truncate max-w-[220px] font-medium text-[#1C1917]" title={epubFileName}>
                  {epubFileName}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{chaptersCount} 章</span>
                {activeStatusMeta && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className={`font-semibold ${activeStatusMeta.toneClass}`}>
                      {activeStatusMeta.label}
                    </span>
                  </>
                )}
              </div>
            )}

            {(isParsing || batchImportStatus?.active) && (
              <div className="mt-4 pt-3.5 border-t border-[#E5DFD3] text-left space-y-2">
                {batchImportStatus?.active && (
                  <div className="flex items-center justify-between text-xs font-medium text-[#1E3A8A]">
                    <span className="truncate">
                      正在批量导入 ({batchImportStatus.current}/{batchImportStatus.total})：
                      {batchImportStatus.currentFile}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between text-xs text-[#57534E]">
                  <span>{parseStage}</span>
                  <span className="font-mono tabular-nums">{parseProgress}%</span>
                </div>
                <div className="w-full h-1.5 bg-[#EBE6DF] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#1E3A8A] transition-all duration-150"
                    style={{ width: `${parseProgress}%` }}
                  />
                </div>
              </div>
            )}

            {parseError && (
              <div className="mt-4 p-3 rounded-md bg-[#B91C1C]/5 border border-[#B91C1C]/20 text-left flex items-start gap-2 text-xs text-[#B91C1C]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{parseError}</span>
              </div>
            )}

            {parseWarnings.length > 0 && (
              <div className="mt-3 p-3 rounded-md bg-[#B45309]/5 border border-[#B45309]/20 text-left space-y-1 text-xs text-[#B45309]">
                {parseWarnings.map((w, idx) => (
                  <div key={idx}>提示：{w}</div>
                ))}
              </div>
            )}
          </div>

          {/* EPUB Library & Lifecycle Records */}
          <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
                <Library className="w-4 h-4 text-[#57534E]" />
                <span>EPUB 书库与流程记录</span>
                <span className="text-xs font-mono tabular-nums font-normal text-[#57534E]">
                  ({bookRecords.length})
                </span>
              </div>

              <div className="flex items-center gap-1 p-0.5 bg-[#EBE6DF]/70 rounded border border-[#E5DFD3] text-[11px]">
                <button
                  type="button"
                  onClick={() => setLibraryFilter('all')}
                  className={`px-2 py-0.5 rounded transition-colors whitespace-nowrap ${
                    libraryFilter === 'all'
                      ? 'bg-white text-[#1C1917] font-medium shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  全部
                </button>
                <button
                  type="button"
                  onClick={() => setLibraryFilter('in_progress')}
                  className={`px-2 py-0.5 rounded transition-colors whitespace-nowrap ${
                    libraryFilter === 'in_progress'
                      ? 'bg-white text-[#1C1917] font-medium shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  进行中 ({bookRecords.length - completedTotal})
                </button>
                <button
                  type="button"
                  onClick={() => setLibraryFilter('completed')}
                  className={`px-2 py-0.5 rounded transition-colors whitespace-nowrap ${
                    libraryFilter === 'completed'
                      ? 'bg-white text-[#15803D] font-medium shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  已完结 ({completedTotal})
                </button>
              </div>
            </div>

            {bookRecords.length > 0 && (
              <div className="px-5 py-2.5 border-b border-[#E5DFD3] bg-[#FBF9F5] flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#57534E]">
                  {validSelectedLibraryIds.length > 0
                    ? `已勾选 ${validSelectedLibraryIds.length} 本书`
                    : `待译书籍 ${untranslatedBookIds.length} 本`}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {validSelectedLibraryIds.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setSelectedLibraryIds(new Set())}
                        className="text-[#78716C] hover:text-[#1C1917]"
                      >
                        取消勾选
                      </button>
                      <button
                        type="button"
                        onClick={() => onSendBooksToTranslateQueue(validSelectedLibraryIds)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-[#1E3A8A] rounded hover:bg-[#1E3A8A]/90 whitespace-nowrap shrink-0"
                      >
                        <Languages className="w-3.5 h-3.5" />
                        加入多书并发翻译 ({validSelectedLibraryIds.length})
                      </button>
                    </>
                  ) : (
                    untranslatedBookIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onSendBooksToTranslateQueue(untranslatedBookIds)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5 whitespace-nowrap shrink-0"
                      >
                        <Languages className="w-3.5 h-3.5" />
                        去多书并发翻译 ({untranslatedBookIds.length})
                      </button>
                    )
                  )}
                </div>
              </div>
            )}

            {filteredBooks.length === 0 ? (
              <div className="px-5 py-7 text-center text-xs text-[#57534E] leading-relaxed">
                {bookRecords.length === 0
                  ? '暂未记录 EPUB 文件。上传任意 .epub 后会自动建档并跟踪「已导入 → 整理中 → 翻译中 → 待传图 → 待提交 → 已完结」状态。'
                  : '当前筛选条件下暂无书籍记录。'}
              </div>
            ) : (
              <div className="divide-y divide-[#E5DFD3] max-h-[430px] overflow-y-auto">
                {filteredBooks.map((item) => {
                  const isActive = item.id === activeBookId;
                  const isSelectedForBatch = validSelectedLibraryIds.includes(item.id);
                  const meta = EPUB_STATUS_META[item.status] || EPUB_STATUS_META.parsed;
                  const isDone =
                    item.status === 'completed' || item.status === 'completed_modified';
                  return (
                    <div
                      key={item.id}
                      className={`px-5 py-3.5 space-y-2 transition-colors ${
                        isActive ? 'bg-[#1E3A8A]/5' : 'hover:bg-[#FBF9F5]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isSelectedForBatch}
                            onChange={() => toggleSelectLibraryBook(item.id)}
                            aria-label={`选择《${item.titleDisplay || item.fileName}》加入多书翻译队列`}
                            className="mt-1 rounded border-[#D6CEBE] shrink-0 cursor-pointer"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium text-[#1C1917] truncate">
                                {item.titleDisplay || item.fileName || '未命名书籍'}
                              </span>
                              {isActive && (
                                <span className="text-[11px] font-medium text-[#1E3A8A] whitespace-nowrap shrink-0">
                                  当前编辑中
                                </span>
                              )}
                            </div>

                          <div className="text-xs text-[#57534E] flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1">
                            <span className={`font-semibold ${meta.toneClass}`}>{meta.label}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{item.chaptersCount} 章</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              译 {item.translatedSentences}/{item.totalSentences} 句
                            </span>
                            {item.submitCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                  已提交 {item.submitCount} 次
                                </span>
                              </>
                            )}
                          </div>

                          <div className="text-[11px] text-[#78716C] font-mono tabular-nums mt-0.5 truncate">
                            {item.fileName} · 更新{' '}
                            {new Date(item.updatedAt).toLocaleString('zh-CN', { hour12: false })}
                          </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => onDeleteBookRecord(item)}
                          className="p-1.5 text-[#78716C] hover:text-[#B91C1C] rounded transition-colors shrink-0"
                          title="从书库记录中删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-0.5 pl-6">
                        {!isActive && (
                          <button
                            type="button"
                            onClick={() => onLoadBookRecord(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5 transition-colors whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="w-3 h-3" />
                            {isDone ? '再次编辑 / 重提' : '载入继续处理'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDownloadBookJson(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#44403C] bg-[#F4F0E8] border border-[#E5DFD3] rounded hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="w-3 h-3" />
                          JSON
                        </button>
                        {item.epubBlob && (
                          <button
                            type="button"
                            onClick={() => onDownloadBookEpub(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#44403C] bg-[#F4F0E8] border border-[#E5DFD3] rounded hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
                          >
                            <Download className="w-3 h-3" />
                            EPUB
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right column: Book Metadata Manual Input Form */}
        <div className="lg:col-span-7 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-[#E5DFD3] pb-3.5">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[#1E3A8A]" />
              <h2 className="text-base font-semibold text-[#1C1917]">图书结构化元数据字段</h2>
            </div>
            <span className="text-xs text-[#57534E]">EPUB 缺失字段可在此手动补全</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1.5">
                名著名称中文 (TitleCN)<span className="text-[#B91C1C] ml-0.5">*</span>
              </label>
              <input
                type="text"
                value={metadata.TitleCN}
                onChange={(e) => onUpdateMetadata({ ...metadata, TitleCN: e.target.value })}
                placeholder="例如：傲慢与偏见"
                className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1.5">
                名著名称英文 (TitleEN)<span className="text-[#B91C1C] ml-0.5">*</span>
              </label>
              <input
                type="text"
                value={metadata.TitleEN}
                onChange={(e) => onUpdateMetadata({ ...metadata, TitleEN: e.target.value })}
                placeholder="例如：Pride and Prejudice"
                className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label className="block text-xs font-medium text-[#44403C]">
                  名著作者 (Author)<span className="text-[#B91C1C] ml-0.5">*</span>
                </label>
                {matchedAuthorProfile && (
                  <span className="text-[11px] text-[#15803D]">已匹配历史作者档案</span>
                )}
              </div>
              <input
                type="text"
                list="saved-authors-datalist"
                value={metadata.Author}
                onChange={(e) => handleAuthorInputChange(e.target.value)}
                onBlur={() => {
                  if (metadata.Author.trim() && metadata.AuthorIntroduction.trim()) {
                    onSaveAuthorProfile(metadata.Author, metadata.AuthorIntroduction);
                  }
                }}
                placeholder="例如：Jane Austen（相同作者自动带出作者介绍）"
                className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
              />
              {authorProfiles.length > 0 && (
                <datalist id="saved-authors-datalist">
                  {authorProfiles.map((prof) => (
                    <option key={prof.id} value={prof.author} />
                  ))}
                </datalist>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1.5">
                级别 (Level)
              </label>
              <input
                type="text"
                value={metadata.Level}
                onChange={(e) => onUpdateMetadata({ ...metadata, Level: e.target.value })}
                placeholder="如 B1 / 进阶"
                className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1.5">
                蓝思值 (Lexile 整数)
              </label>
              <input
                type="number"
                step={1}
                inputMode="numeric"
                value={metadata.Lexile ?? ''}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    onUpdateMetadata({ ...metadata, Lexile: null });
                    return;
                  }
                  const parsed = parseInt(raw, 10);
                  onUpdateMetadata({
                    ...metadata,
                    Lexile: Number.isFinite(parsed) ? parsed : null,
                  });
                }}
                onBlur={() => {
                  if (metadata.Lexile === null || metadata.Lexile === undefined || !Number.isFinite(metadata.Lexile)) {
                    onUpdateMetadata({ ...metadata, Lexile: 0 });
                  }
                }}
                placeholder="默认 0（如 850）"
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-medium text-[#44403C] mb-1.5">
                封面背景色 (BackgroundColor)
              </label>
              <div className="flex items-center gap-2 min-w-0">
                <input
                  type="color"
                  value={/^#[0-9A-Fa-f]{6}$/.test(metadata.BackgroundColor) ? metadata.BackgroundColor : '#F4F0E8'}
                  onChange={(e) => onUpdateMetadata({ ...metadata, BackgroundColor: e.target.value })}
                  className="w-9 h-9 p-0.5 bg-white border border-[#D6CEBE] rounded cursor-pointer shrink-0"
                />
                <input
                  type="text"
                  value={metadata.BackgroundColor}
                  onChange={(e) => onUpdateMetadata({ ...metadata, BackgroundColor: e.target.value })}
                  placeholder="#F4F0E8"
                  className="w-full min-w-0 px-3 py-2 text-sm font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>
            </div>
          </div>

          {/* Cover Upload & Preview */}
          <div className="border-t border-[#E5DFD3] pt-4">
            <label className="block text-xs font-medium text-[#44403C] mb-2">
              封面 URL 与手动上传 (Cover)<span className="text-[#B91C1C] ml-0.5">*</span>
            </label>
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              {metadata.Cover ? (
                <button
                  type="button"
                  onClick={() =>
                    openImage({
                      src: metadata.Cover,
                      title: '书籍封面 (Cover)',
                      subtitle: metadata.TitleCN || metadata.TitleEN || epubFileName || undefined,
                    })
                  }
                  title="点击查看大图"
                  aria-label="点击放大查看书籍封面"
                  className="group relative w-20 h-28 rounded-md border border-[#D6CEBE] overflow-hidden shrink-0 flex items-center justify-center bg-[#F4F0E8] cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A8A]"
                  style={{
                    backgroundColor: metadata.BackgroundColor || '#F4F0E8',
                  }}
                >
                  <img
                    src={metadata.Cover}
                    alt="书籍封面预览"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-150 group-hover:scale-105"
                  />
                  <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/25 transition-colors flex items-center justify-center">
                    <ZoomIn className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
                  </span>
                </button>
              ) : (
                <div
                  className="w-20 h-28 rounded-md border border-[#D6CEBE] overflow-hidden shrink-0 flex items-center justify-center bg-[#F4F0E8]"
                  style={{
                    backgroundColor: metadata.BackgroundColor || '#F4F0E8',
                  }}
                >
                  <span className="text-[11px] text-[#78716C] px-2 text-center">暂无封面</span>
                </div>
              )}

              <div className="flex-1 w-full space-y-2">
                <input
                  type="text"
                  value={metadata.Cover}
                  onChange={(e) =>
                    onUpdateMetadata({
                      ...metadata,
                      Cover: e.target.value,
                      CoverAssetId: e.target.value.startsWith('http') ? undefined : metadata.CoverAssetId,
                    })
                  }
                  placeholder="输入封面图片 URL，或从本地选择图片并在步骤 04 上传回填"
                  className="w-full px-3 py-2 text-sm font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
                />
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleCoverFile}
                  className="hidden"
                />
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => coverInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded hover:bg-[#EBE6DF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    {metadata.Cover ? '本地替换封面图' : '本地选择封面图'}
                  </button>
                  {metadata.Cover && (
                    <button
                      type="button"
                      onClick={onRequestDeleteCover}
                      className="text-xs text-[#78716C] hover:text-[#B91C1C]"
                    >
                      清除封面
                    </button>
                  )}
                  <span className="text-xs text-[#57534E]">
                    内嵌或本地封面将在步骤 04 自动走 type=4 接口上传回填。
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Category array */}
          <div className="border-t border-[#E5DFD3] pt-4">
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-medium text-[#44403C]">
                名著分类 (Category 数组)<span className="text-[#B91C1C] ml-0.5">*</span>
              </label>
              <button
                type="button"
                onClick={addCategory}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A8A] hover:underline"
              >
                <Plus className="w-3.5 h-3.5" />
                添加分类项
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(metadata.Category || ['']).map((cat, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={cat}
                    onChange={(e) => updateCategory(idx, e.target.value)}
                    placeholder={`分类 ${idx + 1}（如：经典文学）`}
                    className="flex-1 px-3 py-1.5 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A]"
                  />
                  {((metadata.Category || []).length > 1 || cat.trim() !== '') && (
                    <button
                      type="button"
                      onClick={() => onRequestDeleteCategory(idx)}
                      className="p-1.5 text-[#78716C] hover:text-[#B91C1C] rounded"
                      aria-label="移除分类"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Description & AuthorIntroduction side by side on desktop */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-[#E5DFD3] pt-4">
            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1.5">
                名著简介 (Description)<span className="text-[#B91C1C] ml-0.5">*</span>
              </label>
              <textarea
                rows={4}
                value={metadata.Description}
                onChange={(e) => onUpdateMetadata({ ...metadata, Description: e.target.value })}
                placeholder="输入书籍内容简介..."
                className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A] leading-relaxed"
              />
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="block text-xs font-medium text-[#44403C]">
                  作者介绍 (AuthorIntroduction)<span className="text-[#B91C1C] ml-0.5">*</span>
                </label>
                {matchedAuthorProfile &&
                  matchedAuthorProfile.authorIntroduction !== metadata.AuthorIntroduction.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        lastAutoFilledIntroRef.current = matchedAuthorProfile.authorIntroduction;
                        onUpdateMetadata({
                          ...metadata,
                          AuthorIntroduction: matchedAuthorProfile.authorIntroduction,
                        });
                      }}
                      className="text-[11px] font-medium text-[#1E3A8A] hover:underline"
                    >
                      填入已保存简介
                    </button>
                  )}
              </div>
              <textarea
                rows={4}
                value={metadata.AuthorIntroduction}
                onChange={(e) =>
                  onUpdateMetadata({ ...metadata, AuthorIntroduction: e.target.value })
                }
                onBlur={() => {
                  if (metadata.Author.trim() && metadata.AuthorIntroduction.trim()) {
                    onSaveAuthorProfile(metadata.Author, metadata.AuthorIntroduction);
                  }
                }}
                placeholder="输入作者生平与创作背景（填写后将按作者名自动保存，相同作者自动获取）..."
                className="w-full px-3 py-2 text-sm bg-[#FBF9F5] border border-[#D6CEBE] rounded-md focus:outline-none focus:border-[#1E3A8A] leading-relaxed"
              />
              {authorProfiles.length > 0 && (
                <p className="mt-1 text-[11px] text-[#78716C] font-mono tabular-nums">
                  已本地缓存 {authorProfiles.length} 位作者信息，相同作者导入或输入时将自动填入
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
