import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
  Zap,
} from 'lucide-react';
import {
  ChapterTranslationState,
  EpubLibraryRecord,
  LlmConfig,
  MultiBookTaskState,
  OperationLog,
  ThinkingEffort,
  ThinkingProtocol,
  TranslationBatchStrategy,
  WorkspaceChapter,
} from '../types/epub';
import {
  buildChapterTranslationBatches,
  countChapterWords,
  EPUB_STATUS_META,
} from '../utils/jsonTransform';
import { isLocalOrLanUrl, LlmTestResult, testLlmConnection } from '../utils/apiClients';
import { loadApiConfigCollapsed, saveApiConfigCollapsed } from '../utils/storage';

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
    testedAt: number;
  } | null>(null);
  const testAbortRef = useRef<AbortController | null>(null);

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
    onLog?.('info', '模型测试', `开始测试大模型接口：${llmConfig.model}`);

    try {
      const result = await testLlmConnection(llmConfig, controller.signal);
      setLlmTestOutcome({
        ok: true,
        result,
        testedAt: Date.now(),
      });
      onLog?.(
        'success',
        '模型测试',
        `大模型「${result.model}」测试通过（耗时 ${result.latencyMs}ms）`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        onLog?.('warning', '模型测试', '已取消大模型测试');
      } else {
        const msg = err instanceof Error ? err.message : '大模型测试失败';
        setLlmTestOutcome({
          ok: false,
          error: msg,
          testedAt: Date.now(),
        });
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
                  {llmConfig.enableThinking ? '思考开启' : '思考关闭'}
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
              <label className="block text-xs font-medium text-[#44403C] mb-1">温度</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="2"
                value={llmConfig.temperature}
                onChange={(e) =>
                  onUpdateLlmConfig({ ...llmConfig, temperature: Number(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1">
                超时 ({Math.round((llmConfig.timeoutMs || 300000) / 1000)}秒)
              </label>
              <input
                type="number"
                step="10000"
                min="5000"
                max="900000"
                value={llmConfig.timeoutMs}
                onChange={(e) =>
                  onUpdateLlmConfig({ ...llmConfig, timeoutMs: Number(e.target.value) })
                }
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
                <span>单次请求最大句数：</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={llmConfig.sentencesPerBatch || 50}
                  onChange={(e) =>
                    onUpdateLlmConfig({
                      ...llmConfig,
                      sentencesPerBatch: Number(e.target.value) || 50,
                    })
                  }
                  className="w-20 px-2 py-1 text-xs font-mono tabular-nums bg-white border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </label>
              <span className="text-[#57534E]">
                按每批最多 {llmConfig.sentencesPerBatch || 50} 句顺序请求，严格单章内分批，翻译完本章再开始下一章（不跨章拼接）。
              </span>
            </div>
          )}

          {/* Thinking Mode Configuration (Default Off) */}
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
                关闭（默认）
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
                <option value="none">不额外传参（通用兼容）</option>
                <option value="enable_thinking">enable_thinking（Qwen / 硅基 / vLLM）</option>
                <option value="reasoning_effort">reasoning_effort（OpenAI / Gemini 兼容）</option>
                <option value="thinking_type">thinking.type（豆包 / 智谱 GLM）</option>
              </select>
            </label>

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

            <span className="text-[#57534E] font-mono">
              {(() => {
                const proto = llmConfig.thinkingProtocol || 'none';
                const on = Boolean(llmConfig.enableThinking);
                if (proto === 'enable_thinking') {
                  return `请求参数：enable_thinking=${on ? 'true' : 'false'}`;
                }
                if (proto === 'reasoning_effort') {
                  return `请求参数：reasoning_effort="${on ? llmConfig.thinkingEffort || 'medium' : 'none'}"`;
                }
                if (proto === 'thinking_type') {
                  return `请求参数：thinking={type:"${on ? 'enabled' : 'disabled'}"}`;
                }
                return on ? '请求参数：reasoning_effort="medium"' : '当前不附加思考字段';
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

        {llmTestOutcome && (
          <div
            className={`p-3.5 rounded-md border text-xs space-y-2 ${
              llmTestOutcome.ok
                ? 'bg-[#15803D]/5 border-[#15803D]/25 text-[#1C1917]'
                : 'bg-[#B91C1C]/5 border-[#B91C1C]/25 text-[#B91C1C]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold">
                {llmTestOutcome.ok ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0" />
                    <span className="text-[#15803D]">连接与 JSON 翻译格式测试通过</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-4 h-4 text-[#B91C1C] shrink-0" />
                    <span>大模型测试失败</span>
                  </>
                )}
              </div>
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
            </div>

            {llmTestOutcome.ok && llmTestOutcome.result ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                {llmTestOutcome.result.samplePairs.map((pair, idx) => (
                  <div
                    key={idx}
                    className="p-2 bg-white border border-[#E5DFD3] rounded space-y-0.5"
                  >
                    <div className="text-[#57534E] font-serif-prose">
                      {idx + 1}. {pair.source}
                    </div>
                    <div className="text-[#1E3A8A] font-medium">{pair.translation}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div>{llmTestOutcome.error}</div>
            )}
          </div>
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
                              翻译中...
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
                      <div className="p-2.5 rounded bg-[#B91C1C]/5 border border-[#B91C1C]/20 text-xs text-[#B91C1C]">
                        错误：{state.error}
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
