import JSZip from 'jszip';

function resolveZipRelativePath(baseFilePath: string, relativeHref: string): string {
  const withoutHash = relativeHref.split('#')[0].split('?')[0].trim();
  if (!withoutHash) return '';

  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    decoded = withoutHash;
  }

  if (decoded.startsWith('/')) {
    return decoded.replace(/^\/+/, '');
  }

  const baseParts = baseFilePath.split('/');
  baseParts.pop();
  const relParts = decoded.split('/');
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

function getZipFileCaseInsensitive(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const clean = targetPath.replace(/^\/+/, '');
  const direct = zip.file(clean);
  if (direct) return direct;
  const normalizedTarget = clean.toLowerCase();
  const foundKey = Object.keys(zip.files).find(
    (k) => !zip.files[k].dir && k.replace(/^\/+/, '').toLowerCase() === normalizedTarget
  );
  return foundKey ? zip.file(foundKey) : null;
}

function guessResourceMimeType(filePath: string): string {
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
    case 'avif':
      return 'image/avif';
    case 'svg':
      return 'image/svg+xml';
    case 'ttf':
      return 'font/ttf';
    case 'otf':
      return 'font/otf';
    case 'woff':
      return 'font/woff';
    case 'woff2':
      return 'font/woff2';
    case 'eot':
      return 'application/vnd.ms-fontobject';
    case 'css':
      return 'text/css';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
      return 'audio/mp4';
    case 'ogg':
      return 'audio/ogg';
    case 'wav':
      return 'audio/wav';
    case 'mp4':
      return 'video/mp4';
    case 'webm':
      return 'video/webm';
    default:
      return 'application/octet-stream';
  }
}

function isExternalOrDataUrl(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return (
    !v ||
    v.startsWith('data:') ||
    v.startsWith('blob:') ||
    v.startsWith('http://') ||
    v.startsWith('https://') ||
    v.startsWith('//') ||
    v.startsWith('#') ||
    v.startsWith('javascript:')
  );
}

export interface EpubRenderedChapter {
  html: string;
  rawSource: string;
  resolvedPath: string;
}

export interface EpubSourceRenderer {
  renderChapter: (sourceHref: string) => Promise<EpubRenderedChapter>;
  dispose: () => void;
}

/**
 * Creates a faithful EPUB chapter HTML renderer directly from the raw source EPUB binary.
 * Resolves stylesheets, @import rules, embedded fonts, images, SVG graphics, and media
 * into scoped blob URLs for isolated iframe rendering without altering original book layout.
 */
