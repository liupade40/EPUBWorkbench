import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SkipForward,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  ChapterTranslationState,
  EpubLibraryRecord,
  LlmConfig,
  MultiBookTaskState,
  OperationLog,
  ResponseFormatMode,
  ThinkingEffort,
  ThinkingProtocol,
  TranslationBatchStrategy,
  TranslationDegradeTier,
  TranslationDiagnosticsState,
  TranslationErrorCategory,
  WorkspaceChapter,
} from '../types/epub';
import {
  buildChapterTranslationBatches,
  computeTranslationDegradeTiers,
  countChapterWords,
  EPUB_STATUS_META,
  MIN_TRANSLATION_BATCH_SENTENCES,
} from '../utils/jsonTransform';
import {
  isLocalOrLanUrl,
  LlmTestDebugDetail,
  LlmTestError,
  LlmTestResult,
  testLlmConnection,
} from '../utils/apiClients';
import { loadApiConfigCollapsed, saveApiConfigCollapsed } from '../utils/storage';

const ERROR_CATEGORY_LABELS: Record<TranslationErrorCategory, string> = {
  timeout: '请求超时',
  json_format: 'JSON 格式错误',
  count_mismatch: '返回句数不匹配',
  http_error: '接口状态错误',
  network: '网络连接异常',
  unknown: '其他错误',
};

const RESPONSE_FORMAT_LABELS: Record<ResponseFormatMode, string> = {
  json_schema: 'JSON Schema (strict)',
  json_object: 'JSON Object',
  none: '关闭 (仅靠提示词)',
};

interface StepTranslationStudioProps {
  chapters: WorkspaceChapter[];
  translationStates: Record<string, ChapterTranslationState>;
  llmConfig: LlmConfig;
  bookContext?: {
    titleCN?: string;
    titleEN?: string;
    author?: string;
  };
  isQueueRunning: boolean;
  activeTranslatingChapterId: string | null;
  onUpdateLlmConfig: (next: LlmConfig) => void;
  onStartOrContinueQueue: (options?: { skipFailed?: boolean }) => void;
  onStopQueue: () => void;
  onTranslateSingleChapter: (chapterId: string) => void;
  onCancelSingleChapter: (chapterId: string) => void;
  onRequestDeleteChapters: (chapterIds: string[]) => void;
  onUpdateSentenceTranslation: (
    chapterId: string,
    paragraphId: string,
    sentenceIndex: number,
    translation: string
  ) => void;
  onLog?: (level: OperationLog['level'], stage: string, message: string) => void;
  // Multi-book concurrent translation props
  translationViewMode: 'single' | 'multi';
  onChangeTranslationViewMode: (mode: 'single' | 'multi') => void;
  bookRecords: EpubLibraryRecord[];
  activeBookId: string | null;
  multiBookSelectedIds: string[];
  multiBookConcurrency: number;
  isMultiBookRunning: boolean;
  multiBookTaskStates: Record<string, MultiBookTaskState>;
  onToggleMultiBookSelect: (bookId: string) => void;
  onSelectMultiBooks: (bookIds: string[]) => void;
  onChangeMultiBookConcurrency: (concurrency: number) => void;
  onStartMultiBookQueue: (overrideBookIds?: string[]) => void;
  onStopMultiBookQueue: () => void;
  onCancelSingleBookInQueue: (bookId: string) => void;
  onRetrySingleBookInQueue: (bookId: string) => void;
  onLoadBookRecord: (record: EpubLibraryRecord) => void;
  // Degradation tier statistics & error diagnostics
  translationDiagnostics: TranslationDiagnosticsState;
  onResetTranslationDiagnostics: () => void;
  onClearTranslationErrors: () => void;
  onPrevStep: () => void;
  onNextStep: () => void;
}

