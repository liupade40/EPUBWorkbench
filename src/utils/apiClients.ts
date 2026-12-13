import {
  LlmConfig,
  MediaAssetRecord,
  ResponseFormatMode,
  SubmitApiConfig,
  TargetBookJson,
  TranslationDegradeTier,
  TranslationErrorCategory,
  UploadApiConfig,
  WorkspaceChapter,
} from '../types/epub';
import {
  computeTranslationDegradeTiers,
  MIN_TRANSLATION_BATCH_SENTENCES,
  takeNextTranslationBatch,
} from './jsonTransform';
import { compressImageToWebp, WebpCompressionResult } from './imageCompression';

function assertHttpUrl(rawUrl: string, fieldLabel: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error(`请先填写${fieldLabel}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${fieldLabel} 格式无效，请填写完整的 http:// 或 https:// 地址`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${fieldLabel} 仅支持 http:// 或 https:// 协议`);
  }
  return trimmed;
}

function safeParseHeaders(headersJson: string): Record<string, string> {
  if (!headersJson || !headersJson.trim()) return {};
  const parsed = JSON.parse(headersJson);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('自定义请求头必须是一个 JSON 对象');
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === 'string') out[k] = v;
    else if (v !== null && v !== undefined) out[k] = String(v);
  }
  return out;
}

function getValueByPath(obj: unknown, dotPath: string): string {
  if (!obj || typeof obj !== 'object') return '';
  if (dotPath.trim()) {
    const parts = dotPath.trim().split('.');
    let curr: unknown = obj;
    for (const part of parts) {
      if (curr && typeof curr === 'object') {
        const rec = curr as Record<string, unknown>;
        if (part in rec) {
          curr = rec[part];
        } else {
          const ciKey = Object.keys(rec).find((k) => k.toLowerCase() === part.toLowerCase());
          if (ciKey) {
            curr = rec[ciKey];
          } else {
            curr = undefined;
            break;
          }
        }
      } else {
        curr = undefined;
        break;
      }
    }
    if (typeof curr === 'string' && curr.trim()) return curr.trim();
  }

  // Fallback heuristics for common upload response shapes (including ASP.NET AjaxResult<string>)
  const record = obj as Record<string, unknown>;
  if (typeof record.url === 'string' && record.url.trim()) return record.url.trim();
  if (record.data && typeof record.data === 'object') {
    const d = record.data as Record<string, unknown>;
    if (typeof d.url === 'string' && d.url.trim()) return d.url.trim();
    if (typeof d.imageUrl === 'string' && d.imageUrl.trim()) return d.imageUrl.trim();
    if (typeof d.src === 'string' && d.src.trim()) return d.src.trim();
  }
  if (typeof record.data === 'string' && record.data.trim()) {
    return record.data.trim();
  }
  if (typeof record.Data === 'string' && record.Data.trim()) {
    return record.Data.trim();
  }
  return '';
}

class LlmRequestError extends Error {
  readonly category: TranslationErrorCategory;
  readonly httpStatus?: number;
  readonly rawOutput: string;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: {
      category: TranslationErrorCategory;
      httpStatus?: number;
      rawOutput?: string;
      retryable?: boolean;
    }
  ) {
    super(message);
    this.name = 'LlmRequestError';
    this.category = options.category;
    this.httpStatus = options.httpStatus;
    this.rawOutput = options.rawOutput ?? '';
    this.retryable = options.retryable ?? true;
  }
}

export class TranslationStopError extends Error {
  readonly tier: TranslationDegradeTier;
  readonly category: TranslationErrorCategory;
  readonly batchSentenceCount: number;
  readonly requestInput: string;
  readonly rawOutput: string;

  constructor(
    message: string,
    detail: {
      tier: TranslationDegradeTier;
      category: TranslationErrorCategory;
      batchSentenceCount: number;
      requestInput: string;
      rawOutput: string;
    }
  ) {
    super(message);
    this.name = 'TranslationStopError';
    this.tier = detail.tier;
    this.category = detail.category;
    this.batchSentenceCount = detail.batchSentenceCount;
    this.requestInput = detail.requestInput;
    this.rawOutput = detail.rawOutput;
  }
}

export interface TranslationAttemptEvent {
  tier: TranslationDegradeTier;
  tierLabel: string;
  attemptIndex: number;
  maxAttemptsInTier: number;
  batchSentenceCount: number;
  ok: boolean;
  category?: TranslationErrorCategory;
  errorMessage?: string;
  requestInput: string;
  rawOutput: string;
  isFinalStop?: boolean;
  willDegradeToTier?: TranslationDegradeTier;
  nextBatchSentenceCount?: number;
}

/**
 * Repairs common LLM JSON syntax errors in Chinese translation output:
 * 1) Using Chinese curly quotes (“ or ”) as JSON string delimiters outside strings
 *    (e.g. `"吗？”", “那当然。至少他的灵魂是。”]`)
 * 2) Unescaped ASCII double quotes inside JSON strings
 * 3) Raw unescaped newlines inside JSON strings & trailing commas
 */
