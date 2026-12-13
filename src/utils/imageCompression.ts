export interface WebpCompressionOptions {
  /** WebP quality between 0.3 and 0.98 (default 0.82) */
  quality?: number;
  /** Maximum width or height in pixels; 0 or undefined keeps original dimensions */
  maxDimension?: number;
}

export interface WebpCompressionResult {
  blob: Blob;
  fileName: string;
  compressed: boolean;
  originalSize: number;
  finalSize: number;
  width?: number;
  height?: number;
}

function toWebpFileName(fileName: string): string {
  const trimmed = fileName.trim() || 'image';
  if (/\.webp$/i.test(trimmed)) return trimmed;
  if (/\.[a-z0-9]{2,5}$/i.test(trimmed)) {
    return trimmed.replace(/\.[a-z0-9]{2,5}$/i, '.webp');
  }
  return `${trimmed}.webp`;
}

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('无法解码图片'));
    };
    img.src = objectUrl;
  });
}

function canvasToWebpBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/webp', quality);
  });
}

/**
 * Compresses raster images (JPEG/PNG/BMP/WebP/AVIF) to WebP in-browser via Canvas.
 * Automatically skips SVG vector graphics and GIF animations, and falls back to the
 * original blob if encoding is unsupported or does not reduce file size.
 */
export async function compressImageToWebp(
  blob: Blob,
  fileName: string,
  options?: WebpCompressionOptions
): Promise<WebpCompressionResult> {
  const originalSize = blob.size;
  const fallback: WebpCompressionResult = {
    blob,
    fileName,
    compressed: false,
    originalSize,
    finalSize: originalSize,
  };

  const mime = (blob.type || '').toLowerCase();
  const lowerName = fileName.toLowerCase();
  if (
    mime === 'image/svg+xml' ||
    mime === 'image/gif' ||
    lowerName.endsWith('.svg') ||
    lowerName.endsWith('.gif')
  ) {
    return fallback;
  }

  if (typeof document === 'undefined') {
    return fallback;
  }

  const quality = Math.min(0.98, Math.max(0.3, Number(options?.quality) || 0.82));
  const maxDim = Math.max(0, Math.floor(Number(options?.maxDimension) || 0));

  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;

  try {
    let srcWidth = 0;
    let srcHeight = 0;

    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(blob);
        srcWidth = bitmap.width;
        srcHeight = bitmap.height;
      } catch {
        bitmap = null;
      }
    }

    if (!bitmap) {
      imgEl = await loadImageElement(blob);
      srcWidth = imgEl.naturalWidth || imgEl.width;
      srcHeight = imgEl.naturalHeight || imgEl.height;
    }

    if (srcWidth <= 0 || srcHeight <= 0) {
      return fallback;
    }

    let targetWidth = srcWidth;
    let targetHeight = srcHeight;
    let resized = false;

    if (maxDim > 0 && Math.max(srcWidth, srcHeight) > maxDim) {
      const scale = maxDim / Math.max(srcWidth, srcHeight);
      targetWidth = Math.max(1, Math.round(srcWidth * scale));
      targetHeight = Math.max(1, Math.round(srcHeight * scale));
      resized = true;
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return fallback;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
    } else if (imgEl) {
      ctx.drawImage(imgEl, 0, 0, targetWidth, targetHeight);
    }

    const webpBlob = await canvasToWebpBlob(canvas, quality);
    if (!webpBlob || webpBlob.type !== 'image/webp' || webpBlob.size <= 0) {
      return fallback;
    }

    // Never inflate file size unless image dimensions were intentionally scaled down
    if (!resized && webpBlob.size >= originalSize) {
      return fallback;
    }

    return {
      blob: webpBlob,
      fileName: toWebpFileName(fileName),
      compressed: true,
      originalSize,
      finalSize: webpBlob.size,
      width: targetWidth,
      height: targetHeight,
    };
  } catch {
    return fallback;
  } finally {
    bitmap?.close();
  }
}

export function formatCompressionSavings(info: WebpCompressionResult): string {
  const beforeKb = Math.max(1, Math.round(info.originalSize / 1024));
  const afterKb = Math.max(1, Math.round(info.finalSize / 1024));
  const pct =
    info.originalSize > 0
      ? Math.round(((info.originalSize - info.finalSize) / info.originalSize) * 100)
      : 0;
  return `${beforeKb} KB → ${afterKb} KB${pct > 0 ? ` (-${pct}%)` : ''}`;
}
