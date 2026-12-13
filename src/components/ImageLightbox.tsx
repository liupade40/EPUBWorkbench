import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, X } from 'lucide-react';

export interface LightboxImageItem {
  src: string;
  title: string;
  subtitle?: string;
  fileSizeBytes?: number;
}

interface ImageLightboxContextValue {
  openImage: (item: LightboxImageItem) => void;
  openGallery: (items: LightboxImageItem[], initialIndex?: number) => void;
  close: () => void;
}

const ImageLightboxContext = createContext<ImageLightboxContextValue>({
  openImage: () => {},
  openGallery: () => {},
  close: () => {},
});

export function useImageLightbox(): ImageLightboxContextValue {
  return useContext(ImageLightboxContext);
}

interface LightboxState {
  items: LightboxImageItem[];
  index: number;
}

export const ImageLightboxProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<LightboxState | null>(null);
  const [zoomActual, setZoomActual] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);

  const openImage = useCallback((item: LightboxImageItem) => {
    if (!item.src) return;
    setState({ items: [item], index: 0 });
    setZoomActual(false);
    setNaturalSize(null);
  }, []);

  const openGallery = useCallback((items: LightboxImageItem[], initialIndex = 0) => {
    const valid = items.filter((item) => Boolean(item.src));
    if (valid.length === 0) return;
    const clampedIndex = Math.max(0, Math.min(valid.length - 1, initialIndex));
    setState({ items: valid, index: clampedIndex });
    setZoomActual(false);
    setNaturalSize(null);
  }, []);

  const close = useCallback(() => {
    setState(null);
    setZoomActual(false);
    setNaturalSize(null);
  }, []);

  const activeItem = state ? state.items[state.index] || null : null;
  const totalCount = state ? state.items.length : 0;

  useEffect(() => {
    if (!state) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'ArrowLeft' && state.items.length > 1) {
        e.preventDefault();
        setZoomActual(false);
        setNaturalSize(null);
        setState((prev) =>
          prev
            ? {
                ...prev,
                index: (prev.index - 1 + prev.items.length) % prev.items.length,
              }
            : null
        );
      } else if (e.key === 'ArrowRight' && state.items.length > 1) {
        e.preventDefault();
        setZoomActual(false);
        setNaturalSize(null);
        setState((prev) =>
          prev
            ? {
                ...prev,
                index: (prev.index + 1) % prev.items.length,
              }
            : null
        );
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [state, close]);

  const goPrev = () => {
    setZoomActual(false);
    setNaturalSize(null);
    setState((prev) =>
      prev
        ? {
            ...prev,
            index: (prev.index - 1 + prev.items.length) % prev.items.length,
          }
        : null
    );
  };

  const goNext = () => {
    setZoomActual(false);
    setNaturalSize(null);
    setState((prev) =>
      prev
        ? {
            ...prev,
            index: (prev.index + 1) % prev.items.length,
          }
        : null
    );
  };

  return (
    <ImageLightboxContext.Provider value={{ openImage, openGallery, close }}>
      {children}

      {activeItem && state && (
        <div
          className="fixed inset-0 z-[60] flex flex-col bg-[#1C1917]/88 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`大图预览：${activeItem.title}`}
          onClick={close}
        >
          {/* Lightbox Top Bar */}
          <div
            className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 bg-[#1C1917]/90 border-b border-white/10 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-sm font-medium truncate">{activeItem.title}</div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-white/70 font-mono tabular-nums">
                {activeItem.subtitle && <span className="truncate max-w-md">{activeItem.subtitle}</span>}
                {typeof activeItem.fileSizeBytes === 'number' && activeItem.fileSizeBytes > 0 && (
                  <>
                    {activeItem.subtitle && <span aria-hidden="true">·</span>}
                    <span>{(activeItem.fileSizeBytes / 1024).toFixed(1)} KB</span>
                  </>
                )}
                {naturalSize && (
                  <>
                    {(activeItem.subtitle || (activeItem.fileSizeBytes ?? 0) > 0) && (
                      <span aria-hidden="true">·</span>
                    )}
                    <span>
                      {naturalSize.width} × {naturalSize.height} px
                    </span>
                  </>
                )}
                {totalCount > 1 && (
                  <>
                    {(activeItem.subtitle ||
                      (activeItem.fileSizeBytes ?? 0) > 0 ||
                      naturalSize) && <span aria-hidden="true">·</span>}
                    <span>
                      {state.index + 1} / {totalCount}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {totalCount > 1 && (
                <>
                  <button
                    type="button"
                    onClick={goPrev}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded transition-colors whitespace-nowrap shrink-0"
                    title="上一张 (←)"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    上一张
                  </button>
                  <button
                    type="button"
                    onClick={goNext}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded transition-colors whitespace-nowrap shrink-0"
                    title="下一张 (→)"
                  >
                    下一张
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setZoomActual((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded transition-colors whitespace-nowrap shrink-0"
              >
                {zoomActual ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" />
                    适应窗口
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" />
                    原始尺寸
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={close}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded transition-colors whitespace-nowrap shrink-0"
                aria-label="关闭大图预览"
                title="关闭 (Esc)"
              >
                <X className="w-4 h-4" />
                关闭
              </button>
            </div>
          </div>

          {/* Lightbox Image Viewport */}
          <div
            className={`flex-1 flex p-6 ${
              zoomActual
                ? 'overflow-auto items-start justify-start'
                : 'overflow-hidden items-center justify-center'
            }`}
          >
            <img
              key={`${state.index}_${activeItem.src}`}
              src={activeItem.src}
              alt={activeItem.title}
              referrerPolicy="no-referrer"
              onClick={(e) => {
                e.stopPropagation();
                setZoomActual((prev) => !prev);
              }}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth && img.naturalHeight) {
                  setNaturalSize({
                    width: img.naturalWidth,
                    height: img.naturalHeight,
                  });
                }
              }}
              className={
                zoomActual
                  ? 'max-w-none max-h-none m-auto rounded shadow-2xl bg-white cursor-zoom-out'
                  : 'max-w-[92vw] max-h-[82vh] object-contain rounded shadow-2xl bg-white cursor-zoom-in'
              }
            />
          </div>
        </div>
      )}
    </ImageLightboxContext.Provider>
  );
};