function repairChineseQuoteDelimiters(raw: string): string {
  const len = raw.length;
  let out = '';
  let inString = false;
  let openedByCurly = false;
  let escaped = false;
  let lastNonWsOutside = '';

  const peekNextNonWs = (fromIdx: number): string => {
    for (let j = fromIdx; j < len; j++) {
      const ch = raw[j];
      if (!/\s/.test(ch)) return ch;
    }
    return '';
  };

  for (let i = 0; i < len; i++) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') {
        inString = true;
        openedByCurly = false;
        out += '"';
      } else if (
        (ch === '“' || ch === '”') &&
        (lastNonWsOutside === '[' || lastNonWsOutside === ',' || lastNonWsOutside === ':')
      ) {
        inString = true;
        openedByCurly = true;
        out += '"';
      } else {
        out += ch;
        if (!/\s/.test(ch)) {
          lastNonWsOutside = ch;
        }
      }
      continue;
    }

    // Inside string
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += '\\';
      escaped = true;
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
      continue;
    }
    if (ch === '\r') {
      continue;
    }

    if (!openedByCurly && ch === '"') {
      const next = peekNextNonWs(i + 1);
      if (next === ',' || next === ']' || next === '}' || next === ':' || next === '') {
        inString = false;
        out += '"';
        lastNonWsOutside = '"';
      } else {
        out += '\\"';
      }
      continue;
    }

    if (openedByCurly && (ch === '”' || ch === '"')) {
      const next = peekNextNonWs(i + 1);
      if (next === ',' || next === ']' || next === '}' || next === '') {
        inString = false;
        openedByCurly = false;
        out += '"';
        lastNonWsOutside = '"';
      } else if (ch === '"') {
        out += '\\"';
      } else {
        out += ch;
      }
      continue;
    }

    out += ch;
  }

  return out.replace(/,\s*([\]}])/g, '$1');
}

function tryParseJsonWithFallback(raw: string): { parsed: unknown; repaired: boolean } {
  const candidates: string[] = [raw];
  const objMatch = raw.match(/\{[\s\S]*\}/);
  const arrMatch = raw.match(/\[[\s\S]*\]/);
  if (objMatch && objMatch[0] !== raw) candidates.push(objMatch[0]);
  if (arrMatch && arrMatch[0] !== raw) candidates.push(arrMatch[0]);

  let firstError: unknown = null;
  for (const candidate of candidates) {
    try {
      return { parsed: JSON.parse(candidate), repaired: false };
    } catch (err) {
      if (!firstError) firstError = err;
    }
  }

  // Fallback: attempt safe repair of misplaced Chinese curly-quote JSON delimiters / unescaped quotes
  for (const candidate of candidates) {
    try {
      const repaired = repairChineseQuoteDelimiters(candidate);
      return { parsed: JSON.parse(repaired), repaired: true };
    } catch {
      // continue
    }
  }

  const msg = firstError instanceof Error ? firstError.message : '无法解析 JSON';
  throw new LlmRequestError(`JSON 格式解析失败: ${msg}`, {
    category: 'json_format',
    rawOutput: raw,
    retryable: true,
  });
}

function extractTranslationsWithMeta(
  content: string,
  expectedLength: number
): { translations: string[]; repairedByFallback: boolean } {
  const cleaned = content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const { parsed, repaired } = tryParseJsonWithFallback(cleaned);

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    if (Array.isArray(rec.translations)) list = rec.translations;
    else if (Array.isArray(rec.Translations)) list = rec.Translations;
    else if (Array.isArray(rec.results)) list = rec.results;
    else if (Array.isArray(rec.items)) list = rec.items;
  }

  if (!list) {
    throw new LlmRequestError('模型返回的 JSON 中缺少 translations 数组', {
      category: 'json_format',
      rawOutput: content,
      retryable: true,
    });
  }

  const normalized = list.map((item) => {
    if (typeof item === 'string') return item.trim();
    if (item && typeof item === 'object') {
      const r = item as Record<string, unknown>;
      return String(r.Translation ?? r.translation ?? r.text ?? r.zh ?? '').trim();
    }
    return String(item ?? '').trim();
  });

  if (normalized.length !== expectedLength) {
    throw new LlmRequestError(
      `模型返回句数不匹配（预期 ${expectedLength} 句，实际返回 ${normalized.length} 句）`,
      {
        category: 'count_mismatch',
        rawOutput: content,
        retryable: true,
      }
    );
  }

  return { translations: normalized, repairedByFallback: repaired };
}

function extractTranslationsFromContent(content: string, expectedLength: number): string[] {
  return extractTranslationsWithMeta(content, expectedLength).translations;
}

export interface TranslationBookContext {
  titleCN?: string;
  titleEN?: string;
  author?: string;
}

export interface LlmTestDebugDetail {
  requestedResponseFormatMode: ResponseFormatMode;
  appliedResponseFormatMode?: ResponseFormatMode;
  sentResponseFormat?: Record<string, unknown>;
  sentSystemPrompt: string;
  sentUserPrompt: string;
  rawOutput: string;
}

export class LlmTestError extends Error {
  debug: LlmTestDebugDetail;

  constructor(message: string, debug: LlmTestDebugDetail) {
    super(message);
    this.name = 'LlmTestError';
    this.debug = debug;
  }
}

