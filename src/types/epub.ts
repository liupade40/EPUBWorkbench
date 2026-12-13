export type ParagraphType = 1 | 2 | 3 | 4;

export interface TargetSentenceJson {
  Text: string;
  Translation: string;
}

export interface TargetParagraphJson {
  Type: ParagraphType;
  MediaUrl: string;
  Sentences: TargetSentenceJson[];
}

export interface TargetChapterJson {
  Name: string;
  Paragraphs: TargetParagraphJson[];
}

export interface TargetBookJson {
  TitleCN: string;
  TitleEN: string;
  Author: string;
  Description: string;
  Cover: string;
  Level: string;
  Lexile: number;
  AuthorIntroduction: string;
  BackgroundColor: string;
  Chapters: TargetChapterJson[];
  Category: string[];
}

export interface BookMetadata {
  TitleCN: string;
  TitleEN: string;
  Author: string;
  Description: string;
  Cover: string;
  CoverAssetId?: string;
  Level: string;
  Lexile: number | null;
  AuthorIntroduction: string;
  BackgroundColor: string;
  Category: string[];
}

export interface WorkspaceParagraph {
  id: string;
  Type: ParagraphType;
  MediaUrl: string;
  AssetId?: string;
  RawText: string;
  Sentences: TargetSentenceJson[];
}

export interface WorkspaceChapter {
  id: string;
  Name: string;
  SourceHref?: string;
  SourceStartText?: string;
  SourceEndText?: string;
  SourceStartCompact?: string;
  SourceEndCompact?: string;
  Paragraphs: WorkspaceParagraph[];
}

export type MediaUploadStatus = 'pending' | 'uploading' | 'uploaded' | 'error';

export interface MediaAssetRecord {
  id: string;
  fileName: string;
  mimeType: string;
  zipPath?: string;
  blob: Blob;
  previewUrl?: string;
  remoteUrl?: string;
  status: MediaUploadStatus;
  error?: string;
  size: number;
  isCover?: boolean;
}

export type ChapterTranslationStatus =
  | 'idle'
  | 'translating'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ChapterTranslationFailureDetail {
  tier: TranslationDegradeTier;
  batchSentenceCount: number;
  category: TranslationErrorCategory;
  errorMessage: string;
  requestInput: string;
  rawOutput: string;
  timestamp: number;
}

export interface ChapterTranslationState {
  status: ChapterTranslationStatus;
  error?: string;
  updatedAt?: number;
  translatedSentences: number;
  totalSentences: number;
  activeTier?: TranslationDegradeTier;
  activeRetryCount?: number;
  lastFailureDetail?: ChapterTranslationFailureDetail;
}

export interface AuthorProfileRecord {
  id: string;
  author: string;
  authorIntroduction: string;
  updatedAt: number;
}

export interface PreviewPreferences {
  rangeMode: 'all' | 'head_tail';
  edgeParagraphCount: number;
  readingLang: 'bilingual' | 'en' | 'cn';
  showOriginalEpub?: boolean;
}

export type PendingDeleteAction =
  | { kind: 'chapters'; chapterIds: string[] }
  | {
      kind: 'media_cover';
      sourceLabel: string;
      previewUrl?: string;
    }
    | {
      kind: 'media_paragraph';
      chapterId: string;
      paragraphId: string;
      label: string;
      previewUrl?: string;
    }
  | {
      kind: 'media_batch';
      includeCover: boolean;
      coverLabel?: string;
      coverPreviewUrl?: string;
      paragraphTargets: Array<{
        chapterId: string;
        paragraphId: string;
        label: string;
        previewUrl?: string;
      }>;
    }
  | {
      kind: 'paragraph';
      chapterId: string;
      paragraphId: string;
      paragraphIndex: number;
      chapterName: string;
      paragraphType: ParagraphType;
      previewText: string;
    }
  | {
      kind: 'sentence';
      chapterId: string;
      paragraphId: string;
      sentenceIndex: number;
      chapterName: string;
      paragraphIndex: number;
      textPreview: string;
      translationPreview: string;
    }
  | {
      kind: 'book_record';
      bookId: string;
      titleDisplay: string;
      fileName: string;
    }
  | {
      kind: 'category';
      index: number;
      value: string;
    }
  | {
      kind: 'clear_draft';
      bookTitle: string;
      chaptersCount: number;
    };

