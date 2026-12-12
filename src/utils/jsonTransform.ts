import {
  BookMetadata,
  ChapterTranslationState,
  EpubWorkflowStatus,
  LlmConfig,
  MediaAssetRecord,
  PipelineStep,
  TargetBookJson,
  TargetChapterJson,
  WorkspaceChapter,
} from '../types/epub';

export const EPUB_STATUS_META: Record<
  EpubWorkflowStatus,
  { label: string; toneClass: string }
> = {
  parsed: { label: '已导入', toneClass: 'text-[#57534E]' },
  structuring: { label: '整理中', toneClass: 'text-[#1E3A8A]' },
  translating: { label: '翻译中', toneClass: 'text-[#1E3A8A]' },
  media_pending: { label: '待传图', toneClass: 'text-[#B45309]' },
  ready_to_submit: { label: '待提交', toneClass: 'text-[#1E3A8A]' },
  completed: { label: '已完结', toneClass: 'text-[#15803D]' },
  completed_modified: { label: '已完结 · 有新修改', toneClass: 'text-[#B45309]' },
};

export async function computeEpubFileHash(blob: Blob): Promise<string> {
  try {
    const buffer = await blob.arrayBuffer();
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    return `len_${blob.size}`;
  } catch {
    return `len_${blob.size}`;
  }
}

export function computeWorkspaceProgressStats(
  metadata: BookMetadata,
  chapters: WorkspaceChapter[],
  mediaAssets: Record<string, MediaAssetRecord>
): {
  totalSentences: number;
  translatedSentences: number;
  pendingMediaCount: number;
} {
  let totalSentences = 0;
  let translatedSentences = 0;
  const activeAssetIds = new Set<string>();

  if (metadata.CoverAssetId && mediaAssets[metadata.CoverAssetId]) {
    activeAssetIds.add(metadata.CoverAssetId);
  }

  for (const chap of chapters) {
    for (const p of chap.Paragraphs) {
      if (p.Type === 1) {
        for (const s of p.Sentences) {
          if (s.Text.trim()) {
            totalSentences++;
            if (s.Translation.trim()) translatedSentences++;
          }
        }
      } else if (p.Type === 2 && p.AssetId && mediaAssets[p.AssetId]) {
        activeAssetIds.add(p.AssetId);
      }
    }
  }

  let pendingMediaCount = 0;
  for (const aid of activeAssetIds) {
    const asset = mediaAssets[aid];
    if (asset && !asset.remoteUrl && asset.status !== 'uploaded') {
      pendingMediaCount++;
    }
  }

  return {
    totalSentences,
    translatedSentences,
    pendingMediaCount,
  };
}

export function deriveEpubWorkflowStatus(params: {
  chapters: WorkspaceChapter[];
  translationStates: Record<string, ChapterTranslationState>;
  stats: {
    totalSentences: number;
    translatedSentences: number;
    pendingMediaCount: number;
  };
  currentStep: PipelineStep;
  submitCount: number;
  lastSubmittedAt?: number | null;
  lastEditedAt?: number | null;
}): EpubWorkflowStatus {
  const {
    chapters,
    translationStates,
    stats,
    currentStep,
    submitCount,
    lastSubmittedAt,
    lastEditedAt,
  } = params;

  if (submitCount > 0 && lastSubmittedAt) {
    if (lastEditedAt && lastEditedAt > lastSubmittedAt) {
      return 'completed_modified';
    }
    return 'completed';
  }

  const hasTranslatingOrFailed = chapters.some((c) => {
    const st = translationStates[c.id]?.status;
    return st === 'translating' || st === 'failed';
  });

  if (
    stats.totalSentences > 0 &&
    stats.translatedSentences >= stats.totalSentences &&
    !hasTranslatingOrFailed
  ) {
    return stats.pendingMediaCount > 0 ? 'media_pending' : 'ready_to_submit';
  }

  if (stats.translatedSentences > 0 || hasTranslatingOrFailed) {
    return 'translating';
  }

  if (currentStep !== 'upload' || (lastEditedAt && lastEditedAt > 0)) {
    return 'structuring';
  }

  return 'parsed';
}