export interface LlmTestResult {
  latencyMs: number;
  model: string;
  samplePairs: Array<{ tag?: string; source: string; translation: string }>;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  requestedResponseFormatMode: ResponseFormatMode;
  appliedResponseFormatMode: ResponseFormatMode;
  sentResponseFormat?: Record<string, unknown>;
  sentSystemPrompt: string;
  sentUserPrompt: string;
  rawOutput: string;
  repairedByFallback: boolean;
}

function buildTranslationUserPrompt(
  sentences: string[],
  options?: {
    bookContext?: TranslationBookContext;
    chapterTitle?: string;
    progressLine?: string;
  }
): string {
  const contextLines: string[] = [];
  const bookContext = options?.bookContext;
  if (bookContext?.titleEN?.trim() || bookContext?.titleCN?.trim()) {
    const names = [
      bookContext.titleCN?.trim() ? `《${bookContext.titleCN.trim()}》` : '',
      bookContext.titleEN?.trim() || '',
    ]
      .filter(Boolean)
      .join(' / ');
    contextLines.push(`Book Title: ${names}`);
  }
  if (bookContext?.author?.trim()) {
    contextLines.push(`Author: ${bookContext.author.trim()}`);
  }
  if (options?.chapterTitle?.trim()) {
    contextLines.push(`Chapter Title: ${options.chapterTitle.trim()}`);
  }

  const numberedList = sentences.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
  return [
    ...contextLines,
    options?.progressLine || '',
    'Use consistent literary character names, proper nouns, and tone appropriate for this classic work.',
    `Translate the following ${sentences.length} numbered items into Simplified Chinese, strictly 1-to-1 (even if one numbered item contains a complete quoted speech with multiple sentences, keep its entire translation as a single string in the corresponding slot).`,
    `Return ONLY a valid RFC 8259 JSON object: {"translations": ["译文1", "译文2", ...]} with exactly ${sentences.length} items in order. Use ONLY ASCII double quotes (") for JSON string boundaries—never Chinese curly quotes (“ or ”) as JSON delimiters—and escape any internal ASCII " as \\".`,
    '',
    numberedList,
  ]
    .filter((line, i, arr) => !(line === '' && i > 0 && arr[i - 1] === ''))
    .join('\n');
}

function buildResponseFormatPayload(mode: ResponseFormatMode): Record<string, unknown> | undefined {
  if (mode === 'json_schema') {
    return {
      type: 'json_schema',
      json_schema: {
        name: 'chapter_translations',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            translations: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['translations'],
          additionalProperties: false,
        },
      },
    };
  }
  if (mode === 'json_object') {
    return { type: 'json_object' };
  }
  return undefined;
}

function applyOptionalLlmParams(
  payload: Record<string, unknown>,
  config: LlmConfig,
  responseFormatOverride?: ResponseFormatMode
): void {
  if (config.sendMaxTokens && Number(config.maxOutputTokens) > 0) {
    payload.max_tokens = Number(config.maxOutputTokens);
  }

  const effectiveResponseMode: ResponseFormatMode =
    responseFormatOverride ?? config.responseFormatMode ?? 'json_schema';
  const rf = buildResponseFormatPayload(effectiveResponseMode);
  if (rf) {
    payload.response_format = rf;
  }

  const thinkingProtocol = config.thinkingProtocol || 'none';
  const thinkingEnabled = Boolean(config.enableThinking);
  if (thinkingProtocol === 'enable_thinking') {
    payload.enable_thinking = thinkingEnabled;
    if (thinkingEnabled && Number(config.thinkingBudget) > 0) {
      payload.thinking_budget = Math.floor(Number(config.thinkingBudget));
    }
  } else if (thinkingProtocol === 'reasoning_effort') {
    payload.reasoning_effort = thinkingEnabled ? config.thinkingEffort || 'medium' : 'none';
  } else if (thinkingProtocol === 'thinking_type') {
    payload.thinking = { type: thinkingEnabled ? 'enabled' : 'disabled' };
  } else if (thinkingEnabled) {
    payload.reasoning_effort = config.thinkingEffort || 'medium';
  }
}

export function isLocalOrLanUrl(rawUrl: string): boolean {
  if (!rawUrl || !rawUrl.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4Match) return false;
  const [, aStr, bStr] = ipv4Match;
  const a = Number(aStr);
  const b = Number(bStr);
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isLoopbackHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '::1' || host.startsWith('127.');
  } catch {
    return false;
  }
}

