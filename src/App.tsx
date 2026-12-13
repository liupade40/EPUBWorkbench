import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, Loader2, RefreshCw, RotateCcw, Save } from 'lucide-react';
import {
  AuthorProfileRecord,
  BookArchiveRecord,
  BookMetadata,
  ChapterTranslationState,
  EpubLibraryRecord,
  EpubWorkflowStatus,
  LlmConfig,
  MediaAssetRecord,
  MultiBookTaskState,
  OperationLog,
  PendingDeleteAction,
  PipelineStep,
  SubmitApiConfig,
  TranslationDiagnosticsState,
  TranslationErrorRecord,
  UndoDeleteSnapshot,
  UploadApiConfig,
  WorkspaceChapter,
  WorkspaceParagraph,
} from './types/epub';
import { parseEpubFile } from './utils/epubParser';
import { extractSentencesForChapters } from './utils/sentenceSplitter';
import {
  computeChapterTranslationState,
  computeEpubFileHash,
  computeWorkspaceProgressStats,
  deriveEpubWorkflowStatus,
  EPUB_STATUS_META,
  projectToTargetJson,
  recomputeChapterBoundaryBaseline,
  validateTargetJson,
} from './utils/jsonTransform';
import {
  submitBookJson,
  translateChapterWithLlm,
  TranslationAttemptEvent,
  TranslationStopError,
  uploadImageAsset,
} from './utils/apiClients';
import {
  formatCompressionSavings,
  WebpCompressionResult,
} from './utils/imageCompression';
import {
  clearWorkspaceDraft,
  createEmptyTranslationDiagnostics,
  deleteBookRecord,
  findAuthorProfile,
  listArchiveRecords,
  listBookRecords,
  loadAllMediaAssetsFromDb,
  loadAuthorProfiles,
  loadLlmConfig,
  loadMultiBookConcurrency,
  loadSubmitConfig,
  loadTranslationDiagnostics,
  loadUploadConfig,
  loadWorkspaceDraft,
  mergeAuthorProfilesFromBooks,
  replaceAllMediaAssetsInDb,
  saveArchiveRecord,
  saveBookRecord,
  saveLlmConfig,
  saveMultiBookConcurrency,
  saveSubmitConfig,
  saveTranslationDiagnostics,
  saveUploadConfig,
  saveWorkspaceDraft,
  upsertAuthorProfile,
} from './utils/storage';
import { StepUploadMetadata } from './components/StepUploadMetadata';
import { StepChapterManager } from './components/StepChapterManager';
import { StepTranslationStudio } from './components/StepTranslationStudio';
import { StepMediaUpload } from './components/StepMediaUpload';
import { StepPreviewReader } from './components/StepPreviewReader';
import { StepSubmitCenter } from './components/StepSubmitCenter';
import { DeleteConfirmModal } from './components/DeleteConfirmModal';
import { DuplicateEpubModal } from './components/DuplicateEpubModal';
import { ReparseEpubModal, ReparseEpubOptions } from './components/ReparseEpubModal';
import { UndoToast } from './components/UndoToast';
import { OperationLogsDrawer } from './components/OperationLogsDrawer';

const EMPTY_METADATA: BookMetadata = {
  TitleCN: '',
  TitleEN: '',
  Author: '',
  Description: '',
  Cover: '',
  Level: '',
  Lexile: 0,
  AuthorIntroduction: '',
  BackgroundColor: '#F4F0E8',
  Category: [''],
};