export type UndoDeleteSnapshot =
  | {
      snapshotId: string;
      kind: 'chapters';
      label: string;
      chapters: Array<{
        chapter: WorkspaceChapter;
        originalIndex: number;
        translationState?: ChapterTranslationState;
      }>;
      deletedAt: number;
      expiresAt: number;
    }
  | {
      snapshotId: string;
      kind: 'media_cover';
      label: string;
      prevCover: string;
      prevCoverAssetId?: string;
      prevAsset?: MediaAssetRecord;
      deletedAt: number;
      expiresAt: number;
    }
  | {
      snapshotId: string;
      kind: 'media_batch';
      label: string;
      coverSnapshot?: {
        prevCover: string;
        prevCoverAssetId?: string;
      };
      removedParagraphs: Array<{
        chapterId: string;
        originalIndex: number;
        paragraph: WorkspaceParagraph;
        prevTranslationState?: ChapterTranslationState;
        prevBoundary?: Pick<
          WorkspaceChapter,
          'SourceStartText' | 'SourceEndText' | 'SourceStartCompact' | 'SourceEndCompact'
        >;
      }>;
      restoredAssets: Record<string, MediaAssetRecord>;
      deletedAt: number;
      expiresAt: number;
    }
  | {
      snapshotId: string;
      kind: 'paragraph';
      label: string;
      chapterId: string;
      originalIndex: number;
      paragraph: WorkspaceParagraph;
      prevTranslationState?: ChapterTranslationState;
      prevBoundary?: Pick<
        WorkspaceChapter,
        'SourceStartText' | 'SourceEndText' | 'SourceStartCompact' | 'SourceEndCompact'
      >;
      prevAsset?: MediaAssetRecord;
      deletedAt: number;
      expiresAt: number;
    }
  | {
      snapshotId: string;
      kind: 'sentence';
      label: string;
      chapterId: string;
      paragraphId: string;
      originalIndex: number;
      sentence: TargetSentenceJson;
      prevRawText: string;
      prevTranslationState?: ChapterTranslationState;
      prevBoundary?: Pick<
        WorkspaceChapter,
        'SourceStartText' | 'SourceEndText' | 'SourceStartCompact' | 'SourceEndCompact'
      >;
      deletedAt: number;
      expiresAt: number;
    }
  | {
      snapshotId: string;
      kind: 'book_record';
      label: string;
      record: EpubLibraryRecord;
      wasActive: boolean;
      deletedAt: number;
      expiresAt: number;
    }
  | {
      snapshotId: string;
      kind: 'category';
      label: string;
      prevCategories: string[];
      deletedAt: number;
      expiresAt: number;
    }
  | {
      snapshotId: string;
      kind: 'clear_draft';
      label: string;
      draftState: {
        activeBookId: string | null;
        activeFileHash: string;
        activeFileSize: number;
        lastEditedAt: number | null;
        lastSubmittedAt: number | null;
        submitCount: number;
        epubFileName: string;
        epubBlob?: Blob;
        metadata: BookMetadata;
        chapters: WorkspaceChapter[];
        activeChapterId: string | null;
        mediaAssets: Record<string, MediaAssetRecord>;
        translationStates: Record<string, ChapterTranslationState>;
        currentStep: PipelineStep;
        lastExtractedAt: number | null;
      };
      deletedAt: number;
      expiresAt: number;
    };

export type TranslationBatchStrategy = 'output_80_percent' | 'sentence_count';
export type ThinkingProtocol = 'none' | 'enable_thinking' | 'reasoning_effort' | 'thinking_type';
export type ThinkingEffort = 'low' | 'medium' | 'high';
export type ResponseFormatMode = 'json_schema' | 'json_object' | 'none';

export type TranslationDegradeTier = 1 | 2 | 3;

export type TranslationErrorCategory =
  | 'timeout'
  | 'json_format'
  | 'count_mismatch'
  | 'http_error'
  | 'network'
  | 'unknown';

export interface TranslationTierMetric {
  sent: number;
  success: number;
  failed: number;
}