async function sendChatCompletionRequest(
  config: LlmConfig,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
  timeoutOverrideMs?: number
): Promise<{
  content: string;
  model?: string;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
}> {
  const validatedBaseUrl = assertHttpUrl(config.baseUrl, '大模型 API Base URL');
  const isLocalTarget = isLocalOrLanUrl(validatedBaseUrl);
  if (!config.apiKey.trim() && !isLocalTarget) {
    throw new Error('请先填写大模型 API Key');
  }
  if (!config.model.trim()) {
    throw new Error('请先填写大模型名称 (Model Name)');
  }

  const timeoutController = new AbortController();
  const effectiveTimeout = Math.max(
    5000,
    timeoutOverrideMs ?? (Number(config.timeoutMs) || 300000)
  );
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    timeoutController.abort(new Error(`请求超时 (${Math.round(effectiveTimeout / 1000)}秒)`));
  }, effectiveTimeout);

  const forwardAbort = () => timeoutController.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('翻译任务已取消', 'AbortError');
    }
    signal.addEventListener('abort', forwardAbort, { once: true });
  }

  const normalized = validatedBaseUrl.replace(/\/+$/, '');
  const directEndpoint = normalized.endsWith('/chat/completions')
    ? normalized
    : `${normalized}/chat/completions`;

  const doDirectFetch = async () => {
    const directHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (config.apiKey.trim()) {
      directHeaders['Authorization'] = `Bearer ${config.apiKey.trim()}`;
    }
    const res = await fetch(directEndpoint, {
      method: 'POST',
      headers: directHeaders,
      body: JSON.stringify(payload),
      signal: timeoutController.signal,
    });
    return { status: res.status, text: await res.text() };
  };

  let responseText = '';
  let status = 0;

  try {
    try {
      const direct = await doDirectFetch();
      status = direct.status;
      responseText = direct.text;
    } catch (directErr) {
      if (signal?.aborted) throw directErr;
      if (timeoutController.signal.aborted || timedOut) {
        throw new LlmRequestError(`请求超时 (${Math.round(effectiveTimeout / 1000)}秒)`, {
          category: 'timeout',
          rawOutput: '',
          retryable: true,
        });
      }
      const msg = directErr instanceof Error ? directErr.message : '网络请求失败';
      if (isLocalTarget) {
        const isHttpsPage =
          typeof window !== 'undefined' && window.location.protocol === 'https:';
        const isHttpTarget = /^http:\/\//i.test(directEndpoint);
        if (isHttpsPage && isHttpTarget && !isLoopbackHost(directEndpoint)) {
          throw new LlmRequestError(
            `当前页面为 HTTPS，浏览器默认会拦截局域网 HTTP 地址（如 192.168.x.x）的混合内容请求。请改用本机地址 http://127.0.0.1 或 http://localhost，或使用 HTTPS 内网穿透地址。`,
            { category: 'network', retryable: false }
          );
        }
        throw new LlmRequestError(
          `浏览器直连本地大模型失败（${msg}）。请确认本地服务已启动，且已允许跨域访问（例如 Ollama 需设置环境变量 OLLAMA_ORIGINS=* 后重启，LM Studio 需开启 Enable CORS）。`,
          { category: 'network', retryable: true }
        );
      }
      throw new LlmRequestError(
        `浏览器直连大模型失败（可能是目标接口未开启 CORS 跨域允许，或接口地址不可达）：${msg}`,
        { category: 'network', retryable: true }
      );
    }
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException('翻译任务已取消', 'AbortError');
    }
    if (err instanceof LlmRequestError) {
      throw err;
    }
    const errMsg = err instanceof Error ? err.message : '请求大模型失败';
    const isTimeoutErr = /超时|timeout/i.test(errMsg);
    throw new LlmRequestError(
      isTimeoutErr ? errMsg : `请求大模型失败: ${errMsg}`,
      {
        category: isTimeoutErr ? 'timeout' : 'network',
        retryable: true,
      }
    );
  } finally {
    clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', forwardAbort);
    }
  }

  if (signal?.aborted) {
    throw new DOMException('翻译任务已取消', 'AbortError');
  }

  let jsonBody: Record<string, unknown>;
  try {
    jsonBody = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    throw new LlmRequestError(
      `大模型接口返回非 JSON 内容 (HTTP ${status}): ${responseText.slice(0, 200)}`,
      {
        category: 'json_format',
        httpStatus: status,
        rawOutput: responseText,
        retryable: true,
      }
    );
  }

  if (status < 200 || status >= 300) {
    const errMsg =
      (jsonBody?.error && typeof jsonBody.error === 'object'
        ? (jsonBody.error as Record<string, unknown>).message
        : jsonBody?.error) ||
      jsonBody?.message ||
      responseText.slice(0, 200);
    const isAuthOrConfigFatal = status === 401 || status === 403 || status === 404;
    throw new LlmRequestError(`大模型接口返回错误 (HTTP ${status}): ${String(errMsg)}`, {
      category: 'http_error',
      httpStatus: status,
      rawOutput: responseText,
      retryable: !isAuthOrConfigFatal,
    });
  }

  const choices = jsonBody.choices as Array<{ message?: { content?: string } }> | undefined;
  const content = choices?.[0]?.message?.content;
  if (!content) {
    throw new LlmRequestError('大模型返回结构中缺少 choices[0].message.content', {
      category: 'json_format',
      httpStatus: status,
      rawOutput: responseText,
      retryable: true,
    });
  }

  const rawUsage = jsonBody.usage as Record<string, unknown> | undefined;
  const usage = rawUsage
    ? {
        promptTokens:
          typeof rawUsage.prompt_tokens === 'number' ? rawUsage.prompt_tokens : undefined,
        completionTokens:
          typeof rawUsage.completion_tokens === 'number' ? rawUsage.completion_tokens : undefined,
        totalTokens:
          typeof rawUsage.total_tokens === 'number' ? rawUsage.total_tokens : undefined,
      }
    : undefined;

  return {
    content,
    model: typeof jsonBody.model === 'string' ? jsonBody.model : undefined,
    usage,
  };
}