export function countWordsInText(text: string): number {
  if (!text || !text.trim()) return 0;
  const latinMatches = text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  const cjkMatches = text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g);
  return (latinMatches ? latinMatches.length : 0) + (cjkMatches ? cjkMatches.length : 0);
}

export function countChapterWords(
  chapter?: Pick<WorkspaceChapter, 'Paragraphs'> | Pick<TargetChapterJson, 'Paragraphs'>
): number {
  if (!chapter || !Array.isArray(chapter.Paragraphs)) return 0;
  let total = 0;
  for (const p of chapter.Paragraphs) {
    if (p.Type !== 1) continue;
    if (Array.isArray(p.Sentences) && p.Sentences.length > 0) {
      for (const s of p.Sentences) {
        total += countWordsInText(s.Text || '');
      }
    } else if ('RawText' in p && typeof p.RawText === 'string') {
      total += countWordsInText(p.RawText);
    }
  }
  return total;
}

export function estimateSentenceOutputTokens(text: string): number {
  const latinWords = (text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
  const cjkChars = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const fallbackWords = latinWords === 0 && cjkChars === 0 ? Math.ceil(text.trim().length / 4) : 0;
  return Math.ceil(latinWords * 3.0 + cjkChars * 2.0 + fallbackWords * 2.5 + 6);
}

/**
 * Splits a single chapter's translatable sentences into API request batches.
 * Never mixes sentences across chapters.
 */
export function buildChapterTranslationBatches<T extends { text: string }>(
  slots: T[],
  config: Pick<
    LlmConfig,
    'batchStrategy' | 'maxOutputTokens' | 'outputBudgetPercent' | 'sentencesPerBatch'
  >
): T[][] {
  if (slots.length === 0) return [];

  if (config.batchStrategy === 'sentence_count') {
    const size = Math.max(1, Math.min(500, Number(config.sentencesPerBatch) || 50));
    const batches: T[][] = [];
    for (let i = 0; i < slots.length; i += size) {
      batches.push(slots.slice(i, i + size));
    }
    return batches;
  }

  // Default: pack by configurable percentage (default 85%) of max output tokens
  const maxOut = Math.max(512, Number(config.maxOutputTokens) || 32768);
  const budgetPct = Math.min(95, Math.max(50, Number(config.outputBudgetPercent) || 85));
  const budget = Math.floor(maxOut * (budgetPct / 100));
  const baseOverhead = 32;

  const batches: T[][] = [];
  let current: T[] = [];
  let currentTokens = baseOverhead;

  for (const item of slots) {
    const cost = estimateSentenceOutputTokens(item.text);
    if (current.length > 0 && currentTokens + cost > budget) {
      batches.push(current);
      current = [item];
      currentTokens = baseOverhead + cost;
    } else {
      current.push(item);
      currentTokens += cost;
    }
  }

  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
}

export interface ChapterBoundaryCheckResult {
  chapterId: string;
  chapterIndex: number;
  chapterName: string;
  hasSourceBaseline: boolean;
  passed: boolean;
  startMatched: boolean;
  endMatched: boolean;
  epubStartText: string;
  jsonStartText: string;
  epubEndText: string;
  jsonEndText: string;
}

export interface JsonValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  boundaryChecks: ChapterBoundaryCheckResult[];
  boundaryCheckedCount: number;
  boundaryPassedCount: number;
}

