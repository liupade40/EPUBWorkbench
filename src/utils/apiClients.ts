import {
  LlmConfig,
  MediaAssetRecord,
  SubmitApiConfig,
  TargetBookJson,
  UploadApiConfig,
  WorkspaceChapter,
} from '../types/epub';
import { buildChapterTranslationBatches } from './jsonTransform';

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

function extractTranslationsFromContent(content: string, expectedLength: number): string[] {
  const cleaned = content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Try extracting the first JSON object or array block
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    if (objMatch) {
      parsed = JSON.parse(objMatch[0]);
    } else if (arrMatch) {
      parsed = JSON.parse(arrMatch[0]);
    } else {
      throw new Error('模型返回结果不是有效的 JSON 格式');
    }
  }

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
    throw new Error('模型返回的 JSON 中缺少 translations 数组');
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
    throw new Error(
      `模型返回句数不匹配（预期 ${expectedLength} 句，实际返回 ${normalized.length} 句），请重试`
    );
  }

  return normalized;
}

export interface TranslationBookContext {
  titleCN?: string;
  titleEN?: string;
  author?: string;
}

export interface LlmTestResult {
  latencyMs: number;
  model: string;
  samplePairs: Array<{ source: string; translation: string }>;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

function applyOptionalLlmParams(payload: Record<string, unknown>, config: LlmConfig): void {
  if (config.sendMaxTokens && Number(config.maxOutputTokens) > 0) {
    payload.max_tokens = Number(config.maxOutputTokens);
  }

  const thinkingProtocol = config.thinkingProtocol || 'none';
  const thinkingEnabled = Boolean(config.enableThinking);
  if (thinkingProtocol === 'enable_thinking') {
    payload.enable_thinking = thinkingEnabled;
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
  if (!config.baseUrl.trim()) {
    throw new Error('请先填写大模型 API Base URL');
  }
  const isLocalTarget = isLocalOrLanUrl(config.baseUrl);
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
  const timeoutId = setTimeout(
    () => timeoutController.abort(new Error(`请求超时 (${effectiveTimeout}ms)`)),
    effectiveTimeout
  );

  const forwardAbort = () => timeoutController.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('翻译任务已取消', 'AbortError');
    }
    signal.addEventListener('abort', forwardAbort, { once: true });
  }

  const normalized = config.baseUrl.trim().replace(/\/+$/, '');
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
      if (signal?.aborted || timeoutController.signal.aborted) throw directErr;
      const msg = directErr instanceof Error ? directErr.message : '网络请求失败';
      if (isLocalTarget) {
        const isHttpsPage =
          typeof window !== 'undefined' && window.location.protocol === 'https:';
        const isHttpTarget = /^http:\/\//i.test(directEndpoint);
        if (isHttpsPage && isHttpTarget && !isLoopbackHost(directEndpoint)) {
          throw new Error(
            `当前页面为 HTTPS，浏览器默认会拦截局域网 HTTP 地址（如 192.168.x.x）的混合内容请求。请改用本机地址 http://127.0.0.1 或 http://localhost，或使用 HTTPS 内网穿透地址。`
          );
        }
        throw new Error(
          `浏览器直连本地大模型失败（${msg}）。请确认本地服务已启动，且已允许跨域访问（例如 Ollama 需设置环境变量 OLLAMA_ORIGINS=* 后重启，LM Studio 需开启 Enable CORS）。`
        );
      }
      throw new Error(
        `浏览器直连大模型失败（可能是目标接口未开启 CORS 跨域允许，或接口地址不可达）：${msg}`
      );
    }
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException('翻译任务已取消', 'AbortError');
    }
    throw new Error(
      err instanceof Error ? `请求大模型失败: ${err.message}` : '请求大模型失败'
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
    throw new Error(`大模型接口返回非 JSON 内容 (HTTP ${status}): ${responseText.slice(0, 200)}`);
  }

  if (status < 200 || status >= 300) {
    const errMsg =
      (jsonBody?.error && typeof jsonBody.error === 'object'
        ? (jsonBody.error as Record<string, unknown>).message
        : jsonBody?.error) ||
      jsonBody?.message ||
      responseText.slice(0, 200);
    throw new Error(`大模型接口返回错误 (HTTP ${status}): ${String(errMsg)}`);
  }

  const choices = jsonBody.choices as Array<{ message?: { content?: string } }> | undefined;
  const content = choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('大模型返回结构中缺少 choices[0].message.content');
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