function isResponseFormatUnsupportedError(err: unknown): boolean {
  if (!(err instanceof LlmRequestError)) return false;
  if (err.httpStatus !== 400 && err.httpStatus !== 422) return false;
  return /response_format|json_schema|structured|schema/i.test(
    `${err.message} ${err.rawOutput}`
  );
}

async function sendChatCompletionWithSchemaFallback(
  config: LlmConfig,
  basePayload: Record<string, unknown>,
  signal?: AbortSignal,
  timeoutOverrideMs?: number
): Promise<
  Awaited<ReturnType<typeof sendChatCompletionRequest>> & {
    requestedResponseFormatMode: ResponseFormatMode;
    appliedResponseFormatMode: ResponseFormatMode;
    sentResponseFormat?: Record<string, unknown>;
  }
> {
  const configuredMode: ResponseFormatMode = config.responseFormatMode ?? 'json_schema';
  const fallbackChain: ResponseFormatMode[] =
    configuredMode === 'json_schema'
      ? ['json_schema', 'json_object', 'none']
      : configuredMode === 'json_object'
        ? ['json_object', 'none']
        : ['none'];

  let lastErr: unknown;
  for (let i = 0; i < fallbackChain.length; i++) {
    const mode = fallbackChain[i];
    const attemptPayload: Record<string, unknown> = { ...basePayload };
    delete attemptPayload.response_format;
    applyOptionalLlmParams(attemptPayload, config, mode);

    try {
      const result = await sendChatCompletionRequest(
        config,
        attemptPayload,
        signal,
        timeoutOverrideMs
      );
      return {
        ...result,
        requestedResponseFormatMode: configuredMode,
        appliedResponseFormatMode: mode,
        sentResponseFormat: attemptPayload.response_format as Record<string, unknown> | undefined,
      };
    } catch (err) {
      lastErr = err;
      if (i < fallbackChain.length - 1 && isResponseFormatUnsupportedError(err)) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('翻译任务已取消', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('翻译任务已取消', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function testLlmConnection(
  config: LlmConfig,
  signal?: AbortSignal,
  bookContext?: TranslationBookContext
): Promise<LlmTestResult> {
  // High-stress literary test suite targeting the most common LLM JSON & translation failures:
  // nested quotes, multi-sentence speech in one slot, JSON-sensitive punctuation, long clauses, and archaic dialogue.
  const stressCases: Array<{ tag: string; source: string }> = [
    {
      tag: '嵌套单双引号 + 破折号（测引号转义）',
      source: `"Wait—did he really say 'never again'?" she gasped, clutching the torn telegram.`,
    },
    {
      tag: '单条多段对话 + 旁白（防拆句与弯引号串位）',
      source: `"Of course it is," he replied quietly, tapping the ash from his pipe. "At least his spirit—and that absurd 'oath of honor'—still haunts this house."`,
    },
    {
      tag: '时间/货币/括号/省略号/专有名词',
      source: `At 11:45 p.m. on October 3rd, Mr. Fitzwilliam Darcy (formerly of Pemberley, £10,000 a year) muttered: "No... not a single shilling more—neither for Wickham nor for his 'friends'!"`,
    },
    {
      tag: '长复合文学从句（测文学语感与防截断）',
      source: `Though the fog lay thick upon the Thames—creeping through narrow alleys, curling around flickering gas-lamps, and choking every whispered confession—the old clockmaker neither hurried his step nor glanced back at the shadow trailing him.`,
    },
    {
      tag: 'JSON 敏感符号：方括号 / 斜杠 / 冒号 / 引号',
      source: `On the faded ledger page was written [Vol. II / p. 47]: "Item #3: 'One brass compass' — value: 12s. 6d. (paid in full)."`,
    },
    {
      tag: '古旧口语缩略 + 连续反问对话',
      source: `"Well," sighed Captain Ahab, "'tis a mad world, my masters—what? Haven't ye seen the white whale breach at dawn?"`,
    },
  ];
  const sampleSentences = stressCases.map((c) => c.source);

  const userPrompt = buildTranslationUserPrompt(sampleSentences, {
    bookContext,
    chapterTitle: 'Prompt & Output Schema Stress Test',
  });

  const requestedMode: ResponseFormatMode = config.responseFormatMode ?? 'json_schema';
  const configuredResponseFormat = buildResponseFormatPayload(requestedMode);

  const basePayload: Record<string, unknown> = {
    model: config.model.trim(),
    temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
    messages: [
      { role: 'system', content: config.systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };

  const startedAt = Date.now();
  let appliedMode: ResponseFormatMode | undefined;
  let sentResponseFormat: Record<string, unknown> | undefined = configuredResponseFormat;
  let rawOutput = '';

  try {
    const response = await sendChatCompletionWithSchemaFallback(
      config,
      basePayload,
      signal,
      Math.min(Math.max(Number(config.timeoutMs) || 300000, 10000), 90000)
    );
    const latencyMs = Date.now() - startedAt;
    appliedMode = response.appliedResponseFormatMode;
    sentResponseFormat = response.sentResponseFormat;
    rawOutput = response.content;

    const { translations: translatedList, repairedByFallback } = extractTranslationsWithMeta(
      response.content,
      sampleSentences.length
    );

    return {
      latencyMs,
      model: response.model || config.model.trim(),
      samplePairs: stressCases.map((item, idx) => ({
        tag: item.tag,
        source: item.source,
        translation: translatedList[idx] || '',
      })),
      usage: response.usage,
      requestedResponseFormatMode: response.requestedResponseFormatMode,
      appliedResponseFormatMode: response.appliedResponseFormatMode,
      sentResponseFormat: response.sentResponseFormat,
      sentSystemPrompt: config.systemPrompt,
      sentUserPrompt: userPrompt,
      rawOutput: response.content,
      repairedByFallback,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    const errRaw =
      rawOutput || (err instanceof LlmRequestError ? err.rawOutput : '');
    const msg = err instanceof Error ? err.message : '大模型测试失败';
    throw new LlmTestError(msg, {
      requestedResponseFormatMode: requestedMode,
      appliedResponseFormatMode: appliedMode,
      sentResponseFormat,
      sentSystemPrompt: config.systemPrompt,
      sentUserPrompt: userPrompt,
      rawOutput: errRaw,
    });
  }
}

const MAX_RETRIES_PER_TIER = 3; // 1 initial send + 3 retries = 4 attempts per tier

export async function translateChapterWithLlm(
  chapter: WorkspaceChapter,
  config: LlmConfig,
  signal: AbortSignal,
  onBatchComplete?: (updatedChapter: WorkspaceChapter, doneCount: number, totalCount: number) => void,
  bookContext?: TranslationBookContext,
  onAttemptEvent?: (event: TranslationAttemptEvent) => void
): Promise<WorkspaceChapter> {
  if (!config.baseUrl.trim()) {
    throw new Error('请先填写大模型 API Base URL');
  }
  if (!config.apiKey.trim() && !isLocalOrLanUrl(config.baseUrl)) {
    throw new Error('请先填写大模型 API Key');
  }
  if (!config.model.trim()) {
    throw new Error('请先填写大模型名称 (Model Name)');
  }

  // Collect all translatable sentence pointers in this chapter
  const sentenceSlots: Array<{ paraIdx: number; sentIdx: number; text: string }> = [];
  chapter.Paragraphs.forEach((para, paraIdx) => {
    if (para.Type === 1) {
      para.Sentences.forEach((s, sentIdx) => {
        if (s.Text.trim()) {
          sentenceSlots.push({ paraIdx, sentIdx, text: s.Text });
        }
      });
    }
  });

  if (sentenceSlots.length === 0) {
    return chapter;
  }

  let workingChapter: WorkspaceChapter = {
    ...chapter,
    Paragraphs: chapter.Paragraphs.map((p) => ({
      ...p,
      Sentences: p.Sentences.map((s) => ({ ...s })),
    })),
  };

  const tierSpecs = computeTranslationDegradeTiers(config);

  let cursor = 0;
  let currentTier: TranslationDegradeTier = 1;
  let batchSeq = 0;

  while (cursor < sentenceSlots.length) {
    if (signal.aborted) {
      throw new DOMException('翻译任务已取消', 'AbortError');
    }

    batchSeq++;
    const remainingSlots = sentenceSlots.slice(cursor);
    const baselineBatch = takeNextTranslationBatch(remainingSlots, config, currentTier);
    const baselineLen = baselineBatch.length;

    let batchSucceeded = false;
    let prevTierBatchLen = -1;

    for (let tierNum = currentTier; tierNum <= 3; tierNum++) {
      const tier = tierNum as TranslationDegradeTier;
      const spec = tierSpecs[tier - 1];
      let maxCap: number | undefined = undefined;
      if (tier > currentTier) {
        const stepsDown = tier - currentTier;
        const scale = stepsDown === 1 ? 0.9 : 0.8;
        maxCap = Math.max(
          Math.min(MIN_TRANSLATION_BATCH_SENTENCES, remainingSlots.length),
          Math.floor(baselineLen * scale)
        );
      }

      const batch = takeNextTranslationBatch(remainingSlots, config, tier, maxCap);

      // Compute whether a further degraded tier would actually reduce batch size
      const computeNextTierBatchLen = (): number | null => {
        if (tier >= 3) return null;
        const nextTier = (tier + 1) as TranslationDegradeTier;
        const nextStepsDown = nextTier - currentTier;
        const nextScale = nextStepsDown === 1 ? 0.9 : 0.8;
        const nextCap = Math.max(
          Math.min(MIN_TRANSLATION_BATCH_SENTENCES, remainingSlots.length),
          Math.floor(baselineLen * nextScale)
        );
        const nextCandidate = takeNextTranslationBatch(
          remainingSlots,
          config,
          nextTier,
          nextCap
        );
        return nextCandidate.length < batch.length ? nextCandidate.length : null;
      };

      // Safety guard: if degraded tier didn't shrink compared to previous tier, stop
      if (prevTierBatchLen > 0 && batch.length >= prevTierBatchLen) {
        break;
      }
      prevTierBatchLen = batch.length;

      const userPrompt = buildTranslationUserPrompt(
        batch.map((item) => item.text),
        {
          bookContext,
          chapterTitle: chapter.Name,
          progressLine:
            sentenceSlots.length > batch.length
              ? `Chapter Progress: Sentences ${cursor + 1}-${cursor + batch.length} of ${sentenceSlots.length} (Batch #${batchSeq})`
              : undefined,
        }
      );

      const basePayload: Record<string, unknown> = {
        model: config.model.trim(),
        temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
        messages: [
          { role: 'system', content: config.systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      };

      const maxAttemptsInTier = 1 + MAX_RETRIES_PER_TIER;
      const nextTierBatchLen = computeNextTierBatchLen();

      for (let attempt = 1; attempt <= maxAttemptsInTier; attempt++) {
        if (signal.aborted) {
          throw new DOMException('翻译任务已取消', 'AbortError');
        }

        let rawOutput = '';
        try {
          const response = await sendChatCompletionWithSchemaFallback(
            config,
            basePayload,
            signal
          );
          rawOutput = response.content;
          const translatedList = extractTranslationsFromContent(response.content, batch.length);

          onAttemptEvent?.({
            tier,
            tierLabel: spec.shortName,
            attemptIndex: attempt,
            maxAttemptsInTier,
            batchSentenceCount: batch.length,
            ok: true,
            requestInput: userPrompt,
            rawOutput,
          });

          batch.forEach((slot, idx) => {
            workingChapter.Paragraphs[slot.paraIdx].Sentences[slot.sentIdx].Translation =
              translatedList[idx];
          });

          cursor += batch.length;
          currentTier = tier;

          onBatchComplete?.(
            {
              ...workingChapter,
              Paragraphs: workingChapter.Paragraphs.map((p) => ({
                ...p,
                Sentences: p.Sentences.map((s) => ({ ...s })),
              })),
            },
            cursor,
            sentenceSlots.length
          );

          batchSucceeded = true;
          break;
        } catch (reqErr) {
          if (signal.aborted || (reqErr instanceof Error && reqErr.name === 'AbortError')) {
            throw reqErr;
          }

          const category: TranslationErrorCategory =
            reqErr instanceof LlmRequestError
              ? reqErr.category
              : /超时|timeout/i.test(reqErr instanceof Error ? reqErr.message : '')
                ? 'timeout'
                : 'unknown';
          const retryable = reqErr instanceof LlmRequestError ? reqErr.retryable : true;
          const errMsg = reqErr instanceof Error ? reqErr.message : '翻译请求失败';
          const capturedRaw =
            rawOutput || (reqErr instanceof LlmRequestError ? reqErr.rawOutput : '');

          const isLastAttemptInTier = attempt >= maxAttemptsInTier;
          const canDegrade = retryable && nextTierBatchLen !== null && tier < 3;
          const isFinalStop = !retryable || (isLastAttemptInTier && !canDegrade);
          const willDegradeToTier =
            isLastAttemptInTier && canDegrade
              ? ((tier + 1) as TranslationDegradeTier)
              : undefined;

          onAttemptEvent?.({
            tier,
            tierLabel: spec.shortName,
            attemptIndex: attempt,
            maxAttemptsInTier,
            batchSentenceCount: batch.length,
            ok: false,
            category,
            errorMessage: errMsg,
            requestInput: userPrompt,
            rawOutput: capturedRaw,
            isFinalStop,
            willDegradeToTier,
            nextBatchSentenceCount: nextTierBatchLen ?? undefined,
          });

          if (isFinalStop) {
            const stopPrefix = !retryable
              ? `接口配置或鉴权错误，已停止翻译`
              : tier >= 3
                ? `已连续降级两次至级别 3（${batch.length} 句/批）并重试 ${MAX_RETRIES_PER_TIER} 次仍失败，已停止翻译`
                : `已达最低 ${MIN_TRANSLATION_BATCH_SENTENCES} 句限制（当前 ${batch.length} 句/批）且重试 ${MAX_RETRIES_PER_TIER} 次仍失败，已停止翻译`;
            throw new TranslationStopError(`${stopPrefix}：${errMsg}`, {
              tier,
              category,
              batchSentenceCount: batch.length,
              requestInput: userPrompt,
              rawOutput: capturedRaw,
            });
          }

          if (!isLastAttemptInTier) {
            const waitMs =
              category === 'json_format' || category === 'count_mismatch'
                ? 1000
                : attempt === 1
                  ? 2000
                  : 3500;
            await abortableSleep(waitMs, signal);
          }
        }
      }

      if (batchSucceeded) {
        break;
      }
    }

    if (!batchSucceeded) {
      throw new Error('当前批次自动降级后仍未成功，已停止翻译');
    }
  }

  return workingChapter;
}

export async function uploadImageAsset(
  asset: MediaAssetRecord,
  config: UploadApiConfig,
  options?: {
    isCover?: boolean;
    onCompressed?: (info: WebpCompressionResult) => void;
  }
): Promise<string> {
  const isCover = options?.isCover ?? Boolean(asset.isCover);
  const rawEndpoint =
    isCover && config.coverEndpointUrl?.trim()
      ? config.coverEndpointUrl.trim()
      : config.endpointUrl.trim();
  const targetEndpoint = assertHttpUrl(rawEndpoint, '图片上传接口 URL');

  let uploadBlob: Blob = asset.blob;
  let uploadFileName = asset.fileName;

  if (config.compressToWebp !== false) {
    const compressionResult = await compressImageToWebp(asset.blob, asset.fileName, {
      quality: config.webpQuality ?? 0.82,
      maxDimension: config.webpMaxDimension ?? 1600,
    });
    uploadBlob = compressionResult.blob;
    uploadFileName = compressionResult.fileName;
    options?.onCompressed?.(compressionResult);
  }

  const extraHeaders = safeParseHeaders(config.headersJson);
  const timeoutMs = Math.max(3000, Number(config.timeoutMs) || 120000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('上传超时')), timeoutMs);

  const doDirectUpload = async (): Promise<{ status: number; bodyText: string }> => {
    const form = new FormData();
    form.append(config.fieldName.trim() || 'file', uploadBlob, uploadFileName);
    const directHeaders = { ...extraHeaders };
    delete directHeaders['Content-Type'];
    delete directHeaders['content-type'];

    const res = await fetch(targetEndpoint, {
      method: config.method,
      headers: directHeaders,
      body: form,
      signal: controller.signal,
    });
    return { status: res.status, bodyText: await res.text() };
  };

  try {
    let direct: { status: number; bodyText: string };
    try {
      direct = await doDirectUpload();
    } catch (directErr) {
      if (controller.signal.aborted) {
        throw directErr;
      }
      throw new Error(
        `浏览器直连上传失败（可能是目标接口未开启 CORS 跨域允许，或接口地址不可达）：${
          directErr instanceof Error ? directErr.message : '网络请求异常'
        }`
      );
    }
    const status = direct.status;
    const bodyText = direct.bodyText;

    if (status < 200 || status >= 300) {
      throw new Error(`上传接口返回错误 (HTTP ${status}): ${bodyText.slice(0, 220)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      if (/^https?:\/\//i.test(bodyText.trim())) {
        return bodyText.trim();
      }
      throw new Error(`上传接口返回非 JSON 响应: ${bodyText.slice(0, 180)}`);
    }

    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>;
      if (rec.success === false || rec.Success === false) {
        const errMsg = rec.msg || rec.message || rec.Msg || rec.Message || bodyText.slice(0, 200);
        throw new Error(`上传接口返回失败: ${String(errMsg)}`);
      }
    }

    const url = getValueByPath(parsed, config.responseUrlPath);
    if (!url) {
      throw new Error(
        `未能从响应中提取图片 URL（当前路径: ${config.responseUrlPath || 'url'}），响应内容: ${bodyText.slice(0, 200)}`
      );
    }
    return url;
  } finally {
    clearTimeout(timer);
  }
}

export function buildSubmitWirePayload(payload: TargetBookJson): Record<string, unknown> {
  const categoryStr = Array.isArray(payload.Category)
    ? payload.Category.map((c) => c.trim()).filter(Boolean).join(',')
    : String(payload.Category ?? '');
  return {
    ...payload,
    Category: categoryStr,
  };
}

export async function submitBookJson(
  payload: TargetBookJson,
  config: SubmitApiConfig
): Promise<{ status: number; responseText: string }> {
  const targetEndpoint = assertHttpUrl(config.endpointUrl, '内容提交接口 URL');

  const wirePayload = buildSubmitWirePayload(payload);
  const extraHeaders = safeParseHeaders(config.headersJson);
  const timeoutMs = Math.max(3000, Number(config.timeoutMs) || 120000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('提交超时')), timeoutMs);

  try {
    let res: Response;
    try {
      res = await fetch(targetEndpoint, {
        method: config.method,
        headers: {
          'Content-Type': 'application/json',
          ...extraHeaders,
        },
        body: JSON.stringify(wirePayload),
        signal: controller.signal,
      });
    } catch (fetchErr) {
      if (controller.signal.aborted) {
        throw fetchErr;
      }
      throw new Error(
        `浏览器直连提交失败（可能是目标接口未开启 CORS 跨域允许，或接口地址不可达）：${
          fetchErr instanceof Error ? fetchErr.message : '网络请求异常'
        }`
      );
    }
    const status = res.status;
    const responseText = await res.text();

    if (status < 200 || status >= 300) {
      throw new Error(`提交失败 (HTTP ${status}): ${responseText.slice(0, 300)}`);
    }

    try {
      const parsed = JSON.parse(responseText) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        if (parsed.success === false || parsed.Success === false) {
          const errMsg =
            parsed.msg || parsed.message || parsed.Msg || parsed.Message || responseText.slice(0, 300);
          throw new Error(`接口返回失败: ${String(errMsg)}`);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('接口返回失败:')) {
        throw err;
      }
      // Non-JSON 2xx response is allowed
    }

    return {
      status,
      responseText,
    };
  } finally {
    clearTimeout(timer);
  }
}