export function projectToTargetJson(
  metadata: BookMetadata,
  chapters: WorkspaceChapter[],
  mediaAssets: Record<string, MediaAssetRecord>
): TargetBookJson {
  const coverAsset = metadata.CoverAssetId ? mediaAssets[metadata.CoverAssetId] : undefined;
  const resolvedCover = coverAsset?.remoteUrl || metadata.Cover || '';

  const projectedChapters: TargetChapterJson[] = chapters.map((chap) => ({
    Name: chap.Name || '',
    Paragraphs: chap.Paragraphs.map((para) => {
      const asset = para.AssetId ? mediaAssets[para.AssetId] : undefined;
      const resolvedMedia = asset?.remoteUrl || para.MediaUrl || '';
      return {
        Type: para.Type,
        MediaUrl: para.Type === 1 ? para.MediaUrl || '' : resolvedMedia,
        Sentences: (para.Sentences || []).map((s) => ({
          Text: s.Text || '',
          Translation: s.Translation || '',
        })),
      };
    }),
  }));

  const categories = (metadata.Category || []).map((c) => c.trim());
  const finalCategory = categories.length > 0 ? categories : [''];

  return {
    TitleCN: metadata.TitleCN || '',
    TitleEN: metadata.TitleEN || '',
    Author: metadata.Author || '',
    Description: metadata.Description || '',
    Cover: resolvedCover,
    Level: metadata.Level || '',
    Lexile:
      typeof metadata.Lexile === 'number' && Number.isFinite(metadata.Lexile)
        ? Math.trunc(metadata.Lexile)
        : null,
    AuthorIntroduction: metadata.AuthorIntroduction || '',
    BackgroundColor: metadata.BackgroundColor || '',
    Chapters: projectedChapters,
    Category: finalCategory,
  };
}