export function createEpubSourceRenderer(epubBlob: Blob): EpubSourceRenderer {
  let zipPromise: Promise<JSZip> | null = null;
  const blobUrlCache = new Map<string, string>();
  const pendingUrlPromises = new Map<string, Promise<string | null>>();
  let disposed = false;

  const getZip = (): Promise<JSZip> => {
    if (!zipPromise) {
      zipPromise = JSZip.loadAsync(epubBlob);
    }
    return zipPromise;
  };

  const getBlobUrlForZipPath = async (zipPath: string): Promise<string | null> => {
    if (!zipPath || disposed) return null;
    const normKey = zipPath.replace(/^\/+/, '').toLowerCase();
    const cached = blobUrlCache.get(normKey);
    if (cached) return cached;

    const inflight = pendingUrlPromises.get(normKey);
    if (inflight) return inflight;

    const task = (async () => {
      const zip = await getZip();
      const entry = getZipFileCaseInsensitive(zip, zipPath);
      if (!entry || disposed) return null;

      const bytes = await entry.async('uint8array');
      if (disposed) return null;

      const mime = guessResourceMimeType(entry.name);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: mime }));
      if (disposed) {
        URL.revokeObjectURL(url);
        return null;
      }
      blobUrlCache.set(normKey, url);
      return url;
    })().finally(() => {
      pendingUrlPromises.delete(normKey);
    });

    pendingUrlPromises.set(normKey, task);
    return task;
  };

  const resolveCssUrls = async (cssText: string, cssFilePath: string): Promise<string> => {
    const cleanCss = cssText.replace(/^\uFEFF/, '');
    const urlRegex = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
    const matches = Array.from(cleanCss.matchAll(urlRegex));
    if (matches.length === 0) return cleanCss;

    let result = '';
    let lastIndex = 0;

    for (const match of matches) {
      const fullMatch = match[0];
      const rawUrl = (match[2] || '').trim();
      const startIdx = match.index ?? 0;
      result += cleanCss.slice(lastIndex, startIdx);

      if (isExternalOrDataUrl(rawUrl)) {
        result += fullMatch;
      } else {
        const targetZipPath = resolveZipRelativePath(cssFilePath, rawUrl);
        const blobUrl = await getBlobUrlForZipPath(targetZipPath);
        result += blobUrl ? `url("${blobUrl}")` : fullMatch;
      }

      lastIndex = startIdx + fullMatch.length;
    }

    result += cleanCss.slice(lastIndex);
    return result;
  };

  const resolveCssTextRecursive = async (
    cssText: string,
    cssFilePath: string,
    visited: Set<string>
  ): Promise<string> => {
    const cleanCss = cssText.replace(/^\uFEFF/, '');
    const importRegex = /@import\s+(?:url\(\s*(['"]?)([^)'"]+)\1\s*\)|(['"])([^'"]+)\3)([^;]*);/gi;
    const matches = Array.from(cleanCss.matchAll(importRegex));

    let inlinedImports = '';
    let lastIndex = 0;

    for (const match of matches) {
      const fullMatch = match[0];
      const rawHref = (match[2] || match[4] || '').trim();
      const mediaQuery = (match[5] || '').trim();
      const startIdx = match.index ?? 0;

      inlinedImports += cleanCss.slice(lastIndex, startIdx);

      if (isExternalOrDataUrl(rawHref)) {
        inlinedImports += fullMatch;
      } else {
        const targetCssPath = resolveZipRelativePath(cssFilePath, rawHref);
        const normKey = targetCssPath.toLowerCase();
        if (targetCssPath && !visited.has(normKey)) {
          visited.add(normKey);
          const zip = await getZip();
          const importedEntry = getZipFileCaseInsensitive(zip, targetCssPath);
          if (importedEntry) {
            const importedRaw = await importedEntry.async('text');
            const resolvedImported = await resolveCssTextRecursive(
              importedRaw,
              importedEntry.name,
              visited
            );
            inlinedImports += mediaQuery
              ? `@media ${mediaQuery} {\n${resolvedImported}\n}`
              : resolvedImported;
          }
        }
      }

      lastIndex = startIdx + fullMatch.length;
    }

    inlinedImports += cleanCss.slice(lastIndex);
    return resolveCssUrls(inlinedImports, cssFilePath);
  };

  const resolveSrcsetValue = async (rawSrcset: string, basePath: string): Promise<string> => {
    const candidates = rawSrcset.split(',').map((part) => part.trim()).filter(Boolean);
    const resolved: string[] = [];

    for (const cand of candidates) {
      const tokens = cand.split(/\s+/);
      const rawUrl = tokens[0];
      const descriptor = tokens.slice(1).join(' ');
      if (!rawUrl || isExternalOrDataUrl(rawUrl)) {
        resolved.push(cand);
        continue;
      }
      const targetPath = resolveZipRelativePath(basePath, rawUrl);
      const blobUrl = await getBlobUrlForZipPath(targetPath);
      if (blobUrl) {
        resolved.push(descriptor ? `${blobUrl} ${descriptor}` : blobUrl);
      } else {
        resolved.push(cand);
      }
    }

    return resolved.join(', ');
  };

  const renderChapter = async (sourceHref: string): Promise<EpubRenderedChapter> => {
    const zip = await getZip();
    const entry = getZipFileCaseInsensitive(zip, sourceHref);
    if (!entry) {
      throw new Error(`在原 EPUB 压缩包中未找到源文件：${sourceHref}`);
    }

    const chapterPath = entry.name;
    const rawHtml = (await entry.async('text')).replace(/^\uFEFF/, '');
    const parser = new DOMParser();

    let sourceDoc = parser.parseFromString(rawHtml, 'application/xhtml+xml');
    if (sourceDoc.querySelector('parsererror')) {
      sourceDoc = parser.parseFromString(rawHtml, 'text/html');
    }

    // Convert into a clean HTML5 Document so self-closing XHTML tags (e.g. <div/>, <span/>)
    // serialize cleanly as proper HTML5 tags inside <iframe srcDoc> while preserving SVG nodes.
    const htmlDoc = document.implementation.createHTMLDocument('');
    const importedRoot = htmlDoc.importNode(sourceDoc.documentElement, true);
    htmlDoc.replaceChild(importedRoot, htmlDoc.documentElement);

    // Strip active/unsafe tags, inline event handlers, and scriptable URL schemes for safe sandboxed preview
    htmlDoc
      .querySelectorAll('script, iframe, object, embed, base, meta[http-equiv="refresh" i]')
      .forEach((el) => el.remove());
    const urlCheckAttrs = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'data']);
    htmlDoc.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        const lowerName = attr.name.toLowerCase();
        if (lowerName.startsWith('on')) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (urlCheckAttrs.has(lowerName)) {
          const compactVal = attr.value.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
          if (compactVal.startsWith('javascript:') || compactVal.startsWith('vbscript:')) {
            el.removeAttribute(attr.name);
          }
        }
      }
    });

    // Ensure <head> exists
    let head = htmlDoc.querySelector('head');
    if (!head) {
      head = htmlDoc.createElement('head');
      htmlDoc.documentElement.insertBefore(head, htmlDoc.documentElement.firstChild);
    }

    // Inject non-intrusive base defaults FIRST (lowest specificity via :where)
    // so the EPUB's own CSS stylesheets always override typography/margins/colors.
    const baseStyle = htmlDoc.createElement('style');
    baseStyle.setAttribute('data-workbench-base', 'true');
    baseStyle.textContent = `
      :where(html) { background: #ffffff; color: #1c1917; }
      :where(body) { margin: 0; padding: 24px 28px; box-sizing: border-box; overflow-wrap: break-word; line-height: 1.65; }
      :where(img, svg, video) { max-width: 100%; height: auto; }
    `;
    head.insertBefore(baseStyle, head.firstChild);

    if (!head.querySelector('meta[charset]')) {
      const metaCharset = htmlDoc.createElement('meta');
      metaCharset.setAttribute('charset', 'utf-8');
      head.insertBefore(metaCharset, head.firstChild);
    }

    // 1. Inline & resolve external <link rel="stylesheet">
    const linkEls = Array.from(htmlDoc.querySelectorAll('link[href]'));
    for (const link of linkEls) {
      const rel = (link.getAttribute('rel') || '').toLowerCase();
      const type = (link.getAttribute('type') || '').toLowerCase();
      const href = (link.getAttribute('href') || '').trim();
      const isStylesheet =
        rel.includes('stylesheet') || type === 'text/css' || href.toLowerCase().endsWith('.css');
      if (!isStylesheet || !href || isExternalOrDataUrl(href)) continue;

      const cssZipPath = resolveZipRelativePath(chapterPath, href);
      const cssEntry = getZipFileCaseInsensitive(zip, cssZipPath);
      if (!cssEntry) continue;

      const rawCss = await cssEntry.async('text');
      const visited = new Set<string>([cssEntry.name.toLowerCase()]);
      const resolvedCss = await resolveCssTextRecursive(rawCss, cssEntry.name, visited);

      const styleEl = htmlDoc.createElement('style');
      const media = link.getAttribute('media');
      if (media) styleEl.setAttribute('media', media);
      styleEl.textContent = resolvedCss;
      link.parentNode?.replaceChild(styleEl, link);
    }

    // 2. Resolve url(...) inside inline <style> blocks
    const styleEls = Array.from(htmlDoc.querySelectorAll('style:not([data-workbench-base])'));
    for (const styleEl of styleEls) {
      if (styleEl.textContent) {
        styleEl.textContent = await resolveCssTextRecursive(
          styleEl.textContent,
          chapterPath,
          new Set<string>()
        );
      }
    }

    // 3. Resolve inline style="...url(...)..." attributes
    const styledEls = Array.from(htmlDoc.querySelectorAll('[style]'));
    for (const el of styledEls) {
      const styleVal = el.getAttribute('style');
      if (styleVal && styleVal.includes('url(')) {
        el.setAttribute('style', await resolveCssUrls(styleVal, chapterPath));
      }
    }

    // 4. Resolve HTML media attributes (img/audio/video/source/object)
    const resolveAttr = async (el: Element, attrName: string) => {
      const rawVal = el.getAttribute(attrName);
      if (!rawVal || isExternalOrDataUrl(rawVal)) return;
      const targetPath = resolveZipRelativePath(chapterPath, rawVal);
      const blobUrl = await getBlobUrlForZipPath(targetPath);
      if (blobUrl) {
        el.setAttribute(attrName, blobUrl);
      }
    };

    const mediaEls = Array.from(htmlDoc.querySelectorAll('img, source, audio, video'));
    for (const el of mediaEls) {
      await resolveAttr(el, 'src');
      await resolveAttr(el, 'poster');
      const srcsetVal = el.getAttribute('srcset');
      if (srcsetVal) {
        el.setAttribute('srcset', await resolveSrcsetValue(srcsetVal, chapterPath));
      }
    }

    // 5. Resolve SVG <image href / xlink:href>
    const allEls = Array.from(htmlDoc.getElementsByTagName('*'));
    for (const el of allEls) {
      if ((el.localName || el.nodeName).toLowerCase() !== 'image') continue;
      const hrefVal =
        el.getAttribute('href') ||
        el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
        el.getAttribute('xlink:href');
      if (!hrefVal || isExternalOrDataUrl(hrefVal)) continue;

      const targetPath = resolveZipRelativePath(chapterPath, hrefVal);
      const blobUrl = await getBlobUrlForZipPath(targetPath);
      if (blobUrl) {
        el.setAttribute('href', blobUrl);
        if (el.hasAttribute('xlink:href')) {
          el.setAttribute('xlink:href', blobUrl);
        }
      }
    }

    return {
      html: `<!DOCTYPE html>\n${htmlDoc.documentElement.outerHTML}`,
      rawSource: rawHtml,
      resolvedPath: chapterPath,
    };
  };

  return {
    renderChapter,
    dispose: () => {
      disposed = true;
      for (const url of blobUrlCache.values()) {
        URL.revokeObjectURL(url);
      }
      blobUrlCache.clear();
    },
  };
}
