import {
  AuthorProfileRecord,
  BookArchiveRecord,
  EpubLibraryRecord,
  LlmConfig,
  MediaAssetRecord,
  PreviewPreferences,
  SubmitApiConfig,
  TranslationDiagnosticsState,
  UploadApiConfig,
  WorkspaceDraftRecord,
} from '../types/epub';

const DB_NAME = 'epub_editorial_workbench_v1';
const DB_VERSION = 2;
const STORE_DRAFT = 'draft';
const STORE_MEDIA = 'media';
const STORE_ARCHIVES = 'archives';
const STORE_BOOKS = 'books';

const LS_LLM_CONFIG = 'epub_wb_llm_config';
const LS_UPLOAD_CONFIG = 'epub_wb_upload_config';
const LS_SUBMIT_CONFIG = 'epub_wb_submit_config';
const LS_TRANSLATION_DIAGNOSTICS = 'epub_wb_translation_diagnostics';

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.3,
  timeoutMs: 300000,
  systemPrompt:
    'You are a senior literary translator specializing in English-to-Simplified-Chinese book publishing. Translate each numbered English sentence into natural, faithful, fluent Simplified Chinese. Preserve tone, character names, and punctuation accurately. Return ONLY valid RFC 8259 JSON with key "translations" containing an array of strings with the exact same length and order as the input. Always delimit JSON strings with ASCII double quotes (") only—never Chinese quotes (“ or ”) as JSON boundaries—and escape any internal ASCII " as \\".',
  batchStrategy: 'output_80_percent',
  maxOutputTokens: 32768,
  outputBudgetPercent: 85,
  sentencesPerBatch: 50,
  sendMaxTokens: false,
  responseFormatMode: 'json_schema',
  enableThinking: false,
  thinkingProtocol: 'none',
  thinkingEffort: 'medium',
};

export const DEFAULT_UPLOAD_CONFIG: UploadApiConfig = {
  endpointUrl: 'https://api.fitread.cn/api/File/Upload?type=1',
  coverEndpointUrl: 'https://api.fitread.cn/api/File/Upload?type=4',
  method: 'POST',
  fieldName: 'file',
  responseUrlPath: 'data',
  headersJson: '{}',
  timeoutMs: 120000,
  compressToWebp: true,
  webpQuality: 0.82,
  webpMaxDimension: 1600,
};

export const DEFAULT_SUBMIT_CONFIG: SubmitApiConfig = {
  endpointUrl: 'https://api.fitread.cn/api/Literature/Add',
  method: 'POST',
  headersJson: '{}',
  timeoutMs: 120000,
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_DRAFT)) {
        db.createObjectStore(STORE_DRAFT, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ARCHIVES)) {
        db.createObjectStore(STORE_ARCHIVES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开本地 IndexedDB 数据库'));
  });
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDatabase().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = executor(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB 读写失败'));
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
      })
  );
}

export async function saveWorkspaceDraft(draft: WorkspaceDraftRecord): Promise<void> {
  await runTx(STORE_DRAFT, 'readwrite', (store) => store.put(draft));
}

export async function loadWorkspaceDraft(): Promise<WorkspaceDraftRecord | null> {
  const result = await runTx<WorkspaceDraftRecord | undefined>(STORE_DRAFT, 'readonly', (store) =>
    store.get('current')
  );
  return result || null;
}

export async function clearWorkspaceDraft(): Promise<void> {
  await runTx(STORE_DRAFT, 'readwrite', (store) => store.delete('current'));
}

export async function replaceAllMediaAssetsInDb(
  assets: Record<string, MediaAssetRecord>
): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    store.clear();
    for (const asset of Object.values(assets)) {
      store.put({
        ...asset,
        previewUrl: undefined,
      });
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('更新媒体缓存失败'));
    };
  });
}