export function extractJsonChapterPlainText(
  jsonChap?: Pick<TargetChapterJson, 'Paragraphs'> | Pick<WorkspaceChapter, 'Paragraphs'>
): string {
  if (!jsonChap || !Array.isArray(jsonChap.Paragraphs)) return '';
  const parts: string[] = [];
  for (const para of jsonChap.Paragraphs) {
    if (para.Type === 1 && Array.isArray(para.Sentences)) {
      for (const s of para.Sentences) {
        if (s.Text && s.Text.trim()) {
          parts.push(s.Text.trim());
        }
      }
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function checkChapterBoundaryConsistency(
  chapter: WorkspaceChapter,
  jsonChap: TargetChapterJson | undefined,
  chapterIndex: number
): ChapterBoundaryCheckResult {
  const jsonPlain = extractJsonChapterPlainText(jsonChap);
  const jsonStartText = jsonPlain.length <= 100 ? jsonPlain : jsonPlain.slice(0, 100);
  const jsonEndText = jsonPlain.length <= 100 ? jsonPlain : jsonPlain.slice(-100);

  const hasBaseline =
    typeof chapter.SourceStartCompact === 'string' &&
    typeof chapter.SourceEndCompact === 'string';

  if (!hasBaseline) {
    return {
      chapterId: chapter.id,
      chapterIndex,
      chapterName: jsonChap?.Name || chapter.Name || `第 ${chapterIndex + 1} 章`,
      hasSourceBaseline: false,
      passed: true,
      startMatched: true,
      endMatched: true,
      epubStartText: '',
      jsonStartText,
      epubEndText: '',
      jsonEndText,
    };
  }

  const expectedStart = chapter.SourceStartCompact || '';
  const expectedEnd = chapter.SourceEndCompact || '';
  const jsonCompact = jsonPlain.replace(/\s+/g, '');

  let startMatched = false;
  let endMatched = false;

  if (expectedStart === '' && expectedEnd === '') {
    startMatched = jsonCompact === '';
    endMatched = jsonCompact === '';
  } else {
    startMatched =
      jsonCompact.length >= expectedStart.length &&
      jsonCompact.slice(0, expectedStart.length) === expectedStart;
    endMatched =
      jsonCompact.length >= expectedEnd.length &&
      jsonCompact.slice(-expectedEnd.length) === expectedEnd;
  }

  return {
    chapterId: chapter.id,
    chapterIndex,
    chapterName: jsonChap?.Name || chapter.Name || `第 ${chapterIndex + 1} 章`,
    hasSourceBaseline: true,
    passed: startMatched && endMatched,
    startMatched,
    endMatched,
    epubStartText: chapter.SourceStartText || '',
    jsonStartText,
    epubEndText: chapter.SourceEndText || '',
    jsonEndText,
  };
}

export function recomputeChapterBoundaryBaseline(chapter: WorkspaceChapter): WorkspaceChapter {
  const plain = extractJsonChapterPlainText(chapter);
  const compact = plain.replace(/\s+/g, '');
  return {
    ...chapter,
    SourceStartText: plain.length <= 100 ? plain : plain.slice(0, 100),
    SourceEndText: plain.length <= 100 ? plain : plain.slice(-100),
    SourceStartCompact: compact.slice(0, 60),
    SourceEndCompact: compact.slice(-60),
  };
}

export function validateTargetJson(
  json: TargetBookJson,
  chapters?: WorkspaceChapter[]
): JsonValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const boundaryChecks: ChapterBoundaryCheckResult[] = [];

  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return {
      valid: false,
      errors: ['根节点必须是一个 JSON 对象'],
      warnings: [],
      boundaryChecks: [],
      boundaryCheckedCount: 0,
      boundaryPassedCount: 0,
    };
  }

  if (!Array.isArray(json.Chapters)) {
    errors.push('Chapters 必须是数组');
  } else if (json.Chapters.length === 0) {
    errors.push('Chapters 至少需要保留 1 个有效章节（当前为 0 章，无法提交）');
  } else {
    json.Chapters.forEach((chap, cIdx) => {
      if (!chap || typeof chap !== 'object') {
        errors.push(`第 ${cIdx + 1} 章结构无效`);
        return;
      }
      if (typeof chap.Name !== 'string' || !chap.Name.trim()) {
        errors.push(`第 ${cIdx + 1} 章缺少章节名称 (Name)`);
      }
      if (!Array.isArray(chap.Paragraphs)) {
        errors.push(`第 ${cIdx + 1} 章的 Paragraphs 必须是数组`);
      } else if (chap.Paragraphs.length === 0) {
        errors.push(`第 ${cIdx + 1} 章「${chap.Name || '未命名'}」内容为空（至少需要 1 个段落）`);
      } else {
        chap.Paragraphs.forEach((p, pIdx) => {
          if (![1, 2, 3, 4].includes(p.Type)) {
            errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段的 Type 必须为 1/2/3/4`);
          }
          if (!Array.isArray(p.Sentences)) {
            errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段的 Sentences 必须是数组`);
          } else {
            if (p.Type === 1 && p.Sentences.length === 0) {
              errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段文本段落未包含有效句子，请重新拆句或删除该空段`);
            }
            p.Sentences.forEach((s, sIdx) => {
              if (typeof s.Text !== 'string' || typeof s.Translation !== 'string') {
                errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段第 ${sIdx + 1} 句缺少 Text/Translation 字符串`);
              } else if (p.Type === 1 && !s.Text.trim()) {
                errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段第 ${sIdx + 1} 句原文 (Text) 为空，请补充或删除该空句`);
              }
            });
          }

          const mediaUrl = typeof p.MediaUrl === 'string' ? p.MediaUrl.trim() : '';
          if (p.Type === 2) {
            if (!mediaUrl || mediaUrl.startsWith('blob:') || mediaUrl.startsWith('data:')) {
              errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段图片尚未上传获取线上 URL`);
            } else if (!/^https?:\/\//i.test(mediaUrl)) {
              errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段图片地址 (MediaUrl) 须为有效的 http/https 线上 URL`);
            }
          } else if (p.Type === 3 || p.Type === 4) {
            if (!mediaUrl || mediaUrl.startsWith('blob:') || mediaUrl.startsWith('data:')) {
              errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段媒体尚未上传获取线上 URL`);
            } else if (!/^https?:\/\//i.test(mediaUrl)) {
              errors.push(`第 ${cIdx + 1} 章第 ${pIdx + 1} 段媒体地址 (MediaUrl) 须为有效的 http/https 线上 URL`);
            }
          }
        });
      }
    });

    if (chapters && chapters.length > 0) {
      chapters.forEach((wsChap, cIdx) => {
        const result = checkChapterBoundaryConsistency(wsChap, json.Chapters[cIdx], cIdx);
        boundaryChecks.push(result);
        if (result.hasSourceBaseline && !result.passed) {
          const mismatchParts: string[] = [];
          if (!result.startMatched) mismatchParts.push('开头不一致');
          if (!result.endMatched) mismatchParts.push('结尾不一致');
          errors.push(
            `第 ${cIdx + 1} 章「${result.chapterName}」EPUB 原文与解析后 JSON ${mismatchParts.join('、')}`
          );
        }
      });
    }
  }

  if (!Array.isArray(json.Category)) {
    errors.push('Category 必须是字符串数组');
  } else if (json.Category.map((c) => c.trim()).filter(Boolean).length === 0) {
    errors.push('名著分类 (Category) 至少需要填写 1 个有效分类');
  }

  if (
    json.Lexile !== null &&
    json.Lexile !== undefined &&
    (typeof json.Lexile !== 'number' || !Number.isInteger(json.Lexile))
  ) {
    errors.push('蓝思值 (Lexile) 必须为整数或 null');
  } else if (
    typeof json.Lexile === 'number' &&
    (json.Lexile < -500 || json.Lexile > 3000)
  ) {
    warnings.push('蓝思值 (Lexile) 数值超出常见范围 (-500 ~ 3000)，请确认无误');
  }

  if (!json.TitleCN.trim()) errors.push('名著中文名称 (TitleCN) 不能为空');
  if (!json.TitleEN.trim()) errors.push('名著英文名称 (TitleEN) 不能为空');
  if (!json.Author.trim()) errors.push('名著作者 (Author) 不能为空');
  if (!json.Description.trim()) errors.push('名著简介 (Description) 不能为空');
  if (!json.AuthorIntroduction.trim()) errors.push('作者介绍 (AuthorIntroduction) 不能为空');

  const coverUrl = json.Cover.trim();
  if (!coverUrl) {
    errors.push('封面地址 (Cover) 不能为空');
  } else if (coverUrl.startsWith('blob:') || coverUrl.startsWith('data:')) {
    errors.push('封面图片仍为本地预览地址 (blob:)，请先在图片上传页上传并回填正式 URL');
  } else if (!/^https?:\/\//i.test(coverUrl)) {
    errors.push('封面地址 (Cover) 须为有效的 http/https 线上 URL');
  }

  if (
    json.BackgroundColor.trim() &&
    !/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(json.BackgroundColor.trim())
  ) {
    errors.push('封面背景色 (BackgroundColor) 须为有效的十六进制颜色值（如 #F4F0E8）');
  }

  if (!json.Level.trim()) {
    warnings.push('级别 (Level) 尚未填写（可选）');
  }
  if (json.Lexile === null || json.Lexile === undefined) {
    warnings.push('蓝思值 (Lexile) 尚未填写（可选）');
  }

  let totalTextSentences = 0;
  let untranslatedCount = 0;
  for (const chap of json.Chapters || []) {
    for (const para of chap.Paragraphs || []) {
      if (para.Type === 1) {
        for (const s of para.Sentences || []) {
          if (s.Text.trim()) {
            totalTextSentences++;
            if (!s.Translation.trim()) untranslatedCount++;
          }
        }
      }
    }
  }
  if (totalTextSentences === 0) {
    errors.push('全书正文中没有可提交的有效文本句子');
  } else if (untranslatedCount > 0) {
    errors.push(`尚有 ${untranslatedCount}/${totalTextSentences} 个文本句子未完成翻译`);
  }

  const checkedList = boundaryChecks.filter((b) => b.hasSourceBaseline);
  const passedList = checkedList.filter((b) => b.passed);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    boundaryChecks,
    boundaryCheckedCount: checkedList.length,
    boundaryPassedCount: passedList.length,
  };
}

export function computeChapterTranslationState(
  chapter: WorkspaceChapter,
  prev?: ChapterTranslationState
): ChapterTranslationState {
  let totalSentences = 0;
  let translatedSentences = 0;
  for (const para of chapter.Paragraphs) {
    if (para.Type === 1) {
      for (const s of para.Sentences) {
        if (s.Text.trim()) {
          totalSentences++;
          if (s.Translation.trim()) translatedSentences++;
        }
      }
    }
  }

  let status = prev?.status || 'idle';
  if (totalSentences > 0 && translatedSentences === totalSentences) {
    status = 'completed';
  } else if (status === 'completed' && translatedSentences < totalSentences) {
    status = 'idle';
  }

  return {
    status,
    error: prev?.error,
    updatedAt: prev?.updatedAt,
    translatedSentences,
    totalSentences,
  };
}
