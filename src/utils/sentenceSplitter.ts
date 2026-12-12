import { TargetSentenceJson, WorkspaceChapter } from '../types/epub';

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt',
  'gen', 'col', 'lt', 'sgt', 'capt', 'cmdr', 'adm', 'maj',
  'rev', 'hon', 'pres', 'gov', 'sen', 'rep',
  'vs', 'etc', 'eg', 'ie', 'fig', 'no', 'nos', 'vol', 'ch', 'sec', 'pp', 'p',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'inc', 'ltd', 'corp', 'co', 'dept', 'est', 'approx',
]);

function normalizeWhitespace(input: string): string {
  return input.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
}

function isAbbreviationBeforeDot(text: string, dotIndex: number): boolean {
  // Check pattern like "U.S." or "e.g." or "a.m."
  const before = text.slice(Math.max(0, dotIndex - 16), dotIndex + 1);
  if (/(?:^|\s|\(|["'“‘])(?:[A-Za-z]\.){1,4}$/.test(before)) {
    // Check if followed by lowercase or another letter+dot
    const after = text.slice(dotIndex + 1).trimStart();
    if (/^[a-z]/.test(after) || /^[A-Za-z]\./.test(after)) {
      return true;
    }
    // Single-letter middle initial like "J. K. Rowling" or "John D. Smith"
    if (/(?:^|\s)[A-Z]\.$/.test(before) && /^[A-Z]/.test(after)) {
      return true;
    }
  }

  // Extract word immediately before the period
  const wordMatch = text.slice(0, dotIndex).match(/([A-Za-z.]+)$/);
  if (!wordMatch) return false;
  const token = wordMatch[1].replace(/\./g, '').toLowerCase();
  if (!token) return false;

  if (ABBREVIATIONS.has(token)) {
    const after = text.slice(dotIndex + 1).trimStart();
    // Title abbreviations like Mr. Smith, Dr. Watson, St. Paul
    if (['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'rev', 'gen', 'col', 'lt', 'sgt', 'capt'].includes(token)) {
      return true;
    }
    if (/^[a-z0-9]/.test(after)) {
      return true;
    }
  }

  return false;
}

const MAX_QUOTE_GROUP_LENGTH = 600;

const QUOTE_OPEN_TO_CLOSE: Record<string, string> = {
  '“': '”',
  '「': '」',
  '『': '』',
  '«': '»',
};

const QUOTE_CLOSE_SET = new Set(Object.values(QUOTE_OPEN_TO_CLOSE));

/**
 * Finds matched quote spans [openIdx, closeIdx] whose length does not exceed
 * MAX_QUOTE_GROUP_LENGTH so multi-sentence spoken remarks inside quotes stay together,
 * while unclosed multi-paragraph quotes or huge monologues still split normally.
 */
function buildQuoteProtectedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const stack: Array<{ closeChar: string; openIdx: number }> = [];
  let straightOpenIdx: number | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (ch in QUOTE_OPEN_TO_CLOSE) {
      stack.push({ closeChar: QUOTE_OPEN_TO_CLOSE[ch], openIdx: i });
      continue;
    }

    if (QUOTE_CLOSE_SET.has(ch)) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].closeChar === ch) {
          const openIdx = stack[s].openIdx;
          stack.length = s;
          if (i - openIdx <= MAX_QUOTE_GROUP_LENGTH) {
            ranges.push([openIdx, i]);
          }
          break;
        }
      }
      continue;
    }

    if (ch === '"') {
      const prev = i > 0 ? text[i - 1] : '';
      const next = i + 1 < text.length ? text[i + 1] : '';

      if (straightOpenIdx === null) {
        const validBefore = i === 0 || /[\s([{:;—–,\-“‘]/.test(prev);
        const validAfter = next !== '' && !/\s/.test(next);
        if (validBefore && validAfter) {
          straightOpenIdx = i;
        }
      } else {
        const validClose = i > straightOpenIdx + 1 && !/\s/.test(prev);
        if (validClose) {
          if (i - straightOpenIdx <= MAX_QUOTE_GROUP_LENGTH) {
            ranges.push([straightOpenIdx, i]);
          }
          straightOpenIdx = null;
        }
      }
    }
  }

  return ranges;
}

function isInsideProtectedQuote(
  punctIdx: number,
  endIdx: number,
  ranges: Array<[number, number]>
): boolean {
  for (const [openIdx, closeIdx] of ranges) {
    if (openIdx < punctIdx && endIdx <= closeIdx) {
      return true;
    }
  }
  return false;
}

/**
 * English-first sentence segmentation engine tailored for literary and classic EPUB prose.
 * Preserves decimals, abbreviations, ellipses, initials, and quote boundaries.
 */
export function splitParagraphIntoSentences(rawText: string): string[] {
  const text = normalizeWhitespace(rawText);
  if (!text) return [];

  const quoteRanges = buildQuoteProtectedRanges(text);
  const sentences: string[] = [];
  let start = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Skip decimals like 3.14 or v2.0
    if (ch === '.' && i > 0 && i + 1 < text.length && /\d/.test(text[i - 1]) && /\d/.test(text[i + 1])) {
      i++;
      continue;
    }

    // Handle ellipsis "..."
    if (ch === '.' && text.slice(i, i + 3) === '...') {
      i += 2;
      let endIdx = i + 1;
      while (endIdx < text.length && /["'”’)\]]/.test(text[endIdx])) {
        endIdx++;
      }
      if (isInsideProtectedQuote(i, endIdx, quoteRanges)) {
        i++;
        continue;
      }
      const rest = text.slice(endIdx);
      if (/^\s+["'“‘(]?[A-Z\u4e00-\u9fff]/.test(rest)) {
        const piece = text.slice(start, endIdx).trim();
        if (piece) sentences.push(piece);
        start = endIdx;
        while (start < text.length && /\s/.test(text[start])) start++;
        i = start;
        continue;
      }
      i++;
      continue;
    }

    const isEndPunct =
      ch === '.' ||
      ch === '!' ||
      ch === '?' ||
      ch === '…' ||
      ch === '。' ||
      ch === '！' ||
      ch === '？';

    if (isEndPunct) {
      if (ch === '.' && isAbbreviationBeforeDot(text, i)) {
        i++;
        continue;
      }

      // Advance past consecutive punctuation like "?!" or closing quotes/parens
      let endIdx = i + 1;
      while (endIdx < text.length && /[.!?…"'”’)\]]/.test(text[endIdx])) {
        endIdx++;
      }

      // Do not split mid-quote when the matched quote span continues past this punctuation
      if (isInsideProtectedQuote(i, endIdx, quoteRanges)) {
        i = endIdx;
        continue;
      }

      const nextChar = text[endIdx];
      // Must be end of string or followed by whitespace
      if (endIdx >= text.length || /\s/.test(nextChar)) {
        // Keep dialogue tag attached when lowercase verb/attribution follows closing quote: `"Stop!" he shouted.`
        const hadClosingQuote = /["”’」』»]/.test(text.slice(i + 1, endIdx));
        const afterSpaces = text.slice(endIdx).trimStart();
        if (
          hadClosingQuote &&
          (ch === '.' || ch === '!' || ch === '?' || ch === '…') &&
          /^[a-z]/.test(afterSpaces)
        ) {
          i = endIdx;
          continue;
        }

        const piece = text.slice(start, endIdx).trim();
        if (piece) {
          sentences.push(piece);
        }
        start = endIdx;
        while (start < text.length && /\s/.test(text[start])) {
          start++;
        }
        i = start;
        continue;
      }
    }

    i++;
  }

  const tail = text.slice(start).trim();
  if (tail) {
    sentences.push(tail);
  }

  return sentences;
}

/**
 * Re-splits paragraph raw text into Sentence objects while preserving existing Translation
 * whenever a sentence's Text remains identical (or merges contiguous already-translated parts).
 */
export function buildSentencesPreservingTranslations(
  rawText: string,
  previousSentences: TargetSentenceJson[] = []
): TargetSentenceJson[] {
  const parts = splitParagraphIntoSentences(rawText);
  if (parts.length === 0) return [];

  const prevMap = new Map<string, string[]>();
  const normalizedPrev = previousSentences.map((s) => ({
    text: normalizeWhitespace(s.Text),
    translation: (s.Translation || '').trim(),
  }));

  for (const s of normalizedPrev) {
    if (!s.text) continue;
    const list = prevMap.get(s.text) || [];
    list.push(s.translation);
    prevMap.set(s.text, list);
  }

  return parts.map((text, idx) => {
    const queue = prevMap.get(text);
    if (queue && queue.length > 0) {
      const existing = queue.shift() || '';
      return { Text: text, Translation: existing };
    }
    if (normalizedPrev[idx] && normalizedPrev[idx].text === text) {
      return { Text: text, Translation: normalizedPrev[idx].translation };
    }

    // If previously split sentences merged into one quoted sentence, preserve joined translation if all parts were translated
    for (let startIdx = 0; startIdx < normalizedPrev.length; startIdx++) {
      let combinedText = normalizedPrev[startIdx].text;
      if (!combinedText || !text.startsWith(combinedText)) continue;
      for (let endIdx = startIdx + 1; endIdx < Math.min(normalizedPrev.length, startIdx + 8); endIdx++) {
        combinedText = `${combinedText} ${normalizedPrev[endIdx].text}`.trim();
        if (combinedText === text) {
          const slice = normalizedPrev.slice(startIdx, endIdx + 1);
          if (slice.every((item) => item.translation.length > 0)) {
            return {
              Text: text,
              Translation: slice.map((item) => item.translation).join(''),
            };
          }
          break;
        }
        if (combinedText.length > text.length) break;
      }
    }

    return { Text: text, Translation: '' };
  });
}

/**
 * Re-extracts all sentences across chapters while keeping valid existing translations.
 */
export function extractSentencesForChapters(chapters: WorkspaceChapter[]): WorkspaceChapter[] {
  return chapters.map((chapter) => ({
    ...chapter,
    Paragraphs: chapter.Paragraphs.map((para) => {
      if (para.Type !== 1) {
        return {
          ...para,
          Sentences: para.Sentences || [],
        };
      }
      return {
        ...para,
        Sentences: buildSentencesPreservingTranslations(para.RawText, para.Sentences),
      };
    }),
  }));
}
