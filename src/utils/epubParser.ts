import JSZip from 'jszip';
import {
  BookMetadata,
  MediaAssetRecord,
  ParagraphType,
  WorkspaceChapter,
  WorkspaceParagraph,
} from '../types/epub';
import { buildSentencesPreservingTranslations } from './sentenceSplitter';

export interface ParsedEpubResult {
  metadata: BookMetadata;
  chapters: WorkspaceChapter[];
  mediaAssets: Record<string, MediaAssetRecord>;
  warnings: string[];
}

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function resolveRelativePath(baseFilePath: string, relativeHref: string): string {
  const cleanHref = decodeURIComponent(relativeHref.split('#')[0].split('?')[0]).trim();
  if (!cleanHref) return '';
  if (cleanHref.startsWith('/')) {
    return cleanHref.replace(/^\/+/, '');
  }
  const baseParts = baseFilePath.split('/');
  baseParts.pop();
  const relParts = cleanHref.split('/');
  for (const part of relParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      baseParts.pop();
    } else {
      baseParts.push(part);
    }
  }
  return baseParts.join('/');
}

function stripXmlTagText(el: Element | null | undefined): string {
  if (!el) return '';
  return (el.textContent || '').replace(/\s+/g, ' ').trim();
}

const READABLE_BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'LI',
  'PRE',
  'FIGCAPTION',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'TR',
  'TD',
  'TH',
  'BR',
  'HR',
]);

function extractReadableBodyText(body: Element): string {
  const clone = body.cloneNode(true) as Element;
  clone.querySelectorAll('script, style, noscript, svg, audio, video').forEach((el) => el.remove());

  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent || '';
      if (t) parts.push(t);
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const isBlock = READABLE_BLOCK_TAGS.has((el.localName || el.tagName).toUpperCase());
      if (isBlock) parts.push(' ');
      for (const child of Array.from(el.childNodes)) {
        walk(child);
      }
      if (isBlock) parts.push(' ');
    }
  };
  walk(clone);
  return parts.join('').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
}

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/**
 * Expands XHTML self-closing non-void tags (e.g. `<a id="img017"/>`, `<div/>`, `<span/>`)
 * into explicit open/close pairs so HTML5 fallback parsing will not leave elements unclosed
 * and accidentally swallow subsequent `<p>` blocks.
 */
function expandSelfClosingNonVoidTags(html: string): string {
  return html.replace(
    /<([a-zA-Z][\w:-]*)(\s[^<>]*?)?\s*\/>/g,
    (match, tagName: string, attrs = '') => {
      if (VOID_HTML_TAGS.has(tagName.toLowerCase())) {
        return match;
      }
      return `<${tagName}${attrs}></${tagName}>`;
    }
  );
}

/**
 * Parses an EPUB XHTML/HTML document honoring XML self-closing syntax first,
 * falling back to HTML5 parsing with self-closing tag expansion for malformed files.
 */
function parseEpubHtmlDocument(parser: DOMParser, rawHtml: string): Document {
  const clean = rawHtml.replace(/^\uFEFF/, '');
  const xmlDoc = parser.parseFromString(clean, 'application/xhtml+xml');
  if (!xmlDoc.querySelector('parsererror') && xmlDoc.documentElement) {
    return xmlDoc;
  }
  return parser.parseFromString(expandSelfClosingNonVoidTags(clean), 'text/html');
}

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const all = root.getElementsByTagName('*');
  const matches: Element[] = [];
  const target = localName.toLowerCase();
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if ((el.localName || el.nodeName).toLowerCase() === target) {
      matches.push(el);
    }
  }
  return matches;
}

function guessMimeType(filePath: string, fallback = 'application/octet-stream'): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    case 'mp3':
      return 'audio/mpeg';
    case 'mp4':
      return 'video/mp4';
    default:
      return fallback;
  }
}

function getZipFileCaseInsensitive(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const direct = zip.file(targetPath);
  if (direct) return direct;
  const normalizedTarget = targetPath.replace(/^\/+/, '').toLowerCase();
  const foundKey = Object.keys(zip.files).find(
    (k) => !zip.files[k].dir && k.replace(/^\/+/, '').toLowerCase() === normalizedTarget
  );
  return foundKey ? zip.file(foundKey) : null;
}