export const StepTranslationStudio: React.FC<StepTranslationStudioProps> = ({
  chapters,
  translationStates,
  llmConfig,
  bookContext,
  isQueueRunning,
  activeTranslatingChapterId,
  onUpdateLlmConfig,
  onStartOrContinueQueue,
  onStopQueue,
  onTranslateSingleChapter,
  onCancelSingleChapter,
  onRequestDeleteChapters,
  onUpdateSentenceTranslation,
  onLog,
  translationViewMode,
  onChangeTranslationViewMode,
  bookRecords,
  activeBookId,
  multiBookSelectedIds,
  multiBookConcurrency,
  isMultiBookRunning,
  multiBookTaskStates,
  onToggleMultiBookSelect,
  onSelectMultiBooks,
  onChangeMultiBookConcurrency,
  onStartMultiBookQueue,
  onStopMultiBookQueue,
  onCancelSingleBookInQueue,
  onRetrySingleBookInQueue,
  onLoadBookRecord,
  translationDiagnostics,
  onResetTranslationDiagnostics,
  onClearTranslationErrors,
  onPrevStep,
  onNextStep,
}) => {
  const [showApiKey, setShowApiKey] = useState(false);
  const [previewChapterId, setPreviewChapterId] = useState<string | null>(
    chapters[0]?.id || null
  );
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);
  const [isConfigCollapsed, setIsConfigCollapsed] = useState(() =>
    loadApiConfigCollapsed('llm')
  );
  const [isTestingLlm, setIsTestingLlm] = useState(false);
  const [configWarning, setConfigWarning] = useState<string | null>(null);
  const [isDiagnosticsOpen, setIsDiagnosticsOpen] = useState(false);
  const [showErrorRecords, setShowErrorRecords] = useState(false);
  const [expandedErrorIds, setExpandedErrorIds] = useState<Set<string>>(() => new Set());
  const [expandedChapterFailureIds, setExpandedChapterFailureIds] = useState<Set<string>>(
    () => new Set()
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const thinkingBudgetInputRef = useRef<HTMLInputElement | null>(null);

  const handleToggleDiagnosticsPanel = () => {
    setIsDiagnosticsOpen((prev) => {
      const next = !prev;
      if (next && translationDiagnostics.errors.length > 0) {
        setShowErrorRecords(true);
      }
      return next;
    });
  };

  const degradeTiers = useMemo(() => computeTranslationDegradeTiers(llmConfig), [llmConfig]);

  const diagnosticsSummary = useMemo(() => {
    const t1 = translationDiagnostics.tiers[1] || { sent: 0, success: 0, failed: 0 };
    const t2 = translationDiagnostics.tiers[2] || { sent: 0, success: 0, failed: 0 };
    const t3 = translationDiagnostics.tiers[3] || { sent: 0, success: 0, failed: 0 };
    const totalSent = t1.sent + t2.sent + t3.sent;
    const totalSuccess = t1.success + t2.success + t3.success;
    const totalFailed = t1.failed + t2.failed + t3.failed;
    const categoryCounts: Record<TranslationErrorCategory, number> = {
      timeout: 0,
      json_format: 0,
      count_mismatch: 0,
      http_error: 0,
      network: 0,
      unknown: 0,
    };
    for (const err of translationDiagnostics.errors) {
      categoryCounts[err.category] = (categoryCounts[err.category] || 0) + 1;
    }
    return {
      totalSent,
      totalSuccess,
      totalFailed,
      categoryCounts,
    };
  }, [translationDiagnostics]);

  const handleCopyText = (key: string, text: string) => {
    if (!navigator.clipboard) return;
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedKey(key);
        setTimeout(() => {
          setCopiedKey((curr) => (curr === key ? null : curr));
        }, 1800);
      })
      .catch(() => {});
  };

  const handleCopyDiagnosticsReport = () => {
    const isSentenceMode = llmConfig.batchStrategy === 'sentence_count';
    const lines: string[] = [
      '=== 翻译三级降级统计与报错摘要 ===',
      `模型：${llmConfig.model || '未配置'} | 策略：${
        isSentenceMode
          ? `按固定句数 (${Math.max(10, llmConfig.sentencesPerBatch || 50)} 句/批)`
          : `按输出预算 (${llmConfig.maxOutputTokens || 32768} tokens × ${Math.min(95, Math.max(50, Number(llmConfig.outputBudgetPercent) || 85))}%)`
      } | 输出结构：${llmConfig.responseFormatMode || 'json_schema'}`,
      '',
      '【三级发送统计】',
    ];
    for (const spec of degradeTiers) {
      const m = translationDiagnostics.tiers[spec.tier] || { sent: 0, success: 0, failed: 0 };
      const okRate = m.sent > 0 ? ((m.success / m.sent) * 100).toFixed(1) : '0.0';
      const failRate = m.sent > 0 ? ((m.failed / m.sent) * 100).toFixed(1) : '0.0';
      const quota = isSentenceMode
        ? `${spec.sentencesPerBatch} 句/批`
        : `${spec.tokenBudget.toLocaleString()} tokens/批 (${spec.scalePercent}%)`;
      lines.push(
        `- ${spec.shortName} [${quota}]：发送 ${m.sent} 次 | 成功 ${m.success} 次 (${okRate}%) | 失败 ${m.failed} 次 (${failRate}%)`
      );
    }
    if (translationDiagnostics.errors.length > 0) {
      lines.push('', `【最近报错记录（共 ${translationDiagnostics.errors.length} 条）】`);
      translationDiagnostics.errors.slice(0, 30).forEach((err, idx) => {
        const timeStr = new Date(err.timestamp).toLocaleString();
        const attemptStr =
          err.attemptIndex === 1
            ? '首次'
            : `重试 ${err.attemptIndex - 1}/${err.maxAttemptsInTier - 1}`;
        lines.push(
          `${idx + 1}. [${timeStr}] 《${err.bookTitle}》${err.chapterName} | ${err.tierLabel} | ${attemptStr} | ${err.batchSentenceCount} 句 | ${ERROR_CATEGORY_LABELS[err.category]}${err.isFinalStop ? ' [停止翻译]' : ''}\n   错误：${err.errorMessage}`
        );
      });
    }
    handleCopyText('diagnostics_report', lines.join('\n'));
  };
  const isLocalLlmUrl = useMemo(() => isLocalOrLanUrl(llmConfig.baseUrl), [llmConfig.baseUrl]);
  const missingLlmFields = useMemo(() => {
    const missing: string[] = [];
    if (!llmConfig.baseUrl.trim()) missing.push('API Base URL');
    if (!llmConfig.model.trim()) missing.push('模型名称');
    if (!isLocalLlmUrl && !llmConfig.apiKey.trim()) missing.push('API Key');
    return missing;
  }, [llmConfig.baseUrl, llmConfig.model, llmConfig.apiKey, isLocalLlmUrl]);

  useEffect(() => {
    if (activeTranslatingChapterId) {
      setPreviewChapterId(activeTranslatingChapterId);
    }
  }, [activeTranslatingChapterId]);

  useEffect(() => {
    if (missingLlmFields.length === 0 && configWarning) {
      setConfigWarning(null);
    }
  }, [missingLlmFields, configWarning]);

  const ensureLlmConfigReady = (): boolean => {
    if (missingLlmFields.length === 0) {
      setConfigWarning(null);
      return true;
    }
    setIsConfigCollapsed(false);
    saveApiConfigCollapsed('llm', false);
    setConfigWarning(
      `请先填写 ${missingLlmFields.join('、')} 后再执行大模型测试或翻译。`
    );
    return false;
  };

  const [llmTestOutcome, setLlmTestOutcome] = useState<{
    ok: boolean;
    result?: LlmTestResult;
    error?: string;
    debug?: LlmTestDebugDetail;
    testedAt: number;
  } | null>(null);
  const [isLlmTestCollapsed, setIsLlmTestCollapsed] = useState(false);
  const [showLlmTestDebug, setShowLlmTestDebug] = useState(false);
  const testAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      testAbortRef.current?.abort();
      testAbortRef.current = null;
    };
  }, []);

  const handleTestLlm = async () => {
    if (isTestingLlm) {
      testAbortRef.current?.abort();
      testAbortRef.current = null;
      setIsTestingLlm(false);
      return;
    }
    if (!ensureLlmConfigReady()) return;

    const controller = new AbortController();
    testAbortRef.current = controller;
    setIsTestingLlm(true);
    setLlmTestOutcome(null);
    setIsLlmTestCollapsed(false);
    setShowLlmTestDebug(false);
    const reqModeLabel = RESPONSE_FORMAT_LABELS[llmConfig.responseFormatMode ?? 'json_schema'];
    onLog?.('info', '模型测试', `开始测试大模型接口：${llmConfig.model}（输出结构：${reqModeLabel}）`);

    try {
      const result = await testLlmConnection(llmConfig, controller.signal, bookContext);
      setLlmTestOutcome({
        ok: true,
        result,
        testedAt: Date.now(),
      });
      const modeSummary =
        result.appliedResponseFormatMode === result.requestedResponseFormatMode
          ? RESPONSE_FORMAT_LABELS[result.appliedResponseFormatMode]
          : `${RESPONSE_FORMAT_LABELS[result.requestedResponseFormatMode]} → 回退至 ${RESPONSE_FORMAT_LABELS[result.appliedResponseFormatMode]}`;
      onLog?.(
        'success',
        '模型测试',
        `大模型「${result.model}」测试通过（耗时 ${result.latencyMs}ms · 输出结构：${modeSummary}）`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        onLog?.('warning', '模型测试', '已取消大模型测试');
      } else {
        const msg = err instanceof Error ? err.message : '大模型测试失败';
        const debug = err instanceof LlmTestError ? err.debug : undefined;
        setLlmTestOutcome({
          ok: false,
          error: msg,
          debug,
          testedAt: Date.now(),
        });
        if (debug) {
          setShowLlmTestDebug(true);
        }
        onLog?.('error', '模型测试', msg);
      }
    } finally {
      if (testAbortRef.current === controller) {
        testAbortRef.current = null;
      }
      setIsTestingLlm(false);
    }
  };

  const stats = useMemo(() => {
    let completedChapters = 0;
    let failedChapters = 0;
    let pendingChapters = 0;
    let totalSentences = 0;
    let translatedSentences = 0;
    let totalWords = 0;

    for (const c of chapters) {
      const st = translationStates[c.id];
      totalWords += countChapterWords(c);
      const chapTotal = c.Paragraphs.reduce(
        (sum, p) => sum + (p.Type === 1 ? p.Sentences.filter((s) => s.Text.trim()).length : 0),
        0
      );
      const chapDone = c.Paragraphs.reduce(
        (sum, p) =>
          sum +
          (p.Type === 1
            ? p.Sentences.filter((s) => s.Text.trim() && s.Translation.trim()).length
            : 0),
        0
      );

      totalSentences += chapTotal;
      translatedSentences += chapDone;

      if (st?.status === 'completed' || (chapTotal > 0 && chapDone === chapTotal)) {
        completedChapters++;
      } else if (st?.status === 'failed') {
        failedChapters++;
      } else {
        pendingChapters++;
      }
    }

    const percent =
      chapters.length === 0
        ? 0
        : totalSentences > 0
          ? Math.round((translatedSentences / totalSentences) * 100)
          : Math.round((completedChapters / chapters.length) * 100);

    return {
      completedChapters,
      failedChapters,
      pendingChapters,
      totalSentences,
      translatedSentences,
      totalWords,
      percent,
    };
  }, [chapters, translationStates]);

  const previewChapter = useMemo(
    () => chapters.find((c) => c.id === previewChapterId) || chapters[0] || null,
    [chapters, previewChapterId]
  );

  const hasRemaining = stats.completedChapters < chapters.length;
  const hasCompletedAny = stats.completedChapters > 0;

  const multiBookStats = useMemo(() => {
    let runningCount = 0;
    let queuedCount = 0;
    let completedCount = 0;
    let failedCount = 0;
    const failedBookIds: string[] = [];
    for (const rec of bookRecords) {
      const task = multiBookTaskStates[rec.id];
      if (!task) continue;
      if (task.status === 'running') runningCount++;
      else if (task.status === 'queued') queuedCount++;
      else if (task.status === 'completed') completedCount++;
      else if (task.status === 'failed') {
        failedCount++;
        failedBookIds.push(rec.id);
      }
    }
    const untranslatedIds = bookRecords
      .filter((r) => r.totalSentences > 0 && r.translatedSentences < r.totalSentences)
      .map((r) => r.id);

    const selectedBooks = bookRecords.filter((r) => multiBookSelectedIds.includes(r.id));
    const selectedTotalSentences = selectedBooks.reduce((s, b) => s + (b.totalSentences || 0), 0);
    const selectedDoneSentences = selectedBooks.reduce(
      (s, b) => s + (b.translatedSentences || 0),
      0
    );
    const selectedPercent =
      selectedTotalSentences > 0
        ? Math.round((selectedDoneSentences / selectedTotalSentences) * 100)
        : 0;

    return {
      runningCount,
      queuedCount,
      completedCount,
      failedCount,
      failedBookIds,
      untranslatedIds,
      selectedTotalSentences,
      selectedDoneSentences,
      selectedPercent,
    };
  }, [bookRecords, multiBookTaskStates, multiBookSelectedIds]);

  return (
    <div className="max-w-[1440px] mx-auto px-6 py-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD3] pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-[#57534E]">步骤 03 / 大模型逐章翻译与译后预览</p>
          <h1 className="text-2xl font-semibold text-[#1C1917] mt-0.5">
            OpenAI 协议配置、逐章续译与单章重译
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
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
            下一步：图片上传回填
          </button>
        </div>
      </div>

      {/* LLM Configuration Card */}
      <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-5 space-y-4">
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            !isConfigCollapsed || llmTestOutcome ? 'border-b border-[#E5DFD3] pb-3' : ''
          }`}
        >
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <h2 className="text-sm font-semibold text-[#1C1917]">大模型接口配置（OpenAI 兼容协议）</h2>
            {isConfigCollapsed && (
              <>
                <span className="text-xs font-mono text-[#57534E] truncate max-w-[420px]">
                  {llmConfig.model || '未指定模型'} · 温度 {llmConfig.temperature} ·{' '}
                  {llmConfig.enableThinking
                    ? '思考开启'
                    : (llmConfig.thinkingProtocol || 'none') === 'none'
                      ? '思考跟随模型默认'
                      : '思考强制关闭'}
                </span>
                {missingLlmFields.length > 0 && (
                  <span className="text-xs font-medium text-[#B45309] whitespace-nowrap shrink-0">
                    未填 {missingLlmFields.join('/')}（请展开配置）
                  </span>
                )}
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleTestLlm}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                isTestingLlm
                  ? 'text-[#B45309] bg-[#B45309]/5 border-[#B45309]/30 hover:bg-[#B45309]/10'
                  : 'text-[#1E3A8A] bg-[#FBF9F5] border-[#1E3A8A]/30 hover:bg-[#1E3A8A]/5'
              }`}
            >
              {isTestingLlm ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  测试中（点击取消）
                </>
              ) : (
                <>
                  <Zap className="w-3.5 h-3.5" />
                  测试大模型
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() =>
                setIsConfigCollapsed((prev) => {
                  const next = !prev;
                  saveApiConfigCollapsed('llm', next);
                  return next;
                })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#57534E] bg-[#F4F0E8] border border-[#E5DFD3] rounded-md hover:text-[#1C1917] transition-colors whitespace-nowrap shrink-0"
            >
              {isConfigCollapsed ? (
                <>
                  <ChevronDown className="w-3.5 h-3.5" />
                  展开配置
                </>
              ) : (
                <>
                  <ChevronUp className="w-3.5 h-3.5" />
                  收起配置
                </>
              )}
            </button>
          </div>
        </div>

        {!isConfigCollapsed && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-[#44403C] mb-1">
              API Base URL
            </label>
            <input
              type="text"
              value={llmConfig.baseUrl}
              onChange={(e) => onUpdateLlmConfig({ ...llmConfig, baseUrl: e.target.value })}
              placeholder="https://api.openai.com/v1"
              className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-[#44403C] mb-1">
              {isLocalLlmUrl ? 'API Key（本地模型可留空）' : 'API Key'}
            </label>
            <div className="relative">
              <input
                type={showApiKey ? 'text' : 'password'}
                value={llmConfig.apiKey}
                onChange={(e) => onUpdateLlmConfig({ ...llmConfig, apiKey: e.target.value })}
                placeholder={isLocalLlmUrl ? '本地服务若无鉴权可留空' : 'sk-...'}
                className="w-full pl-3 pr-9 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#78716C] hover:text-[#1C1917]"
                aria-label="切换密钥显示"
              >
                {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#44403C] mb-1">模型名称 (Model)</label>
            <input
              type="text"
              value={llmConfig.model}
              onChange={(e) => onUpdateLlmConfig({ ...llmConfig, model: e.target.value })}
              placeholder="gpt-4o-mini"
              className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                className="block text-xs font-medium text-[#44403C] mb-1"
                title="控制输出随机度（0~2）：翻译推荐 0.2~0.4，值越低人名与 JSON 格式越稳定，值越高措辞越发散"
              >
                温度
              </label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="2"
                title="控制输出随机度（0~2）：翻译推荐 0.2~0.4，值越低越忠实稳定"
                value={llmConfig.temperature}
                onChange={(e) =>
                  onUpdateLlmConfig({ ...llmConfig, temperature: Number(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1">
                超时 (秒)
              </label>
              <input
                type="number"
                step="10"
                min="5"
                max="900"
                value={llmConfig.timeoutMs > 0 ? Math.round(llmConfig.timeoutMs / 1000) : ''}
                onChange={(e) =>
                  onUpdateLlmConfig({
                    ...llmConfig,
                    timeoutMs:
                      e.target.value === ''
                        ? 0
                        : Math.max(0, Math.round(Number(e.target.value))) * 1000,
                  })
                }
                onBlur={() => {
                  const clampedSec = Math.min(
                    900,
                    Math.max(5, Math.round((llmConfig.timeoutMs || 300000) / 1000))
                  );
                  if (clampedSec * 1000 !== llmConfig.timeoutMs) {
                    onUpdateLlmConfig({ ...llmConfig, timeoutMs: clampedSec * 1000 });
                  }
                }}
                placeholder="300"
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>
          </div>
        </div>

        {isLocalLlmUrl && (
          <div className="p-3 rounded-md bg-[#1E3A8A]/5 border border-[#1E3A8A]/20 text-xs text-[#1C1917] leading-relaxed">
            检测到本机或内网大模型地址：由于服务端代理部署在云端，无法访问你电脑本地或局域网服务（且代理策略会拦截内网 IP），系统已自动改为<span className="font-semibold text-[#1E3A8A]">浏览器直连</span>。请确保本地模型服务已开启跨域允许（如 Ollama 设置 <span className="font-mono">OLLAMA_ORIGINS=*</span>，LM Studio 开启 CORS）；若当前站点为 HTTPS 且模型运行在本机，请优先填写 <span className="font-mono">http://127.0.0.1</span> 或 <span className="font-mono">http://localhost</span>（局域网 <span className="font-mono">192.168.x.x</span> HTTP 地址在 HTTPS 页面下会被浏览器混合内容策略拦截，需改用 HTTPS 穿透）。
          </div>
        )}

        {/* Batch Strategy Selector (Strict Per-Chapter Isolation) */}
        <div className="border-t border-[#E5DFD3] pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium text-[#44403C]">分批发送策略（严格单章隔离，绝不跨章混发）：</span>
              <div className="flex items-center gap-1 p-1 bg-[#F4F0E8] rounded-md border border-[#E5DFD3]">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateLlmConfig({
                      ...llmConfig,
                      batchStrategy: 'output_80_percent' as TranslationBatchStrategy,
                    })
                  }
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    (llmConfig.batchStrategy || 'output_80_percent') === 'output_80_percent'
                      ? 'bg-white text-[#1E3A8A] shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  按模型输出 {Math.min(95, Math.max(50, Number(llmConfig.outputBudgetPercent) || 85))}% 智能打包（尽量整章一次译完）
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateLlmConfig({
                      ...llmConfig,
                      batchStrategy: 'sentence_count' as TranslationBatchStrategy,
                    })
                  }
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    llmConfig.batchStrategy === 'sentence_count'
                      ? 'bg-white text-[#1E3A8A] shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  按固定句子数量分批
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowSystemPrompt((v) => !v)}
              className="text-xs text-[#1E3A8A] hover:underline whitespace-nowrap shrink-0"
            >
              {showSystemPrompt ? '收起系统提示词' : '自定义翻译提示词 (System Prompt)'}
            </button>
          </div>

          {(llmConfig.batchStrategy || 'output_80_percent') === 'output_80_percent' ? (
            <div className="flex flex-wrap items-center gap-4 text-xs bg-[#FBF9F5] border border-[#E5DFD3] rounded-md px-3.5 py-2.5">
              <label className="inline-flex items-center gap-2 text-[#44403C]">
                <span>模型常规最大输出 (Tokens)：</span>
                <input
                  type="number"
                  min={1024}
                  max={131072}
                  step={1024}
                  value={llmConfig.maxOutputTokens || 32768}
                  onChange={(e) =>
                    onUpdateLlmConfig({
                      ...llmConfig,
                      maxOutputTokens: Number(e.target.value) || 32768,
                    })
                  }
                  className="w-24 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </label>

              <div className="flex items-center gap-1.5">
                {[4096, 8192, 16384, 32768].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      onUpdateLlmConfig({ ...llmConfig, maxOutputTokens: preset })
                    }
                    className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded border transition-colors ${
                      (llmConfig.maxOutputTokens || 32768) === preset
                        ? 'bg-[#1E3A8A] text-white border-[#1E3A8A]'
                        : 'bg-white text-[#57534E] border-[#D6CEBE] hover:bg-[#F4F0E8]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[#44403C]">输出比例：</span>
                {[80, 85, 90].map((pct) => {
                  const currentPct = Math.min(
                    95,
                    Math.max(50, Number(llmConfig.outputBudgetPercent) || 85)
                  );
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() =>
                        onUpdateLlmConfig({ ...llmConfig, outputBudgetPercent: pct })
                      }
                      className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded border transition-colors ${
                        currentPct === pct
                          ? 'bg-[#1E3A8A] text-white border-[#1E3A8A]'
                          : 'bg-white text-[#57534E] border-[#D6CEBE] hover:bg-[#F4F0E8]'
                      }`}
                    >
                      {pct}%
                    </button>
                  );
                })}
              </div>

              <span className="text-[#57534E] font-mono tabular-nums">
                {(() => {
                  const maxOut = llmConfig.maxOutputTokens || 32768;
                  const pct = Math.min(
                    95,
                    Math.max(50, Number(llmConfig.outputBudgetPercent) || 85)
                  );
                  return `${pct}% 安全输出预算：${Math.floor((maxOut * pct) / 100).toLocaleString()} tokens/批`;
                })()}
              </span>

              <label className="inline-flex items-center gap-1.5 text-[#57534E] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(llmConfig.sendMaxTokens)}
                  onChange={(e) =>
                    onUpdateLlmConfig({ ...llmConfig, sendMaxTokens: e.target.checked })
                  }
                  className="rounded border-[#D6CEBE]"
                />
                <span>请求体附带 max_tokens</span>
              </label>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-4 text-xs bg-[#FBF9F5] border border-[#E5DFD3] rounded-md px-3.5 py-2.5">
              <label className="inline-flex items-center gap-2 text-[#44403C]">
                <span>单次请求最大句数（最低 {MIN_TRANSLATION_BATCH_SENTENCES} 句）：</span>
                <input
                  type="number"
                  min={MIN_TRANSLATION_BATCH_SENTENCES}
                  max={500}
                  value={llmConfig.sentencesPerBatch || 50}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onUpdateLlmConfig({
                      ...llmConfig,
                      sentencesPerBatch: Number.isFinite(val) ? val : 50,
                    });
                  }}
                  onBlur={() => {
                    const clamped = Math.max(
                      MIN_TRANSLATION_BATCH_SENTENCES,
                      Math.min(500, Math.round(Number(llmConfig.sentencesPerBatch) || 50))
                    );
                    if (clamped !== llmConfig.sentencesPerBatch) {
                      onUpdateLlmConfig({
                        ...llmConfig,
                        sentencesPerBatch: clamped,
                      });
                    }
                  }}
                  className="w-20 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </label>
              <span className="text-[#57534E]">
                按每批最多 {Math.max(MIN_TRANSLATION_BATCH_SENTENCES, Math.round(llmConfig.sentencesPerBatch || 50))} 句顺序请求，严格单章内分批，翻译完本章再开始下一章（最低不低于 {MIN_TRANSLATION_BATCH_SENTENCES} 句）。
              </span>
            </div>
          )}

          {/* Auto-Degradation 3-Tier Preview (Updates Automatically on Config Change) */}
          <div className="bg-[#FBF9F5] border border-[#E5DFD3] rounded-md p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[#1C1917]">
                自动降级三档配置预览（每级遇超时 / JSON 格式错 / 少句重试 3 次，失败降 10%，最低不低于 {MIN_TRANSLATION_BATCH_SENTENCES} 句）
              </span>
              <span className="text-[#57534E]">
                降级两次（L3）仍失败则停止翻译并输出完整输入与返回
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {degradeTiers.map((spec) => {
                const isSentenceMode = llmConfig.batchStrategy === 'sentence_count';
                return (
                  <div
                    key={spec.tier}
                    className="px-3 py-2.5 bg-white border border-[#E5DFD3] rounded flex flex-col justify-between gap-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#1C1917]">{spec.shortName}</span>
                      <span className="font-mono tabular-nums text-[11px] text-[#57534E]">
                        {spec.tier === 1
                          ? '首次发送 + 3 次重试'
                          : spec.tier === 2
                            ? '一级降级 -10% + 3 次重试'
                            : '二级降级 -20% + 3 次重试'}
                      </span>
                    </div>
                    <div className="text-sm font-mono tabular-nums font-semibold text-[#1E3A8A]">
                      {isSentenceMode ? (
                        <>
                          {spec.sentencesPerBatch} 句/批
                          {spec.clampedToMin && (
                            <span className="ml-1.5 text-[11px] font-sans font-normal text-[#B45309]">
                              （已触底 {MIN_TRANSLATION_BATCH_SENTENCES} 句下限）
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          {spec.tokenBudget.toLocaleString()} tokens/批
                          {spec.tier > 1 && (
                            <span className="ml-1.5 text-[11px] font-sans font-normal text-[#57534E]">
                              （单批句数同步 -{100 - spec.scalePercent}%，底线 {MIN_TRANSLATION_BATCH_SENTENCES} 句）
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Structured Output Constraint (response_format) */}
          <div className="flex flex-wrap items-center gap-3 text-xs bg-[#FBF9F5] border border-[#E5DFD3] rounded-md px-3.5 py-2.5">
            <span className="font-medium text-[#44403C] whitespace-nowrap">
              输出结构约束 (response_format)：
            </span>
            <div className="flex items-center gap-1 p-0.5 bg-[#F4F0E8] rounded border border-[#E5DFD3]">
              {(
                [
                  { id: 'json_schema', label: 'JSON Schema 严格结构（推荐）' },
                  { id: 'json_object', label: 'JSON Object 模式' },
                  { id: 'none', label: '关闭（仅提示词）' },
                ] as Array<{ id: ResponseFormatMode; label: string }>
              ).map((opt) => {
                const activeMode: ResponseFormatMode =
                  llmConfig.responseFormatMode || 'json_schema';
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      onUpdateLlmConfig({ ...llmConfig, responseFormatMode: opt.id })
                    }
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      activeMode === opt.id
                        ? 'bg-white text-[#1E3A8A] shadow-xs'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <span className="text-[#57534E]">
              强制模型按合法 JSON Schema 输出，避免中文引号“误作 JSON 边界或漏转义（若接口不支持会自动降级兼容，并内置引号容错修复）
            </span>
          </div>

          {/* Thinking Mode Configuration */}
          <div className="flex flex-wrap items-center gap-3 text-xs bg-[#FBF9F5] border border-[#E5DFD3] rounded-md px-3.5 py-2.5">
            <span className="font-medium text-[#44403C] whitespace-nowrap">思考模式（Thinking）：</span>
            <div className="flex items-center gap-1 p-0.5 bg-[#F4F0E8] rounded border border-[#E5DFD3]">
              <button
                type="button"
                onClick={() =>
                  onUpdateLlmConfig({
                    ...llmConfig,
                    enableThinking: false,
                  })
                }
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  !llmConfig.enableThinking
                    ? 'bg-white text-[#1C1917] shadow-xs'
                    : 'text-[#57534E] hover:text-[#1C1917]'
                }`}
              >
                {(llmConfig.thinkingProtocol || 'none') === 'none'
                  ? '跟随模型默认'
                  : '强制关闭思考'}
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateLlmConfig({
                    ...llmConfig,
                    enableThinking: true,
                    thinkingProtocol:
                      !llmConfig.thinkingProtocol || llmConfig.thinkingProtocol === 'none'
                        ? 'reasoning_effort'
                        : llmConfig.thinkingProtocol,
                  })
                }
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  llmConfig.enableThinking
                    ? 'bg-[#1E3A8A] text-white shadow-xs'
                    : 'text-[#57534E] hover:text-[#1C1917]'
                }`}
              >
                开启思考
              </button>
            </div>

            <label className="inline-flex items-center gap-1.5 text-[#44403C]">
              <span className="whitespace-nowrap">接口参数协议：</span>
              <select
                value={llmConfig.thinkingProtocol || 'none'}
                onChange={(e) => {
                  const nextProto = e.target.value as ThinkingProtocol;
                  onUpdateLlmConfig({
                    ...llmConfig,
                    thinkingProtocol: nextProto,
                    enableThinking: nextProto === 'none' ? false : Boolean(llmConfig.enableThinking),
                  });
                }}
                className="px-2 py-1 text-xs bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
              >
                <option value="none">不传参（由模型默认决定）</option>
                <option value="enable_thinking">enable_thinking（Qwen / 硅基 / vLLM）</option>
                <option value="reasoning_effort">reasoning_effort（OpenAI / Gemini 兼容）</option>
                <option value="thinking_type">thinking.type（豆包 / 智谱 GLM）</option>
              </select>
            </label>

            {llmConfig.enableThinking &&
              (llmConfig.thinkingProtocol || 'none') === 'enable_thinking' && (() => {
                const presetValues = [1024, 4096, 8192, 16384];
                const currentBudget =
                  llmConfig.thinkingBudget && llmConfig.thinkingBudget > 0
                    ? Math.floor(llmConfig.thinkingBudget)
                    : undefined;
                const selectVal = !currentBudget
                  ? ''
                  : presetValues.includes(currentBudget)
                    ? String(currentBudget)
                    : 'custom';
                return (
                  <div
                    className="inline-flex flex-wrap items-center gap-1.5 text-[#44403C]"
                    title="可选：限制思考过程最多消耗的 Token 数（适配阿里云百炼 / 硅基流动等平台的 thinking_budget 参数；选默认不传则兼容 vLLM 等服务）"
                  >
                    <span className="whitespace-nowrap">思考预算：</span>
                    <select
                      aria-label="思考预算级别"
                      value={selectVal}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (!val) {
                          onUpdateLlmConfig({ ...llmConfig, thinkingBudget: undefined });
                        } else if (val === 'custom') {
                          if (!currentBudget || presetValues.includes(currentBudget)) {
                            onUpdateLlmConfig({ ...llmConfig, thinkingBudget: 2048 });
                          }
                          requestAnimationFrame(() => {
                            thinkingBudgetInputRef.current?.focus();
                            thinkingBudgetInputRef.current?.select();
                          });
                        } else {
                          onUpdateLlmConfig({ ...llmConfig, thinkingBudget: Number(val) });
                        }
                      }}
                      className="px-2 py-1 text-xs bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                    >
                      <option value="">不传（模型默认）</option>
                      <option value="1024">低 · 1024 tokens</option>
                      <option value="4096">中 · 4096 tokens</option>
                      <option value="8192">高 · 8192 tokens</option>
                      <option value="16384">超高 · 16384 tokens</option>
                      <option value="custom">自定义数值</option>
                    </select>
                    <input
                      ref={thinkingBudgetInputRef}
                      type="number"
                      min="128"
                      max="65536"
                      step="256"
                      aria-label="自定义思考预算 tokens"
                      value={currentBudget ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) {
                          onUpdateLlmConfig({ ...llmConfig, thinkingBudget: undefined });
                          return;
                        }
                        const num = Math.floor(Number(raw));
                        onUpdateLlmConfig({
                          ...llmConfig,
                          thinkingBudget: Number.isFinite(num) && num > 0 ? num : undefined,
                        });
                      }}
                      placeholder="留空不传"
                      className="w-24 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                    />
                  </div>
                );
              })()}

            {llmConfig.enableThinking &&
              (llmConfig.thinkingProtocol || 'none') === 'reasoning_effort' && (
                <label className="inline-flex items-center gap-1.5 text-[#44403C]">
                  <span>思考强度：</span>
                  <select
                    value={llmConfig.thinkingEffort || 'medium'}
                    onChange={(e) =>
                      onUpdateLlmConfig({
                        ...llmConfig,
                        thinkingEffort: e.target.value as ThinkingEffort,
                      })
                    }
                    className="px-2 py-1 text-xs font-mono bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                  >
                    <option value="low">low</option>
                    <option value="medium">medium</option>
                    <option value="high">high</option>
                  </select>
                </label>
              )}

            <span className="text-[#57534E]">
              {(() => {
                const proto = llmConfig.thinkingProtocol || 'none';
                const on = Boolean(llmConfig.enableThinking);
                if (proto === 'enable_thinking') {
                  const budget =
                    on && llmConfig.thinkingBudget && llmConfig.thinkingBudget > 0
                      ? Math.floor(llmConfig.thinkingBudget)
                      : null;
                  return (
                    <>
                      {on ? '显式开启' : '显式关闭'} · 请求参数：
                      <span className="font-mono">
                        enable_thinking={on ? 'true' : 'false'}
                        {budget ? `, thinking_budget=${budget}` : ''}
                      </span>
                    </>
                  );
                }
                if (proto === 'reasoning_effort') {
                  return (
                    <>
                      {on ? '显式开启' : '显式关闭'} · 请求参数：
                      <span className="font-mono">
                        reasoning_effort=&quot;{on ? llmConfig.thinkingEffort || 'medium' : 'none'}&quot;
                      </span>
                    </>
                  );
                }
                if (proto === 'thinking_type') {
                  return (
                    <>
                      {on ? '显式开启' : '显式关闭'} · 请求参数：
                      <span className="font-mono">
                        thinking=&#123;type:&quot;{on ? 'enabled' : 'disabled'}&quot;&#125;
                      </span>
                    </>
                  );
                }
                return on ? (
                  <>
                    显式开启 · 请求参数：
                    <span className="font-mono">reasoning_effort=&quot;medium&quot;</span>
                  </>
                ) : (
                  '不附加思考字段（由模型自行决定；如需强制关闭请选择对应协议）'
                );
              })()}
            </span>
          </div>

          {(bookContext?.titleCN || bookContext?.titleEN || bookContext?.author) && (
            <div className="text-xs text-[#15803D]">
              已自动随请求注入名著上下文（含当前章节标题）：
              {[
                bookContext.titleCN ? `《${bookContext.titleCN}》` : '',
                bookContext.titleEN || '',
                bookContext.author || '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          )}
        </div>

            {showSystemPrompt && (
              <textarea
                rows={3}
                value={llmConfig.systemPrompt}
                onChange={(e) => onUpdateLlmConfig({ ...llmConfig, systemPrompt: e.target.value })}
                className="w-full px-3 py-2 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
              />
            )}
          </>
        )}

        {configWarning && (
          <div className="p-3 rounded-md bg-[#B45309]/5 border border-[#B45309]/25 text-xs text-[#B45309] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{configWarning}</span>
          </div>
        )}

        {llmTestOutcome && (() => {
          const testDebug: LlmTestDebugDetail | undefined = llmTestOutcome.result
            ? {
                requestedResponseFormatMode: llmTestOutcome.result.requestedResponseFormatMode,
                appliedResponseFormatMode: llmTestOutcome.result.appliedResponseFormatMode,
                sentResponseFormat: llmTestOutcome.result.sentResponseFormat,
                sentSystemPrompt: llmTestOutcome.result.sentSystemPrompt,
                sentUserPrompt: llmTestOutcome.result.sentUserPrompt,
                rawOutput: llmTestOutcome.result.rawOutput,
              }
            : llmTestOutcome.debug;

          const didFallback =
            Boolean(testDebug?.appliedResponseFormatMode) &&
            testDebug?.appliedResponseFormatMode !== testDebug?.requestedResponseFormatMode;

          const schemaJsonText = testDebug?.sentResponseFormat
            ? JSON.stringify(testDebug.sentResponseFormat, null, 2)
            : '（未发送 response_format：当前模式为关闭，仅依靠提示词约束 JSON 输出）';

          const combinedPromptText = testDebug
            ? `[System Prompt]\n${testDebug.sentSystemPrompt}\n\n[User Prompt]\n${testDebug.sentUserPrompt}`
            : '';

          return (
            <div
              className={`rounded-md border text-xs ${
                isLlmTestCollapsed ? 'px-3.5 py-2.5' : 'p-3.5 space-y-2.5'
              } ${
                llmTestOutcome.ok
                  ? 'bg-[#15803D]/5 border-[#15803D]/25 text-[#1C1917]'
                  : 'bg-[#B91C1C]/5 border-[#B91C1C]/25 text-[#B91C1C]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setIsLlmTestCollapsed((prev) => !prev)}
                  className="flex flex-wrap items-center gap-1.5 font-semibold text-left hover:opacity-80 transition-opacity"
                >
                  {llmTestOutcome.ok ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" />
                      <span className="text-[#15803D]">连接与结构化 JSON 翻译测试通过</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-4 h-4 text-[#B91C1C] shrink-0" />
                      <span>大模型测试失败</span>
                    </>
                  )}
                </button>

                <div className="flex flex-wrap items-center gap-2">
                  {llmTestOutcome.ok && llmTestOutcome.result && (
                    <div className="font-mono tabular-nums text-[11px] text-[#57534E] flex flex-wrap items-center gap-2">
                      <span>模型：{llmTestOutcome.result.model}</span>
                      <span aria-hidden="true">·</span>
                      <span>耗时：{llmTestOutcome.result.latencyMs} ms</span>
                      {llmTestOutcome.result.usage?.totalTokens !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            Token：入 {llmTestOutcome.result.usage.promptTokens ?? '-'} / 出{' '}
                            {llmTestOutcome.result.usage.completionTokens ?? '-'}
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  {!isLlmTestCollapsed && testDebug && (
                    <button
                      type="button"
                      onClick={() => setShowLlmTestDebug((prev) => !prev)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#1E3A8A] bg-white border border-[#D6CEBE] rounded hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
                    >
                      {showLlmTestDebug ? (
                        <>
                          <ChevronUp className="w-3 h-3" />
                          收起输出结构与提示词
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3 h-3" />
                          查看输出结构、提示词与原始返回
                        </>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsLlmTestCollapsed((prev) => !prev)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#1C1917] bg-white border border-[#D6CEBE] rounded hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
                  >
                    {isLlmTestCollapsed ? (
                      <>
                        <ChevronDown className="w-3 h-3" />
                        展开测试结果
                      </>
                    ) : (
                      <>
                        <ChevronUp className="w-3 h-3" />
                        折叠
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    title="关闭测试结果"
                    aria-label="关闭测试结果"
                    onClick={() => {
                      setLlmTestOutcome(null);
                      setShowLlmTestDebug(false);
                      setIsLlmTestCollapsed(false);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#57534E] bg-white border border-[#D6CEBE] rounded hover:text-[#B91C1C] hover:border-[#B91C1C]/30 whitespace-nowrap shrink-0"
                  >
                    <X className="w-3 h-3" />
                    关闭
                  </button>
                </div>
              </div>

              {!isLlmTestCollapsed && (
                <>
                  {testDebug && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#57534E]">
                      <span className={didFallback ? 'text-[#B45309] font-medium' : 'text-[#15803D]'}>
                        输出结构：
                        {testDebug.appliedResponseFormatMode
                          ? didFallback
                            ? `${RESPONSE_FORMAT_LABELS[testDebug.requestedResponseFormatMode]} → 接口不支持，已自动回退至 ${RESPONSE_FORMAT_LABELS[testDebug.appliedResponseFormatMode]}`
                            : `${RESPONSE_FORMAT_LABELS[testDebug.appliedResponseFormatMode]}（已生效）`
                          : `${RESPONSE_FORMAT_LABELS[testDebug.requestedResponseFormatMode]}（请求已附带）`}
                      </span>
                      {llmTestOutcome.ok && llmTestOutcome.result && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              llmTestOutcome.result.repairedByFallback
                                ? 'text-[#B45309] font-medium'
                                : 'text-[#15803D]'
                            }
                          >
                            {llmTestOutcome.result.repairedByFallback
                              ? '触发中文引号容错修复（建议微调提示词或开启 JSON Schema）'
                              : '严格 RFC 8259 JSON 解析通过（含对话引号测试）'}
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  {llmTestOutcome.ok && llmTestOutcome.result ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-0.5">
                  {llmTestOutcome.result.samplePairs.map((pair, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 bg-white border border-[#E5DFD3] rounded space-y-1.5"
                    >
                      {pair.tag && (
                        <div className="text-[11px] font-mono text-[#78716C] flex items-center gap-1.5">
                          <span className="font-semibold text-[#1C1917] tabular-nums">
                            #{idx + 1}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{pair.tag}</span>
                        </div>
                      )}
                      <div className="text-[#57534E] font-serif-prose leading-relaxed">
                        {!pair.tag && `${idx + 1}. `}
                        {pair.source}
                      </div>
                      <div className="text-[#1E3A8A] font-medium leading-relaxed border-t border-[#F4F0E8] pt-1">
                        {pair.translation}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="leading-relaxed">{llmTestOutcome.error}</div>
              )}

              {showLlmTestDebug && testDebug && (
                <div className="pt-2 border-t border-[#E5DFD3] space-y-2.5 text-[#1C1917]">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                    <div className="bg-white border border-[#E5DFD3] rounded p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[11px] text-[#57534E]">
                          1. 发送的输出结构 (response_format)
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyText('llm_test_schema', schemaJsonText)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] text-[#57534E] bg-[#FBF9F5] border border-[#E5DFD3] rounded hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
                        >
                          {copiedKey === 'llm_test_schema' ? (
                            <>
                              <Check className="w-3 h-3 text-[#15803D]" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              复制
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="p-2 bg-[#FBF9F5] border border-[#E5DFD3] rounded text-[11px] font-mono text-[#1C1917] whitespace-pre-wrap break-all max-h-48 overflow-auto">
                        {schemaJsonText}
                      </pre>
                    </div>

                    <div className="bg-white border border-[#E5DFD3] rounded p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[11px] text-[#57534E]">
                          2. 模型原始返回 (Raw Output)
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText('llm_test_raw', testDebug.rawOutput || '（无返回内容）')
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] text-[#57534E] bg-[#FBF9F5] border border-[#E5DFD3] rounded hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
                        >
                          {copiedKey === 'llm_test_raw' ? (
                            <>
                              <Check className="w-3 h-3 text-[#15803D]" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              复制
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="p-2 bg-[#FBF9F5] border border-[#E5DFD3] rounded text-[11px] font-mono text-[#1C1917] whitespace-pre-wrap break-all max-h-48 overflow-auto">
                        {testDebug.rawOutput || '（未收到模型文本返回）'}
                      </pre>
                    </div>
                  </div>

                  <div className="bg-white border border-[#E5DFD3] rounded p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[11px] text-[#57534E]">
                        3. 实际发送的提示词 (System Prompt + User Prompt，与正式章节翻译完全一致)
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyText('llm_test_prompt', combinedPromptText)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] text-[#57534E] bg-[#FBF9F5] border border-[#E5DFD3] rounded hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
                      >
                        {copiedKey === 'llm_test_prompt' ? (
                          <>
                            <Check className="w-3 h-3 text-[#15803D]" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            复制
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-2 bg-[#FBF9F5] border border-[#E5DFD3] rounded text-[11px] font-mono text-[#1C1917] whitespace-pre-wrap break-words max-h-56 overflow-auto">
                      {combinedPromptText}
                    </pre>
                  </div>
                </div>
              )}
                </>
              )}
            </div>
          );
        })()}
      </div>

      {/* 3-Tier Degradation Statistics & Error History Panel (collapsed by default) */}
      <div
        className={`bg-[#FFFFFF] border rounded-lg transition-colors ${
          diagnosticsSummary.totalFailed > 0
            ? 'border-[#B91C1C]/30'
            : 'border-[#E5DFD3]'
        } ${isDiagnosticsOpen ? 'p-5 space-y-4' : 'px-5 py-3.5'}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleToggleDiagnosticsPanel}
            className="text-left space-y-0.5 min-w-0 flex-1 group"
          >
            <h2 className="text-sm font-semibold text-[#1C1917] group-hover:text-[#1E3A8A] transition-colors">
              三级降级发送统计与报错记录（用于评估与调优句子/Token 配置）
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#57534E] font-mono tabular-nums">
              <span>累计请求 {diagnosticsSummary.totalSent} 次</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#15803D]">
                成功 {diagnosticsSummary.totalSuccess} 次 (
                {diagnosticsSummary.totalSent > 0
                  ? ((diagnosticsSummary.totalSuccess / diagnosticsSummary.totalSent) * 100).toFixed(1)
                  : '0.0'}
                %)
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  diagnosticsSummary.totalFailed > 0
                    ? 'text-[#B91C1C] font-semibold'
                    : 'text-[#57534E]'
                }
              >
                失败 {diagnosticsSummary.totalFailed} 次 (
                {diagnosticsSummary.totalSent > 0
                  ? ((diagnosticsSummary.totalFailed / diagnosticsSummary.totalSent) * 100).toFixed(1)
                  : '0.0'}
                %)
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  translationDiagnostics.errors.length > 0 ? 'text-[#B91C1C]' : 'text-[#57534E]'
                }
              >
                已记录报错 {translationDiagnostics.errors.length} 条
              </span>
            </div>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {isDiagnosticsOpen && (
              <>
                <button
                  type="button"
                  onClick={() => setShowErrorRecords((v) => !v)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] whitespace-nowrap shrink-0"
                >
                  {showErrorRecords ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                  {showErrorRecords
                    ? '收起报错明细'
                    : `查看报错明细 (${translationDiagnostics.errors.length})`}
                </button>

                <button
                  type="button"
                  disabled={
                    diagnosticsSummary.totalSent === 0 && translationDiagnostics.errors.length === 0
                  }
                  onClick={handleCopyDiagnosticsReport}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded-md hover:bg-[#1E3A8A]/5 disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  {copiedKey === 'diagnostics_report' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#15803D]" />
                      已复制摘要
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      复制统计与报错摘要
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={
                    diagnosticsSummary.totalSent === 0 && translationDiagnostics.errors.length === 0
                  }
                  onClick={onResetTranslationDiagnostics}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#57534E] bg-white border border-[#D6CEBE] rounded-md hover:text-[#B91C1C] hover:border-[#B91C1C]/30 disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  重置统计
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleToggleDiagnosticsPanel}
              className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                !isDiagnosticsOpen && diagnosticsSummary.totalFailed > 0
                  ? 'text-[#B91C1C] bg-[#B91C1C]/5 border-[#B91C1C]/30 hover:bg-[#B91C1C]/10'
                  : 'text-[#1C1917] bg-[#F4F0E8] border-[#D6CEBE] hover:bg-[#EBE6DF]'
              }`}
            >
              {isDiagnosticsOpen ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" />
                  收起面板
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" />
                  {diagnosticsSummary.totalFailed > 0
                    ? `展开查看失败与统计 (${diagnosticsSummary.totalFailed})`
                    : '展开统计与报错'}
                </>
              )}
            </button>
          </div>
        </div>

        {isDiagnosticsOpen && (
          <>
            {/* 3-Tier Metrics Table */}
            <div className="overflow-x-auto border border-[#E5DFD3] rounded-md">
              <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-[#FBF9F5] border-b border-[#E5DFD3] text-[#57534E]">
                <th className="py-2 px-3 font-medium">降级级别</th>
                <th className="py-2 px-3 font-medium">当前配置额度</th>
                <th className="py-2 px-3 font-medium text-right">发送次数</th>
                <th className="py-2 px-3 font-medium text-right">成功次数</th>
                <th className="py-2 px-3 font-medium text-right">失败次数</th>
                <th className="py-2 px-3 font-medium text-right">成功率</th>
                <th className="py-2 px-3 font-medium text-right">失败率</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5DFD3] font-mono tabular-nums">
              {degradeTiers.map((spec) => {
                const m = translationDiagnostics.tiers[spec.tier as TranslationDegradeTier] || {
                  sent: 0,
                  success: 0,
                  failed: 0,
                };
                const successRate = m.sent > 0 ? (m.success / m.sent) * 100 : null;
                const failRate = m.sent > 0 ? (m.failed / m.sent) * 100 : null;
                const isSentenceMode = llmConfig.batchStrategy === 'sentence_count';

                return (
                  <tr key={spec.tier} className="bg-white hover:bg-[#FBF9F5]/70">
                    <td className="py-2.5 px-3 font-sans font-medium text-[#1C1917] whitespace-nowrap">
                      {spec.name}
                    </td>
                    <td className="py-2.5 px-3 text-[#44403C] whitespace-nowrap">
                      {isSentenceMode
                        ? `${spec.sentencesPerBatch} 句/批${spec.clampedToMin ? '（底线）' : ''}`
                        : `${spec.tokenBudget.toLocaleString()} tokens/批`}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#1C1917]">{m.sent}</td>
                    <td className="py-2.5 px-3 text-right text-[#15803D]">{m.success}</td>
                    <td
                      className={`py-2.5 px-3 text-right ${
                        m.failed > 0 ? 'text-[#B91C1C]' : 'text-[#57534E]'
                      }`}
                    >
                      {m.failed}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#15803D] font-medium">
                      {successRate !== null ? `${successRate.toFixed(1)}%` : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-medium ${
                        failRate !== null && failRate > 0 ? 'text-[#B91C1C]' : 'text-[#57534E]'
                      }`}
                    >
                      {failRate !== null ? `${failRate.toFixed(1)}%` : '—'}
                    </td>
                  </tr>
                );
              })}
              <tr className="bg-[#FBF9F5] font-semibold">
                <td className="py-2.5 px-3 font-sans text-[#1C1917]">合计</td>
                <td className="py-2.5 px-3 font-sans font-normal text-[#78716C]">
                  最低限制 {MIN_TRANSLATION_BATCH_SENTENCES} 句/批
                </td>
                <td className="py-2.5 px-3 text-right text-[#1C1917]">
                  {diagnosticsSummary.totalSent}
                </td>
                <td className="py-2.5 px-3 text-right text-[#15803D]">
                  {diagnosticsSummary.totalSuccess}
                </td>
                <td
                  className={`py-2.5 px-3 text-right ${
                    diagnosticsSummary.totalFailed > 0 ? 'text-[#B91C1C]' : 'text-[#57534E]'
                  }`}
                >
                  {diagnosticsSummary.totalFailed}
                </td>
                <td className="py-2.5 px-3 text-right text-[#15803D]">
                  {diagnosticsSummary.totalSent > 0
                    ? `${((diagnosticsSummary.totalSuccess / diagnosticsSummary.totalSent) * 100).toFixed(1)}%`
                    : '—'}
                </td>
                <td
                  className={`py-2.5 px-3 text-right ${
                    diagnosticsSummary.totalFailed > 0 ? 'text-[#B91C1C]' : 'text-[#57534E]'
                  }`}
                >
                  {diagnosticsSummary.totalSent > 0
                    ? `${((diagnosticsSummary.totalFailed / diagnosticsSummary.totalSent) * 100).toFixed(1)}%`
                    : '—'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Recorded Error Messages & Input/Output Inspector */}
        {showErrorRecords && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-[#57534E]">
                <span className="font-medium text-[#1C1917]">错误分类汇总：</span>
                {(Object.keys(ERROR_CATEGORY_LABELS) as TranslationErrorCategory[]).map((cat) => {
                  const cnt = diagnosticsSummary.categoryCounts[cat] || 0;
                  if (cnt === 0) return null;
                  return (
                    <span key={cat} className="font-mono tabular-nums text-[#B91C1C]">
                      {ERROR_CATEGORY_LABELS[cat]} {cnt}
                    </span>
                  );
                })}
                {translationDiagnostics.errors.length === 0 && (
                  <span className="text-[#78716C]">暂无报错记录</span>
                )}
              </div>

              {translationDiagnostics.errors.length > 0 && (
                <button
                  type="button"
                  onClick={onClearTranslationErrors}
                  className="text-[#57534E] hover:text-[#B91C1C] whitespace-nowrap shrink-0"
                >
                  仅清空报错明细
                </button>
              )}
            </div>

            {translationDiagnostics.errors.length > 0 && (
              <div className="max-h-[420px] overflow-y-auto divide-y divide-[#E5DFD3] border border-[#E5DFD3] rounded-md">
                {translationDiagnostics.errors.map((err) => {
                  const isExpanded = expandedErrorIds.has(err.id);
                  const attemptText =
                    err.attemptIndex === 1
                      ? '首次发送'
                      : `第 ${err.attemptIndex - 1}/${err.maxAttemptsInTier - 1} 次重试`;
                  return (
                    <div
                      key={err.id}
                      className={`p-3.5 space-y-2 text-xs ${
                        err.isFinalStop ? 'bg-[#B91C1C]/[0.03]' : 'bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-[#57534E] font-mono tabular-nums">
                            <span>{new Date(err.timestamp).toLocaleTimeString()}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-sans font-semibold text-[#1C1917]">
                              {err.bookTitle} / {err.chapterName}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#1E3A8A] font-medium">{err.tierLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>{attemptText}</span>
                            <span aria-hidden="true">·</span>
                            <span>{err.batchSentenceCount} 句</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-sans font-medium text-[#B91C1C]">
                              {ERROR_CATEGORY_LABELS[err.category]}
                              {err.isFinalStop ? '（已停止翻译）' : ''}
                            </span>
                          </div>
                          <div className="text-[#B91C1C] break-words leading-relaxed">
                            {err.errorMessage}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedErrorIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(err.id)) next.delete(err.id);
                              else next.add(err.id);
                              return next;
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#1E3A8A] bg-[#FBF9F5] border border-[#D6CEBE] rounded hover:bg-[#F4F0E8] whitespace-nowrap shrink-0"
                        >
                          {isExpanded ? '收起输入与返回' : '查看输入与返回'}
                        </button>
                      </div>

                      {isExpanded && (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2 border-t border-[#E5DFD3]/70">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-[#44403C]">
                                发送输入内容（Prompt & 原句）
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyText(`in_${err.id}`, err.requestInput)}
                                className="inline-flex items-center gap-1 text-[11px] text-[#1E3A8A] hover:underline"
                              >
                                {copiedKey === `in_${err.id}` ? '已复制' : '复制输入'}
                              </button>
                            </div>
                            <pre className="p-2.5 bg-[#FBF9F5] border border-[#E5DFD3] rounded max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-[#1C1917] leading-relaxed">
                              {err.requestInput || '（无输入内容）'}
                            </pre>
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-[#44403C]">
                                模型原始返回结果（Raw Output）
                              </span>
                              <button
                                type="button"
                                disabled={!err.rawOutput}
                                onClick={() => handleCopyText(`out_${err.id}`, err.rawOutput)}
                                className="inline-flex items-center gap-1 text-[11px] text-[#1E3A8A] hover:underline disabled:opacity-40"
                              >
                                {copiedKey === `out_${err.id}` ? '已复制' : '复制返回'}
                              </button>
                            </div>
                            <pre className="p-2.5 bg-[#FBF9F5] border border-[#E5DFD3] rounded max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-[#1C1917] leading-relaxed">
                              {err.rawOutput || '（无返回内容，例如请求超时或网络连接中断）'}
                            </pre>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
          </>
        )}
      </div>

      {/* Translation Mode Switcher: Single Book vs Multi-Book Concurrent Queue */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex items-center p-1 bg-[#EBE6DF] rounded-md border border-[#E5DFD3]"
          role="group"
          aria-label="翻译工作模式"
        >
          <button
            type="button"
            onClick={() => onChangeTranslationViewMode('single')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              translationViewMode === 'single'
                ? 'bg-white text-[#1C1917] shadow-xs'
                : 'text-[#57534E] hover:text-[#1C1917]'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            当前书籍逐章翻译
          </button>
          <button
            type="button"
            onClick={() => onChangeTranslationViewMode('multi')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              translationViewMode === 'multi'
                ? 'bg-white text-[#1E3A8A] shadow-xs'
                : 'text-[#57534E] hover:text-[#1C1917]'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            多书并发翻译队列
            <span className="font-mono tabular-nums text-[11px] text-[#57534E]">
              ({bookRecords.length})
            </span>
            {multiBookStats.runningCount > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1E3A8A]">
                <Loader2 className="w-3 h-3 animate-spin" />
                {multiBookStats.runningCount} 本运行中
              </span>
            )}
          </button>
        </div>

        <span className="text-xs text-[#57534E]">
          {translationViewMode === 'multi'
            ? '多本书后台并发跑翻译期间，可自由切到其他步骤或打开别的 EPUB 继续操作（保持页面不关闭即可）'
            : '单书模式按章顺序翻译，右侧可实时预览并微调双语译文'}
        </span>
      </div>

      {translationViewMode === 'multi' ? (
        <div className="space-y-5">
          {/* Multi-Book Queue Control Card */}
          <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-3 text-sm font-semibold text-[#1C1917]">
                  <span>多书后台并发调度队列</span>
                  {multiBookSelectedIds.length > 0 && (
                    <span className="font-mono tabular-nums text-[#1E3A8A]">
                      {multiBookStats.selectedPercent}%
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#57534E] font-mono tabular-nums flex flex-wrap items-center gap-2">
                  <span>已勾选 {multiBookSelectedIds.length}/{bookRecords.length} 本</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    已译句数 {multiBookStats.selectedDoneSentences.toLocaleString()}/
                    {multiBookStats.selectedTotalSentences.toLocaleString()}
                  </span>
                  {multiBookStats.runningCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#1E3A8A] font-sans font-medium">
                        正在并发 {multiBookStats.runningCount} 本（排队 {multiBookStats.queuedCount} 本）
                      </span>
                    </>
                  )}
                  {multiBookStats.failedCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#B91C1C] font-sans font-medium">
                        {multiBookStats.failedCount} 本失败
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <label className="inline-flex items-center gap-1.5 text-xs text-[#44403C] bg-[#FBF9F5] border border-[#D6CEBE] rounded-md px-2.5 py-1.5">
                  <span>同时翻译：</span>
                  <select
                    value={multiBookConcurrency}
                    disabled={isMultiBookRunning}
                    onChange={(e) => onChangeMultiBookConcurrency(Number(e.target.value) || 2)}
                    className="bg-transparent font-mono font-medium text-[#1E3A8A] focus:outline-none disabled:opacity-60"
                  >
                    <option value={1}>1 本（顺序连译）</option>
                    <option value={2}>2 本（推荐）</option>
                    <option value={3}>3 本并发</option>
                    <option value={4}>4 本并发</option>
                  </select>
                </label>

                {isMultiBookRunning ? (
                  <button
                    type="button"
                    onClick={onStopMultiBookQueue}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3.5 h-3.5" />
                    停止全部并发任务
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={multiBookSelectedIds.length === 0}
                      onClick={() => {
                        if (ensureLlmConfigReady()) {
                          onStartMultiBookQueue();
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Play className="w-4 h-4" />
                      开始并发翻译 ({multiBookSelectedIds.length} 本)
                    </button>

                    {multiBookStats.failedBookIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (ensureLlmConfigReady()) {
                            onStartMultiBookQueue(multiBookStats.failedBookIds);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[#B91C1C] bg-[#B91C1C]/5 border border-[#B91C1C]/30 rounded-md hover:bg-[#B91C1C]/10 whitespace-nowrap shrink-0"
                      >
                        <RotateCw className="w-4 h-4" />
                        重试失败书籍 ({multiBookStats.failedBookIds.length})
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {multiBookSelectedIds.length > 0 && (
              <div className="w-full h-2 bg-[#EBE6DF] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#1E3A8A] transition-all duration-200"
                  style={{ width: `${multiBookStats.selectedPercent}%` }}
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs border-t border-[#E5DFD3]/70">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={isMultiBookRunning || multiBookStats.untranslatedIds.length === 0}
                  onClick={() => onSelectMultiBooks(multiBookStats.untranslatedIds)}
                  className="text-[#1E3A8A] font-medium hover:underline disabled:opacity-45"
                >
                  全选未译完书籍 ({multiBookStats.untranslatedIds.length})
                </button>
                <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
                <button
                  type="button"
                  disabled={isMultiBookRunning || multiBookSelectedIds.length === 0}
                  onClick={() => onSelectMultiBooks([])}
                  className="text-[#57534E] hover:text-[#1C1917] disabled:opacity-45"
                >
                  清空勾选
                </button>
              </div>
              <span className="text-[#78716C]">
                每批译完自动存盘至 IndexedDB；遇到限流 (429) 自动退避重连
              </span>
            </div>
          </div>

          {/* Book Queue List */}
          <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#1C1917]">书库待译队列列表</h3>
              <span className="text-xs text-[#57534E]">
                可在步骤 01 批量拖入多个 .epub 文件快速入库
              </span>
            </div>

            {bookRecords.length === 0 ? (
              <div className="p-10 text-center text-sm text-[#57534E]">
                书库暂无书籍记录，请先在步骤 01 上传一个或多个 .epub 文件。
              </div>
            ) : (
              <div className="divide-y divide-[#E5DFD3]">
                {bookRecords.map((rec) => {
                  const isSelected = multiBookSelectedIds.includes(rec.id);
                  const isActiveWorkspace = rec.id === activeBookId;
                  const task = multiBookTaskStates[rec.id];
                  const workflowMeta = EPUB_STATUS_META[rec.status] || EPUB_STATUS_META.parsed;

                  const totalChaps = rec.chapters?.length || rec.chaptersCount || 0;
                  const doneChaps =
                    task?.status === 'running'
                      ? task.completedChapters
                      : (rec.chapters || []).filter((ch) => {
                          const st = rec.translationStates?.[ch.id];
                          if (st?.status === 'completed') return true;
                          const sents = ch.Paragraphs.flatMap((p) =>
                            p.Type === 1 ? p.Sentences.filter((s) => s.Text.trim()) : []
                          );
                          return sents.length > 0 && sents.every((s) => s.Translation.trim());
                        }).length;

                  const pct =
                    rec.totalSentences > 0
                      ? Math.round((rec.translatedSentences / rec.totalSentences) * 100)
                      : 0;
                  const isFullyTranslated =
                    rec.totalSentences > 0 && rec.translatedSentences >= rec.totalSentences;

                  return (
                    <div
                      key={rec.id}
                      className={`p-4 space-y-2.5 transition-colors ${
                        task?.status === 'running'
                          ? 'bg-[#1E3A8A]/4'
                          : isSelected
                            ? 'bg-[#FBF9F5]'
                            : 'bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={task?.status === 'running'}
                            onChange={() => onToggleMultiBookSelect(rec.id)}
                            aria-label={`选择《${rec.titleDisplay || rec.fileName}》`}
                            className="mt-1 rounded border-[#D6CEBE] shrink-0 cursor-pointer disabled:opacity-50"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-[#1C1917] truncate">
                                {rec.titleDisplay || rec.fileName || '未命名书籍'}
                              </span>
                              {isActiveWorkspace && (
                                <span className="text-[11px] font-medium text-[#1E3A8A] whitespace-nowrap shrink-0">
                                  当前工作区正在打开
                                </span>
                              )}
                              <span className={`text-[11px] font-semibold ${workflowMeta.toneClass}`}>
                                {workflowMeta.label}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-xs text-[#57534E] font-mono tabular-nums">
                              {rec.authorDisplay && (
                                <>
                                  <span className="font-sans">{rec.authorDisplay}</span>
                                  <span aria-hidden="true">·</span>
                                </>
                              )}
                              <span>
                                {doneChaps}/{totalChaps} 章
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {rec.translatedSentences}/{rec.totalSentences} 句 ({pct}%)
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[200px]">{rec.fileName}</span>
                            </div>

                            {/* Task Status Line */}
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              {task?.status === 'running' && (
                                <span className="inline-flex items-center gap-1.5 text-[#1E3A8A] font-medium">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  正在翻译：{task.currentChapterName || '准备章节...'}
                                </span>
                              )}
                              {task?.status === 'queued' && (
                                <span className="text-[#57534E]">排队等待空余并发槽位...</span>
                              )}
                              {(task?.status === 'completed' ||
                                (!task && isFullyTranslated)) && (
                                <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  全书翻译已完成
                                </span>
                              )}
                              {task?.status === 'cancelled' && (
                                <span className="text-[#B45309] font-medium">
                                  已中止（已保存断点进度）
                                </span>
                              )}
                              {task?.status === 'failed' && (
                                <span className="inline-flex items-center gap-1 text-[#B91C1C] font-medium">
                                  <AlertCircle className="w-3.5 h-3.5" />
                                  失败：{task.error || '请检查模型接口后重试'}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {task?.status === 'running' ? (
                            <button
                              type="button"
                              onClick={() => onCancelSingleBookInQueue(rec.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#B45309] bg-white border border-[#B45309]/30 rounded hover:bg-[#B45309]/5 whitespace-nowrap shrink-0"
                            >
                              <Square className="w-3 h-3" />
                              中止此书
                            </button>
                          ) : (
                            (task?.status === 'failed' || task?.status === 'cancelled') && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (ensureLlmConfigReady()) {
                                    onRetrySingleBookInQueue(rec.id);
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#B91C1C] bg-[#B91C1C]/5 border border-[#B91C1C]/30 rounded hover:bg-[#B91C1C]/10 whitespace-nowrap shrink-0"
                              >
                                <RotateCw className="w-3 h-3" />
                                断点重试
                              </button>
                            )
                          )}

                          {!isActiveWorkspace && (
                            <button
                              type="button"
                              onClick={() => onLoadBookRecord(rec)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5 whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="w-3 h-3" />
                              载入工作区查看
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="pl-7">
                        <div className="w-full h-1.5 bg-[#EBE6DF] rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all duration-200 ${
                              task?.status === 'failed'
                                ? 'bg-[#B91C1C]'
                                : isFullyTranslated
                                  ? 'bg-[#15803D]'
                                  : 'bg-[#1E3A8A]'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
      {/* Progress & Queue Action Bar */}
      <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-3 text-sm font-semibold text-[#1C1917]">
              <span>现存章节整体翻译进度</span>
              <span className="font-mono tabular-nums text-[#1E3A8A]">{stats.percent}%</span>
            </div>
            <div className="text-xs text-[#57534E] font-mono tabular-nums flex flex-wrap items-center gap-2">
              <span>已完成 {stats.completedChapters}/{chapters.length} 章</span>
              <span aria-hidden="true">·</span>
              <span>已译句数 {stats.translatedSentences}/{stats.totalSentences}</span>
              <span aria-hidden="true">·</span>
              <span>现存总词数 {stats.totalWords.toLocaleString()} 词</span>
              {stats.failedChapters > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#B91C1C] font-sans font-medium">
                    {stats.failedChapters} 章失败（可直接续译或单章重试）
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {isQueueRunning ? (
              <button
                type="button"
                onClick={onStopQueue}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                停止批量翻译
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={chapters.length === 0 || !hasRemaining}
                  onClick={() => {
                    if (ensureLlmConfigReady()) {
                      onStartOrContinueQueue({ skipFailed: false });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Play className="w-4 h-4" />
                  {hasCompletedAny || stats.failedChapters > 0
                    ? '继续翻译（从失败/未完成章节接着译）'
                    : '开始逐章翻译'}
                </button>

                {stats.failedChapters > 0 && stats.pendingChapters > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (ensureLlmConfigReady()) {
                        onStartOrContinueQueue({ skipFailed: true });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] whitespace-nowrap shrink-0"
                  >
                    <SkipForward className="w-4 h-4" />
                    跳过失败章继续后续
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <div className="w-full h-2 bg-[#EBE6DF] rounded-full overflow-hidden">
          <div
            className="h-full bg-[#1E3A8A] transition-all duration-200"
            style={{ width: `${stats.percent}%` }}
          />
        </div>
      </div>

      {/* Main Split: Chapter Queue + Bilingual Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Chapter Translation Queue List */}
        <div className="lg:col-span-6 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#1C1917]">章节翻译队列与单章控制</h3>
            <span className="text-xs text-[#57534E]">点击章节可在右侧实时预览双语对照</span>
          </div>

          {chapters.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#57534E]">暂无可翻译的现存章节</div>
          ) : (
            <div className="divide-y divide-[#E5DFD3] max-h-[620px] overflow-y-auto">
              {chapters.map((chap, idx) => {
                const state = translationStates[chap.id];
                const isTranslating =
                  activeTranslatingChapterId === chap.id || state?.status === 'translating';
                const total = chap.Paragraphs.reduce(
                  (s, p) => s + (p.Type === 1 ? p.Sentences.filter((st) => st.Text.trim()).length : 0),
                  0
                );
                const done = chap.Paragraphs.reduce(
                  (s, p) =>
                    s +
                    (p.Type === 1
                      ? p.Sentences.filter((st) => st.Text.trim() && st.Translation.trim()).length
                      : 0),
                  0
                );
                const status = isTranslating
                  ? 'translating'
                  : state?.status || (total > 0 && done === total ? 'completed' : 'idle');
                const isSelected = previewChapter?.id === chap.id;
                const wordCount = countChapterWords(chap);
                const sentenceSlotsForEstimate = chap.Paragraphs.flatMap((p) =>
                  p.Type === 1
                    ? p.Sentences.filter((st) => st.Text.trim()).map((st) => ({ text: st.Text }))
                    : []
                );
                const estimatedBatchCount = buildChapterTranslationBatches(
                  sentenceSlotsForEstimate,
                  llmConfig
                ).length;

                return (
                  <div
                    key={chap.id}
                    className={`p-4 space-y-2.5 transition-colors ${
                      isSelected ? 'bg-[#1E3A8A]/5' : 'hover:bg-[#FBF9F5]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setPreviewChapterId(chap.id)}
                        className="flex-1 min-w-0 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono tabular-nums text-[#78716C]">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="text-sm font-semibold text-[#1C1917] truncate">
                            {chap.Name || '未命名章节'}
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono tabular-nums text-[#57534E]">
                            {done}/{total} 句
                          </span>
                          <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
                          <span className="font-mono tabular-nums text-[#57534E]">
                            {wordCount.toLocaleString()} 词
                          </span>
                          {total > 0 && (
                            <>
                              <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
                              <span className="font-mono tabular-nums text-[#57534E]">
                                {estimatedBatchCount === 1
                                  ? '1 批整章发送'
                                  : `分 ${estimatedBatchCount} 批发送`}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-[#D6CEBE]">·</span>

                          {status === 'translating' && (
                            <span className="inline-flex items-center gap-1 text-[#1E3A8A] font-medium">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              翻译中
                              {state?.activeTier
                                ? ` (级别 ${state.activeTier}${
                                    state.activeRetryCount && state.activeRetryCount > 0
                                      ? ` · 第 ${state.activeRetryCount}/3 次重试`
                                      : ''
                                  })`
                                : '...'}
                            </span>
                          )}
                          {status === 'completed' && (
                            <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              已完成
                            </span>
                          )}
                          {status === 'failed' && (
                            <span className="inline-flex items-center gap-1 text-[#B91C1C] font-medium">
                              <AlertCircle className="w-3.5 h-3.5" />
                              翻译失败
                            </span>
                          )}
                          {status === 'cancelled' && (
                            <span className="text-[#B45309] font-medium">已取消</span>
                          )}
                          {status === 'idle' && <span className="text-[#78716C]">待翻译</span>}
                        </div>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isTranslating ? (
                          <button
                            type="button"
                            onClick={() => onCancelSingleChapter(chap.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#B45309] bg-white border border-[#B45309]/30 rounded hover:bg-[#B45309]/5 whitespace-nowrap shrink-0"
                          >
                            <Square className="w-3 h-3" />
                            中止
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isQueueRunning}
                            onClick={() => {
                              if (ensureLlmConfigReady()) {
                                setPreviewChapterId(chap.id);
                                onTranslateSingleChapter(chap.id);
                              }
                            }}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 ${
                              status === 'failed'
                                ? 'text-[#B91C1C] bg-[#B91C1C]/5 border-[#B91C1C]/30 hover:bg-[#B91C1C]/10'
                                : status === 'completed'
                                  ? 'text-[#1E3A8A] bg-white border-[#1E3A8A]/30 hover:bg-[#1E3A8A]/5'
                                  : 'text-[#1C1917] bg-[#F4F0E8] border-[#D6CEBE] hover:bg-[#EBE6DF]'
                            }`}
                          >
                            {status === 'failed' ? (
                              <>
                                <RotateCw className="w-3 h-3" />
                                重试此章
                              </>
                            ) : status === 'completed' ? (
                              <>
                                <RefreshCw className="w-3 h-3" />
                                重新翻译此章
                              </>
                            ) : (
                              <>
                                <Play className="w-3 h-3" />
                                翻译此章
                              </>
                            )}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => onRequestDeleteChapters([chap.id])}
                          title="删除此章节"
                          className="p-1.5 text-[#78716C] hover:text-[#B91C1C] hover:bg-[#B91C1C]/10 rounded transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {state?.error && status === 'failed' && (
                      <div className="p-2.5 rounded bg-[#B91C1C]/5 border border-[#B91C1C]/20 text-xs text-[#B91C1C] space-y-2">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <span className="break-words flex-1">错误：{state.error}</span>
                          {state.lastFailureDetail && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedChapterFailureIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(chap.id)) next.delete(chap.id);
                                  else next.add(chap.id);
                                  return next;
                                })
                              }
                              className="px-2 py-0.5 text-[11px] font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5 whitespace-nowrap shrink-0"
                            >
                              {expandedChapterFailureIds.has(chap.id)
                                ? '收起输入与返回'
                                : '查看输入与返回结果'}
                            </button>
                          )}
                        </div>

                        {state.lastFailureDetail && expandedChapterFailureIds.has(chap.id) && (
                          <div className="space-y-2 pt-2 border-t border-[#B91C1C]/15 text-[#1C1917]">
                            <div className="text-[11px] font-mono tabular-nums text-[#57534E]">
                              停止时状态：级别 {state.lastFailureDetail.tier} · 本批{' '}
                              {state.lastFailureDetail.batchSentenceCount} 句 ·{' '}
                              {ERROR_CATEGORY_LABELS[state.lastFailureDetail.category]}
                            </div>
                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-medium text-[#44403C]">
                                  发送输入（Prompt & 原句）
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyText(
                                      `chap_in_${chap.id}`,
                                      state.lastFailureDetail!.requestInput
                                    )
                                  }
                                  className="text-[#1E3A8A] hover:underline"
                                >
                                  {copiedKey === `chap_in_${chap.id}` ? '已复制' : '复制输入'}
                                </button>
                              </div>
                              <pre className="p-2 bg-white border border-[#E5DFD3] rounded max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">
                                {state.lastFailureDetail.requestInput || '（无输入内容）'}
                              </pre>
                            </div>
                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-medium text-[#44403C]">
                                  模型原始返回结果（Raw Output）
                                </span>
                                <button
                                  type="button"
                                  disabled={!state.lastFailureDetail.rawOutput}
                                  onClick={() =>
                                    handleCopyText(
                                      `chap_out_${chap.id}`,
                                      state.lastFailureDetail!.rawOutput
                                    )
                                  }
                                  className="text-[#1E3A8A] hover:underline disabled:opacity-40"
                                >
                                  {copiedKey === `chap_out_${chap.id}` ? '已复制' : '复制返回'}
                                </button>
                              </div>
                              <pre className="p-2 bg-white border border-[#E5DFD3] rounded max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">
                                {state.lastFailureDetail.rawOutput ||
                                  '（无返回内容，例如请求超时或网络连接中断）'}
                              </pre>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Post-Translation Bilingual Preview & Inline Correction */}
        <div className="lg:col-span-6 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-[#1C1917] truncate">
                译后双语预览：{previewChapter?.Name || '未选择章节'}
              </h3>
            </div>
            {previewChapter && !isQueueRunning && (
              <button
                type="button"
                onClick={() => {
                  if (ensureLlmConfigReady()) {
                    onTranslateSingleChapter(previewChapter.id);
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3 h-3" />
                {translationStates[previewChapter.id]?.status === 'completed'
                  ? '重新翻译本章'
                  : translationStates[previewChapter.id]?.status === 'failed'
                    ? '重试本章翻译'
                    : '翻译本章'}
              </button>
            )}
          </div>

          {!previewChapter ? (
            <div className="p-10 text-center text-sm text-[#57534E]">请选择左侧章节查看双语对照译文</div>
          ) : (
            <div className="p-5 space-y-4 max-h-[620px] overflow-y-auto">
              {previewChapter.Paragraphs.map((para, pIdx) => {
                if (para.Type !== 1) {
                  return (
                    <div
                      key={para.id}
                      className="px-3 py-2 text-xs text-[#57534E] bg-[#FBF9F5] border border-[#E5DFD3] rounded font-mono"
                    >
                      [媒体段落 Type={para.Type}] {para.MediaUrl || '无媒体地址'}
                    </div>
                  );
                }

                return (
                  <div key={para.id} className="space-y-2 border-b border-[#E5DFD3] pb-4 last:border-b-0">
                    <div className="text-[11px] font-mono text-[#78716C]">段落 #{pIdx + 1}</div>
                    {para.Sentences.map((sent, sIdx) => (
                      <div
                        key={sIdx}
                        className="p-3 bg-[#FBF9F5] border border-[#E5DFD3] rounded space-y-2"
                      >
                        <p className="text-sm text-[#1C1917] leading-relaxed font-serif-prose">
                          {sent.Text}
                        </p>
                        <textarea
                          rows={2}
                          value={sent.Translation}
                          onChange={(e) =>
                            onUpdateSentenceTranslation(
                              previewChapter.id,
                              para.id,
                              sIdx,
                              e.target.value
                            )
                          }
                          placeholder="等待大模型翻译，或在此手动微调译文..."
                          className="w-full px-2.5 py-1.5 text-sm text-[#1E3A8A] bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A] leading-relaxed"
                        />
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
        </>
      )}
    </div>
  );
};