const STEPS: Array<{ id: PipelineStep; label: string }> = [
  { id: 'upload', label: '01 导入' },
  { id: 'chapters', label: '02 章节' },
  { id: 'translate', label: '03 翻译' },
  { id: 'media', label: '04 图片' },
  { id: 'preview', label: '05 预览' },
  { id: 'submit', label: '06 提交' },
];

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export default function App() {
  const [hydrated, setHydrated] = useState(false);
  const [currentStep, setCurrentStep] = useState<PipelineStep>('upload');

  // Book & EPUB state
  const [epubFileName, setEpubFileName] = useState('');
  const [epubBlob, setEpubBlob] = useState<Blob | undefined>(undefined);
  const [metadata, setMetadata] = useState<BookMetadata>(EMPTY_METADATA);
  const [chapters, setChapters] = useState<WorkspaceChapter[]>([]);
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [mediaAssets, setMediaAssets] = useState<Record<string, MediaAssetRecord>>({});
  const [translationStates, setTranslationStates] = useState<
    Record<string, ChapterTranslationState>
  >({});
  const [lastExtractedAt, setLastExtractedAt] = useState<number | null>(null);

  // Parsing UI state
  const [isParsing, setIsParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState(0);
  const [parseStage, setParseStage] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);

  // Config states
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => loadLlmConfig());
  const [uploadConfig, setUploadConfig] = useState<UploadApiConfig>(() => loadUploadConfig());
  const [submitConfig, setSubmitConfig] = useState<SubmitApiConfig>(() => loadSubmitConfig());

  // Delete confirmation & Undo state
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteAction | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<UndoDeleteSnapshot | null>(null);

  // Saved Author Profiles (Author -> AuthorIntroduction)
  const [authorProfiles, setAuthorProfiles] = useState<AuthorProfileRecord[]>(() =>
    loadAuthorProfiles()
  );

  // Translation runtime state
  const [isQueueRunning, setIsQueueRunning] = useState(false);
  const [activeTranslatingChapterId, setActiveTranslatingChapterId] = useState<string | null>(null);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const queueStopRequestedRef = useRef(false);

  // Batch import & Multi-book concurrent translation state
  const [translationViewMode, setTranslationViewMode] = useState<'single' | 'multi'>('single');
  const [batchImportStatus, setBatchImportStatus] = useState<{
    active: boolean;
    current: number;
    total: number;
    currentFile: string;
  } | null>(null);
  const [multiBookSelectedIds, setMultiBookSelectedIds] = useState<string[]>([]);
  const [multiBookConcurrency, setMultiBookConcurrency] = useState<number>(() =>
    loadMultiBookConcurrency()
  );
  const [isMultiBookRunning, setIsMultiBookRunning] = useState(false);
  const [multiBookTaskStates, setMultiBookTaskStates] = useState<
    Record<string, MultiBookTaskState>
  >({});
  const multiBookAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const multiBookStopRequestedRef = useRef(false);

  // Upload & Submit runtime state
  const [isBatchUploading, setIsBatchUploading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStageText, setSubmitStageText] = useState<string | null>(null);
  const [submitResult, setSubmitResult] = useState<{
    ok: boolean;
    status?: number;
    message: string;
    responseBody?: string;
    submittedAt: number;
    archivedId?: string;
  } | null>(null);

  // Book Library, Workflow Status & Logs
  const [bookRecords, setBookRecords] = useState<EpubLibraryRecord[]>([]);
  const [activeBookId, setActiveBookId] = useState<string | null>(null);
  const [activeFileHash, setActiveFileHash] = useState<string>('');
  const [activeFileSize, setActiveFileSize] = useState<number>(0);
  const [lastEditedAt, setLastEditedAt] = useState<number | null>(null);
  const [lastSubmittedAt, setLastSubmittedAt] = useState<number | null>(null);
  const [submitCount, setSubmitCount] = useState<number>(0);
  const [pendingDuplicate, setPendingDuplicate] = useState<{
    file: File;
    fileHash: string;
    existing: EpubLibraryRecord;
    isSameHash: boolean;
  } | null>(null);
  const [logs, setLogs] = useState<OperationLog[]>([]);
  const [isLogsOpen, setIsLogsOpen] = useState(false);
  const [isReparseModalOpen, setIsReparseModalOpen] = useState(false);
  const [isReparsing, setIsReparsing] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [translationDiagnostics, setTranslationDiagnostics] =
    useState<TranslationDiagnosticsState>(() => loadTranslationDiagnostics());

  // Mutable refs for async loops
  const chaptersRef = useRef(chapters);
  chaptersRef.current = chapters;
  const translationStatesRef = useRef(translationStates);
  translationStatesRef.current = translationStates;
  const llmConfigRef = useRef(llmConfig);
  llmConfigRef.current = llmConfig;
  const mediaAssetsRef = useRef(mediaAssets);
  mediaAssetsRef.current = mediaAssets;
  const metadataRef = useRef(metadata);
  metadataRef.current = metadata;
  const bookRecordsRef = useRef(bookRecords);
  bookRecordsRef.current = bookRecords;
  const activeBookIdRef = useRef(activeBookId);
  activeBookIdRef.current = activeBookId;
  const activeFileHashRef = useRef(activeFileHash);
  activeFileHashRef.current = activeFileHash;
  const activeFileSizeRef = useRef(activeFileSize);
  activeFileSizeRef.current = activeFileSize;
  const lastEditedAtRef = useRef(lastEditedAt);
  lastEditedAtRef.current = lastEditedAt;
  const lastSubmittedAtRef = useRef(lastSubmittedAt);
  lastSubmittedAtRef.current = lastSubmittedAt;
  const submitCountRef = useRef(submitCount);
  submitCountRef.current = submitCount;
  const authorProfilesRef = useRef(authorProfiles);
  authorProfilesRef.current = authorProfiles;

  const appendLog = useCallback(
    (level: OperationLog['level'], stage: string, message: string) => {
      setLogs((prev) => [
        {
          id: makeId('log'),
          timestamp: Date.now(),
          level,
          stage,
          message,
        },
        ...prev.slice(0, 199),
      ]);
    },
    []
  );

  const recordTranslationAttemptEvent = useCallback(
    (
      bookTitle: string,
      chapterId: string,
      chapterName: string,
      event: TranslationAttemptEvent
    ) => {
      const now = Date.now();
      setTranslationDiagnostics((prev) => {
        const tierPrev = prev.tiers[event.tier] || { sent: 0, success: 0, failed: 0 };
        const nextTiers: TranslationDiagnosticsState['tiers'] = {
          ...prev.tiers,
          [event.tier]: {
            sent: tierPrev.sent + 1,
            success: tierPrev.success + (event.ok ? 1 : 0),
            failed: tierPrev.failed + (event.ok ? 0 : 1),
          },
        };

        let nextErrors = prev.errors;
        if (!event.ok) {
          const errRecord: TranslationErrorRecord = {
            id: makeId('terr'),
            timestamp: now,
            bookTitle: bookTitle || '当前书籍',
            chapterId,
            chapterName: chapterName || '未命名章节',
            tier: event.tier,
            tierLabel: event.tierLabel,
            attemptIndex: event.attemptIndex,
            maxAttemptsInTier: event.maxAttemptsInTier,
            batchSentenceCount: event.batchSentenceCount,
            category: event.category || 'unknown',
            errorMessage: event.errorMessage || '翻译请求失败',
            requestInput: event.requestInput,
            rawOutput: event.rawOutput,
            isFinalStop: Boolean(event.isFinalStop),
          };
          nextErrors = [errRecord, ...prev.errors].slice(0, 60);
        }

        const nextState: TranslationDiagnosticsState = {
          tiers: nextTiers,
          errors: nextErrors,
          updatedAt: now,
        };
        saveTranslationDiagnostics(nextState);
        return nextState;
      });

      if (!event.ok) {
        const attemptLabel =
          event.attemptIndex === 1
            ? '首次发送'
            : `第 ${event.attemptIndex - 1}/${event.maxAttemptsInTier - 1} 次重试`;
        if (event.willDegradeToTier) {
          appendLog(
            'warning',
            '自动降级',
            `「${chapterName}」${event.tierLabel}（${event.batchSentenceCount} 句）${attemptLabel}失败，自动降级 -10% 至级别 ${event.willDegradeToTier}${
              event.nextBatchSentenceCount ? `（${event.nextBatchSentenceCount} 句/批）` : ''
            }继续发送：${event.errorMessage || ''}`
          );
        } else if (!event.isFinalStop) {
          appendLog(
            'warning',
            '翻译重试',
            `「${chapterName}」${event.tierLabel}（${event.batchSentenceCount} 句）${attemptLabel}失败，将自动重试：${event.errorMessage || ''}`
          );
        }
      }
    },
    [appendLog]
  );

  const handleResetTranslationDiagnostics = useCallback(() => {
    const empty = createEmptyTranslationDiagnostics();
    setTranslationDiagnostics(empty);
    saveTranslationDiagnostics(empty);
    appendLog('info', '翻译统计', '已重置三级降级统计与报错记录');
  }, [appendLog]);

  const handleClearTranslationErrors = useCallback(() => {
    setTranslationDiagnostics((prev) => {
      const next: TranslationDiagnosticsState = {
        ...prev,
        errors: [],
        updatedAt: Date.now(),
      };
      saveTranslationDiagnostics(next);
      return next;
    });
    appendLog('info', '报错记录', '已清空历史报错记录（三级发送统计已保留）');
  }, [appendLog]);

  // Hydrate draft + media + book records from IndexedDB on mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [draft, storedMedia, storedArchives, initialBooks] = await Promise.all([
          loadWorkspaceDraft(),
          loadAllMediaAssetsFromDb(),
          listArchiveRecords(),
          listBookRecords(),
        ]);
        if (!active) return;

        let storedBooks = initialBooks;
        if (storedBooks.length === 0 && storedArchives.length > 0) {
          for (const arch of storedArchives) {
            const archMeta = { ...EMPTY_METADATA, ...(arch.metadata || {}) };
            const archStats = computeWorkspaceProgressStats(archMeta, arch.chapters || [], {});
            const migratedHash = arch.epubBlob ? await computeEpubFileHash(arch.epubBlob) : '';
            const migratedRecord: EpubLibraryRecord = {
              id: arch.id,
              fileName: arch.epubFileName,
              fileSize: arch.epubBlob?.size || 0,
              fileHash: migratedHash,
              epubBlob: arch.epubBlob,
              titleDisplay: arch.titleDisplay,
              authorDisplay: archMeta.Author || '',
              chaptersCount: arch.chaptersCount,
              totalSentences: archStats.totalSentences,
              translatedSentences: archStats.translatedSentences,
              pendingMediaCount: 0,
              status: 'completed',
              createdAt: arch.savedAt,
              updatedAt: arch.savedAt,
              lastSubmittedAt: arch.savedAt,
              submitCount: 1,
              submitUrl: arch.submitUrl,
              submitResponsePreview: arch.submitResponsePreview,
              finalJson: arch.finalJson,
              metadata: archMeta,
              chapters: arch.chapters || [],
              translationStates: arch.translationStates || {},
            };
            await saveBookRecord(migratedRecord).catch(() => {});
          }
          storedBooks = await listBookRecords();
        }
        if (!active) return;

        setBookRecords(storedBooks);
        const mergedProfiles = mergeAuthorProfilesFromBooks(storedBooks);
        setAuthorProfiles(mergedProfiles);

        if (draft) {
          setEpubFileName(draft.epubFileName || '');
          setEpubBlob(draft.epubBlob);
          const rawMeta = { ...EMPTY_METADATA, ...(draft.metadata || {}) };
          const rawLexile = (draft.metadata as { Lexile?: unknown } | undefined)?.Lexile;
          rawMeta.Lexile =
            typeof rawLexile === 'number' && Number.isFinite(rawLexile)
              ? Math.trunc(rawLexile)
              : typeof rawLexile === 'string' && /^-?\d+$/.test(rawLexile.trim())
                ? parseInt(rawLexile.trim(), 10)
                : 0;
          if (rawMeta.Author.trim() && !rawMeta.AuthorIntroduction.trim()) {
            const matched = findAuthorProfile(rawMeta.Author, mergedProfiles);
            if (matched?.authorIntroduction) {
              rawMeta.AuthorIntroduction = matched.authorIntroduction;
            }
          }
          setMetadata(rawMeta);
          setChapters(draft.chapters || []);
          setActiveChapterId(draft.activeChapterId || draft.chapters?.[0]?.id || null);
          const cleanedStates: Record<string, ChapterTranslationState> = {};
          for (const [k, v] of Object.entries(draft.translationStates || {})) {
            cleanedStates[k] = v.status === 'translating' ? { ...v, status: 'idle' } : v;
          }
          setTranslationStates(cleanedStates);
          const savedStep = draft.currentStep as string | undefined;
          setCurrentStep(
            savedStep === 'json' ? 'chapters' : draft.currentStep || 'upload'
          );
          setLastExtractedAt(draft.lastExtractedAt || null);
          setLastSavedAt(draft.updatedAt || null);
          setActiveBookId(
            draft.activeBookId ||
              (draft.epubFileName || (draft.chapters && draft.chapters.length > 0)
                ? makeId('book')
                : null)
          );
          setActiveFileHash(draft.activeFileHash || '');
          setActiveFileSize(draft.activeFileSize || draft.epubBlob?.size || 0);
          setLastEditedAt(draft.lastEditedAt ?? null);
          setLastSubmittedAt(draft.lastSubmittedAt ?? null);
          setSubmitCount(draft.submitCount ?? 0);

          if (Object.keys(storedMedia).length > 0) {
            setMediaAssets(storedMedia);
            setMetadata((prevMeta) => {
              const coverAsset = prevMeta.CoverAssetId
                ? storedMedia[prevMeta.CoverAssetId]
                : undefined;
              if (!coverAsset) return prevMeta;
              return {
                ...prevMeta,
                Cover: coverAsset.remoteUrl || coverAsset.previewUrl || prevMeta.Cover,
              };
            });
            setChapters((prevChaps) =>
              prevChaps.map((chap) => ({
                ...chap,
                Paragraphs: chap.Paragraphs.map((para) => {
                  if (para.AssetId && storedMedia[para.AssetId]) {
                    const asset = storedMedia[para.AssetId];
                    return {
                      ...para,
                      MediaUrl: asset.remoteUrl || asset.previewUrl || para.MediaUrl,
                    };
                  }
                  return para;
                }),
              }))
            );
          }
        }
      } catch {
        // IndexedDB might be unavailable in restricted contexts
      } finally {
        if (active) setHydrated(true);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  // Auto-save workspace draft and sync active EPUB library record to IndexedDB (debounced)
  useEffect(() => {
    if (!hydrated) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      saveWorkspaceDraft({
        id: 'current',
        updatedAt: now,
        activeBookId,
        activeFileHash,
        activeFileSize,
        lastEditedAt,
        lastSubmittedAt,
        submitCount,
        epubFileName,
        epubBlob,
        metadata,
        chapters,
        activeChapterId,
        translationStates,
        currentStep,
        lastExtractedAt,
      })
        .then(() => setLastSavedAt(now))
        .catch(() => {});

      if (activeBookId && (epubFileName || chapters.length > 0)) {
        const stats = computeWorkspaceProgressStats(metadata, chapters, mediaAssets);
        const derivedStatus = deriveEpubWorkflowStatus({
          chapters,
          translationStates,
          stats,
          currentStep,
          submitCount,
          lastSubmittedAt,
          lastEditedAt,
        });
        const existingRec = bookRecordsRef.current.find((r) => r.id === activeBookId);
        const currentJson = projectToTargetJson(metadata, chapters, mediaAssets);
        const updatedRecord: EpubLibraryRecord = {
          id: activeBookId,
          fileName: epubFileName || existingRec?.fileName || '未命名.epub',
          fileSize: activeFileSize || epubBlob?.size || existingRec?.fileSize || 0,
          fileHash: activeFileHash || existingRec?.fileHash || '',
          epubBlob: epubBlob || existingRec?.epubBlob,
          titleDisplay:
            metadata.TitleCN ||
            metadata.TitleEN ||
            epubFileName ||
            existingRec?.titleDisplay ||
            '未命名书籍',
          authorDisplay: metadata.Author || existingRec?.authorDisplay || '',
          chaptersCount: chapters.length,
          totalSentences: stats.totalSentences,
          translatedSentences: stats.translatedSentences,
          pendingMediaCount: stats.pendingMediaCount,
          status: derivedStatus,
          createdAt: existingRec?.createdAt || now,
          updatedAt: now,
          lastSubmittedAt: lastSubmittedAt ?? existingRec?.lastSubmittedAt,
          submitCount,
          submitUrl: existingRec?.submitUrl,
          submitResponsePreview: existingRec?.submitResponsePreview,
          finalJson: currentJson,
          metadata,
          chapters,
          translationStates,
        };
        saveBookRecord(updatedRecord)
          .then(() => {
            setBookRecords((prev) => {
              const others = prev.filter((item) => item.id !== updatedRecord.id);
              return [updatedRecord, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
            });
          })
          .catch(() => {});
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [
    hydrated,
    activeBookId,
    activeFileHash,
    activeFileSize,
    lastEditedAt,
    lastSubmittedAt,
    submitCount,
    epubFileName,
    epubBlob,
    metadata,
    chapters,
    mediaAssets,
    activeChapterId,
    translationStates,
    currentStep,
    lastExtractedAt,
  ]);

  // Persist mediaAssets when changed
  useEffect(() => {
    if (!hydrated) return;
    const timer = setTimeout(() => {
      replaceAllMediaAssetsInDb(mediaAssets).catch(() => {});
    }, 350);
    return () => clearTimeout(timer);
  }, [hydrated, mediaAssets]);

  // Abort active translation requests and revoke blob preview URLs on unmount
  useEffect(() => {
    const singleAbortMap = abortControllersRef.current;
    const multiAbortMap = multiBookAbortMapRef.current;
    return () => {
      singleAbortMap.forEach((ctrl) => ctrl.abort());
      singleAbortMap.clear();
      multiAbortMap.forEach((ctrl) => ctrl.abort());
      multiAbortMap.clear();
      Object.values(mediaAssetsRef.current).forEach((asset) => {
        if (asset.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(asset.previewUrl);
        }
      });
    };
  }, []);

  // Derived Target JSON, Validation & Workflow Status
  const targetJson = useMemo(
    () => projectToTargetJson(metadata, chapters, mediaAssets),
    [metadata, chapters, mediaAssets]
  );

  const jsonValidation = useMemo(
    () => validateTargetJson(targetJson, chapters, { skipImageValidation: true }),
    [targetJson, chapters]
  );

  const pendingSubmitImageCount = useMemo(() => {
    const seen = new Set<string>();
    const consider = (assetId?: string, currentUrl?: string) => {
      if (!assetId || seen.has(assetId)) return;
      if (currentUrl && /^https?:\/\//i.test(currentUrl.trim())) return;
      const a = mediaAssets[assetId];
      if (!a) return;
      if (a.remoteUrl && /^https?:\/\//i.test(a.remoteUrl.trim())) return;
      if (a.status === 'pending' || a.status === 'error') {
        seen.add(assetId);
      }
    };
    consider(metadata.CoverAssetId, metadata.Cover);
    for (const chap of chapters) {
      for (const p of chap.Paragraphs) {
        if (p.Type === 2) consider(p.AssetId, p.MediaUrl);
      }
    }
    return seen.size;
  }, [metadata.Cover, metadata.CoverAssetId, chapters, mediaAssets]);

  const progressStats = useMemo(
    () => computeWorkspaceProgressStats(metadata, chapters, mediaAssets),
    [metadata, chapters, mediaAssets]
  );

  const activeWorkflowStatus = useMemo<EpubWorkflowStatus | null>(() => {
    if (!epubFileName && chapters.length === 0) return null;
    return deriveEpubWorkflowStatus({
      chapters,
      translationStates,
      stats: progressStats,
      currentStep,
      submitCount,
      lastSubmittedAt,
      lastEditedAt,
    });
  }, [
    epubFileName,
    chapters,
    translationStates,
    progressStats,
    currentStep,
    submitCount,
    lastSubmittedAt,
    lastEditedAt,
  ]);

  const handleUpdateMetadata = useCallback((next: BookMetadata) => {
    setMetadata(next);
    setLastEditedAt(Date.now());
  }, []);

  const handleSaveAuthorProfile = useCallback((author: string, introduction: string) => {
    if (!author.trim() || !introduction.trim()) return;
    const nextProfiles = upsertAuthorProfile(author, introduction);
    setAuthorProfiles(nextProfiles);
  }, []);

  const handleAcknowledgeChapterBoundary = useCallback(
    (chapterId: string) => {
      setChapters((prev) =>
        prev.map((c) => (c.id === chapterId ? recomputeChapterBoundaryBaseline(c) : c))
      );
      setLastEditedAt(Date.now());
      appendLog('info', '首尾校验', '已将当前人工编辑后的章节首尾文本更新为新的校验基准');
    },
    [appendLog]
  );

  // Handlers for configs
  const handleUpdateLlmConfig = useCallback((next: LlmConfig) => {
    setLlmConfig(next);
    saveLlmConfig(next);
  }, []);

  const handleUpdateUploadConfig = useCallback((next: UploadApiConfig) => {
    setUploadConfig(next);
    saveUploadConfig(next);
  }, []);

  const handleUpdateSubmitConfig = useCallback((next: SubmitApiConfig) => {
    setSubmitConfig(next);
    saveSubmitConfig(next);
  }, []);

  const commitBookRecordUpdate = useCallback((updatedRecord: EpubLibraryRecord) => {
    const prev = bookRecordsRef.current;
    const exists = prev.some((r) => r.id === updatedRecord.id);
    const nextList = exists
      ? prev.map((r) => (r.id === updatedRecord.id ? updatedRecord : r))
      : [updatedRecord, ...prev];
    bookRecordsRef.current = nextList;
    setBookRecords((curr) => {
      const has = curr.some((r) => r.id === updatedRecord.id);
      return has
        ? curr.map((r) => (r.id === updatedRecord.id ? updatedRecord : r))
        : [updatedRecord, ...curr];
    });
    void saveBookRecord(updatedRecord).catch(() => {});
  }, []);

  // Parse EPUB & persist initial/overwritten record in EPUB library
  const executeEpubParseAndLoad = useCallback(
    async (file: File, fileHash: string, overwriteRecordId?: string) => {
      queueStopRequestedRef.current = true;
      abortControllersRef.current.forEach((ctrl) => ctrl.abort());
      abortControllersRef.current.clear();
      setIsQueueRunning(false);
      setActiveTranslatingChapterId(null);

      setIsParsing(true);
      setParseProgress(0);
      setParseStage('准备解析...');
      setParseError(null);
      setParseWarnings([]);
      setSubmitResult(null);
      setUndoSnapshot(null);

      try {
        const result = await parseEpubFile(file, (pct, stage) => {
          setParseProgress(pct);
          setParseStage(stage);
        });

        Object.values(mediaAssetsRef.current).forEach((asset) => {
          if (asset.previewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(asset.previewUrl);
          }
        });

        if (result.metadata.Author.trim()) {
          if (!result.metadata.AuthorIntroduction.trim()) {
            const matchedAuthor = findAuthorProfile(
              result.metadata.Author,
              authorProfilesRef.current
            );
            if (matchedAuthor?.authorIntroduction) {
              result.metadata.AuthorIntroduction = matchedAuthor.authorIntroduction;
              appendLog(
                'info',
                '作者档案',
                `已自动获取作者「${result.metadata.Author}」的历史简介`
              );
            }
          } else {
            const updatedProfiles = upsertAuthorProfile(
              result.metadata.Author,
              result.metadata.AuthorIntroduction
            );
            setAuthorProfiles(updatedProfiles);
          }
        }

        const initialStates: Record<string, ChapterTranslationState> = {};
        for (const chap of result.chapters) {
          initialStates[chap.id] = computeChapterTranslationState(chap);
        }

        const postParseJson = projectToTargetJson(
          result.metadata,
          result.chapters,
          result.mediaAssets
        );
        const postParseCheck = validateTargetJson(postParseJson, result.chapters);
        const combinedWarnings = [...result.warnings];
        if (postParseCheck.boundaryCheckedCount > 0) {
          if (postParseCheck.boundaryPassedCount < postParseCheck.boundaryCheckedCount) {
            combinedWarnings.push(
              `首尾一致性校验发现 ${
                postParseCheck.boundaryCheckedCount - postParseCheck.boundaryPassedCount
              } 个章节的开头或结尾与原 EPUB 不一致，请在「章节管理」或「JSON 预览」中核对`
            );
          }
        }

        const now = Date.now();
        const bookId = overwriteRecordId || makeId('book');
        const existingRec = overwriteRecordId
          ? bookRecordsRef.current.find((r) => r.id === overwriteRecordId)
          : undefined;
        const stats = computeWorkspaceProgressStats(
          result.metadata,
          result.chapters,
          result.mediaAssets
        );

        const newRecord: EpubLibraryRecord = {
          id: bookId,
          fileName: file.name,
          fileSize: file.size,
          fileHash,
          epubBlob: file,
          titleDisplay:
            result.metadata.TitleCN || result.metadata.TitleEN || file.name || '未命名书籍',
          authorDisplay: result.metadata.Author || '',
          chaptersCount: result.chapters.length,
          totalSentences: stats.totalSentences,
          translatedSentences: stats.translatedSentences,
          pendingMediaCount: stats.pendingMediaCount,
          status: 'parsed',
          createdAt: existingRec?.createdAt || now,
          updatedAt: now,
          lastSubmittedAt: undefined,
          submitCount: 0,
          finalJson: postParseJson,
          metadata: result.metadata,
          chapters: result.chapters,
          translationStates: initialStates,
        };

        await saveBookRecord(newRecord);
        const refreshedBooks = await listBookRecords();
        setBookRecords(refreshedBooks);

        setActiveBookId(bookId);
        setActiveFileHash(fileHash);
        setActiveFileSize(file.size);
        setLastSubmittedAt(null);
        setSubmitCount(0);
        setLastEditedAt(null);

        setEpubFileName(file.name);
        setEpubBlob(file);
        setMetadata(result.metadata);
        setChapters(result.chapters);
        setActiveChapterId(result.chapters[0]?.id || null);
        setMediaAssets(result.mediaAssets);
        setTranslationStates(initialStates);
        setParseWarnings(combinedWarnings);
        setLastExtractedAt(now);

        appendLog(
          postParseCheck.boundaryPassedCount === postParseCheck.boundaryCheckedCount
            ? 'success'
            : 'warning',
          overwriteRecordId ? '覆盖重解析' : 'EPUB 解析',
          `${overwriteRecordId ? '已覆盖并重新解析' : '成功解析'}「${file.name}」，提取 ${
            result.chapters.length
          } 个章节、${Object.keys(result.mediaAssets).length} 项媒体资源；首尾一致性校验 ${
            postParseCheck.boundaryPassedCount
          }/${postParseCheck.boundaryCheckedCount} 章通过`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'EPUB 解析失败';
        setParseError(msg);
        appendLog('error', 'EPUB 解析', msg);
      } finally {
        setIsParsing(false);
      }
    },
    [appendLog]
  );

  // Re-extract current loaded EPUB directly from locally stored binary blob
  const handleConfirmReparseEpub = useCallback(
    async (options: ReparseEpubOptions) => {
      if (!epubBlob) return;

      queueStopRequestedRef.current = true;
      abortControllersRef.current.forEach((ctrl) => ctrl.abort());
      abortControllersRef.current.clear();
      setIsQueueRunning(false);
      setActiveTranslatingChapterId(null);

      setIsReparsing(true);
      setIsParsing(true);
      setParseProgress(0);
      setParseStage('正在从原 EPUB 重新提取...');
      setParseError(null);
      setParseWarnings([]);

      try {
        const prevMetadata = metadataRef.current;
        const prevChapters = chaptersRef.current;
        const prevAssets = mediaAssetsRef.current;
        const prevActiveChap = prevChapters.find((c) => c.id === activeChapterId) || null;
        const prevActiveIndex = prevActiveChap
          ? prevChapters.findIndex((c) => c.id === prevActiveChap.id)
          : 0;
        const prevActiveSourceHref = prevActiveChap?.SourceHref || '';

        // Build lookup maps for optional preservation before replacing state
        const translationsByChapterHref = new Map<string, Map<string, string>>();
        const globalTranslationMap = new Map<string, string>();
        if (options.preserveTranslationsAndMedia) {
          for (const chap of prevChapters) {
            const hrefKey = (chap.SourceHref || '').toLowerCase();
            let chapMap = translationsByChapterHref.get(hrefKey);
            if (!chapMap) {
              chapMap = new Map<string, string>();
              translationsByChapterHref.set(hrefKey, chapMap);
            }
            for (const para of chap.Paragraphs) {
              if (para.Type !== 1) continue;
              for (const s of para.Sentences) {
                const enKey = s.Text.replace(/\s+/g, ' ').trim();
                const cnVal = s.Translation.trim();
                if (enKey && cnVal) {
                  if (!chapMap.has(enKey)) chapMap.set(enKey, cnVal);
                  if (!globalTranslationMap.has(enKey)) globalTranslationMap.set(enKey, cnVal);
                }
              }
            }
          }
        }

        const uploadedUrlByZipPath = new Map<string, string>();
        if (options.preserveTranslationsAndMedia) {
          for (const asset of Object.values(prevAssets)) {
            const url = asset.remoteUrl?.trim();
            if (asset.zipPath && url && /^https?:\/\//i.test(url)) {
              uploadedUrlByZipPath.set(asset.zipPath.toLowerCase(), url);
            }
          }
        }

        const result = await parseEpubFile(epubBlob, (pct, stage) => {
          setParseProgress(pct);
          setParseStage(stage);
        });

        // Merge preserved metadata if requested
        const nextMetadata: BookMetadata = { ...result.metadata };
        if (options.preserveMetadata) {
          if (prevMetadata.TitleCN.trim()) nextMetadata.TitleCN = prevMetadata.TitleCN;
          if (prevMetadata.TitleEN.trim()) nextMetadata.TitleEN = prevMetadata.TitleEN;
          if (prevMetadata.Author.trim()) nextMetadata.Author = prevMetadata.Author;
          if (prevMetadata.Description.trim()) nextMetadata.Description = prevMetadata.Description;
          if (prevMetadata.AuthorIntroduction.trim()) {
            nextMetadata.AuthorIntroduction = prevMetadata.AuthorIntroduction;
          }
          if (prevMetadata.Level.trim()) nextMetadata.Level = prevMetadata.Level;
          if (prevMetadata.Lexile !== null && prevMetadata.Lexile !== undefined) {
            nextMetadata.Lexile = prevMetadata.Lexile;
          }
          if (prevMetadata.BackgroundColor.trim()) {
            nextMetadata.BackgroundColor = prevMetadata.BackgroundColor;
          }
          const validCats = (prevMetadata.Category || []).map((c) => c.trim()).filter(Boolean);
          if (validCats.length > 0) {
            nextMetadata.Category = [...prevMetadata.Category];
          }
          if (prevMetadata.Cover && /^https?:\/\//i.test(prevMetadata.Cover.trim())) {
            nextMetadata.Cover = prevMetadata.Cover.trim();
            if (nextMetadata.CoverAssetId && result.mediaAssets[nextMetadata.CoverAssetId]) {
              result.mediaAssets[nextMetadata.CoverAssetId] = {
                ...result.mediaAssets[nextMetadata.CoverAssetId],
                remoteUrl: nextMetadata.Cover,
                status: 'uploaded',
              };
            }
          }
        } else if (nextMetadata.Author.trim() && !nextMetadata.AuthorIntroduction.trim()) {
          const matchedAuthor = findAuthorProfile(
            nextMetadata.Author,
            authorProfilesRef.current
          );
          if (matchedAuthor?.authorIntroduction) {
            nextMetadata.AuthorIntroduction = matchedAuthor.authorIntroduction;
          }
        }

        // Restore uploaded media URLs and exact-matched sentence translations if requested
        let restoredTranslationCount = 0;
        let restoredMediaUrlCount = 0;
        if (options.preserveTranslationsAndMedia) {
          for (const [assetId, asset] of Object.entries(result.mediaAssets)) {
            const remoteUrl = asset.zipPath
              ? uploadedUrlByZipPath.get(asset.zipPath.toLowerCase())
              : undefined;
            if (remoteUrl) {
              result.mediaAssets[assetId] = {
                ...asset,
                remoteUrl,
                status: 'uploaded',
              };
              restoredMediaUrlCount += 1;
            }
          }

          for (const chap of result.chapters) {
            const chapMap = translationsByChapterHref.get((chap.SourceHref || '').toLowerCase());
            for (const para of chap.Paragraphs) {
              if (para.Type === 1) {
                for (const s of para.Sentences) {
                  const enKey = s.Text.replace(/\s+/g, ' ').trim();
                  if (!enKey) continue;
                  const matchedCn = chapMap?.get(enKey) || globalTranslationMap.get(enKey);
                  if (matchedCn) {
                    s.Translation = matchedCn;
                    restoredTranslationCount += 1;
                  }
                }
              } else if (para.AssetId && result.mediaAssets[para.AssetId]?.remoteUrl) {
                para.MediaUrl = result.mediaAssets[para.AssetId].remoteUrl!;
              }
            }
          }
        }

        // Revoke old blob URLs after new extraction succeeds
        Object.values(prevAssets).forEach((asset) => {
          if (asset.previewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(asset.previewUrl);
          }
        });

        const nextStates: Record<string, ChapterTranslationState> = {};
        for (const chap of result.chapters) {
          nextStates[chap.id] = computeChapterTranslationState(chap);
        }

        const postParseJson = projectToTargetJson(
          nextMetadata,
          result.chapters,
          result.mediaAssets
        );
        const postParseCheck = validateTargetJson(postParseJson, result.chapters);
        const combinedWarnings = [...result.warnings];
        if (
          postParseCheck.boundaryCheckedCount > 0 &&
          postParseCheck.boundaryPassedCount < postParseCheck.boundaryCheckedCount
        ) {
          combinedWarnings.push(
            `首尾一致性校验发现 ${
              postParseCheck.boundaryCheckedCount - postParseCheck.boundaryPassedCount
            } 个章节的开头或结尾与原 EPUB 不一致，请在「章节管理」或「JSON 预览」中核对`
          );
        }

        const now = Date.now();
        const bookId = activeBookIdRef.current || makeId('book');
        const existingRec = bookRecordsRef.current.find((r) => r.id === bookId);
        const stats = computeWorkspaceProgressStats(
          nextMetadata,
          result.chapters,
          result.mediaAssets
        );
        const nextStatus = deriveEpubWorkflowStatus({
          chapters: result.chapters,
          translationStates: nextStates,
          stats,
          currentStep,
          submitCount: submitCountRef.current,
          lastSubmittedAt: lastSubmittedAtRef.current,
          lastEditedAt: now,
        });

        const updatedRecord: EpubLibraryRecord = {
          id: bookId,
          fileName: epubFileName || existingRec?.fileName || 'book.epub',
          fileSize: activeFileSizeRef.current || epubBlob.size,
          fileHash: activeFileHashRef.current || existingRec?.fileHash || '',
          epubBlob,
          titleDisplay:
            nextMetadata.TitleCN ||
            nextMetadata.TitleEN ||
            epubFileName ||
            existingRec?.titleDisplay ||
            '未命名书籍',
          authorDisplay: nextMetadata.Author || '',
          chaptersCount: result.chapters.length,
          totalSentences: stats.totalSentences,
          translatedSentences: stats.translatedSentences,
          pendingMediaCount: stats.pendingMediaCount,
          status: nextStatus,
          createdAt: existingRec?.createdAt || now,
          updatedAt: now,
          lastSubmittedAt: lastSubmittedAtRef.current ?? undefined,
          submitCount: submitCountRef.current,
          finalJson: postParseJson,
          metadata: nextMetadata,
          chapters: result.chapters,
          translationStates: nextStates,
        };

        await saveBookRecord(updatedRecord);
        const refreshedBooks = await listBookRecords();
        setBookRecords(refreshedBooks);

        // Stay on the same chapter (matching SourceHref or index) for instant visual comparison
        const matchedChapter =
          (prevActiveSourceHref
            ? result.chapters.find((c) => c.SourceHref === prevActiveSourceHref)
            : undefined) ||
          result.chapters[Math.min(Math.max(0, prevActiveIndex), result.chapters.length - 1)] ||
          result.chapters[0] ||
          null;

        setActiveBookId(bookId);
        setMetadata(nextMetadata);
        setChapters(result.chapters);
        setActiveChapterId(matchedChapter?.id || null);
        setMediaAssets(result.mediaAssets);
        setTranslationStates(nextStates);
        setParseWarnings(combinedWarnings);
        setLastExtractedAt(now);
        setLastEditedAt(now);
        setIsReparseModalOpen(false);

        const totalParas = result.chapters.reduce((acc, c) => acc + c.Paragraphs.length, 0);
        const preserveSummary = options.preserveTranslationsAndMedia
          ? `；已继承译文 ${restoredTranslationCount} 句、已上传图链 ${restoredMediaUrlCount} 项`
          : '';
        appendLog(
          postParseCheck.boundaryPassedCount === postParseCheck.boundaryCheckedCount
            ? 'success'
            : 'warning',
          '重新提取 EPUB',
          `已从原文件重新提取「${updatedRecord.fileName}」：共 ${result.chapters.length} 章、${totalParas} 段${preserveSummary}`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '重新提取 EPUB 失败';
        setParseError(msg);
        appendLog('error', '重新提取 EPUB', msg);
      } finally {
        setIsReparsing(false);
        setIsParsing(false);
      }
    },
    [epubBlob, epubFileName, activeChapterId, currentStep, appendLog]
  );

  // Upload & Duplicate check
  const handleUploadEpub = useCallback(
    async (file: File) => {
      if (!file.name.toLowerCase().endsWith('.epub')) {
        setParseError('请选择后缀为 .epub 的电子书文件');
        return;
      }

      const fileHash = await computeEpubFileHash(file);
      const exactHashMatch = bookRecordsRef.current.find(
        (r) => Boolean(r.fileHash) && r.fileHash === fileHash
      );
      const sameNameMatch =
        exactHashMatch ||
        bookRecordsRef.current.find(
          (r) => r.fileName.trim().toLowerCase() === file.name.trim().toLowerCase()
        );

      if (sameNameMatch) {
        setPendingDuplicate({
          file,
          fileHash,
          existing: sameNameMatch,
          isSameHash: Boolean(exactHashMatch),
        });
        return;
      }

      await executeEpubParseAndLoad(file, fileHash);
    },
    [executeEpubParseAndLoad]
  );

  // Batch upload multiple EPUBs into library without interrupting active workspace
  const handleBatchUploadEpubs = useCallback(
    async (files: File[]) => {
      const epubFiles = files.filter((f) => f.name.toLowerCase().endsWith('.epub'));
      if (epubFiles.length === 0) {
        setParseError('请选择后缀为 .epub 的电子书文件');
        return;
      }

      setIsParsing(true);
      setParseError(null);
      setParseWarnings([]);

      const knownHashes = new Set(
        bookRecordsRef.current.map((r) => r.fileHash).filter(Boolean)
      );
      const knownNames = new Set(
        bookRecordsRef.current.map((r) => r.fileName.trim().toLowerCase()).filter(Boolean)
      );

      const addedRecords: EpubLibraryRecord[] = [];
      let skippedCount = 0;
      const failedMessages: string[] = [];

      try {
        for (let i = 0; i < epubFiles.length; i++) {
          const file = epubFiles[i];
          setBatchImportStatus({
            active: true,
            current: i + 1,
            total: epubFiles.length,
            currentFile: file.name,
          });
          setParseProgress(0);
          setParseStage('计算文件校验值...');

          try {
            const fileHash = await computeEpubFileHash(file);
            const normalizedName = file.name.trim().toLowerCase();
            if ((fileHash && knownHashes.has(fileHash)) || knownNames.has(normalizedName)) {
              skippedCount++;
              appendLog(
                'warning',
                '批量导入跳过',
                `「${file.name}」与书库现有书籍同名或内容一致，已跳过以保护已有进度`
              );
              continue;
            }

            const result = await parseEpubFile(file, (pct, stage) => {
              setParseProgress(pct);
              setParseStage(stage);
            });

            if (result.metadata.Author.trim()) {
              if (!result.metadata.AuthorIntroduction.trim()) {
                const matchedAuthor = findAuthorProfile(
                  result.metadata.Author,
                  authorProfilesRef.current
                );
                if (matchedAuthor?.authorIntroduction) {
                  result.metadata.AuthorIntroduction = matchedAuthor.authorIntroduction;
                }
              } else {
                const updatedProfiles = upsertAuthorProfile(
                  result.metadata.Author,
                  result.metadata.AuthorIntroduction
                );
                authorProfilesRef.current = updatedProfiles;
                setAuthorProfiles(updatedProfiles);
              }
            }

            const initialStates: Record<string, ChapterTranslationState> = {};
            for (const chap of result.chapters) {
              initialStates[chap.id] = computeChapterTranslationState(chap);
            }

            const postParseJson = projectToTargetJson(
              result.metadata,
              result.chapters,
              result.mediaAssets
            );
            const stats = computeWorkspaceProgressStats(
              result.metadata,
              result.chapters,
              result.mediaAssets
            );
            const now = Date.now();
            const bookId = makeId('book');

            const newRecord: EpubLibraryRecord = {
              id: bookId,
              fileName: file.name,
              fileSize: file.size,
              fileHash,
              epubBlob: file,
              titleDisplay:
                result.metadata.TitleCN || result.metadata.TitleEN || file.name || '未命名书籍',
              authorDisplay: result.metadata.Author || '',
              chaptersCount: result.chapters.length,
              totalSentences: stats.totalSentences,
              translatedSentences: stats.translatedSentences,
              pendingMediaCount: stats.pendingMediaCount,
              status: 'parsed',
              createdAt: now,
              updatedAt: now,
              submitCount: 0,
              finalJson: postParseJson,
              metadata: result.metadata,
              chapters: result.chapters,
              translationStates: initialStates,
            };

            await saveBookRecord(newRecord);
            if (fileHash) knownHashes.add(fileHash);
            knownNames.add(normalizedName);
            addedRecords.push(newRecord);

            const shouldLoadIntoWorkspace =
              !activeBookIdRef.current &&
              chaptersRef.current.length === 0 &&
              addedRecords.length === 1;

            if (shouldLoadIntoWorkspace) {
              activeBookIdRef.current = bookId;
              setActiveBookId(bookId);
              setActiveFileHash(fileHash);
              setActiveFileSize(file.size);
              setLastSubmittedAt(null);
              setSubmitCount(0);
              setLastEditedAt(null);

              setEpubFileName(file.name);
              setEpubBlob(file);
              setMetadata(result.metadata);
              setChapters(result.chapters);
              setActiveChapterId(result.chapters[0]?.id || null);
              setMediaAssets(result.mediaAssets);
              setTranslationStates(initialStates);
              setParseWarnings(result.warnings);
              setLastExtractedAt(now);
            } else {
              Object.values(result.mediaAssets).forEach((asset) => {
                if (asset.previewUrl?.startsWith('blob:')) {
                  URL.revokeObjectURL(asset.previewUrl);
                }
              });
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : '解析失败';
            failedMessages.push(`「${file.name}」: ${msg}`);
            appendLog('error', '批量导入失败', `「${file.name}」解析失败：${msg}`);
          }
        }

        const refreshedBooks = await listBookRecords();
        bookRecordsRef.current = refreshedBooks;
        setBookRecords(refreshedBooks);

        if (addedRecords.length > 0) {
          const addedIds = addedRecords.map((r) => r.id);
          setMultiBookSelectedIds((prev) => Array.from(new Set([...prev, ...addedIds])));
          appendLog(
            'success',
            '批量入库完成',
            `成功导入 ${addedRecords.length} 本 EPUB${
              skippedCount > 0 ? `，跳过重复 ${skippedCount} 本` : ''
            }${failedMessages.length > 0 ? `，失败 ${failedMessages.length} 本` : ''}；已自动加入多书翻译待选列表`
          );
        } else if (skippedCount > 0 && failedMessages.length === 0) {
          appendLog('info', '批量导入完成', `所选 ${skippedCount} 本书籍均已存在于书库中，未重复覆盖`);
        }

        if (failedMessages.length > 0) {
          setParseError(`部分 EPUB 导入失败：${failedMessages.join('；')}`);
        }
      } finally {
        setBatchImportStatus(null);
        setIsParsing(false);
      }
    },
    [appendLog]
  );

  // Local Cover Upload
  const handleSelectLocalCover = useCallback(
    (file: File) => {
      const assetId = makeId('cover');
      const previewUrl = URL.createObjectURL(file);
      const record: MediaAssetRecord = {
        id: assetId,
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
        blob: file,
        previewUrl,
        status: 'pending',
        size: file.size,
        isCover: true,
      };
      setMediaAssets((prev) => ({ ...prev, [assetId]: record }));
      setMetadata((prev) => ({
        ...prev,
        Cover: previewUrl,
        CoverAssetId: assetId,
      }));
      setLastEditedAt(Date.now());
      appendLog('info', '封面选择', `已载入本地封面图片「${file.name}」，可在步骤 04 上传获取正式 URL`);
    },
    [appendLog]
  );

  // Attach image to paragraph
  const handleAttachParagraphImage = useCallback(
    (chapterId: string, paragraphId: string, file: File) => {
      const assetId = makeId('img');
      const previewUrl = URL.createObjectURL(file);
      const record: MediaAssetRecord = {
        id: assetId,
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
        blob: file,
        previewUrl,
        status: 'pending',
        size: file.size,
        isCover: false,
      };
      setMediaAssets((prev) => ({ ...prev, [assetId]: record }));
      setChapters((prev) =>
        prev.map((c) =>
          c.id !== chapterId
            ? c
            : {
                ...c,
                Paragraphs: c.Paragraphs.map((p) =>
                  p.id === paragraphId
                    ? { ...p, Type: 2, MediaUrl: previewUrl, AssetId: assetId }
                    : p
                ),
              }
        )
      );
      setLastEditedAt(Date.now());
      appendLog('info', '图片段落', `已为段落替换本地图片「${file.name}」`);
    },
    [appendLog]
  );

  // Update a chapter & recalculate its translation count
  const handleUpdateChapter = useCallback(
    (chapterId: string, updater: (prev: WorkspaceChapter) => WorkspaceChapter) => {
      setChapters((prev) =>
        prev.map((c) => {
          if (c.id !== chapterId) return c;
          const updated = updater(c);
          setTranslationStates((prevStates) => ({
            ...prevStates,
            [chapterId]: computeChapterTranslationState(updated, prevStates[chapterId]),
          }));
          return updated;
        })
      );
      setLastEditedAt(Date.now());
    },
    []
  );

  // Add manual chapter
  const handleAddChapter = useCallback(() => {
    const newChap: WorkspaceChapter = {
      id: makeId('chap'),
      Name: `Chapter ${chaptersRef.current.length + 1}`,
      Paragraphs: [
        {
          id: makeId('para'),
          Type: 1,
          MediaUrl: '',
          RawText: '',
          Sentences: [],
        },
      ],
    };
    setChapters((prev) => [...prev, newChap]);
    setActiveChapterId(newChap.id);
    setTranslationStates((prev) => ({
      ...prev,
      [newChap.id]: computeChapterTranslationState(newChap),
    }));
    setLastEditedAt(Date.now());
    appendLog('info', '章节管理', `新建空白章节「${newChap.Name}」`);
  }, [appendLog]);

  // Unified two-step deletion requests (all delete & clear actions require confirmation + support undo)
  const handleRequestDeleteChapters = useCallback((ids: string[]) => {
    const existing = new Set(chaptersRef.current.map((c) => c.id));
    const filtered = ids.filter((id) => existing.has(id));
    if (filtered.length > 0) {
      setPendingDelete({ kind: 'chapters', chapterIds: filtered });
    }
  }, []);

  const handleRequestDeleteMediaItem = useCallback(
    (target: { type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string }) => {
      if (target.type === 'cover') {
        const coverAsset = metadataRef.current.CoverAssetId
          ? mediaAssetsRef.current[metadataRef.current.CoverAssetId]
          : undefined;
        setPendingDelete({
          kind: 'media_cover',
          sourceLabel: coverAsset?.fileName || metadataRef.current.Cover || '当前封面图片',
          previewUrl:
            coverAsset?.previewUrl || coverAsset?.remoteUrl || metadataRef.current.Cover || undefined,
        });
        return;
      }

      const chap = chaptersRef.current.find((c) => c.id === target.chapterId);
      const pIdx = chap ? chap.Paragraphs.findIndex((p) => p.id === target.paragraphId) : -1;
      const para = pIdx >= 0 ? chap?.Paragraphs[pIdx] : undefined;
      if (!chap || !para) return;
      const asset = para.AssetId ? mediaAssetsRef.current[para.AssetId] : undefined;
      setPendingDelete({
        kind: 'media_paragraph',
        chapterId: target.chapterId,
        paragraphId: target.paragraphId,
        label: `${chap.Name || '未命名章节'} · 段落 #${pIdx + 1}${
          asset?.fileName ? ` (${asset.fileName})` : ''
        }`,
        previewUrl: asset?.previewUrl || asset?.remoteUrl || para.MediaUrl || undefined,
      });
    },
    []
  );

  const handleRequestBatchDeleteMediaItems = useCallback(
    (
      targets: Array<{ type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string }>
    ) => {
      if (targets.length === 0) return;

      let includeCover = false;
      let coverLabel: string | undefined;
      let coverPreviewUrl: string | undefined;
      const paragraphTargets: Array<{
        chapterId: string;
        paragraphId: string;
        label: string;
        previewUrl?: string;
      }> = [];
      const seenParagraphKeys = new Set<string>();

      for (const target of targets) {
        if (target.type === 'cover') {
          if (includeCover) continue;
          const coverAsset = metadataRef.current.CoverAssetId
            ? mediaAssetsRef.current[metadataRef.current.CoverAssetId]
            : undefined;
          if (coverAsset || metadataRef.current.Cover.trim()) {
            includeCover = true;
            coverLabel = coverAsset?.fileName || metadataRef.current.Cover || '当前封面图片';
            coverPreviewUrl =
              coverAsset?.previewUrl ||
              coverAsset?.remoteUrl ||
              metadataRef.current.Cover ||
              undefined;
          }
          continue;
        }

        const key = `${target.chapterId}_${target.paragraphId}`;
        if (seenParagraphKeys.has(key)) continue;
        seenParagraphKeys.add(key);

        const chap = chaptersRef.current.find((c) => c.id === target.chapterId);
        const pIdx = chap ? chap.Paragraphs.findIndex((p) => p.id === target.paragraphId) : -1;
        const para = pIdx >= 0 ? chap?.Paragraphs[pIdx] : undefined;
        if (!chap || !para) continue;
        const asset = para.AssetId ? mediaAssetsRef.current[para.AssetId] : undefined;
        paragraphTargets.push({
          chapterId: target.chapterId,
          paragraphId: target.paragraphId,
          label: `${chap.Name || '未命名章节'} · 段落 #${pIdx + 1}${
            asset?.fileName ? ` (${asset.fileName})` : ''
          }`,
          previewUrl: asset?.previewUrl || asset?.remoteUrl || para.MediaUrl || undefined,
        });
      }

      if (!includeCover && paragraphTargets.length === 0) return;

      setPendingDelete({
        kind: 'media_batch',
        includeCover,
        coverLabel,
        coverPreviewUrl,
        paragraphTargets,
      });
    },
    []
  );

  const handleRequestDeleteCover = useCallback(() => {
    const coverAsset = metadataRef.current.CoverAssetId
      ? mediaAssetsRef.current[metadataRef.current.CoverAssetId]
      : undefined;
    setPendingDelete({
      kind: 'media_cover',
      sourceLabel: coverAsset?.fileName || metadataRef.current.Cover || '当前封面图片',
      previewUrl:
        coverAsset?.previewUrl || coverAsset?.remoteUrl || metadataRef.current.Cover || undefined,
    });
  }, []);

  const handleRequestDeleteCategory = useCallback((index: number) => {
    const cats = metadataRef.current.Category;
    if (index < 0 || index >= cats.length) return;
    setPendingDelete({
      kind: 'category',
      index,
      value: cats[index] || '',
    });
  }, []);

  const handleRequestDeleteParagraph = useCallback((chapterId: string, paragraphId: string) => {
    const chap = chaptersRef.current.find((c) => c.id === chapterId);
    const pIdx = chap ? chap.Paragraphs.findIndex((p) => p.id === paragraphId) : -1;
    const para = pIdx >= 0 ? chap?.Paragraphs[pIdx] : undefined;
    if (!chap || !para) return;

    const previewText =
      para.Type === 1
        ? (
            para.Sentences.map((s) => s.Text).filter(Boolean).join(' ') ||
            para.RawText ||
            ''
          ).slice(0, 120)
        : para.MediaUrl || '媒体段落';

    setPendingDelete({
      kind: 'paragraph',
      chapterId,
      paragraphId,
      paragraphIndex: pIdx,
      chapterName: chap.Name || '未命名章节',
      paragraphType: para.Type,
      previewText,
    });
  }, []);

  const handleRequestDeleteSentence = useCallback(
    (chapterId: string, paragraphId: string, sentenceIndex: number) => {
      const chap = chaptersRef.current.find((c) => c.id === chapterId);
      const pIdx = chap ? chap.Paragraphs.findIndex((p) => p.id === paragraphId) : -1;
      const para = pIdx >= 0 ? chap?.Paragraphs[pIdx] : undefined;
      const sentence = para?.Sentences[sentenceIndex];
      if (!chap || !para || !sentence) return;

      setPendingDelete({
        kind: 'sentence',
        chapterId,
        paragraphId,
        sentenceIndex,
        chapterName: chap.Name || '未命名章节',
        paragraphIndex: pIdx,
        textPreview: sentence.Text || '',
        translationPreview: sentence.Translation || '',
      });
    },
    []
  );

  const handleRequestDeleteBookRecord = useCallback((record: EpubLibraryRecord) => {
    setPendingDelete({
      kind: 'book_record',
      bookId: record.id,
      titleDisplay: record.titleDisplay,
      fileName: record.fileName,
    });
  }, []);

  const handleRequestClearDraft = useCallback(() => {
    setPendingDelete({
      kind: 'clear_draft',
      bookTitle:
        metadataRef.current.TitleCN ||
        metadataRef.current.TitleEN ||
        epubFileName ||
        '未命名书籍',
      chaptersCount: chaptersRef.current.length,
    });
  }, [epubFileName]);

  // Execute confirmed delete / clear action & record 15s undo snapshot
  const handleConfirmPendingDelete = useCallback(async () => {
    const action = pendingDelete;
    if (!action) return;
    setPendingDelete(null);

    const now = Date.now();
    const expiresAt = now + 15000;

    if (action.kind === 'chapters') {
      const deleteSet = new Set(action.chapterIds);
      for (const id of deleteSet) {
        const ctrl = abortControllersRef.current.get(id);
        if (ctrl) {
          ctrl.abort(new Error('章节已删除，翻译任务已中止'));
          abortControllersRef.current.delete(id);
        }
        if (activeTranslatingChapterId === id) {
          setActiveTranslatingChapterId(null);
        }
      }

      const currentChaps = chaptersRef.current;
      const currentStates = translationStatesRef.current;
      const deletedEntries = currentChaps
        .map((chap, idx) => ({
          chapter: chap,
          originalIndex: idx,
          translationState: currentStates[chap.id],
        }))
        .filter((entry) => deleteSet.has(entry.chapter.id));

      if (deletedEntries.length === 0) return;

      const nextChapters = currentChaps.filter((c) => !deleteSet.has(c.id));

      if (activeChapterId && deleteSet.has(activeChapterId)) {
        const deletedFirstIdx = currentChaps.findIndex((c) => deleteSet.has(c.id));
        const fallback =
          nextChapters[Math.min(deletedFirstIdx, nextChapters.length - 1)] || null;
        setActiveChapterId(fallback ? fallback.id : null);
      }

      setTranslationStates((prev) => {
        const copy = { ...prev };
        deleteSet.forEach((id) => delete copy[id]);
        return copy;
      });

      setChapters(nextChapters);
      setLastExtractedAt(now);
      setLastEditedAt(now);

      setUndoSnapshot({
        snapshotId: makeId('undo'),
        kind: 'chapters',
        label: `已删除 ${deletedEntries.length} 个章节`,
        chapters: deletedEntries,
        deletedAt: now,
        expiresAt,
      });

      appendLog(
        'warning',
        '章节删除',
        `已删除 ${deletedEntries.length} 个章节（${deletedEntries
          .map((d) => d.chapter.Name || '未命名')
          .join('、')}），JSON 与翻译进度已同步更新`
      );
      return;
    }

    if (action.kind === 'media_cover') {
      const prevCover = metadataRef.current.Cover;
      const prevCoverAssetId = metadataRef.current.CoverAssetId;
      const prevAsset = prevCoverAssetId ? mediaAssetsRef.current[prevCoverAssetId] : undefined;

      setMetadata((prev) => ({
        ...prev,
        Cover: '',
        CoverAssetId: undefined,
      }));

      if (prevCoverAssetId) {
        const stillUsed = chaptersRef.current.some((c) =>
          c.Paragraphs.some((p) => p.AssetId === prevCoverAssetId)
        );
        if (!stillUsed) {
          setMediaAssets((prev) => {
            const copy = { ...prev };
            delete copy[prevCoverAssetId];
            return copy;
          });
        }
      }

      setLastEditedAt(now);
      setUndoSnapshot({
        snapshotId: makeId('undo'),
        kind: 'media_cover',
        label: '已移除书籍封面图片',
        prevCover,
        prevCoverAssetId,
        prevAsset,
        deletedAt: now,
        expiresAt,
      });
      appendLog('warning', '封面删除', '已移除封面图片，JSON 中 Cover 字段已同步清空');
      return;
    }

    if (action.kind === 'media_batch') {
      const removedParagraphs: Array<{
        chapterId: string;
        originalIndex: number;
        paragraph: WorkspaceParagraph;
        prevTranslationState?: ChapterTranslationState;
        prevBoundary?: Pick<
          WorkspaceChapter,
          'SourceStartText' | 'SourceEndText' | 'SourceStartCompact' | 'SourceEndCompact'
        >;
      }> = [];
      const restoredAssets: Record<string, MediaAssetRecord> = {};
      const candidateAssetIds = new Set<string>();

      let coverSnapshot: { prevCover: string; prevCoverAssetId?: string } | undefined;
      if (action.includeCover) {
        coverSnapshot = {
          prevCover: metadataRef.current.Cover,
          prevCoverAssetId: metadataRef.current.CoverAssetId,
        };
        if (metadataRef.current.CoverAssetId) {
          candidateAssetIds.add(metadataRef.current.CoverAssetId);
        }
        setMetadata((prev) => ({
          ...prev,
          Cover: '',
          CoverAssetId: undefined,
        }));
      }

      const paragraphDeleteMap = new Map<string, Set<string>>();
      for (const target of action.paragraphTargets) {
        if (!paragraphDeleteMap.has(target.chapterId)) {
          paragraphDeleteMap.set(target.chapterId, new Set());
        }
        paragraphDeleteMap.get(target.chapterId)!.add(target.paragraphId);
      }

      const currentChaps = chaptersRef.current;
      const currentStates = translationStatesRef.current;
      const updatedStateMap: Record<string, ChapterTranslationState> = {};

      const nextChapters = currentChaps.map((chap) => {
        const delIds = paragraphDeleteMap.get(chap.id);
        if (!delIds || delIds.size === 0) return chap;

        const prevBoundary = {
          SourceStartText: chap.SourceStartText,
          SourceEndText: chap.SourceEndText,
          SourceStartCompact: chap.SourceStartCompact,
          SourceEndCompact: chap.SourceEndCompact,
        };
        const prevTranslationState = currentStates[chap.id];

        chap.Paragraphs.forEach((p, idx) => {
          if (delIds.has(p.id)) {
            if (p.AssetId) candidateAssetIds.add(p.AssetId);
            removedParagraphs.push({
              chapterId: chap.id,
              originalIndex: idx,
              paragraph: p,
              prevTranslationState,
              prevBoundary,
            });
          }
        });

        const updated = recomputeChapterBoundaryBaseline({
          ...chap,
          Paragraphs: chap.Paragraphs.filter((p) => !delIds.has(p.id)),
        });
        updatedStateMap[chap.id] = computeChapterTranslationState(updated, prevTranslationState);
        return updated;
      });

      if (removedParagraphs.length > 0) {
        setChapters(nextChapters);
        setTranslationStates((prevStates) => ({
          ...prevStates,
          ...updatedStateMap,
        }));
      }

      const remainingCoverAssetId = action.includeCover
        ? undefined
        : metadataRef.current.CoverAssetId;
      const assetsToRemove: string[] = [];
      candidateAssetIds.forEach((aid) => {
        const stillUsedInCover = remainingCoverAssetId === aid;
        const stillUsedInChaps = nextChapters.some((c) =>
          c.Paragraphs.some((p) => p.AssetId === aid)
        );
        if (!stillUsedInCover && !stillUsedInChaps && mediaAssetsRef.current[aid]) {
          restoredAssets[aid] = mediaAssetsRef.current[aid];
          assetsToRemove.push(aid);
        }
      });

      if (assetsToRemove.length > 0) {
        setMediaAssets((prev) => {
          const copy = { ...prev };
          assetsToRemove.forEach((aid) => delete copy[aid]);
          return copy;
        });
      }

      const deletedCount = (action.includeCover ? 1 : 0) + removedParagraphs.length;
      if (deletedCount === 0) return;

      setLastEditedAt(now);
      setUndoSnapshot({
        snapshotId: makeId('undo'),
        kind: 'media_batch',
        label: `已批量删除 ${deletedCount} 项图片`,
        coverSnapshot,
        removedParagraphs,
        restoredAssets,
        deletedAt: now,
        expiresAt,
      });

      appendLog(
        'warning',
        '批量图片删除',
        `已批量删除 ${deletedCount} 项图片${action.includeCover ? '（含封面）' : ''}，对应章节与 JSON 已同步更新`
      );
      return;
    }

    if (action.kind === 'media_paragraph' || action.kind === 'paragraph') {
      const targetChap = chaptersRef.current.find((c) => c.id === action.chapterId);
      const pIdx = targetChap
        ? targetChap.Paragraphs.findIndex((p) => p.id === action.paragraphId)
        : -1;
      const targetPara = pIdx >= 0 ? targetChap?.Paragraphs[pIdx] : undefined;
      if (!targetChap || !targetPara) return;

      const prevTranslationState = translationStatesRef.current[targetChap.id];
      const prevBoundary = {
        SourceStartText: targetChap.SourceStartText,
        SourceEndText: targetChap.SourceEndText,
        SourceStartCompact: targetChap.SourceStartCompact,
        SourceEndCompact: targetChap.SourceEndCompact,
      };
      const removedAssetId = targetPara.AssetId;
      let prevAsset: MediaAssetRecord | undefined;

      if (removedAssetId) {
        const usedInCover = metadataRef.current.CoverAssetId === removedAssetId;
        const usedElsewhere = chaptersRef.current.some((c) =>
          c.Paragraphs.some(
            (p) => p.id !== action.paragraphId && p.AssetId === removedAssetId
          )
        );
        if (!usedInCover && !usedElsewhere) {
          prevAsset = mediaAssetsRef.current[removedAssetId];
          setMediaAssets((prev) => {
            const copy = { ...prev };
            delete copy[removedAssetId];
            return copy;
          });
        }
      }

      setChapters((prev) =>
        prev.map((c) => {
          if (c.id !== action.chapterId) return c;
          const updated = recomputeChapterBoundaryBaseline({
            ...c,
            Paragraphs: c.Paragraphs.filter((p) => p.id !== action.paragraphId),
          });
          setTranslationStates((prevStates) => ({
            ...prevStates,
            [c.id]: computeChapterTranslationState(updated, prevStates[c.id]),
          }));
          return updated;
        })
      );

      setLastEditedAt(now);
      setUndoSnapshot({
        snapshotId: makeId('undo'),
        kind: 'paragraph',
        label:
          action.kind === 'media_paragraph'
            ? `已删除图片段落（${targetChap.Name || '未命名章节'} #${pIdx + 1}）`
            : `已删除「${targetChap.Name || '未命名章节'}」第 ${pIdx + 1} 段`,
        chapterId: targetChap.id,
        originalIndex: pIdx,
        paragraph: targetPara,
        prevTranslationState,
        prevBoundary,
        prevAsset,
        deletedAt: now,
        expiresAt,
      });

      appendLog(
        'warning',
        action.kind === 'media_paragraph' ? '图片删除' : '段落删除',
        `已删除「${targetChap.Name || '未命名章节'}」第 ${pIdx + 1} 段，对应 JSON 已同步更新`
      );
      return;
    }

    if (action.kind === 'sentence') {
      const targetChap = chaptersRef.current.find((c) => c.id === action.chapterId);
      const pIdx = targetChap
        ? targetChap.Paragraphs.findIndex((p) => p.id === action.paragraphId)
        : -1;
      const targetPara = pIdx >= 0 ? targetChap?.Paragraphs[pIdx] : undefined;
      const targetSentence = targetPara?.Sentences[action.sentenceIndex];
      if (!targetChap || !targetPara || !targetSentence) return;

      const prevRawText = targetPara.RawText;
      const prevTranslationState = translationStatesRef.current[targetChap.id];
      const prevBoundary = {
        SourceStartText: targetChap.SourceStartText,
        SourceEndText: targetChap.SourceEndText,
        SourceStartCompact: targetChap.SourceStartCompact,
        SourceEndCompact: targetChap.SourceEndCompact,
      };

      setChapters((prev) =>
        prev.map((c) => {
          if (c.id !== action.chapterId) return c;
          const updated = recomputeChapterBoundaryBaseline({
            ...c,
            Paragraphs: c.Paragraphs.map((p) => {
              if (p.id !== action.paragraphId) return p;
              const nextSentences = p.Sentences.filter(
                (_, idx) => idx !== action.sentenceIndex
              );
              return {
                ...p,
                Sentences: nextSentences,
                RawText: nextSentences.map((s) => s.Text).filter(Boolean).join(' '),
              };
            }),
          });
          setTranslationStates((prevStates) => ({
            ...prevStates,
            [c.id]: computeChapterTranslationState(updated, prevStates[c.id]),
          }));
          return updated;
        })
      );

      setLastEditedAt(now);
      setUndoSnapshot({
        snapshotId: makeId('undo'),
        kind: 'sentence',
        label: `已删除第 ${pIdx + 1} 段第 ${action.sentenceIndex + 1} 句`,
        chapterId: targetChap.id,
        paragraphId: targetPara.id,
        originalIndex: action.sentenceIndex,
        sentence: targetSentence,
        prevRawText,
        prevTranslationState,
        prevBoundary,
        deletedAt: now,
        expiresAt,
      });

      appendLog(
        'info',
        '句子删除',
        `已从「${targetChap.Name || '未命名章节'}」第 ${pIdx + 1} 段删除第 ${
          action.sentenceIndex + 1
        } 句并同步至 JSON`
      );
      return;
    }

    if (action.kind === 'book_record') {
      const runningCtrl = multiBookAbortMapRef.current.get(action.bookId);
      if (runningCtrl) {
        runningCtrl.abort(new Error('书籍已从书库删除'));
        multiBookAbortMapRef.current.delete(action.bookId);
      }
      setMultiBookSelectedIds((prev) => prev.filter((id) => id !== action.bookId));
      setMultiBookTaskStates((prev) => {
        if (!prev[action.bookId]) return prev;
        const next = { ...prev };
        delete next[action.bookId];
        return next;
      });

      const targetRecord = bookRecordsRef.current.find((r) => r.id === action.bookId);
      const wasActive = activeBookIdRef.current === action.bookId;
      await deleteBookRecord(action.bookId);
      const list = await listBookRecords();
      bookRecordsRef.current = list;
      setBookRecords(list);
      if (wasActive) {
        activeBookIdRef.current = null;
        setActiveBookId(null);
      }

      if (targetRecord) {
        setUndoSnapshot({
          snapshotId: makeId('undo'),
          kind: 'book_record',
          label: `已从书库删除《${targetRecord.titleDisplay || targetRecord.fileName}》`,
          record: targetRecord,
          wasActive,
          deletedAt: now,
          expiresAt,
        });
      }
      appendLog(
        'warning',
        '书库删除',
        `已从 EPUB 书库删除「${action.titleDisplay || action.fileName}」记录`
      );
      return;
    }

    if (action.kind === 'category') {
      const prevCategories = [...metadataRef.current.Category];
      if (action.index < 0 || action.index >= prevCategories.length) return;
      const nextCats = prevCategories.filter((_, i) => i !== action.index);
      setMetadata((prev) => ({
        ...prev,
        Category: nextCats.length > 0 ? nextCats : [''],
      }));
      setLastEditedAt(now);
      setUndoSnapshot({
        snapshotId: makeId('undo'),
        kind: 'category',
        label: `已删除分类「${action.value || `分类 ${action.index + 1}`}」`,
        prevCategories,
        deletedAt: now,
        expiresAt,
      });
      appendLog(
        'info',
        '分类删除',
        `已移除名著分类「${action.value || `分类 ${action.index + 1}`}」`
      );
      return;
    }

    if (action.kind === 'clear_draft') {
      queueStopRequestedRef.current = true;
      abortControllersRef.current.forEach((ctrl) => ctrl.abort());
      abortControllersRef.current.clear();
      setIsQueueRunning(false);
      setActiveTranslatingChapterId(null);

      const draftSnapshotState = {
        activeBookId: activeBookIdRef.current,
        activeFileHash: activeFileHashRef.current,
        activeFileSize: activeFileSizeRef.current,
        lastEditedAt: lastEditedAtRef.current,
        lastSubmittedAt: lastSubmittedAtRef.current,
        submitCount: submitCountRef.current,
        epubFileName,
        epubBlob,
        metadata: metadataRef.current,
        chapters: chaptersRef.current,
        activeChapterId,
        mediaAssets: mediaAssetsRef.current,
        translationStates: translationStatesRef.current,
        currentStep,
        lastExtractedAt,
      };

      setActiveBookId(null);
      setActiveFileHash('');
      setActiveFileSize(0);
      setLastEditedAt(null);
      setLastSubmittedAt(null);
      setSubmitCount(0);
      setEpubFileName('');
      setEpubBlob(undefined);
      setMetadata(EMPTY_METADATA);
      setChapters([]);
      setActiveChapterId(null);
      setMediaAssets({});
      setTranslationStates({});
      setLastExtractedAt(null);
      setParseError(null);
      setParseWarnings([]);
      setSubmitResult(null);
      setCurrentStep('upload');
      await clearWorkspaceDraft().catch(() => {});
      await replaceAllMediaAssetsInDb({}).catch(() => {});

      setUndoSnapshot({
        snapshotId: makeId('undo'),
        kind: 'clear_draft',
        label: `已清空《${action.bookTitle}》草稿工作区`,
        draftState: draftSnapshotState,
        deletedAt: now,
        expiresAt,
      });
      appendLog('info', '工作区重置', '已清空当前草稿工作区（EPUB 书库流程记录与接口配置已保留）');
    }
  }, [
    pendingDelete,
    activeChapterId,
    activeTranslatingChapterId,
    epubFileName,
    epubBlob,
    currentStep,
    lastExtractedAt,
    appendLog,
  ]);

  // Unified Undo Handler for all deleted / cleared items
  const handleUndoDelete = useCallback(async () => {
    const snap = undoSnapshot;
    if (!snap) return;
    setUndoSnapshot(null);

    if (snap.kind === 'chapters') {
      setChapters((prev) => {
        const next = [...prev];
        const sorted = [...snap.chapters].sort((a, b) => a.originalIndex - b.originalIndex);
        for (const item of sorted) {
          const insertAt = Math.min(item.originalIndex, next.length);
          next.splice(insertAt, 0, item.chapter);
        }
        return next;
      });

      setTranslationStates((prev) => {
        const next = { ...prev };
        for (const item of snap.chapters) {
          const baseState = computeChapterTranslationState(
            item.chapter,
            item.translationState?.status === 'translating'
              ? { ...item.translationState, status: 'idle' }
              : item.translationState
          );
          next[item.chapter.id] = baseState;
        }
        return next;
      });

      if (snap.chapters[0]) {
        setActiveChapterId(snap.chapters[0].chapter.id);
      }

      setLastEditedAt(Date.now());
      appendLog('info', '撤销恢复', `已恢复 ${snap.chapters.length} 个被删除的章节`);
      return;
    }

    if (snap.kind === 'media_cover') {
      if (snap.prevAsset) {
        const restoredAsset = snap.prevAsset;
        setMediaAssets((prev) => ({ ...prev, [restoredAsset.id]: restoredAsset }));
      }
      setMetadata((prev) => ({
        ...prev,
        Cover: snap.prevCover,
        CoverAssetId: snap.prevCoverAssetId,
      }));
      setLastEditedAt(Date.now());
      appendLog('info', '撤销恢复', '已恢复书籍封面图片');
      return;
    }

    if (snap.kind === 'media_batch') {
      if (Object.keys(snap.restoredAssets).length > 0) {
        setMediaAssets((prev) => ({ ...prev, ...snap.restoredAssets }));
      }
      if (snap.coverSnapshot) {
        setMetadata((prev) => ({
          ...prev,
          Cover: snap.coverSnapshot!.prevCover,
          CoverAssetId: snap.coverSnapshot!.prevCoverAssetId,
        }));
      }
      if (snap.removedParagraphs.length > 0) {
        const grouped = new Map<string, typeof snap.removedParagraphs>();
        for (const entry of snap.removedParagraphs) {
          if (!grouped.has(entry.chapterId)) {
            grouped.set(entry.chapterId, []);
          }
          grouped.get(entry.chapterId)!.push(entry);
        }
        const currentChaps = chaptersRef.current;
        const currentStates = translationStatesRef.current;
        const restoredStateMap: Record<string, ChapterTranslationState> = {};

        const nextChapters = currentChaps.map((c) => {
          const entries = grouped.get(c.id);
          if (!entries || entries.length === 0) return c;
          const nextParagraphs = [...c.Paragraphs];
          const sorted = [...entries].sort((a, b) => a.originalIndex - b.originalIndex);
          for (const item of sorted) {
            const insertAt = Math.min(item.originalIndex, nextParagraphs.length);
            nextParagraphs.splice(insertAt, 0, item.paragraph);
          }
          const firstEntry = sorted[0];
          const restored: WorkspaceChapter = {
            ...c,
            ...(firstEntry.prevBoundary || {}),
            Paragraphs: nextParagraphs,
          };
          restoredStateMap[c.id] = computeChapterTranslationState(
            restored,
            firstEntry.prevTranslationState || currentStates[c.id]
          );
          return restored;
        });

        setChapters(nextChapters);
        setTranslationStates((prevStates) => ({
          ...prevStates,
          ...restoredStateMap,
        }));
      }
      setLastEditedAt(Date.now());
      const restoredCount =
        (snap.coverSnapshot ? 1 : 0) + snap.removedParagraphs.length;
      appendLog('info', '撤销恢复', `已恢复批量删除的 ${restoredCount} 项图片及关联段落`);
      return;
    }

    if (snap.kind === 'paragraph') {
      if (snap.prevAsset) {
        const restoredAsset = snap.prevAsset;
        setMediaAssets((prev) => ({ ...prev, [restoredAsset.id]: restoredAsset }));
      }
      setChapters((prev) =>
        prev.map((c) => {
          if (c.id !== snap.chapterId) return c;
          const nextParagraphs = [...c.Paragraphs];
          const insertAt = Math.min(snap.originalIndex, nextParagraphs.length);
          nextParagraphs.splice(insertAt, 0, snap.paragraph);
          const restored: WorkspaceChapter = {
            ...c,
            ...(snap.prevBoundary || {}),
            Paragraphs: nextParagraphs,
          };
          setTranslationStates((prevStates) => ({
            ...prevStates,
            [c.id]: computeChapterTranslationState(
              restored,
              snap.prevTranslationState || prevStates[c.id]
            ),
          }));
          return restored;
        })
      );
      setLastEditedAt(Date.now());
      appendLog('info', '撤销恢复', '已恢复被删除的段落及关联图片');
      return;
    }

    if (snap.kind === 'sentence') {
      setChapters((prev) =>
        prev.map((c) => {
          if (c.id !== snap.chapterId) return c;
          const restored: WorkspaceChapter = {
            ...c,
            ...(snap.prevBoundary || {}),
            Paragraphs: c.Paragraphs.map((p) => {
              if (p.id !== snap.paragraphId) return p;
              const nextSentences = [...p.Sentences];
              const insertAt = Math.min(snap.originalIndex, nextSentences.length);
              nextSentences.splice(insertAt, 0, snap.sentence);
              return {
                ...p,
                Sentences: nextSentences,
                RawText: snap.prevRawText,
              };
            }),
          };
          setTranslationStates((prevStates) => ({
            ...prevStates,
            [c.id]: computeChapterTranslationState(
              restored,
              snap.prevTranslationState || prevStates[c.id]
            ),
          }));
          return restored;
        })
      );
      setLastEditedAt(Date.now());
      appendLog('info', '撤销恢复', '已恢复被删除的句子及译文');
      return;
    }

    if (snap.kind === 'book_record') {
      await saveBookRecord(snap.record);
      const list = await listBookRecords();
      setBookRecords(list);
      if (snap.wasActive) {
        setActiveBookId(snap.record.id);
      }
      appendLog(
        'info',
        '撤销恢复',
        `已恢复书库记录《${snap.record.titleDisplay || snap.record.fileName}》`
      );
      return;
    }

    if (snap.kind === 'category') {
      setMetadata((prev) => ({
        ...prev,
        Category: snap.prevCategories,
      }));
      setLastEditedAt(Date.now());
      appendLog('info', '撤销恢复', '已恢复被移除的名著分类');
      return;
    }

    if (snap.kind === 'clear_draft') {
      const ds = snap.draftState;
      setActiveBookId(ds.activeBookId);
      setActiveFileHash(ds.activeFileHash);
      setActiveFileSize(ds.activeFileSize);
      setLastEditedAt(ds.lastEditedAt);
      setLastSubmittedAt(ds.lastSubmittedAt);
      setSubmitCount(ds.submitCount);
      setEpubFileName(ds.epubFileName);
      setEpubBlob(ds.epubBlob);
      setMetadata(ds.metadata);
      setChapters(ds.chapters);
      setActiveChapterId(ds.activeChapterId);
      setMediaAssets(ds.mediaAssets);
      setTranslationStates(ds.translationStates);
      setCurrentStep(ds.currentStep);
      setLastExtractedAt(ds.lastExtractedAt);
      await replaceAllMediaAssetsInDb(ds.mediaAssets).catch(() => {});
      appendLog('info', '撤销恢复', '已恢复清空前的工作区草稿内容');
    }
  }, [undoSnapshot, appendLog]);

  // Extract content & split sentences across all active chapters (deleted chapters never return)
  const handleExtractAllJson = useCallback(() => {
    setChapters((prev) => {
      const extracted = extractSentencesForChapters(prev);
      setTranslationStates((prevStates) => {
        const nextStates: Record<string, ChapterTranslationState> = {};
        for (const chap of extracted) {
          nextStates[chap.id] = computeChapterTranslationState(chap, prevStates[chap.id]);
        }
        return nextStates;
      });
      return extracted;
    });
    const now = Date.now();
    setLastExtractedAt(now);
    setLastEditedAt(now);
    appendLog('success', '内容提取', '已完成现存章节拆句与结构化 JSON 同步');
  }, [appendLog]);

  // Execute translation for a single chapter
  const runTranslationForChapter = useCallback(
    async (chapterId: string): Promise<'completed' | 'cancelled' | 'failed' | 'deleted'> => {
      const targetChap = chaptersRef.current.find((c) => c.id === chapterId);
      if (!targetChap) return 'deleted';

      const controller = new AbortController();
      abortControllersRef.current.set(chapterId, controller);
      setActiveTranslatingChapterId(chapterId);

      setTranslationStates((prev) => ({
        ...prev,
        [chapterId]: {
          ...computeChapterTranslationState(targetChap, prev[chapterId]),
          status: 'translating',
          error: undefined,
          activeTier: 1,
          activeRetryCount: 0,
          lastFailureDetail: undefined,
        },
      }));

      const currentBookTitle =
        metadataRef.current.TitleCN ||
        metadataRef.current.TitleEN ||
        epubFileName ||
        '当前书籍';

      try {
        const translatedChapter = await translateChapterWithLlm(
          targetChap,
          llmConfigRef.current,
          controller.signal,
          (partialChap) => {
            // Only apply incremental progress if chapter still exists
            if (!chaptersRef.current.some((c) => c.id === chapterId)) return;
            setChapters((prev) =>
              prev.map((c) => (c.id === chapterId ? partialChap : c))
            );
            setTranslationStates((prev) => ({
              ...prev,
              [chapterId]: {
                ...computeChapterTranslationState(partialChap, prev[chapterId]),
                status: 'translating',
              },
            }));
            setLastEditedAt(Date.now());
          },
          {
            titleCN: metadataRef.current.TitleCN,
            titleEN: metadataRef.current.TitleEN,
            author: metadataRef.current.Author,
          },
          (attemptEvent) => {
            recordTranslationAttemptEvent(
              currentBookTitle,
              chapterId,
              targetChap.Name || '未命名章节',
              attemptEvent
            );
            if (!chaptersRef.current.some((c) => c.id === chapterId)) return;
            setTranslationStates((prev) => {
              const curr = prev[chapterId];
              if (!curr) return prev;
              return {
                ...prev,
                [chapterId]: {
                  ...curr,
                  activeTier: attemptEvent.willDegradeToTier || attemptEvent.tier,
                  activeRetryCount: attemptEvent.ok
                    ? 0
                    : attemptEvent.willDegradeToTier
                      ? 0
                      : Math.min(attemptEvent.attemptIndex, attemptEvent.maxAttemptsInTier - 1),
                },
              };
            });
          }
        );

        if (!chaptersRef.current.some((c) => c.id === chapterId)) {
          return 'deleted';
        }

        setChapters((prev) =>
          prev.map((c) => (c.id === chapterId ? translatedChapter : c))
        );
        setTranslationStates((prev) => ({
          ...prev,
          [chapterId]: {
            ...computeChapterTranslationState(translatedChapter, prev[chapterId]),
            status: 'completed',
            error: undefined,
            activeTier: undefined,
            activeRetryCount: undefined,
            lastFailureDetail: undefined,
            updatedAt: Date.now(),
          },
        }));
        setLastEditedAt(Date.now());

        appendLog('success', '大模型翻译', `章节「${targetChap.Name}」翻译完成`);
        return 'completed';
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          if (!chaptersRef.current.some((c) => c.id === chapterId)) {
            return 'deleted';
          }
          const latestChap = chaptersRef.current.find((c) => c.id === chapterId);
          if (latestChap) {
            setTranslationStates((prev) => ({
              ...prev,
              [chapterId]: {
                ...computeChapterTranslationState(latestChap, prev[chapterId]),
                status: 'cancelled',
                error: '翻译任务已取消',
                activeTier: undefined,
                activeRetryCount: undefined,
              },
            }));
          }
          appendLog('warning', '大模型翻译', `章节「${targetChap.Name}」翻译已中止`);
          return 'cancelled';
        }

        const errMsg = err instanceof Error ? err.message : '翻译请求失败';
        const failureDetail =
          err instanceof TranslationStopError
            ? {
                tier: err.tier,
                batchSentenceCount: err.batchSentenceCount,
                category: err.category,
                errorMessage: err.message,
                requestInput: err.requestInput,
                rawOutput: err.rawOutput,
                timestamp: Date.now(),
              }
            : undefined;
        const latestChap = chaptersRef.current.find((c) => c.id === chapterId);
        if (latestChap) {
          setTranslationStates((prev) => ({
            ...prev,
            [chapterId]: {
              ...computeChapterTranslationState(latestChap, prev[chapterId]),
              status: 'failed',
              error: errMsg,
              activeTier: undefined,
              activeRetryCount: undefined,
              lastFailureDetail: failureDetail,
              updatedAt: Date.now(),
            },
          }));
        }
        appendLog('error', '大模型翻译', `章节「${targetChap.Name}」失败：${errMsg}`);
        return 'failed';
      } finally {
        abortControllersRef.current.delete(chapterId);
        setActiveTranslatingChapterId((curr) => (curr === chapterId ? null : curr));
      }
    },
    [appendLog, epubFileName, recordTranslationAttemptEvent]
  );

  // Queue translation (Start / Continue from failed or pending / Skip failed and continue)
  const handleStartOrContinueQueue = useCallback(
    async (options?: { skipFailed?: boolean }) => {
      if (isQueueRunning) return;
      if (activeBookIdRef.current && multiBookAbortMapRef.current.has(activeBookIdRef.current)) {
        appendLog(
          'warning',
          '单书翻译队列',
          '当前书籍正在多书并发队列中翻译，请切换至「多书并发翻译队列」查看或先中止该书任务'
        );
        return;
      }
      queueStopRequestedRef.current = false;
      setIsQueueRunning(true);

      const skipFailed = Boolean(options?.skipFailed);
      appendLog(
        'info',
        '批量翻译',
        skipFailed ? '跳过已失败章节，继续翻译剩余未完成章节' : '开始/继续逐章翻译队列'
      );

      try {
        // Iterate dynamically over chaptersRef so newly deleted chapters are skipped automatically
        const visited = new Set<string>();
        while (!queueStopRequestedRef.current) {
          const currentList = chaptersRef.current;
          const states = translationStatesRef.current;

          const nextChap = currentList.find((c) => {
            if (visited.has(c.id)) return false;
            const st = states[c.id];
            const computed = computeChapterTranslationState(c, st);
            if (computed.status === 'completed') return false;
            if (skipFailed && computed.status === 'failed') return false;
            return true;
          });

          if (!nextChap) break;
          visited.add(nextChap.id);

          const outcome = await runTranslationForChapter(nextChap.id);
          if (outcome === 'failed') {
            // Pause queue on error so user can inspect and click Continue / Retry / Skip
            break;
          }
          if (outcome === 'cancelled' && queueStopRequestedRef.current) {
            break;
          }
        }
      } finally {
        setIsQueueRunning(false);
        setActiveTranslatingChapterId(null);
      }
    },
    [isQueueRunning, runTranslationForChapter, appendLog]
  );

  const handleStopQueue = useCallback(() => {
    queueStopRequestedRef.current = true;
    abortControllersRef.current.forEach((ctrl) => ctrl.abort(new Error('用户手动暂停队列')));
  }, []);

  const handleTranslateSingleChapter = useCallback(
    async (chapterId: string) => {
      if (isQueueRunning) return;
      await runTranslationForChapter(chapterId);
    },
    [isQueueRunning, runTranslationForChapter]
  );

  const handleCancelSingleChapter = useCallback((chapterId: string) => {
    const ctrl = abortControllersRef.current.get(chapterId);
    if (ctrl) {
      ctrl.abort(new Error('用户取消当前章节翻译'));
    }
  }, []);

  const handleUpdateSentenceTranslation = useCallback(
    (chapterId: string, paragraphId: string, sentenceIndex: number, translation: string) => {
      handleUpdateChapter(chapterId, (chap) => ({
        ...chap,
        Paragraphs: chap.Paragraphs.map((p) =>
          p.id !== paragraphId
            ? p
            : {
                ...p,
                Sentences: p.Sentences.map((s, idx) =>
                  idx === sentenceIndex ? { ...s, Translation: translation } : s
                ),
              }
        ),
      }));
    },
    [handleUpdateChapter]
  );

  // Image Upload Helpers
  const applyUploadedUrlToState = useCallback((assetId: string, remoteUrl: string) => {
    setMediaAssets((prev) => {
      const existing = prev[assetId];
      if (!existing) return prev;
      return {
        ...prev,
        [assetId]: {
          ...existing,
          remoteUrl,
          status: 'uploaded',
          error: undefined,
        },
      };
    });

    setMetadata((prev) =>
      prev.CoverAssetId === assetId ? { ...prev, Cover: remoteUrl } : prev
    );

    setChapters((prev) =>
      prev.map((chap) => ({
        ...chap,
        Paragraphs: chap.Paragraphs.map((p) =>
          p.AssetId === assetId ? { ...p, MediaUrl: remoteUrl } : p
        ),
      }))
    );
    setLastEditedAt(Date.now());
  }, []);

  const handleUploadSingleAsset = useCallback(
    async (assetId: string, assetOverride?: MediaAssetRecord) => {
      const asset = assetOverride || mediaAssetsRef.current[assetId];
      if (!asset) return;

      setMediaAssets((prev) => ({
        ...prev,
        [assetId]: { ...(prev[assetId] || asset), status: 'uploading', error: undefined },
      }));

      try {
        const isCover = Boolean(asset.isCover || metadataRef.current.CoverAssetId === assetId);
        let compressionInfo: WebpCompressionResult | null = null;
        const url = await uploadImageAsset(asset, uploadConfig, {
          isCover,
          onCompressed: (info) => {
            compressionInfo = info;
          },
        });
        applyUploadedUrlToState(assetId, url);
        const compressedResult = compressionInfo as WebpCompressionResult | null;
        const savingsNote =
          compressedResult && compressedResult.compressed
            ? `（已转 WebP：${formatCompressionSavings(compressedResult)}）`
            : '';
        appendLog(
          'success',
          '图片上传',
          `图片「${asset.fileName}」${savingsNote}上传成功：${url}`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '图片上传失败';
        setMediaAssets((prev) => ({
          ...prev,
          [assetId]: { ...(prev[assetId] || asset), status: 'error', error: msg },
        }));
        appendLog('error', '图片上传', `图片「${asset.fileName}」上传失败：${msg}`);
      }
    },
    [uploadConfig, applyUploadedUrlToState, appendLog]
  );

  const handleReplaceAndUploadCover = useCallback(
    async (file: File) => {
      const assetId = makeId('cover');
      const previewUrl = URL.createObjectURL(file);
      const record: MediaAssetRecord = {
        id: assetId,
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
        blob: file,
        previewUrl,
        status: 'pending',
        size: file.size,
        isCover: true,
      };
      mediaAssetsRef.current = { ...mediaAssetsRef.current, [assetId]: record };
      setMediaAssets((prev) => ({ ...prev, [assetId]: record }));
      setMetadata((prev) => ({
        ...prev,
        Cover: previewUrl,
        CoverAssetId: assetId,
      }));
      setLastEditedAt(Date.now());
      appendLog('info', '封面替换', `已选择新封面图片「${file.name}」`);

      if (uploadConfig.coverEndpointUrl?.trim() || uploadConfig.endpointUrl.trim()) {
        await handleUploadSingleAsset(assetId, record);
      }
    },
    [uploadConfig, handleUploadSingleAsset, appendLog]
  );

  const handleReplaceAndUploadParagraphImage = useCallback(
    async (chapterId: string, paragraphId: string, file: File) => {
      const assetId = makeId('img');
      const previewUrl = URL.createObjectURL(file);
      const record: MediaAssetRecord = {
        id: assetId,
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
        blob: file,
        previewUrl,
        status: 'pending',
        size: file.size,
        isCover: false,
      };
      mediaAssetsRef.current = { ...mediaAssetsRef.current, [assetId]: record };
      setMediaAssets((prev) => ({ ...prev, [assetId]: record }));
      setChapters((prev) =>
        prev.map((c) =>
          c.id !== chapterId
            ? c
            : {
                ...c,
                Paragraphs: c.Paragraphs.map((p) =>
                  p.id === paragraphId
                    ? { ...p, Type: 2, MediaUrl: previewUrl, AssetId: assetId }
                    : p
                ),
              }
        )
      );
      setLastEditedAt(Date.now());
      appendLog('info', '图片替换', `已选择替换图片「${file.name}」`);

      if (uploadConfig.endpointUrl.trim()) {
        await handleUploadSingleAsset(assetId, record);
      }
    },
    [uploadConfig, handleUploadSingleAsset, appendLog]
  );

  const getActiveUploadAssetIds = useCallback((onlyFailed = false): string[] => {
    const ids: string[] = [];
    const seen = new Set<string>();
    const meta = metadataRef.current;
    const assets = mediaAssetsRef.current;

    const consider = (assetId?: string) => {
      if (!assetId || seen.has(assetId)) return;
      const a = assets[assetId];
      if (!a) return;
      seen.add(assetId);
      if (onlyFailed) {
        if (a.status === 'error') ids.push(assetId);
      } else if (a.status === 'pending' || a.status === 'error') {
        ids.push(assetId);
      }
    };

    consider(meta.CoverAssetId);
    for (const chap of chaptersRef.current) {
      for (const p of chap.Paragraphs) {
        if (p.Type === 2) consider(p.AssetId);
      }
    }
    return ids;
  }, []);

  const handleUploadAllPending = useCallback(async () => {
    const ids = getActiveUploadAssetIds(false);
    if (ids.length === 0) return;
    setIsBatchUploading(true);
    try {
      for (const id of ids) {
        await handleUploadSingleAsset(id);
      }
    } finally {
      setIsBatchUploading(false);
    }
  }, [getActiveUploadAssetIds, handleUploadSingleAsset]);

  const handleRetryFailedUploads = useCallback(async () => {
    const ids = getActiveUploadAssetIds(true);
    if (ids.length === 0) return;
    setIsBatchUploading(true);
    try {
      for (const id of ids) {
        await handleUploadSingleAsset(id);
      }
    } finally {
      setIsBatchUploading(false);
    }
  }, [getActiveUploadAssetIds, handleUploadSingleAsset]);

  const handleUpdateDirectMediaUrl = useCallback(
    (
      target: { type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string },
      url: string
    ) => {
      if (target.type === 'cover') {
        setMetadata((prev) => ({ ...prev, Cover: url }));
        if (metadataRef.current.CoverAssetId) {
          const aid = metadataRef.current.CoverAssetId;
          setMediaAssets((prev) =>
            prev[aid]
              ? {
                  ...prev,
                  [aid]: {
                    ...prev[aid],
                    remoteUrl: url,
                    status: url.startsWith('http') ? 'uploaded' : prev[aid].status,
                  },
                }
              : prev
          );
        }
      } else {
        setChapters((prev) =>
          prev.map((c) =>
            c.id !== target.chapterId
              ? c
              : {
                  ...c,
                  Paragraphs: c.Paragraphs.map((p) => {
                    if (p.id !== target.paragraphId) return p;
                    if (p.AssetId && mediaAssetsRef.current[p.AssetId]) {
                      const aid = p.AssetId;
                      setMediaAssets((prevM) => ({
                        ...prevM,
                        [aid]: {
                          ...prevM[aid],
                          remoteUrl: url,
                          status: url.startsWith('http') ? 'uploaded' : prevM[aid].status,
                        },
                      }));
                    }
                    return { ...p, MediaUrl: url };
                  }),
                }
          )
        );
      }
      setLastEditedAt(Date.now());
    },
    []
  );

  // Auto-split sentences and navigate cleanly
  const handleNavigateToStep = useCallback((step: PipelineStep) => {
    if (step === 'translate' || step === 'preview' || step === 'submit') {
      const needsSplit = chaptersRef.current.some((c) =>
        c.Paragraphs.some(
          (p) => p.Type === 1 && p.RawText.trim() !== '' && p.Sentences.length === 0
        )
      );
      if (needsSplit) {
        setChapters((prev) => {
          const extracted = extractSentencesForChapters(prev);
          setTranslationStates((prevStates) => {
            const nextStates: Record<string, ChapterTranslationState> = {};
            for (const chap of extracted) {
              nextStates[chap.id] = computeChapterTranslationState(chap, prevStates[chap.id]);
            }
            return nextStates;
          });
          return extracted;
        });
      }
    }
    setCurrentStep(step);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  // Safe merge when a background worker translates a book currently open in workspace
  const mergeTranslatedChapterIntoWorkspace = useCallback(
    (
      translatedChap: WorkspaceChapter,
      targetStatus: ChapterTranslationState['status'],
      errMsg?: string
    ) => {
      const latestChap = chaptersRef.current.find((c) => c.id === translatedChap.id);
      if (!latestChap) return;
      const paraMap = new Map(translatedChap.Paragraphs.map((p) => [p.id, p]));
      const mergedChap: WorkspaceChapter = {
        ...latestChap,
        Paragraphs: latestChap.Paragraphs.map((p) => {
          const srcPara = paraMap.get(p.id);
          if (!srcPara || p.Type !== 1) return p;
          return {
            ...p,
            Sentences: p.Sentences.map((s, idx) => {
              const srcSent = srcPara.Sentences[idx];
              if (srcSent && srcSent.Text === s.Text && srcSent.Translation.trim()) {
                return { ...s, Translation: srcSent.Translation };
              }
              return s;
            }),
          };
        }),
      };

      setChapters((prev) => prev.map((c) => (c.id === mergedChap.id ? mergedChap : c)));
      setTranslationStates((prev) => ({
        ...prev,
        [mergedChap.id]: {
          ...computeChapterTranslationState(mergedChap, prev[mergedChap.id]),
          status: targetStatus,
          error: errMsg,
          updatedAt: Date.now(),
        },
      }));
      setLastEditedAt(Date.now());
    },
    []
  );

  // Background worker for translating one EPUB record (resumable per chapter & per batch)
  const runTranslationForBookWorker = useCallback(
    async (bookId: string): Promise<'completed' | 'failed' | 'cancelled' | 'missing'> => {
      const initialRec = bookRecordsRef.current.find((r) => r.id === bookId);
      if (!initialRec) return 'missing';
      if (multiBookAbortMapRef.current.has(bookId)) return 'cancelled';

      if (activeBookIdRef.current === bookId && abortControllersRef.current.size > 0) {
        queueStopRequestedRef.current = true;
        abortControllersRef.current.forEach((c) =>
          c.abort(new Error('切换至多书并发队列执行'))
        );
        abortControllersRef.current.clear();
        setIsQueueRunning(false);
        setActiveTranslatingChapterId(null);
      }

      const controller = new AbortController();
      multiBookAbortMapRef.current.set(bookId, controller);

      const readSnapshot = () => {
        const rec = bookRecordsRef.current.find((r) => r.id === bookId);
        if (!rec) return null;
        if (activeBookIdRef.current === bookId) {
          return {
            record: rec,
            meta: metadataRef.current,
            chapters: chaptersRef.current,
            states: translationStatesRef.current,
            isActive: true,
          };
        }
        return {
          record: rec,
          meta: rec.metadata,
          chapters: rec.chapters || [],
          states: rec.translationStates || {},
          isActive: false,
        };
      };

      const countPendingMediaForBook = (
        meta: BookMetadata,
        chaps: WorkspaceChapter[],
        isActive: boolean
      ) => {
        if (isActive) {
          return computeWorkspaceProgressStats(meta, chaps, mediaAssetsRef.current)
            .pendingMediaCount;
        }
        let pending = 0;
        if (meta.Cover && !meta.Cover.startsWith('http')) pending++;
        for (const ch of chaps) {
          for (const p of ch.Paragraphs) {
            if (p.Type === 2 && (!p.MediaUrl || !p.MediaUrl.startsWith('http'))) {
              pending++;
            }
          }
        }
        return pending;
      };

      const persistBookSnapshot = (
        rec: EpubLibraryRecord,
        meta: BookMetadata,
        nextChapters: WorkspaceChapter[],
        nextStates: Record<string, ChapterTranslationState>,
        isActive: boolean,
        taskStatus: MultiBookTaskState['status'],
        activeChapId?: string,
        activeChapName?: string,
        taskError?: string
      ) => {
        const now = Date.now();
        const stats = computeWorkspaceProgressStats(
          meta,
          nextChapters,
          isActive ? mediaAssetsRef.current : {}
        );
        const pendingMediaCount = countPendingMediaForBook(meta, nextChapters, isActive);
        const effectiveStats = {
          totalSentences: stats.totalSentences,
          translatedSentences: stats.translatedSentences,
          pendingMediaCount,
        };
        const workflowStatus = deriveEpubWorkflowStatus({
          chapters: nextChapters,
          translationStates: nextStates,
          stats: effectiveStats,
          currentStep: isActive ? 'translate' : 'translate',
          submitCount: rec.submitCount || 0,
          lastSubmittedAt: rec.lastSubmittedAt,
          lastEditedAt: now,
        });

        const updatedRecord: EpubLibraryRecord = {
          ...rec,
          titleDisplay:
            meta.TitleCN || meta.TitleEN || rec.fileName || rec.titleDisplay || '未命名书籍',
          authorDisplay: meta.Author || rec.authorDisplay || '',
          chaptersCount: nextChapters.length,
          totalSentences: effectiveStats.totalSentences,
          translatedSentences: effectiveStats.translatedSentences,
          pendingMediaCount,
          status: workflowStatus,
          updatedAt: now,
          finalJson: projectToTargetJson(
            meta,
            nextChapters,
            isActive ? mediaAssetsRef.current : {}
          ),
          metadata: meta,
          chapters: nextChapters,
          translationStates: nextStates,
        };
        commitBookRecordUpdate(updatedRecord);

        const completedChapters = nextChapters.filter(
          (c) => computeChapterTranslationState(c, nextStates[c.id]).status === 'completed'
        ).length;

        setMultiBookTaskStates((prev) => ({
          ...prev,
          [bookId]: {
            bookId,
            status: taskStatus,
            currentChapterId: activeChapId,
            currentChapterName: activeChapName,
            completedChapters,
            totalChapters: nextChapters.length,
            translatedSentences: effectiveStats.translatedSentences,
            totalSentences: effectiveStats.totalSentences,
            error: taskError,
            updatedAt: now,
          },
        }));
      };

      try {
        const initialSnap = readSnapshot();
        if (!initialSnap) return 'missing';

        // Ensure all paragraphs with RawText are split before translating
        const needsSplit = initialSnap.chapters.some((c) =>
          c.Paragraphs.some(
            (p) => p.Type === 1 && p.RawText.trim() !== '' && p.Sentences.length === 0
          )
        );
        if (needsSplit) {
          const splitChapters = extractSentencesForChapters(initialSnap.chapters);
          const nextStates: Record<string, ChapterTranslationState> = {};
          for (const chap of splitChapters) {
            nextStates[chap.id] = computeChapterTranslationState(
              chap,
              initialSnap.states[chap.id]
            );
          }
          if (initialSnap.isActive) {
            setChapters(splitChapters);
            setTranslationStates(nextStates);
            setLastEditedAt(Date.now());
          }
          persistBookSnapshot(
            initialSnap.record,
            initialSnap.meta,
            splitChapters,
            nextStates,
            initialSnap.isActive,
            'running'
          );
        }

        const visited = new Set<string>();
        while (!controller.signal.aborted && !multiBookStopRequestedRef.current) {
          const snap = readSnapshot();
          if (!snap) return 'missing';

          const nextChap = snap.chapters.find((c) => {
            if (visited.has(c.id)) return false;
            const computed = computeChapterTranslationState(c, snap.states[c.id]);
            return computed.status !== 'completed';
          });

          if (!nextChap) {
            persistBookSnapshot(
              snap.record,
              snap.meta,
              snap.chapters,
              snap.states,
              snap.isActive,
              'completed'
            );
            appendLog(
              'success',
              '多书并发翻译',
              `《${snap.record.titleDisplay || snap.record.fileName}》全书翻译完成`
            );
            return 'completed';
          }

          visited.add(nextChap.id);

          const startStates: Record<string, ChapterTranslationState> = {
            ...snap.states,
            [nextChap.id]: {
              ...computeChapterTranslationState(nextChap, snap.states[nextChap.id]),
              status: 'translating',
              error: undefined,
            },
          };
          if (snap.isActive) {
            setActiveTranslatingChapterId(nextChap.id);
            setTranslationStates((prev) => ({
              ...prev,
              [nextChap.id]: startStates[nextChap.id],
            }));
          }
          persistBookSnapshot(
            snap.record,
            snap.meta,
            snap.chapters,
            startStates,
            snap.isActive,
            'running',
            nextChap.id,
            nextChap.Name
          );

          try {
            const translatedChapter = await translateChapterWithLlm(
              nextChap,
              llmConfigRef.current,
              controller.signal,
              (partialChap) => {
                const live = readSnapshot();
                if (!live) return;
                if (!live.chapters.some((c) => c.id === nextChap.id)) return;

                if (live.isActive) {
                  mergeTranslatedChapterIntoWorkspace(partialChap, 'translating');
                }
                const nextChaps = live.chapters.map((c) => {
                  if (c.id !== nextChap.id) return c;
                  if (!live.isActive) return partialChap;
                  const paraMap = new Map(partialChap.Paragraphs.map((p) => [p.id, p]));
                  return {
                    ...c,
                    Paragraphs: c.Paragraphs.map((p) => {
                      const srcPara = paraMap.get(p.id);
                      if (!srcPara || p.Type !== 1) return p;
                      return {
                        ...p,
                        Sentences: p.Sentences.map((s, idx) => {
                          const srcSent = srcPara.Sentences[idx];
                          if (srcSent && srcSent.Text === s.Text && srcSent.Translation.trim()) {
                            return { ...s, Translation: srcSent.Translation };
                          }
                          return s;
                        }),
                      };
                    }),
                  };
                });
                const updatedTargetChap =
                  nextChaps.find((c) => c.id === nextChap.id) || partialChap;
                const nextStates: Record<string, ChapterTranslationState> = {
                  ...live.states,
                  [nextChap.id]: {
                    ...computeChapterTranslationState(
                      updatedTargetChap,
                      live.states[nextChap.id]
                    ),
                    status: 'translating',
                  },
                };
                persistBookSnapshot(
                  live.record,
                  live.meta,
                  nextChaps,
                  nextStates,
                  live.isActive,
                  'running',
                  nextChap.id,
                  nextChap.Name
                );
              },
              {
                titleCN: snap.meta.TitleCN,
                titleEN: snap.meta.TitleEN,
                author: snap.meta.Author,
              },
              (attemptEvent) => {
                recordTranslationAttemptEvent(
                  snap.record.titleDisplay || snap.record.fileName || '书库书籍',
                  nextChap.id,
                  nextChap.Name || '未命名章节',
                  attemptEvent
                );
              }
            );

            const afterChapSnap = readSnapshot();
            if (!afterChapSnap) return 'missing';
            if (!afterChapSnap.chapters.some((c) => c.id === nextChap.id)) {
              continue;
            }

            if (afterChapSnap.isActive) {
              mergeTranslatedChapterIntoWorkspace(translatedChapter, 'completed');
            }
            const nextChaps = afterChapSnap.chapters.map((c) => {
              if (c.id !== nextChap.id) return c;
              if (!afterChapSnap.isActive) return translatedChapter;
              const paraMap = new Map(translatedChapter.Paragraphs.map((p) => [p.id, p]));
              return {
                ...c,
                Paragraphs: c.Paragraphs.map((p) => {
                  const srcPara = paraMap.get(p.id);
                  if (!srcPara || p.Type !== 1) return p;
                  return {
                    ...p,
                    Sentences: p.Sentences.map((s, idx) => {
                      const srcSent = srcPara.Sentences[idx];
                      if (srcSent && srcSent.Text === s.Text && srcSent.Translation.trim()) {
                        return { ...s, Translation: srcSent.Translation };
                      }
                      return s;
                    }),
                  };
                }),
              };
            });
            const updatedTargetChap =
              nextChaps.find((c) => c.id === nextChap.id) || translatedChapter;
            const nextStates: Record<string, ChapterTranslationState> = {
              ...afterChapSnap.states,
              [nextChap.id]: {
                ...computeChapterTranslationState(
                  updatedTargetChap,
                  afterChapSnap.states[nextChap.id]
                ),
                status: 'completed',
                error: undefined,
                lastFailureDetail: undefined,
                updatedAt: Date.now(),
              },
            };
            persistBookSnapshot(
              afterChapSnap.record,
              afterChapSnap.meta,
              nextChaps,
              nextStates,
              afterChapSnap.isActive,
              'running',
              nextChap.id,
              nextChap.Name
            );
          } catch (err) {
            const latestSnap = readSnapshot();
            if (!latestSnap) return 'missing';
            const latestChap = latestSnap.chapters.find((c) => c.id === nextChap.id);

            if (
              controller.signal.aborted ||
              multiBookStopRequestedRef.current ||
              (err instanceof Error && err.name === 'AbortError')
            ) {
              const cancelStates = { ...latestSnap.states };
              if (latestChap) {
                cancelStates[nextChap.id] = {
                  ...computeChapterTranslationState(latestChap, cancelStates[nextChap.id]),
                  status: 'cancelled',
                  error: '后台翻译已中止',
                };
              }
              if (latestSnap.isActive && latestChap) {
                setTranslationStates((prev) => ({
                  ...prev,
                  [nextChap.id]: cancelStates[nextChap.id],
                }));
              }
              persistBookSnapshot(
                latestSnap.record,
                latestSnap.meta,
                latestSnap.chapters,
                cancelStates,
                latestSnap.isActive,
                'cancelled',
                nextChap.id,
                nextChap.Name
              );
              appendLog(
                'warning',
                '多书并发翻译',
                `《${latestSnap.record.titleDisplay || latestSnap.record.fileName}》已中止（已保存断点进度）`
              );
              return 'cancelled';
            }

            const errMsg = err instanceof Error ? err.message : '翻译请求失败';
            const failureDetail =
              err instanceof TranslationStopError
                ? {
                    tier: err.tier,
                    batchSentenceCount: err.batchSentenceCount,
                    category: err.category,
                    errorMessage: err.message,
                    requestInput: err.requestInput,
                    rawOutput: err.rawOutput,
                    timestamp: Date.now(),
                  }
                : undefined;
            const failStates = { ...latestSnap.states };
            if (latestChap) {
              failStates[nextChap.id] = {
                ...computeChapterTranslationState(latestChap, failStates[nextChap.id]),
                status: 'failed',
                error: errMsg,
                lastFailureDetail: failureDetail,
                updatedAt: Date.now(),
              };
            }
            if (latestSnap.isActive && latestChap) {
              setTranslationStates((prev) => ({
                ...prev,
                [nextChap.id]: failStates[nextChap.id],
              }));
            }
            persistBookSnapshot(
              latestSnap.record,
              latestSnap.meta,
              latestSnap.chapters,
              failStates,
              latestSnap.isActive,
              'failed',
              nextChap.id,
              nextChap.Name,
              errMsg
            );
            appendLog(
              'error',
              '多书并发翻译',
              `《${latestSnap.record.titleDisplay || latestSnap.record.fileName}》章节「${nextChap.Name}」失败：${errMsg}`
            );
            return 'failed';
          }
        }

        const finalSnap = readSnapshot();
        if (finalSnap) {
          persistBookSnapshot(
            finalSnap.record,
            finalSnap.meta,
            finalSnap.chapters,
            finalSnap.states,
            finalSnap.isActive,
            'cancelled'
          );
        }
        return 'cancelled';
      } finally {
        multiBookAbortMapRef.current.delete(bookId);
        if (activeBookIdRef.current === bookId) {
          setActiveTranslatingChapterId(null);
        }
      }
    },
    [
      appendLog,
      commitBookRecordUpdate,
      mergeTranslatedChapterIntoWorkspace,
      recordTranslationAttemptEvent,
    ]
  );

  const handleStartMultiBookQueue = useCallback(
    async (overrideBookIds?: string[]) => {
      if (isMultiBookRunning) return;
      const rawTargets =
        overrideBookIds && overrideBookIds.length > 0 ? overrideBookIds : multiBookSelectedIds;
      const targets = rawTargets.filter((id) =>
        bookRecordsRef.current.some((r) => r.id === id)
      );
      if (targets.length === 0) return;

      multiBookStopRequestedRef.current = false;
      setIsMultiBookRunning(true);

      const concurrency = Math.max(1, Math.min(4, multiBookConcurrency));
      setMultiBookTaskStates((prev) => {
        const next = { ...prev };
        for (const id of targets) {
          const rec = bookRecordsRef.current.find((r) => r.id === id);
          const totalChaps = rec?.chapters?.length || rec?.chaptersCount || 0;
          const doneChaps = (rec?.chapters || []).filter(
            (c) => computeChapterTranslationState(c, rec?.translationStates?.[c.id]).status === 'completed'
          ).length;
          next[id] = {
            bookId: id,
            status: 'queued',
            completedChapters: doneChaps,
            totalChapters: totalChaps,
            translatedSentences: rec?.translatedSentences || 0,
            totalSentences: rec?.totalSentences || 0,
            updatedAt: Date.now(),
          };
        }
        return next;
      });

      appendLog(
        'info',
        '多书并发翻译',
        `开始多书并发调度：共 ${targets.length} 本，并发槽位数 ${concurrency} 本`
      );

      let cursor = 0;
      const workerLoop = async () => {
        while (!multiBookStopRequestedRef.current) {
          const idx = cursor++;
          if (idx >= targets.length) break;
          await runTranslationForBookWorker(targets[idx]);
        }
      };

      try {
        const workerCount = Math.min(concurrency, targets.length);
        await Promise.all(Array.from({ length: workerCount }, () => workerLoop()));
      } finally {
        setMultiBookTaskStates((prev) => {
          const next = { ...prev };
          let changed = false;
          for (const id of targets) {
            if (next[id]?.status === 'queued') {
              next[id] = {
                ...next[id],
                status: 'cancelled',
                updatedAt: Date.now(),
              };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setIsMultiBookRunning(false);
      }
    },
    [
      isMultiBookRunning,
      multiBookSelectedIds,
      multiBookConcurrency,
      runTranslationForBookWorker,
      appendLog,
    ]
  );

  const handleStopMultiBookQueue = useCallback(() => {
    multiBookStopRequestedRef.current = true;
    multiBookAbortMapRef.current.forEach((ctrl) =>
      ctrl.abort(new Error('用户手动停止全部并发翻译任务'))
    );
    appendLog('warning', '多书并发翻译', '已触发全部停止，正在中止所有进行中的书籍');
  }, [appendLog]);

  const handleCancelSingleBookInQueue = useCallback((bookId: string) => {
    const ctrl = multiBookAbortMapRef.current.get(bookId);
    if (ctrl) {
      ctrl.abort(new Error('用户取消该书后台翻译'));
    }
  }, []);

  const handleRetrySingleBookInQueue = useCallback(
    (bookId: string) => {
      if (isMultiBookRunning) {
        if (!multiBookAbortMapRef.current.has(bookId)) {
          void runTranslationForBookWorker(bookId);
        }
        return;
      }
      void handleStartMultiBookQueue([bookId]);
    },
    [isMultiBookRunning, runTranslationForBookWorker, handleStartMultiBookQueue]
  );

  const handleToggleMultiBookSelect = useCallback((bookId: string) => {
    setMultiBookSelectedIds((prev) =>
      prev.includes(bookId) ? prev.filter((id) => id !== bookId) : [...prev, bookId]
    );
  }, []);

  const handleSelectMultiBooks = useCallback((bookIds: string[]) => {
    setMultiBookSelectedIds(Array.from(new Set(bookIds)));
  }, []);

  const handleChangeMultiBookConcurrency = useCallback((next: number) => {
    const clamped = Math.max(1, Math.min(4, Math.trunc(next) || 2));
    setMultiBookConcurrency(clamped);
    saveMultiBookConcurrency(clamped);
  }, []);

  const handleSendBooksToTranslateQueue = useCallback(
    (bookIds: string[]) => {
      if (bookIds.length > 0) {
        setMultiBookSelectedIds((prev) => Array.from(new Set([...prev, ...bookIds])));
      }
      setTranslationViewMode('multi');
      handleNavigateToStep('translate');
    },
    [handleNavigateToStep]
  );

  const handleRenameChapter = useCallback(
    (chapterId: string, newName: string) => {
      handleUpdateChapter(chapterId, (chap) => ({
        ...chap,
        Name: newName,
      }));
    },
    [handleUpdateChapter]
  );

  const handleReorderChapter = useCallback((chapterId: string, direction: -1 | 1) => {
    setChapters((prev) => {
      const idx = prev.findIndex((c) => c.id === chapterId);
      const targetIdx = idx + direction;
      if (idx < 0 || targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
    setLastEditedAt(Date.now());
  }, []);

  const handleUpdatePreviewSentence = useCallback(
    (
      chapterId: string,
      paragraphId: string,
      sentenceIndex: number,
      field: 'Text' | 'Translation',
      value: string
    ) => {
      handleUpdateChapter(chapterId, (chap) => {
        const updated: WorkspaceChapter = {
          ...chap,
          Paragraphs: chap.Paragraphs.map((p) => {
            if (p.id !== paragraphId) return p;
            const nextSentences = p.Sentences.map((s, idx) =>
              idx === sentenceIndex ? { ...s, [field]: value } : s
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
        };
        return field === 'Text' ? recomputeChapterBoundaryBaseline(updated) : updated;
      });
    },
    [handleUpdateChapter]
  );

  const handleMergePreviewSentenceWithPrevious = useCallback(
    (chapterId: string, paragraphId: string, sentenceIndex: number) => {
      if (sentenceIndex <= 0) return;
      handleUpdateChapter(chapterId, (chap) => {
        const updated: WorkspaceChapter = {
          ...chap,
          Paragraphs: chap.Paragraphs.map((p) => {
            if (p.id !== paragraphId || sentenceIndex >= p.Sentences.length) return p;
            const prevSent = p.Sentences[sentenceIndex - 1];
            const currSent = p.Sentences[sentenceIndex];
            const mergedText = [prevSent.Text.trim(), currSent.Text.trim()]
              .filter(Boolean)
              .join(' ');
            const mergedTranslation = [
              prevSent.Translation.trim(),
              currSent.Translation.trim(),
            ]
              .filter(Boolean)
              .join('');
            const nextSentences = p.Sentences.filter((_, idx) => idx !== sentenceIndex);
            nextSentences[sentenceIndex - 1] = {
              Text: mergedText,
              Translation: mergedTranslation,
            };
            return {
              ...p,
              Sentences: nextSentences,
              RawText: nextSentences.map((s) => s.Text).filter(Boolean).join(' '),
            };
          }),
        };
        return recomputeChapterBoundaryBaseline(updated);
      });
      appendLog(
        'info',
        '合并句子',
        `已将第 ${sentenceIndex + 1} 句合并至第 ${sentenceIndex} 句并同步至 JSON`
      );
    },
    [handleUpdateChapter, appendLog]
  );

  const handleAddPreviewSentence = useCallback(
    (chapterId: string, paragraphId: string) => {
      handleUpdateChapter(chapterId, (chap) => ({
        ...chap,
        Paragraphs: chap.Paragraphs.map((p) =>
          p.id !== paragraphId
            ? p
            : {
                ...p,
                Sentences: [...p.Sentences, { Text: '', Translation: '' }],
              }
        ),
      }));
    },
    [handleUpdateChapter]
  );

  const handleAddPreviewParagraph = useCallback(
    (chapterId: string, type: 1 | 2) => {
      handleUpdateChapter(chapterId, (chap) =>
        recomputeChapterBoundaryBaseline({
          ...chap,
          Paragraphs: [
            ...chap.Paragraphs,
            {
              id: makeId('para'),
              Type: type,
              MediaUrl: '',
              RawText: '',
              Sentences: type === 1 ? [{ Text: '', Translation: '' }] : [],
            },
          ],
        })
      );
    },
    [handleUpdateChapter]
  );

  // Final Submit: Auto-upload pending local images first -> log success -> submit JSON & archive
  const handleSubmitFinalJson = useCallback(async () => {
    if (!jsonValidation.valid) return;
    setIsSubmitting(true);
    setSubmitResult(null);
    setSubmitStageText(null);

    try {
      let workingMetadata: BookMetadata = { ...metadataRef.current };
      let workingChapters: WorkspaceChapter[] = chaptersRef.current.map((c) => ({
        ...c,
        Paragraphs: c.Paragraphs.map((p) => ({ ...p })),
      }));
      const workingAssets: Record<string, MediaAssetRecord> = { ...mediaAssetsRef.current };

      const pendingUploadQueue: { assetId: string; isCover: boolean }[] = [];
      const seenAssetIds = new Set<string>();
      const enqueueIfNeeded = (
        assetId: string | undefined,
        currentUrl: string | undefined,
        isCover: boolean
      ) => {
        if (!assetId || seenAssetIds.has(assetId)) return;
        if (currentUrl && /^https?:\/\//i.test(currentUrl.trim())) return;
        const asset = workingAssets[assetId];
        if (!asset) return;
        if (asset.remoteUrl && /^https?:\/\//i.test(asset.remoteUrl.trim())) return;
        if (asset.status === 'pending' || asset.status === 'error') {
          seenAssetIds.add(assetId);
          pendingUploadQueue.push({ assetId, isCover });
        }
      };

      enqueueIfNeeded(workingMetadata.CoverAssetId, workingMetadata.Cover, true);
      for (const chap of workingChapters) {
        for (const p of chap.Paragraphs) {
          if (p.Type === 2) {
            enqueueIfNeeded(p.AssetId, p.MediaUrl, false);
          }
        }
      }

      let uploadedCount = 0;

      if (pendingUploadQueue.length > 0) {
        const needsGeneralEndpoint = pendingUploadQueue.some((item) => !item.isCover);
        const needsCoverEndpoint = pendingUploadQueue.some((item) => item.isCover);
        if (
          (needsGeneralEndpoint && !uploadConfig.endpointUrl.trim()) ||
          (needsCoverEndpoint &&
            !uploadConfig.coverEndpointUrl?.trim() &&
            !uploadConfig.endpointUrl.trim())
        ) {
          throw new Error(
            `存在 ${pendingUploadQueue.length} 张待上传本地图片，请先在「04 图片上传」配置图床上传接口 URL`
          );
        }

        const failedItems: { fileName: string; error: string }[] = [];
        let totalOriginalBytes = 0;
        let totalFinalBytes = 0;
        let webpConvertedCount = 0;

        for (let i = 0; i < pendingUploadQueue.length; i++) {
          const { assetId, isCover } = pendingUploadQueue[i];
          const asset = workingAssets[assetId];
          if (!asset) continue;

          setSubmitStageText(
            `正在${uploadConfig.compressToWebp !== false ? '压缩并' : ''}上传图片 (${i + 1}/${pendingUploadQueue.length})：${asset.fileName}`
          );
          setMediaAssets((prev) => ({
            ...prev,
            [assetId]: { ...(prev[assetId] || asset), status: 'uploading', error: undefined },
          }));

          try {
            let compressionInfo: WebpCompressionResult | null = null;
            const remoteUrl = await uploadImageAsset(asset, uploadConfig, {
              isCover,
              onCompressed: (info) => {
                compressionInfo = info;
              },
            });
            applyUploadedUrlToState(assetId, remoteUrl);

            workingAssets[assetId] = {
              ...asset,
              remoteUrl,
              status: 'uploaded',
              error: undefined,
            };
            if (workingMetadata.CoverAssetId === assetId) {
              workingMetadata = { ...workingMetadata, Cover: remoteUrl };
            }
            workingChapters = workingChapters.map((chap) => ({
              ...chap,
              Paragraphs: chap.Paragraphs.map((p) =>
                p.AssetId === assetId ? { ...p, MediaUrl: remoteUrl } : p
              ),
            }));

            uploadedCount += 1;
            const compressedResult = compressionInfo as WebpCompressionResult | null;
            if (compressedResult) {
              totalOriginalBytes += compressedResult.originalSize;
              totalFinalBytes += compressedResult.finalSize;
              if (compressedResult.compressed) webpConvertedCount += 1;
            }
            const savingsNote =
              compressedResult && compressedResult.compressed
                ? `（已转 WebP：${formatCompressionSavings(compressedResult)}）`
                : '';
            appendLog(
              'success',
              '图片上传',
              `图片「${asset.fileName}」${savingsNote}上传成功：${remoteUrl}`
            );
          } catch (uploadErr) {
            const errMsg = uploadErr instanceof Error ? uploadErr.message : '图片上传失败';
            workingAssets[assetId] = { ...asset, status: 'error', error: errMsg };
            setMediaAssets((prev) => ({
              ...prev,
              [assetId]: { ...(prev[assetId] || asset), status: 'error', error: errMsg },
            }));
            failedItems.push({ fileName: asset.fileName, error: errMsg });
            appendLog('error', '图片上传', `图片「${asset.fileName}」上传失败：${errMsg}`);
          }
        }

        if (failedItems.length > 0) {
          const firstFailed = failedItems[0];
          const summaryMsg = `图片上传未全部成功（成功 ${uploadedCount} 张，失败 ${failedItems.length} 张；如「${firstFailed.fileName}」：${firstFailed.error}），已中止本次数据提交。已传成功的图片已保留，点击重试将仅补传失败图片。`;
          setSubmitResult({
            ok: false,
            message: summaryMsg,
            submittedAt: Date.now(),
          });
          appendLog('error', '图片上传', summaryMsg);
          return;
        }

        const totalSavingsSummary =
          webpConvertedCount > 0 && totalOriginalBytes > 0
            ? `，其中 ${webpConvertedCount} 张已转 WebP（总计 ${Math.round(totalOriginalBytes / 1024)} KB → ${Math.round(totalFinalBytes / 1024)} KB，节省 ${Math.max(0, Math.round(((totalOriginalBytes - totalFinalBytes) / totalOriginalBytes) * 100))}%）`
            : '';
        appendLog(
          'success',
          '图片上传成功',
          `图片上传成功（共 ${uploadedCount} 张全部上传完成${totalSavingsSummary}），接着自动提交结构化 JSON 数据`
        );
      }

      setSubmitStageText(
        uploadedCount > 0
          ? `图片上传成功（${uploadedCount} 张），正在提交完整 JSON...`
          : '正在提交完整 JSON...'
      );

      const finalTargetJson = projectToTargetJson(
        workingMetadata,
        workingChapters,
        workingAssets
      );
      const res = await submitBookJson(finalTargetJson, submitConfig);
      const now = Date.now();
      const nextSubmitCount = (submitCountRef.current || 0) + 1;
      const bookId = activeBookIdRef.current || makeId('book');
      const existingRec = bookRecordsRef.current.find((r) => r.id === bookId);
      const fileHash =
        activeFileHashRef.current ||
        existingRec?.fileHash ||
        (epubBlob ? await computeEpubFileHash(epubBlob) : '');
      const stats = computeWorkspaceProgressStats(
        workingMetadata,
        workingChapters,
        workingAssets
      );

      const completedRecord: EpubLibraryRecord = {
        id: bookId,
        fileName:
          epubFileName ||
          existingRec?.fileName ||
          `${finalTargetJson.TitleEN || finalTargetJson.TitleCN || 'book'}.epub`,
        fileSize: activeFileSizeRef.current || epubBlob?.size || existingRec?.fileSize || 0,
        fileHash,
        epubBlob: epubBlob || existingRec?.epubBlob,
        titleDisplay:
          finalTargetJson.TitleCN || finalTargetJson.TitleEN || epubFileName || '未命名书籍',
        authorDisplay: finalTargetJson.Author || '',
        chaptersCount: finalTargetJson.Chapters.length,
        totalSentences: stats.totalSentences,
        translatedSentences: stats.translatedSentences,
        pendingMediaCount: stats.pendingMediaCount,
        status: 'completed',
        createdAt: existingRec?.createdAt || now,
        updatedAt: now,
        lastSubmittedAt: now,
        submitCount: nextSubmitCount,
        submitUrl: submitConfig.endpointUrl,
        submitResponsePreview: res.responseText.slice(0, 500),
        finalJson: finalTargetJson,
        metadata: workingMetadata,
        chapters: workingChapters,
        translationStates: translationStatesRef.current,
      };

      await saveBookRecord(completedRecord);
      const updatedBooks = await listBookRecords();
      setBookRecords(updatedBooks);

      const archiveRecord: BookArchiveRecord = {
        id: bookId,
        savedAt: now,
        epubFileName: completedRecord.fileName,
        epubBlob: completedRecord.epubBlob,
        titleDisplay: completedRecord.titleDisplay,
        chaptersCount: completedRecord.chaptersCount,
        finalJson: finalTargetJson,
        submitUrl: submitConfig.endpointUrl,
        submitResponsePreview: res.responseText.slice(0, 500),
        metadata: workingMetadata,
        chapters: workingChapters,
        translationStates: translationStatesRef.current,
      };
      await saveArchiveRecord(archiveRecord).catch(() => {});

      if (workingMetadata.Author.trim() && workingMetadata.AuthorIntroduction.trim()) {
        handleSaveAuthorProfile(workingMetadata.Author, workingMetadata.AuthorIntroduction);
      }

      setActiveBookId(bookId);
      setActiveFileHash(fileHash);
      setLastSubmittedAt(now);
      setSubmitCount(nextSubmitCount);
      setLastEditedAt(null);

      setSubmitResult({
        ok: true,
        status: res.status,
        message:
          uploadedCount > 0
            ? `已自动上传 ${uploadedCount} 张图片并完成第 ${nextSubmitCount} 次数据提交，流程状态已标记为「已完结」`
            : `第 ${nextSubmitCount} 次提交成功，流程状态已标记为「已完结」（仍可随时返回修改并再次提交）`,
        responseBody: res.responseText,
        submittedAt: now,
        archivedId: bookId,
      });
      appendLog(
        'success',
        '内容提交',
        `${uploadedCount > 0 ? `图片全部上传成功 (${uploadedCount} 张) 后，` : ''}完整 JSON 第 ${nextSubmitCount} 次提交成功 (HTTP ${res.status})，书籍已标记为「已完结」`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '提交失败';
      setSubmitResult({
        ok: false,
        message: msg,
        submittedAt: Date.now(),
      });
      appendLog('error', '内容提交', msg);
    } finally {
      setIsSubmitting(false);
      setSubmitStageText(null);
    }
  }, [
    jsonValidation.valid,
    uploadConfig,
    submitConfig,
    epubFileName,
    epubBlob,
    applyUploadedUrlToState,
    handleSaveAuthorProfile,
    appendLog,
  ]);

  // Download helpers
  const downloadJsonObject = useCallback((jsonObj: unknown, baseName: string) => {
    const text = JSON.stringify(jsonObj, null, 2);
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const downloadBlobFile = useCallback((blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName || 'book.epub';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  // Reload EPUB library record back into active workspace for continuing or post-completion re-editing
  const handleLoadBookRecord = useCallback(
    async (record: EpubLibraryRecord) => {
      const latestRecord = bookRecordsRef.current.find((r) => r.id === record.id) || record;

      queueStopRequestedRef.current = true;
      abortControllersRef.current.forEach((ctrl) => ctrl.abort());
      abortControllersRef.current.clear();
      setIsQueueRunning(false);
      setActiveTranslatingChapterId(null);

      Object.values(mediaAssetsRef.current).forEach((asset) => {
        if (asset.previewUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(asset.previewUrl);
        }
      });

      let reparsedAssets: Record<string, MediaAssetRecord> = {};
      let reparsedChapters: WorkspaceChapter[] = [];
      let reparsedCoverAssetId: string | undefined;
      if (latestRecord.epubBlob) {
        try {
          const reparsed = await parseEpubFile(latestRecord.epubBlob);
          reparsedAssets = reparsed.mediaAssets;
          reparsedChapters = reparsed.chapters;
          reparsedCoverAssetId = reparsed.metadata.CoverAssetId;
        } catch {
          // Non-fatal; remote URLs are already persisted in chapters/metadata
        }
      }

      const freshRecord = bookRecordsRef.current.find((r) => r.id === latestRecord.id) || latestRecord;
      const restoredMeta: BookMetadata = { ...EMPTY_METADATA, ...(freshRecord.metadata || {}) };
      const recLexile = (freshRecord.metadata as { Lexile?: unknown } | undefined)?.Lexile;
      restoredMeta.Lexile =
        typeof recLexile === 'number' && Number.isFinite(recLexile)
          ? Math.trunc(recLexile)
          : typeof recLexile === 'string' && /^-?\d+$/.test(recLexile.trim())
            ? parseInt(recLexile.trim(), 10)
            : 0;
      if (restoredMeta.Author.trim()) {
        if (!restoredMeta.AuthorIntroduction.trim()) {
          const matchedAuthor = findAuthorProfile(restoredMeta.Author, authorProfilesRef.current);
          if (matchedAuthor?.authorIntroduction) {
            restoredMeta.AuthorIntroduction = matchedAuthor.authorIntroduction;
          }
        } else {
          handleSaveAuthorProfile(restoredMeta.Author, restoredMeta.AuthorIntroduction);
        }
      }

      const finalAssets: Record<string, MediaAssetRecord> = {};
      if (reparsedCoverAssetId && reparsedAssets[reparsedCoverAssetId]) {
        const coverSrc = reparsedAssets[reparsedCoverAssetId];
        const targetCoverId = restoredMeta.CoverAssetId || reparsedCoverAssetId;
        const hasRemoteCover = Boolean(restoredMeta.Cover && restoredMeta.Cover.startsWith('http'));
        finalAssets[targetCoverId] = {
          ...coverSrc,
          id: targetCoverId,
          remoteUrl: hasRemoteCover ? restoredMeta.Cover : undefined,
          status: hasRemoteCover ? 'uploaded' : 'pending',
        };
        restoredMeta.CoverAssetId = targetCoverId;
        if (!hasRemoteCover && coverSrc.previewUrl) {
          restoredMeta.Cover = coverSrc.previewUrl;
        }
      }

      const restoredChapters = (freshRecord.chapters || []).map((chap, cIdx) => {
        const reparsedMatch =
          reparsedChapters.find((rc) => chap.SourceHref && rc.SourceHref === chap.SourceHref) ||
          reparsedChapters[cIdx];
        const reparsedImgParas = (reparsedMatch?.Paragraphs || []).filter((p) => p.Type === 2);
        let imgCursor = 0;

        return {
          ...chap,
          Paragraphs: chap.Paragraphs.map((para) => {
            if (para.Type !== 2) return para;
            const repImg = reparsedImgParas[imgCursor++];
            const repAsset = repImg?.AssetId ? reparsedAssets[repImg.AssetId] : undefined;
            const targetAssetId = para.AssetId || repImg?.AssetId;
            const hasRemote = Boolean(para.MediaUrl && para.MediaUrl.startsWith('http'));

            if (repAsset && targetAssetId) {
              finalAssets[targetAssetId] = {
                ...repAsset,
                id: targetAssetId,
                remoteUrl: hasRemote ? para.MediaUrl : undefined,
                status: hasRemote ? 'uploaded' : 'pending',
              };
              return {
                ...para,
                AssetId: targetAssetId,
                MediaUrl: hasRemote ? para.MediaUrl : repAsset.previewUrl || para.MediaUrl,
              };
            }
            return para;
          }),
        };
      });

      activeBookIdRef.current = freshRecord.id;
      setActiveBookId(freshRecord.id);
      setActiveFileHash(freshRecord.fileHash || '');
      setActiveFileSize(freshRecord.fileSize || freshRecord.epubBlob?.size || 0);
      setLastSubmittedAt(freshRecord.lastSubmittedAt ?? null);
      setSubmitCount(freshRecord.submitCount || 0);
      setLastEditedAt(null);

      setEpubFileName(freshRecord.fileName);
      setEpubBlob(freshRecord.epubBlob);
      setMetadata(restoredMeta);
      setChapters(restoredChapters);
      setActiveChapterId(restoredChapters[0]?.id || null);
      setMediaAssets(finalAssets);
      setTranslationStates(freshRecord.translationStates || {});
      setLastExtractedAt(freshRecord.updatedAt);
      setSubmitResult(null);
      setCurrentStep('chapters');

      const statusLabel = EPUB_STATUS_META[freshRecord.status]?.label || '已导入';
      appendLog(
        'info',
        '加载书库记录',
        `已从书库载入「${freshRecord.titleDisplay}」（当前状态：${statusLabel}），可继续处理或再次编辑提交`
      );
    },
    [appendLog, handleSaveAuthorProfile]
  );

  const stepIndex = STEPS.findIndex((s) => s.id === currentStep);
  const nextStepObj = stepIndex < STEPS.length - 1 ? STEPS[stepIndex + 1] : null;

  const translatingIdSet = useMemo(() => {
    const set = new Set<string>();
    if (activeTranslatingChapterId) set.add(activeTranslatingChapterId);
    Object.entries(translationStates).forEach(([id, st]) => {
      if (st.status === 'translating') set.add(id);
    });
    return set;
  }, [activeTranslatingChapterId, translationStates]);

  const multiBookRunningCount = useMemo(
    () =>
      Object.values(multiBookTaskStates).filter((t) => t.status === 'running').length,
    [multiBookTaskStates]
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#FBF9F5] text-[#1C1917]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#FBF9F5]/95 backdrop-blur-xs border-b border-[#E5DFD3]">
        <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Wordmark */}
          <button
            type="button"
            onClick={() => handleNavigateToStep('upload')}
            className="font-editorial text-lg font-semibold tracking-tight text-[#1C1917] whitespace-nowrap shrink-0 text-left"
          >
            EPUB 结构化工作台
          </button>

          {/* Zone 2: Clean single-line text step navigation */}
          <nav className="hidden md:flex items-center gap-5 text-sm font-medium">
            {STEPS.map((step) => {
              const active = currentStep === step.id;
              return (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => handleNavigateToStep(step.id)}
                  className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[#1E3A8A] text-[#1E3A8A] font-semibold'
                      : 'border-transparent text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  {step.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single primary action button */}
          <div className="flex items-center shrink-0">
            {nextStepObj ? (
              <button
                type="button"
                onClick={() => {
                  if (currentStep === 'chapters') handleExtractAllJson();
                  handleNavigateToStep(nextStepObj.id);
                }}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 transition-colors whitespace-nowrap shrink-0"
              >
                前往 {nextStepObj.label}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => downloadJsonObject(targetJson, targetJson.TitleEN || targetJson.TitleCN || 'book')}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 transition-colors whitespace-nowrap shrink-0"
              >
                导出 JSON
              </button>
            )}
          </div>
        </div>

        {/* Mobile horizontal step bar */}
        <div className="md:hidden border-t border-[#E5DFD3] px-4 py-2 flex items-center gap-4 overflow-x-auto text-xs">
          {STEPS.map((step) => {
            const active = currentStep === step.id;
            return (
              <button
                key={step.id}
                type="button"
                onClick={() => handleNavigateToStep(step.id)}
                className={`whitespace-nowrap shrink-0 pb-0.5 border-b ${
                  active
                    ? 'border-[#1E3A8A] text-[#1E3A8A] font-semibold'
                    : 'border-transparent text-[#57534E]'
                }`}
              >
                {step.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Workspace Sub-Toolbar (Workflow Status, Draft Status, Logs, Reset) */}
      <div className="border-b border-[#E5DFD3] bg-[#F4F0E8]/70">
        <div className="max-w-[1440px] mx-auto px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-[#57534E]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="truncate max-w-[260px] font-medium text-[#1C1917]">
              {metadata.TitleCN || metadata.TitleEN || epubFileName || '未加载书籍'}
            </span>
            {activeWorkflowStatus && (
              <>
                <span aria-hidden="true">·</span>
                <span className={`font-semibold ${EPUB_STATUS_META[activeWorkflowStatus].toneClass}`}>
                  状态：{EPUB_STATUS_META[activeWorkflowStatus].label}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">现存 {chapters.length} 章</span>
            {lastSavedAt && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                  <Save className="w-3 h-3" />
                  已本地暂存 {new Date(lastSavedAt).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-4">
            {multiBookRunningCount > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setTranslationViewMode('multi');
                    handleNavigateToStep('translate');
                  }}
                  className="inline-flex items-center gap-1.5 text-[#1E3A8A] font-medium hover:underline whitespace-nowrap shrink-0"
                  title="点击查看多书并发翻译进度"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  后台并发翻译中 ({multiBookRunningCount} 本)
                </button>
                <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
              </>
            )}
            <span
              className="font-mono tabular-nums text-[11px] text-[#78716C] whitespace-nowrap shrink-0"
              title={`当前版本 v${typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.6.0'}`}
            >
              v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.6.0'}
            </span>
            <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
            <button
              type="button"
              onClick={() => setIsLogsOpen(true)}
              className="inline-flex items-center gap-1 hover:text-[#1C1917] transition-colors whitespace-nowrap shrink-0"
            >
              <History className="w-3.5 h-3.5" />
              操作日志 ({logs.length})
            </button>
            {epubBlob && (
              <button
                type="button"
                disabled={isReparsing || isParsing}
                onClick={() => setIsReparseModalOpen(true)}
                title="直接使用本地保存的原 EPUB 文件按最新规则重新提取章节与段落"
                className="inline-flex items-center gap-1 text-[#1E3A8A] hover:underline font-medium disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {isReparsing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                {isReparsing ? '正在重新提取...' : '重新提取 EPUB'}
              </button>
            )}
            {(chapters.length > 0 || epubFileName) && (
              <button
                type="button"
                onClick={handleRequestClearDraft}
                className="inline-flex items-center gap-1 text-[#78716C] hover:text-[#B91C1C] transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                清空当前草稿
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Step Viewport */}
      <main className="flex-1 pb-20">
        {currentStep === 'upload' && (
          <StepUploadMetadata
            epubFileName={epubFileName}
            isParsing={isParsing}
            parseProgress={parseProgress}
            parseStage={parseStage}
            parseError={parseError}
            parseWarnings={parseWarnings}
            metadata={metadata}
            chaptersCount={chapters.length}
            activeBookId={activeBookId}
            activeWorkflowStatus={activeWorkflowStatus}
            bookRecords={bookRecords}
            authorProfiles={authorProfiles}
            onUploadEpub={handleUploadEpub}
            onBatchUploadEpubs={handleBatchUploadEpubs}
            batchImportStatus={batchImportStatus}
            onUpdateMetadata={handleUpdateMetadata}
            onSaveAuthorProfile={handleSaveAuthorProfile}
            onSelectLocalCover={handleSelectLocalCover}
            onLoadBookRecord={handleLoadBookRecord}
            onDeleteBookRecord={handleRequestDeleteBookRecord}
            onSendBooksToTranslateQueue={handleSendBooksToTranslateQueue}
            onRequestDeleteCover={handleRequestDeleteCover}
            onRequestDeleteCategory={handleRequestDeleteCategory}
            onDownloadBookJson={(rec) =>
              downloadJsonObject(rec.finalJson, rec.titleDisplay || 'book')
            }
            onDownloadBookEpub={(rec) => {
              if (rec.epubBlob) downloadBlobFile(rec.epubBlob, rec.fileName);
            }}
            onNextStep={() => handleNavigateToStep('chapters')}
          />
        )}

        {currentStep === 'chapters' && (
          <StepChapterManager
            chapters={chapters}
            activeChapterId={activeChapterId}
            translationStates={translationStates}
            mediaAssets={mediaAssets}
            boundaryChecks={jsonValidation.boundaryChecks}
            onSelectChapter={setActiveChapterId}
            onUpdateChapter={handleUpdateChapter}
            onAddChapter={handleAddChapter}
            onRequestDeleteChapters={handleRequestDeleteChapters}
            onRequestDeleteParagraph={handleRequestDeleteParagraph}
            onAttachParagraphImage={handleAttachParagraphImage}
            onAcknowledgeChapterBoundary={handleAcknowledgeChapterBoundary}
            onExtractAllJson={handleExtractAllJson}
            onPrevStep={() => handleNavigateToStep('upload')}
            onNextStep={() => handleNavigateToStep('translate')}
          />
        )}

        {currentStep === 'translate' && (
          <StepTranslationStudio
            chapters={chapters}
            translationStates={translationStates}
            llmConfig={llmConfig}
            bookContext={{
              titleCN: metadata.TitleCN,
              titleEN: metadata.TitleEN,
              author: metadata.Author,
            }}
            isQueueRunning={isQueueRunning}
            activeTranslatingChapterId={activeTranslatingChapterId}
            onUpdateLlmConfig={handleUpdateLlmConfig}
            onStartOrContinueQueue={handleStartOrContinueQueue}
            onStopQueue={handleStopQueue}
            onTranslateSingleChapter={handleTranslateSingleChapter}
            onCancelSingleChapter={handleCancelSingleChapter}
            onRequestDeleteChapters={handleRequestDeleteChapters}
            onUpdateSentenceTranslation={handleUpdateSentenceTranslation}
            onLog={appendLog}
            translationViewMode={translationViewMode}
            onChangeTranslationViewMode={setTranslationViewMode}
            bookRecords={bookRecords}
            activeBookId={activeBookId}
            multiBookSelectedIds={multiBookSelectedIds}
            multiBookConcurrency={multiBookConcurrency}
            isMultiBookRunning={isMultiBookRunning}
            multiBookTaskStates={multiBookTaskStates}
            onToggleMultiBookSelect={handleToggleMultiBookSelect}
            onSelectMultiBooks={handleSelectMultiBooks}
            onChangeMultiBookConcurrency={handleChangeMultiBookConcurrency}
            onStartMultiBookQueue={handleStartMultiBookQueue}
            onStopMultiBookQueue={handleStopMultiBookQueue}
            onCancelSingleBookInQueue={handleCancelSingleBookInQueue}
            onRetrySingleBookInQueue={handleRetrySingleBookInQueue}
            onLoadBookRecord={handleLoadBookRecord}
            translationDiagnostics={translationDiagnostics}
            onResetTranslationDiagnostics={handleResetTranslationDiagnostics}
            onClearTranslationErrors={handleClearTranslationErrors}
            onPrevStep={() => handleNavigateToStep('chapters')}
            onNextStep={() => handleNavigateToStep('media')}
          />
        )}

        {currentStep === 'media' && (
          <StepMediaUpload
            metadata={metadata}
            chapters={chapters}
            mediaAssets={mediaAssets}
            uploadConfig={uploadConfig}
            isBatchUploading={isBatchUploading}
            onUpdateUploadConfig={handleUpdateUploadConfig}
            onSelectLocalCover={(file) => {
              void handleReplaceAndUploadCover(file);
            }}
            onSelectLocalParagraphImage={(chapterId, paragraphId, file) => {
              void handleReplaceAndUploadParagraphImage(chapterId, paragraphId, file);
            }}
            onUploadSingleAsset={handleUploadSingleAsset}
            onUploadAllPending={handleUploadAllPending}
            onRetryFailedUploads={handleRetryFailedUploads}
            onUpdateDirectUrl={handleUpdateDirectMediaUrl}
            onDeleteMediaItem={handleRequestDeleteMediaItem}
            onBatchDeleteMediaItems={handleRequestBatchDeleteMediaItems}
            onPrevStep={() => handleNavigateToStep('translate')}
            onNextStep={() => handleNavigateToStep('preview')}
          />
        )}

        {currentStep === 'preview' && (
          <StepPreviewReader
            targetJson={targetJson}
            chapters={chapters}
            activeChapterId={activeChapterId}
            epubBlob={epubBlob}
            onSelectChapter={setActiveChapterId}
            onRenameChapter={handleRenameChapter}
            onReorderChapter={handleReorderChapter}
            onAddChapter={handleAddChapter}
            onRequestDeleteChapters={handleRequestDeleteChapters}
            onUpdateSentence={handleUpdatePreviewSentence}
            onDeleteSentence={handleRequestDeleteSentence}
            onMergeSentenceWithPrevious={handleMergePreviewSentenceWithPrevious}
            onAddSentence={handleAddPreviewSentence}
            onUpdateParagraphMediaUrl={(chapterId, paragraphId, url) =>
              handleUpdateDirectMediaUrl(
                { type: 'paragraph', chapterId, paragraphId },
                url
              )
            }
            onDeleteParagraph={handleRequestDeleteParagraph}
            onAddParagraph={handleAddPreviewParagraph}
            onPrevStep={() => handleNavigateToStep('media')}
            onNextStep={() => handleNavigateToStep('submit')}
          />
        )}

        {currentStep === 'submit' && (
          <StepSubmitCenter
            targetJson={targetJson}
            validation={jsonValidation}
            submitConfig={submitConfig}
            isSubmitting={isSubmitting}
            submitStageText={submitStageText}
            pendingImageCount={pendingSubmitImageCount}
            hasUploadEndpoint={Boolean(
              uploadConfig.endpointUrl.trim() || uploadConfig.coverEndpointUrl?.trim()
            )}
            compressToWebp={uploadConfig.compressToWebp !== false}
            submitResult={submitResult}
            hasOriginalEpub={Boolean(epubBlob)}
            activeWorkflowStatus={activeWorkflowStatus}
            submitCount={submitCount}
            lastSubmittedAt={lastSubmittedAt}
            onUpdateSubmitConfig={handleUpdateSubmitConfig}
            onSubmitFinalJson={handleSubmitFinalJson}
            onDownloadCurrentJson={() =>
              downloadJsonObject(targetJson, targetJson.TitleEN || targetJson.TitleCN || 'book')
            }
            onDownloadCurrentEpub={() => {
              if (epubBlob) downloadBlobFile(epubBlob, epubFileName || 'book.epub');
            }}
            onGoToMediaStep={() => handleNavigateToStep('media')}
            onGoToArchives={() => handleNavigateToStep('upload')}
            onPrevStep={() => handleNavigateToStep('preview')}
          />
        )}
      </main>

      {/* Modals, Undo Toast & Logs Drawer */}
      <DeleteConfirmModal
        pendingAction={pendingDelete}
        chapters={chapters}
        translatingChapterIds={translatingIdSet}
        onConfirm={() => {
          void handleConfirmPendingDelete();
        }}
        onCancel={() => setPendingDelete(null)}
      />

      <DuplicateEpubModal
        pendingFile={pendingDuplicate?.file || null}
        existingRecord={pendingDuplicate?.existing || null}
        isSameHash={Boolean(pendingDuplicate?.isSameHash)}
        onOverwrite={() => {
          if (!pendingDuplicate) return;
          const { file, fileHash, existing } = pendingDuplicate;
          setPendingDuplicate(null);
          void executeEpubParseAndLoad(file, fileHash, existing.id);
        }}
        onLoadExisting={() => {
          if (!pendingDuplicate) return;
          const { existing } = pendingDuplicate;
          setPendingDuplicate(null);
          void handleLoadBookRecord(existing);
        }}
        onCancel={() => {
          if (pendingDuplicate) {
            appendLog(
              'info',
              '重复上传取消',
              `已取消重复上传「${pendingDuplicate.file.name}」，保留原书库记录`
            );
          }
          setPendingDuplicate(null);
        }}
      />

      <UndoToast
        snapshot={undoSnapshot}
        onUndo={handleUndoDelete}
        onDismiss={() => setUndoSnapshot(null)}
      />

      <ReparseEpubModal
        isOpen={isReparseModalOpen}
        fileName={epubFileName || metadata.TitleEN || metadata.TitleCN || '当前书籍'}
        currentChapterCount={chapters.length}
        translatedSentenceCount={chapters.reduce(
          (sum, c) =>
            sum +
            c.Paragraphs.reduce(
              (pSum, p) =>
                pSum +
                (p.Type === 1
                  ? p.Sentences.filter((s) => s.Translation.trim().length > 0).length
                  : 0),
              0
            ),
          0
        )}
        isReparsing={isReparsing}
        onConfirm={(opts) => {
          void handleConfirmReparseEpub(opts);
        }}
        onCancel={() => setIsReparseModalOpen(false)}
      />

      <OperationLogsDrawer
        isOpen={isLogsOpen}
        logs={logs}
        onClose={() => setIsLogsOpen(false)}
        onClearLogs={() => setLogs([])}
      />
    </div>
  );
}