export interface TranslationErrorRecord {
  id: string;
  timestamp: number;
  bookTitle: string;
  chapterId: string;
  chapterName: string;
  tier: TranslationDegradeTier;
  tierLabel: string;
  attemptIndex: number;
  maxAttemptsInTier: number;
  batchSentenceCount: number;
  category: TranslationErrorCategory;
  errorMessage: string;
  requestInput: string;
  rawOutput: string;
  isFinalStop: boolean;
}

export interface TranslationDiagnosticsState {
  tiers: Record<TranslationDegradeTier, TranslationTierMetric>;
  errors: TranslationErrorRecord[];
  updatedAt: number;
}

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  timeoutMs: number;
  systemPrompt: string;
  batchStrategy: TranslationBatchStrategy;
  maxOutputTokens: number;
  outputBudgetPercent?: number;
  sentencesPerBatch: number;
  sendMaxTokens?: boolean;
  responseFormatMode?: ResponseFormatMode;
  enableThinking?: boolean;
  thinkingProtocol?: ThinkingProtocol;
  thinkingEffort?: ThinkingEffort;
  thinkingBudget?: number;
}

export interface UploadApiConfig {
  endpointUrl: string;
  coverEndpointUrl?: string;
  method: 'POST' | 'PUT';
  fieldName: string;
  responseUrlPath: string;
  headersJson: string;
  timeoutMs: number;
  compressToWebp?: boolean;
  webpQuality?: number;
  webpMaxDimension?: number;
}

export interface SubmitApiConfig {
  endpointUrl: string;
  method: 'POST' | 'PUT' | 'PATCH';
  headersJson: string;
  timeoutMs: number;
}

export type PipelineStep =
  | 'upload'
  | 'chapters'
  | 'translate'
  | 'media'
  | 'preview'
  | 'submit';

export interface OperationLog {
  id: string;
  timestamp: number;
  level: 'info' | 'success' | 'warning' | 'error';
  stage: string;
  message: string;
}

export type MultiBookTaskStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MultiBookTaskState {
  bookId: string;
  status: MultiBookTaskStatus;
  currentChapterId?: string;
  currentChapterName?: string;
  completedChapters: number;
  totalChapters: number;
  translatedSentences: number;
  totalSentences: number;
  error?: string;
  updatedAt: number;
}

export type EpubWorkflowStatus =
  | 'parsed'
  | 'structuring'
  | 'translating'
  | 'media_pending'
  | 'ready_to_submit'
  | 'completed'
  | 'completed_modified';

export interface BookArchiveRecord {
  id: string;
  savedAt: number;
  epubFileName: string;
  epubBlob?: Blob;
  titleDisplay: string;
  chaptersCount: number;
  finalJson: TargetBookJson;
  submitUrl: string;
  submitResponsePreview: string;
  metadata: BookMetadata;
  chapters: WorkspaceChapter[];
  translationStates: Record<string, ChapterTranslationState>;
}

export interface EpubLibraryRecord {
  id: string;
  fileName: string;
  fileSize: number;
  fileHash: string;
  epubBlob?: Blob;
  titleDisplay: string;
  authorDisplay: string;
  chaptersCount: number;
  totalSentences: number;
  translatedSentences: number;
  pendingMediaCount: number;
  status: EpubWorkflowStatus;
  createdAt: number;
  updatedAt: number;
  lastSubmittedAt?: number;
  submitCount: number;
  submitUrl?: string;
  submitResponsePreview?: string;
  finalJson: TargetBookJson;
  metadata: BookMetadata;
  chapters: WorkspaceChapter[];
  translationStates: Record<string, ChapterTranslationState>;
}

export interface WorkspaceDraftRecord {
  id: 'current';
  updatedAt: number;
  activeBookId?: string | null;
  activeFileHash?: string;
  activeFileSize?: number;
  lastEditedAt?: number | null;
  lastSubmittedAt?: number | null;
  submitCount?: number;
  epubFileName: string;
  epubBlob?: Blob;
  metadata: BookMetadata;
  chapters: WorkspaceChapter[];
  activeChapterId: string | null;
  translationStates: Record<string, ChapterTranslationState>;
  currentStep: PipelineStep;
  lastExtractedAt: number | null;
}