export async function testLlmConnection(
  config: LlmConfig,
  signal?: AbortSignal
): Promise<LlmTestResult> {
  const sampleSentences = [
    'Call me Ishmael.',
    'It was the best of times, it was the worst of times.',
  ];
  const numberedList = sampleSentences.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
  const userPrompt = [
    `Translate the following ${sampleSentences.length} English sentences into Simplified Chinese.`,
    `Return ONLY a JSON object: {"translations": ["译文1", "译文2"]} with exactly ${sampleSentences.length} items in order.`,
    '',
    numberedList,
  ].join('\n');

  const payload: Record<string, unknown> = {
    model: config.model.trim(),
    temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
    messages: [
      { role: 'system', content: config.systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
  applyOptionalLlmParams(payload, config);

  const startedAt = Date.now();
  const response = await sendChatCompletionRequest(
    config,
    payload,
    signal,
    Math.min(Math.max(Number(config.timeoutMs) || 300000, 5000), 60000)
  );
  const latencyMs = Date.now() - startedAt;
  const translatedList = extractTranslationsFromContent(
    response.content,
    sampleSentences.length
  );

  return {
    latencyMs,
    model: response.model || config.model.trim(),
    samplePairs: sampleSentences.map((source, idx) => ({
      source,
      translation: translatedList[idx] || '',
    })),
    usage: response.usage,
  };
}

export async function translateChapterWithLlm(
  chapter: WorkspaceChapter,
  config: LlmConfig,
  signal: AbortSignal,
  onBatchComplete?: (updatedChapter: WorkspaceChapter, doneCount: number, totalCount: number) => void,
  bookContext?: TranslationBookContext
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

  const batches = buildChapterTranslationBatches(sentenceSlots, config);

  const contextLines: string[] = [];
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
  contextLines.push(`Chapter Title: ${chapter.Name}`);

  let completedInChapter = 0;

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    if (signal.aborted) {
      throw new DOMException('翻译任务已取消', 'AbortError');
    }

    const batch = batches[bIdx];
    const numberedList = batch.map((item, idx) => `${idx + 1}. ${item.text}`).join('\n');

    const userPrompt = [
      ...contextLines,
      batches.length > 1 ? `Chapter Part: Batch ${bIdx + 1}/${batches.length}` : '',
      'Use consistent literary character names, proper nouns, and tone appropriate for this classic work.',
      `Translate the following ${batch.length} numbered items into Simplified Chinese, strictly 1-to-1 (even if one numbered item contains a complete quoted speech with multiple sentences, keep its entire translation as a single string in the corresponding slot).`,
      `Return ONLY a JSON object: {"translations": ["译文1", "译文2", ...]} with exactly ${batch.length} items in order.`,
      '',
      numberedList,
    ]
      .filter((line, i, arr) => !(line === '' && i > 0 && arr[i - 1] === ''))
      .join('\n');

    const payload: Record<string, unknown> = {
      model: config.model.trim(),
      temperature: Number.isFinite(config.temperature) ? config.temperature : 0.3,
      messages: [
        { role: 'system', content: config.systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
    applyOptionalLlmParams(payload, config);

    let response: Awaited<ReturnType<typeof sendChatCompletionRequest>> | null = null;
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        response = await sendChatCompletionRequest(config, payload, signal);
        break;
      } catch (reqErr) {
        if (signal.aborted || (reqErr instanceof Error && reqErr.name === 'AbortError')) {
          throw reqErr;
        }
        const msg = reqErr instanceof Error ? reqErr.message : '';
        const isTransient = /\(HTTP (429|502|503|504)\)/.test(msg);
        if (!isTransient || attempt >= maxAttempts) {
          throw reqErr;
        }
        const waitMs = attempt === 1 ? 2500 : 5000;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, waitMs);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('翻译任务已取消', 'AbortError'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        });
      }
    }
    if (!response) {
      throw new Error('翻译请求未返回有效结果');
    }
    const translatedList = extractTranslationsFromContent(response.content, batch.length);

    batch.forEach((slot, idx) => {
      workingChapter.Paragraphs[slot.paraIdx].Sentences[slot.sentIdx].Translation =
        translatedList[idx];
    });

    completedInChapter += batch.length;

    onBatchComplete?.(
      {
        ...workingChapter,
        Paragraphs: workingChapter.Paragraphs.map((p) => ({
          ...p,
          Sentences: p.Sentences.map((s) => ({ ...s })),
        })),
      },
      completedInChapter,
      sentenceSlots.length
    );
  }

  return workingChapter;
}

export async function uploadImageAsset(
  asset: MediaAssetRecord,
  config: UploadApiConfig,
  options?: { isCover?: boolean }
): Promise<string> {
  const isCover = options?.isCover ?? Boolean(asset.isCover);
  const targetEndpoint =
    isCover && config.coverEndpointUrl?.trim()
      ? config.coverEndpointUrl.trim()
      : config.endpointUrl.trim();

  if (!targetEndpoint) {
    throw new Error('请先配置图片上传接口 URL');
  }

  const extraHeaders = safeParseHeaders(config.headersJson);
  const timeoutMs = Math.max(3000, Number(config.timeoutMs) || 120000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('上传超时')), timeoutMs);

  const doDirectUpload = async (): Promise<{ status: number; bodyText: string }> => {
    const form = new FormData();
    form.append(config.fieldName.trim() || 'file', asset.blob, asset.fileName);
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
  if (!config.endpointUrl.trim()) {
    throw new Error('请先配置内容提交接口 URL');
  }

  const wirePayload = buildSubmitWirePayload(payload);
  const extraHeaders = safeParseHeaders(config.headersJson);
  const timeoutMs = Math.max(3000, Number(config.timeoutMs) || 120000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('提交超时')), timeoutMs);

  try {
    let res: Response;
    try {
      res = await fetch(config.endpointUrl.trim(), {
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