async function extractMediaAsset(
  zip: JSZip,
  zipPath: string,
  mimeHint: string,
  assetByZipPath: Map<string, MediaAssetRecord>,
  mediaAssets: Record<string, MediaAssetRecord>,
  isCover = false
): Promise<MediaAssetRecord | null> {
  if (!zipPath) return null;
  const existing = assetByZipPath.get(zipPath);
  if (existing) {
    if (isCover) existing.isCover = true;
    return existing;
  }

  const fileObj = getZipFileCaseInsensitive(zip, zipPath);
  if (!fileObj) return null;

  const buffer = await fileObj.async('arraybuffer');
  const mimeType = mimeHint || guessMimeType(zipPath, 'image/jpeg');
  const blob = new Blob([buffer], { type: mimeType });
  const previewUrl = URL.createObjectURL(blob);
  const fileName = zipPath.split('/').pop() || 'asset.jpg';

  const record: MediaAssetRecord = {
    id: createId('asset'),
    fileName,
    mimeType,
    zipPath,
    blob,
    previewUrl,
    status: 'pending',
    size: blob.size,
    isCover,
  };

  assetByZipPath.set(zipPath, record);
  mediaAssets[record.id] = record;
  return record;
}

export async function parseEpubFile(
  file: File | Blob,
  onProgress?: (percent: number, stage: string) => void
): Promise<ParsedEpubResult> {
  const warnings: string[] = [];
  onProgress?.(5, '正在读取 EPUB 压缩包...');

  let zip: JSZip;
  try {
    const arrayBuffer = await file.arrayBuffer();
    zip = await JSZip.loadAsync(arrayBuffer);
  } catch (err) {
    throw new Error(
      `无法解压 EPUB 文件，请确认文件未损坏且为标准 .epub 格式 (${err instanceof Error ? err.message : '解析失败'})`
    );
  }

  const parser = new DOMParser();

  // 1. Parse META-INF/container.xml
  onProgress?.(15, '正在定位 OPF 清单文件...');
  const containerFile = getZipFileCaseInsensitive(zip, 'META-INF/container.xml');
  let opfPath = '';
  if (containerFile) {
    const containerXml = await containerFile.async('string');
    const containerDoc = parser.parseFromString(containerXml, 'application/xml');
    const rootfiles = getElementsByLocalName(containerDoc, 'rootfile');
    opfPath = rootfiles[0]?.getAttribute('full-path') || '';
  }

  if (!opfPath) {
    const fallbackOpf = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf'));
    if (!fallbackOpf) {
      throw new Error('EPUB 中未找到 OPF 内容清单文件 (content.opf)');
    }
    opfPath = fallbackOpf;
    warnings.push('container.xml 缺失，已自动回退定位 OPF 清单文件');
  }

  const opfFile = getZipFileCaseInsensitive(zip, opfPath);
  if (!opfFile) {
    throw new Error(`无法读取 OPF 清单文件: ${opfPath}`);
  }

  // 2. Parse OPF
  onProgress?.(25, '正在提取书籍元数据与目录...');
  const opfXml = await opfFile.async('string');
  const opfDoc = parser.parseFromString(opfXml, 'application/xml');

  const titleEl = getElementsByLocalName(opfDoc, 'title')[0];
  const creatorEl = getElementsByLocalName(opfDoc, 'creator')[0];
  const descEl = getElementsByLocalName(opfDoc, 'description')[0];

  const rawTitle = stripXmlTagText(titleEl);
  const rawAuthor = stripXmlTagText(creatorEl);
  const rawDescription = stripXmlTagText(descEl)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Build manifest map
  interface ManifestItem {
    id: string;
    href: string;
    mediaType: string;
    properties: string;
    fullPath: string;
  }

  const manifestById = new Map<string, ManifestItem>();
  const manifestItems = getElementsByLocalName(opfDoc, 'item');
  for (const item of manifestItems) {
    const id = item.getAttribute('id') || '';
    const href = item.getAttribute('href') || '';
    const mediaType = item.getAttribute('media-type') || '';
    const properties = item.getAttribute('properties') || '';
    if (id && href) {
      manifestById.set(id, {
        id,
        href,
        mediaType,
        properties,
        fullPath: resolveRelativePath(opfPath, href),
      });
    }
  }

  const mediaAssets: Record<string, MediaAssetRecord> = {};
  const assetByZipPath = new Map<string, MediaAssetRecord>();

  // Locate Cover image from OPF metadata or manifest properties
  let coverItem: ManifestItem | undefined;
  for (const item of manifestById.values()) {
    if (item.properties.split(/\s+/).includes('cover-image')) {
      coverItem = item;
      break;
    }
  }
  if (!coverItem) {
    const metaTags = getElementsByLocalName(opfDoc, 'meta');
    const coverMeta = metaTags.find((m) => (m.getAttribute('name') || '').toLowerCase() === 'cover');
    const coverId = coverMeta?.getAttribute('content') || '';
    if (coverId && manifestById.has(coverId)) {
      const candidate = manifestById.get(coverId)!;
      if (candidate.mediaType.startsWith('image/')) {
        coverItem = candidate;
      }
    }
  }
  if (!coverItem) {
    for (const item of manifestById.values()) {
      if (
        item.mediaType.startsWith('image/') &&
        /cover/i.test(item.id + ' ' + item.href)
      ) {
        coverItem = item;
        break;
      }
    }
  }

  let coverAsset: MediaAssetRecord | null = null;
  if (coverItem) {
    coverAsset = await extractMediaAsset(
      zip,
      coverItem.fullPath,
      coverItem.mediaType,
      assetByZipPath,
      mediaAssets,
      true
    );
  }

  // 3. Parse TOC (EPUB3 Nav or EPUB2 NCX) to map file paths -> chapter titles
  const tocTitlesByPath = new Map<string, string>();
  const navItem = Array.from(manifestById.values()).find((it) =>
    it.properties.split(/\s+/).includes('nav')
  );
  if (navItem) {
    const navFile = getZipFileCaseInsensitive(zip, navItem.fullPath);
    if (navFile) {
      const navHtml = await navFile.async('string');
      const navDoc = parseEpubHtmlDocument(parser, navHtml);
      const navEls = Array.from(navDoc.querySelectorAll('nav'));
      const tocNav =
        navEls.find((n) => (n.getAttribute('epub:type') || n.getAttribute('type') || '').includes('toc')) ||
        navEls[0];
      if (tocNav) {
        const links = Array.from(tocNav.querySelectorAll('a[href]'));
        for (const a of links) {
          const href = a.getAttribute('href') || '';
          const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
          const resolved = resolveRelativePath(navItem.fullPath, href);
          if (resolved && label && !tocTitlesByPath.has(resolved)) {
            tocTitlesByPath.set(resolved, label);
          }
        }
      }
    }
  }

  if (tocTitlesByPath.size === 0) {
    const spineEl = getElementsByLocalName(opfDoc, 'spine')[0];
    const tocId = spineEl?.getAttribute('toc') || '';
    const ncxItem =
      (tocId && manifestById.get(tocId)) ||
      Array.from(manifestById.values()).find((it) =>
        it.mediaType === 'application/x-dtbncx+xml' || it.href.toLowerCase().endsWith('.ncx')
      );
    if (ncxItem) {
      const ncxFile = getZipFileCaseInsensitive(zip, ncxItem.fullPath);
      if (ncxFile) {
        const ncxXml = await ncxFile.async('string');
        const ncxDoc = parser.parseFromString(ncxXml, 'application/xml');
        const navPoints = getElementsByLocalName(ncxDoc, 'navPoint');
        for (const np of navPoints) {
          const labelEl = getElementsByLocalName(np, 'text')[0];
          const contentEl = getElementsByLocalName(np, 'content')[0];
          const label = stripXmlTagText(labelEl);
          const src = contentEl?.getAttribute('src') || '';
          const resolved = resolveRelativePath(ncxItem.fullPath, src);
          if (resolved && label && !tocTitlesByPath.has(resolved)) {
            tocTitlesByPath.set(resolved, label);
          }
        }
      }
    }
  }

  // 4. Read spine items in order
  const itemrefs = getElementsByLocalName(opfDoc, 'itemref');
  const spineItems: ManifestItem[] = [];
  for (const ref of itemrefs) {
    const idref = ref.getAttribute('idref') || '';
    const item = manifestById.get(idref);
    if (item && (item.mediaType.includes('html') || item.mediaType.includes('xml') || /\.(x?html?|xml)$/i.test(item.href))) {
      spineItems.push(item);
    }
  }

  if (spineItems.length === 0) {
    throw new Error('EPUB 书脊 (spine) 中未找到可解析的正文章节文件');
  }

  const chapters: WorkspaceChapter[] = [];
  const totalSpine = spineItems.length;

  for (let idx = 0; idx < totalSpine; idx++) {
    const spineItem = spineItems[idx];
    const pct = 30 + Math.round(((idx + 1) / totalSpine) * 65);
    onProgress?.(pct, `正在解析章节内容 (${idx + 1}/${totalSpine})...`);

    // Skip nav document if it's purely the table of contents
    if (spineItem.properties.split(/\s+/).includes('nav')) {
      continue;
    }

    const htmlFile = getZipFileCaseInsensitive(zip, spineItem.fullPath);
    if (!htmlFile) {
      warnings.push(`跳过缺失文件: ${spineItem.fullPath}`);
      continue;
    }

    const rawHtml = await htmlFile.async('string');
    const htmlDoc = parseEpubHtmlDocument(parser, rawHtml);

    // Remove script/style/noscript safely
    htmlDoc.querySelectorAll('script, style, noscript').forEach((el) => el.remove());

    const body =
      getElementsByLocalName(htmlDoc, 'body')[0] ||
      htmlDoc.body ||
      htmlDoc.documentElement;
    if (!body) continue;

    const paragraphs: WorkspaceParagraph[] = [];

    const pushTextParagraph = (text: string) => {
      const clean = text.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      paragraphs.push({
        id: createId('para'),
        Type: 1,
        MediaUrl: '',
        RawText: clean,
        Sentences: buildSentencesPreservingTranslations(clean),
      });
    };

    const pushMediaParagraph = async (type: ParagraphType, rawSrc: string) => {
      const cleanSrc = rawSrc.trim();
      if (!cleanSrc) return;
      if (/^https?:\/\//i.test(cleanSrc)) {
        paragraphs.push({
          id: createId('para'),
          Type: type,
          MediaUrl: cleanSrc,
          RawText: '',
          Sentences: [],
        });
        return;
      }
      const resolvedPath = resolveRelativePath(spineItem.fullPath, cleanSrc);
      const asset = await extractMediaAsset(
        zip,
        resolvedPath,
        guessMimeType(resolvedPath),
        assetByZipPath,
        mediaAssets,
        false
      );
      if (asset) {
        paragraphs.push({
          id: createId('para'),
          Type: type,
          MediaUrl: asset.previewUrl || '',
          AssetId: asset.id,
          RawText: '',
          Sentences: [],
        });
      }
    };

    const BLOCK_TAGS = new Set([
      'P',
      'H1',
      'H2',
      'H3',
      'H4',
      'H5',
      'H6',
      'BLOCKQUOTE',
      'LI',
      'PRE',
      'FIGCAPTION',
    ]);

    const walkElement = async (el: Element): Promise<void> => {
      const tag = (el.localName || el.tagName).toUpperCase();

      if (tag === 'IMG') {
        const src = el.getAttribute('src') || '';
        await pushMediaParagraph(2, src);
        return;
      }

      if (tag === 'IMAGE') {
        const href =
          el.getAttribute('href') ||
          el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
          el.getAttribute('xlink:href') ||
          '';
        await pushMediaParagraph(2, href);
        return;
      }

      if (tag === 'AUDIO') {
        const src = el.getAttribute('src') || el.querySelector('source')?.getAttribute('src') || '';
        await pushMediaParagraph(3, src);
        return;
      }

      if (tag === 'VIDEO') {
        const src = el.getAttribute('src') || el.querySelector('source')?.getAttribute('src') || '';
        await pushMediaParagraph(4, src);
        return;
      }

      if (BLOCK_TAGS.has(tag)) {
        const hasNestedBlocks =
          (tag === 'BLOCKQUOTE' || tag === 'LI') &&
          Boolean(el.querySelector('p, div, h1, h2, h3, h4, h5, h6, blockquote, ul, ol'));
        if (!hasNestedBlocks) {
          // Extract any embedded media inside the block first or inline
          const imgs = Array.from(el.querySelectorAll('img, image'));
          if (imgs.length > 0) {
            for (const imgEl of imgs) {
              const src =
                imgEl.getAttribute('src') ||
                imgEl.getAttribute('href') ||
                imgEl.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
                imgEl.getAttribute('xlink:href') ||
                '';
              await pushMediaParagraph(2, src);
            }
          }
          const clone = el.cloneNode(true) as Element;
          clone.querySelectorAll('img, image, audio, video').forEach((m) => m.remove());
          pushTextParagraph(clone.textContent || '');
          return;
        }
      }

      // Container element (div, section, article, figure, etc.)
      const children = Array.from(el.children);
      if (children.length === 0) {
        pushTextParagraph(el.textContent || '');
        return;
      }

      // Check if container has mixed direct text nodes and child elements
      let textBuffer = '';
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) {
          textBuffer += node.textContent || '';
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const childEl = node as Element;
          const childTag = (childEl.localName || childEl.tagName).toUpperCase();
          if (['SPAN', 'EM', 'STRONG', 'I', 'B', 'A', 'SMALL', 'SUP', 'SUB', 'BR'].includes(childTag)) {
            if (childTag === 'BR') {
              if (textBuffer.trim()) {
                pushTextParagraph(textBuffer);
                textBuffer = '';
              }
            } else {
              const hasNestedBlockOrMedia = Boolean(
                childEl.querySelector(
                  'img, image, audio, video, p, div, h1, h2, h3, h4, h5, h6, blockquote, li, pre, figcaption, section, article, ul, ol, table, br'
                )
              );
              if (hasNestedBlockOrMedia) {
                if (textBuffer.trim()) {
                  pushTextParagraph(textBuffer);
                  textBuffer = '';
                }
                await walkElement(childEl);
              } else {
                textBuffer += childEl.textContent || '';
              }
            }
          } else {
            if (textBuffer.trim()) {
              pushTextParagraph(textBuffer);
              textBuffer = '';
            }
            await walkElement(childEl);
          }
        }
      }
      if (textBuffer.trim()) {
        pushTextParagraph(textBuffer);
      }
    };

    const sourceReadable = extractReadableBodyText(body);
    const sourceCompact = sourceReadable.replace(/\s+/g, '');
    const sourceStartText =
      sourceReadable.length <= 100 ? sourceReadable : sourceReadable.slice(0, 100);
    const sourceEndText =
      sourceReadable.length <= 100 ? sourceReadable : sourceReadable.slice(-100);
    const sourceStartCompact = sourceCompact.slice(0, 60);
    const sourceEndCompact = sourceCompact.slice(-60);

    await walkElement(body);

    if (paragraphs.length === 0) {
      continue;
    }

    const headingEl = htmlDoc.querySelector('h1, h2, h3');
    const docTitle = stripXmlTagText(htmlDoc.querySelector('title'));
    const tocTitle = tocTitlesByPath.get(spineItem.fullPath);
    const headingTitle = stripXmlTagText(headingEl);

    const chapterName =
      tocTitle ||
      (headingTitle && headingTitle.length <= 120 ? headingTitle : '') ||
      (docTitle && docTitle.toLowerCase() !== rawTitle.toLowerCase() ? docTitle : '') ||
      `Chapter ${chapters.length + 1}`;

    chapters.push({
      id: createId('chap'),
      Name: chapterName,
      SourceHref: spineItem.fullPath,
      SourceStartText: sourceStartText,
      SourceEndText: sourceEndText,
      SourceStartCompact: sourceStartCompact,
      SourceEndCompact: sourceEndCompact,
      Paragraphs: paragraphs,
    });
  }

  onProgress?.(100, 'EPUB 解析完成');

  if (chapters.length === 0) {
    warnings.push('未提取到有效文本或媒体章节，请检查 EPUB 内容结构或手动添加章节');
  }

  const metadata: BookMetadata = {
    TitleCN: '',
    TitleEN: rawTitle || '',
    Author: rawAuthor || '',
    Description: rawDescription || '',
    Cover: coverAsset?.previewUrl || '',
    CoverAssetId: coverAsset?.id,
    Level: '',
    Lexile: 0,
    AuthorIntroduction: '',
    BackgroundColor: '#F4F0E8',
    Category: [''],
  };

  return {
    metadata,
    chapters,
    mediaAssets,
    warnings,
  };
}