export async function loadAllMediaAssetsFromDb(): Promise<Record<string, MediaAssetRecord>> {
  const list = await runTx<MediaAssetRecord[]>(STORE_MEDIA, 'readonly', (store) => store.getAll());
  const map: Record<string, MediaAssetRecord> = {};
  for (const item of list || []) {
    const previewUrl = item.blob ? URL.createObjectURL(item.blob) : undefined;
    map[item.id] = {
      ...item,
      previewUrl,
    };
  }
  return map;
}

export async function saveArchiveRecord(record: BookArchiveRecord): Promise<void> {
  await runTx(STORE_ARCHIVES, 'readwrite', (store) => store.put(record));
}

export async function listArchiveRecords(): Promise<BookArchiveRecord[]> {
  const list = await runTx<BookArchiveRecord[]>(STORE_ARCHIVES, 'readonly', (store) =>
    store.getAll()
  );
  return (list || []).sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveBookRecord(record: EpubLibraryRecord): Promise<void> {
  await runTx(STORE_BOOKS, 'readwrite', (store) => store.put(record));
}

export async function listBookRecords(): Promise<EpubLibraryRecord[]> {
  const list = await runTx<EpubLibraryRecord[]>(STORE_BOOKS, 'readonly', (store) => store.getAll());
  return (list || []).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteBookRecord(id: string): Promise<void> {
  await runTx(STORE_BOOKS, 'readwrite', (store) => store.delete(id));
}

export function loadLlmConfig(): LlmConfig {
  try {
    const raw = localStorage.getItem(LS_LLM_CONFIG);
    if (!raw) return DEFAULT_LLM_CONFIG;
    const parsedRaw = JSON.parse(raw) as Partial<LlmConfig> & { useProxy?: unknown };
    const { useProxy: _ignoredProxy, ...parsed } = parsedRaw;
    const merged: LlmConfig = { ...DEFAULT_LLM_CONFIG, ...parsed };
    if (!localStorage.getItem('epub_wb_llm_timeout_migrated_v2')) {
      if (!parsed.timeoutMs || parsed.timeoutMs === 120000) {
        merged.timeoutMs = DEFAULT_LLM_CONFIG.timeoutMs;
      }
      localStorage.setItem('epub_wb_llm_timeout_migrated_v2', '1');
      localStorage.setItem(LS_LLM_CONFIG, JSON.stringify(merged));
    }
    if (!localStorage.getItem('epub_wb_llm_batch_defaults_migrated_v3')) {
      if (!parsed.maxOutputTokens || parsed.maxOutputTokens === 8192) {
        merged.maxOutputTokens = DEFAULT_LLM_CONFIG.maxOutputTokens;
      }
      if (!parsed.sentencesPerBatch || parsed.sentencesPerBatch === 25) {
        merged.sentencesPerBatch = DEFAULT_LLM_CONFIG.sentencesPerBatch;
      }
      if (!parsed.outputBudgetPercent) {
        merged.outputBudgetPercent = DEFAULT_LLM_CONFIG.outputBudgetPercent;
      }
      localStorage.setItem('epub_wb_llm_batch_defaults_migrated_v3', '1');
      localStorage.setItem(LS_LLM_CONFIG, JSON.stringify(merged));
    }
    if (!merged.responseFormatMode) {
      merged.responseFormatMode = 'json_schema';
    }
    if (!merged.sentencesPerBatch || merged.sentencesPerBatch < 10) {
      merged.sentencesPerBatch = Math.max(10, Number(merged.sentencesPerBatch) || 50);
    }
    return merged;
  } catch {
    return DEFAULT_LLM_CONFIG;
  }
}

export function saveLlmConfig(config: LlmConfig): void {
  try {
    localStorage.setItem(LS_LLM_CONFIG, JSON.stringify(config));
  } catch {
    // Ignore storage quota issues
  }
}

export function createEmptyTranslationDiagnostics(): TranslationDiagnosticsState {
  return {
    tiers: {
      1: { sent: 0, success: 0, failed: 0 },
      2: { sent: 0, success: 0, failed: 0 },
      3: { sent: 0, success: 0, failed: 0 },
    },
    errors: [],
    updatedAt: Date.now(),
  };
}

export function loadTranslationDiagnostics(): TranslationDiagnosticsState {
  try {
    const raw = localStorage.getItem(LS_TRANSLATION_DIAGNOSTICS);
    if (!raw) return createEmptyTranslationDiagnostics();
    const parsed = JSON.parse(raw) as Partial<TranslationDiagnosticsState>;
    const empty = createEmptyTranslationDiagnostics();
    return {
      tiers: {
        1: {
          sent: Number(parsed.tiers?.[1]?.sent) || 0,
          success: Number(parsed.tiers?.[1]?.success) || 0,
          failed: Number(parsed.tiers?.[1]?.failed) || 0,
        },
        2: {
          sent: Number(parsed.tiers?.[2]?.sent) || 0,
          success: Number(parsed.tiers?.[2]?.success) || 0,
          failed: Number(parsed.tiers?.[2]?.failed) || 0,
        },
        3: {
          sent: Number(parsed.tiers?.[3]?.sent) || 0,
          success: Number(parsed.tiers?.[3]?.success) || 0,
          failed: Number(parsed.tiers?.[3]?.failed) || 0,
        },
      },
      errors: Array.isArray(parsed.errors) ? parsed.errors.slice(0, 60) : empty.errors,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
    };
  } catch {
    return createEmptyTranslationDiagnostics();
  }
}

export function saveTranslationDiagnostics(state: TranslationDiagnosticsState): void {
  try {
    const compact: TranslationDiagnosticsState = {
      ...state,
      errors: state.errors.slice(0, 60).map((err) => ({
        ...err,
        requestInput:
          err.requestInput.length > 30000
            ? `${err.requestInput.slice(0, 30000)}\n...（内容过长，已截断保留前 30,000 字符）`
            : err.requestInput,
        rawOutput:
          err.rawOutput.length > 30000
            ? `${err.rawOutput.slice(0, 30000)}\n...（内容过长，已截断保留前 30,000 字符）`
            : err.rawOutput,
      })),
    };
    localStorage.setItem(LS_TRANSLATION_DIAGNOSTICS, JSON.stringify(compact));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadUploadConfig(): UploadApiConfig {
  try {
    const raw = localStorage.getItem(LS_UPLOAD_CONFIG);
    if (!raw) return DEFAULT_UPLOAD_CONFIG;
    const parsedRaw = JSON.parse(raw) as Partial<UploadApiConfig> & { useProxy?: unknown };
    const { useProxy: _ignoredProxy, ...parsed } = parsedRaw;
    const merged: UploadApiConfig = { ...DEFAULT_UPLOAD_CONFIG, ...parsed };
    if (!localStorage.getItem('epub_wb_upload_fitread_migrated_v1')) {
      if (!parsed.endpointUrl?.trim()) {
        merged.endpointUrl = DEFAULT_UPLOAD_CONFIG.endpointUrl;
      }
      if (!parsed.coverEndpointUrl?.trim()) {
        merged.coverEndpointUrl = DEFAULT_UPLOAD_CONFIG.coverEndpointUrl;
      }
      if (!parsed.responseUrlPath?.trim() || parsed.responseUrlPath === 'data.url') {
        merged.responseUrlPath = DEFAULT_UPLOAD_CONFIG.responseUrlPath;
      }
      localStorage.setItem('epub_wb_upload_fitread_migrated_v1', '1');
      localStorage.setItem(LS_UPLOAD_CONFIG, JSON.stringify(merged));
    }
    if (merged.compressToWebp === undefined) {
      merged.compressToWebp = DEFAULT_UPLOAD_CONFIG.compressToWebp;
    }
    if (!merged.webpQuality || merged.webpQuality < 0.3 || merged.webpQuality > 0.98) {
      merged.webpQuality = DEFAULT_UPLOAD_CONFIG.webpQuality;
    }
    if (merged.webpMaxDimension === undefined || merged.webpMaxDimension < 0) {
      merged.webpMaxDimension = DEFAULT_UPLOAD_CONFIG.webpMaxDimension;
    }
    return merged;
  } catch {
    return DEFAULT_UPLOAD_CONFIG;
  }
}

export function saveUploadConfig(config: UploadApiConfig): void {
  try {
    localStorage.setItem(LS_UPLOAD_CONFIG, JSON.stringify(config));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadSubmitConfig(): SubmitApiConfig {
  try {
    const raw = localStorage.getItem(LS_SUBMIT_CONFIG);
    if (!raw) return DEFAULT_SUBMIT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<SubmitApiConfig>;
    const merged: SubmitApiConfig = {
      endpointUrl: parsed.endpointUrl?.trim()
        ? parsed.endpointUrl
        : DEFAULT_SUBMIT_CONFIG.endpointUrl,
      method:
        parsed.method === 'PUT' || parsed.method === 'PATCH' || parsed.method === 'POST'
          ? parsed.method
          : DEFAULT_SUBMIT_CONFIG.method,
      headersJson:
        typeof parsed.headersJson === 'string'
          ? parsed.headersJson
          : DEFAULT_SUBMIT_CONFIG.headersJson,
      timeoutMs:
        Number(parsed.timeoutMs) > 0 ? Number(parsed.timeoutMs) : DEFAULT_SUBMIT_CONFIG.timeoutMs,
    };
    if (!localStorage.getItem('epub_wb_submit_fitread_migrated_v2')) {
      localStorage.setItem('epub_wb_submit_fitread_migrated_v2', '1');
      localStorage.setItem(LS_SUBMIT_CONFIG, JSON.stringify(merged));
    }
    return merged;
  } catch {
    return DEFAULT_SUBMIT_CONFIG;
  }
}

export function saveSubmitConfig(config: SubmitApiConfig): void {
  try {
    localStorage.setItem(LS_SUBMIT_CONFIG, JSON.stringify(config));
  } catch {
    // Ignore storage quota issues
  }
}

const LS_PREVIEW_PREFS = 'epub_wb_preview_prefs';
const LS_AUTHOR_PROFILES = 'epub_wb_author_profiles';

export const DEFAULT_PREVIEW_PREFS: PreviewPreferences = {
  rangeMode: 'all',
  edgeParagraphCount: 3,
  readingLang: 'bilingual',
  showOriginalEpub: false,
};

export function loadPreviewPreferences(): PreviewPreferences {
  try {
    const raw = localStorage.getItem(LS_PREVIEW_PREFS);
    if (!raw) return DEFAULT_PREVIEW_PREFS;
    const parsed = JSON.parse(raw) as Partial<PreviewPreferences>;
    return {
      rangeMode: parsed.rangeMode === 'head_tail' ? 'head_tail' : 'all',
      edgeParagraphCount:
        typeof parsed.edgeParagraphCount === 'number' && parsed.edgeParagraphCount >= 1
          ? Math.min(99, Math.trunc(parsed.edgeParagraphCount))
          : 3,
      readingLang:
        parsed.readingLang === 'en' || parsed.readingLang === 'cn'
          ? parsed.readingLang
          : 'bilingual',
      showOriginalEpub: Boolean(parsed.showOriginalEpub),
    };
  } catch {
    return DEFAULT_PREVIEW_PREFS;
  }
}

export function savePreviewPreferences(prefs: PreviewPreferences): void {
  try {
    localStorage.setItem(LS_PREVIEW_PREFS, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota issues
  }
}

const LS_API_CONFIG_COLLAPSED = 'epub_wb_api_config_collapsed';
const LS_MULTI_BOOK_CONCURRENCY = 'epub_wb_multi_book_concurrency';

export type ApiConfigPanelKey = 'llm' | 'media' | 'submit';

export function loadMultiBookConcurrency(): number {
  try {
    const raw = localStorage.getItem(LS_MULTI_BOOK_CONCURRENCY);
    if (!raw) return 2;
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return 2;
    return Math.max(1, Math.min(4, parsed));
  } catch {
    return 2;
  }
}

export function saveMultiBookConcurrency(concurrency: number): void {
  try {
    const safe = Math.max(1, Math.min(4, Math.trunc(concurrency) || 2));
    localStorage.setItem(LS_MULTI_BOOK_CONCURRENCY, String(safe));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadApiConfigCollapsed(panel: ApiConfigPanelKey): boolean {
  try {
    const raw = localStorage.getItem(LS_API_CONFIG_COLLAPSED);
    if (!raw) return true;
    const parsed = JSON.parse(raw) as Partial<Record<ApiConfigPanelKey, boolean>>;
    return typeof parsed[panel] === 'boolean' ? parsed[panel] : true;
  } catch {
    return true;
  }
}

export function saveApiConfigCollapsed(panel: ApiConfigPanelKey, collapsed: boolean): void {
  try {
    const raw = localStorage.getItem(LS_API_CONFIG_COLLAPSED);
    const prev = raw ? (JSON.parse(raw) as Partial<Record<ApiConfigPanelKey, boolean>>) : {};
    localStorage.setItem(
      LS_API_CONFIG_COLLAPSED,
      JSON.stringify({ ...prev, [panel]: collapsed })
    );
  } catch {
    // Ignore storage quota issues
  }
}

export function normalizeAuthorKey(authorName: string): string {
  return authorName.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function loadAuthorProfiles(): AuthorProfileRecord[] {
  try {
    const raw = localStorage.getItem(LS_AUTHOR_PROFILES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as AuthorProfileRecord[])
      .filter((item) => item && typeof item.id === 'string' && typeof item.author === 'string')
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    return [];
  }
}

export function findAuthorProfile(
  authorName: string,
  profiles?: AuthorProfileRecord[]
): AuthorProfileRecord | undefined {
  const key = normalizeAuthorKey(authorName);
  if (!key) return undefined;
  const list = profiles ?? loadAuthorProfiles();
  return list.find((item) => item.id === key);
}

export function upsertAuthorProfile(
  authorName: string,
  authorIntroduction: string,
  updatedAt = Date.now()
): AuthorProfileRecord[] {
  const cleanAuthor = authorName.trim().replace(/\s+/g, ' ');
  const cleanIntro = authorIntroduction.trim();
  const list = loadAuthorProfiles();
  if (!cleanAuthor || !cleanIntro) return list;

  const key = normalizeAuthorKey(cleanAuthor);
  const nextRecord: AuthorProfileRecord = {
    id: key,
    author: cleanAuthor,
    authorIntroduction: cleanIntro,
    updatedAt,
  };
  const nextList = [nextRecord, ...list.filter((item) => item.id !== key)].sort(
    (a, b) => b.updatedAt - a.updatedAt
  );
  try {
    localStorage.setItem(LS_AUTHOR_PROFILES, JSON.stringify(nextList));
  } catch {
    // Ignore storage quota issues
  }
  return nextList;
}

export function mergeAuthorProfilesFromBooks(
  books: EpubLibraryRecord[]
): AuthorProfileRecord[] {
  const existing = loadAuthorProfiles();
  const byKey = new Map<string, AuthorProfileRecord>();
  for (const item of existing) {
    byKey.set(item.id, item);
  }
  let changed = false;
  for (const book of books) {
    const author = (book.metadata?.Author || '').trim().replace(/\s+/g, ' ');
    const intro = (book.metadata?.AuthorIntroduction || '').trim();
    if (!author || !intro) continue;
    const key = normalizeAuthorKey(author);
    const prev = byKey.get(key);
    const ts = book.updatedAt || book.createdAt || Date.now();
    if (!prev || ts > prev.updatedAt) {
      byKey.set(key, {
        id: key,
        author,
        authorIntroduction: intro,
        updatedAt: ts,
      });
      changed = true;
    }
  }
  const merged = Array.from(byKey.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  if (changed) {
    try {
      localStorage.setItem(LS_AUTHOR_PROFILES, JSON.stringify(merged));
    } catch {
      // Ignore storage quota issues
    }
  }
  return merged;
}
