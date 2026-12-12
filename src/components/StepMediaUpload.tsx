import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCw,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  BookMetadata,
  MediaAssetRecord,
  UploadApiConfig,
  WorkspaceChapter,
} from '../types/epub';
import { loadApiConfigCollapsed, saveApiConfigCollapsed } from '../utils/storage';

export interface ActiveMediaItem {
  key: string;
  asset?: MediaAssetRecord;
  targetType: 'cover' | 'paragraph';
  label: string;
  chapterId?: string;
  paragraphId?: string;
  currentUrl: string;
}

interface StepMediaUploadProps {
  metadata: BookMetadata;
  chapters: WorkspaceChapter[];
  mediaAssets: Record<string, MediaAssetRecord>;
  uploadConfig: UploadApiConfig;
  isBatchUploading: boolean;
  onUpdateUploadConfig: (next: UploadApiConfig) => void;
  onSelectLocalCover: (file: File) => void;
  onSelectLocalParagraphImage: (chapterId: string, paragraphId: string, file: File) => void;
  onUploadSingleAsset: (assetId: string) => void;
  onUploadAllPending: () => void;
  onRetryFailedUploads: () => void;
  onUpdateDirectUrl: (
    target: { type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string },
    url: string
  ) => void;
  onDeleteMediaItem: (
    target: { type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string }
  ) => void;
  onBatchDeleteMediaItems: (
    targets: Array<{ type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string }>
  ) => void;
  onPrevStep: () => void;
  onNextStep: () => void;
}

export const StepMediaUpload: React.FC<StepMediaUploadProps> = ({
  metadata,
  chapters,
  mediaAssets,
  uploadConfig,
  isBatchUploading,
  onUpdateUploadConfig,
  onSelectLocalCover,
  onSelectLocalParagraphImage,
  onUploadSingleAsset,
  onUploadAllPending,
  onRetryFailedUploads,
  onUpdateDirectUrl,
  onDeleteMediaItem,
  onBatchDeleteMediaItems,
  onPrevStep,
  onNextStep,
}) => {
  const coverInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const selectAllCheckboxRef = useRef<HTMLInputElement>(null);
  const replaceTargetRef = useRef<
    { type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string } | null
  >(null);
  const [isConfigCollapsed, setIsConfigCollapsed] = useState(() =>
    loadApiConfigCollapsed('media')
  );
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [lightboxItemKey, setLightboxItemKey] = useState<string | null>(null);
  const [lightboxZoomActual, setLightboxZoomActual] = useState(false);
  const [lightboxNaturalSize, setLightboxNaturalSize] = useState<{
    width: number;
    height: number;
  } | null>(null);

  // Build active media queue from cover and all active chapters' Type:2 paragraphs
  const activeMediaItems = useMemo<ActiveMediaItem[]>(() => {
    const items: ActiveMediaItem[] = [];

    const coverAsset = metadata.CoverAssetId ? mediaAssets[metadata.CoverAssetId] : undefined;
    if (coverAsset || metadata.Cover.trim()) {
      items.push({
        key: coverAsset?.id || 'cover_slot',
        asset: coverAsset,
        targetType: 'cover',
        label: '书籍封面 (Cover)',
        currentUrl: coverAsset?.remoteUrl || metadata.Cover || '',
      });
    }

    chapters.forEach((chap, cIdx) => {
      chap.Paragraphs.forEach((para, pIdx) => {
        if (para.Type === 2) {
          const asset = para.AssetId ? mediaAssets[para.AssetId] : undefined;
          items.push({
            key: `${chap.id}_${para.id}`,
            asset,
            targetType: 'paragraph',
            label: `第 ${cIdx + 1} 章「${chap.Name || '未命名'}」· 第 ${pIdx + 1} 段 (MediaUrl)`,
            chapterId: chap.id,
            paragraphId: para.id,
            currentUrl: asset?.remoteUrl || para.MediaUrl || '',
          });
        }
      });
    });

    return items;
  }, [metadata.CoverAssetId, metadata.Cover, chapters, mediaAssets]);

  const uploadedCount = activeMediaItems.filter(
    (i) => i.asset?.status === 'uploaded' || (!i.asset && i.currentUrl.startsWith('http'))
  ).length;
  const failedCount = activeMediaItems.filter((i) => i.asset?.status === 'error').length;
  const pendingCount = activeMediaItems.filter(
    (i) => i.asset && (i.asset.status === 'pending' || i.asset.status === 'error')
  ).length;
  const progressPct =
    activeMediaItems.length > 0
      ? Math.round((uploadedCount / activeMediaItems.length) * 100)
      : 100;

  const hasUploadEndpoint = Boolean(uploadConfig.endpointUrl.trim());
  const hasCoverUploadEndpoint = Boolean(
    uploadConfig.coverEndpointUrl?.trim() || uploadConfig.endpointUrl.trim()
  );

  // Synced selection helpers
  const selectableItems = useMemo(
    () =>
      activeMediaItems.filter(
        (item) => item.targetType === 'cover' || Boolean(item.chapterId && item.paragraphId)
      ),
    [activeMediaItems]
  );

  const validSelectedKeys = useMemo(() => {
    const validKeySet = new Set(selectableItems.map((i) => i.key));
    const next = new Set<string>();
    selectedKeys.forEach((k) => {
      if (validKeySet.has(k)) next.add(k);
    });
    return next;
  }, [selectableItems, selectedKeys]);

  const selectedCount = validSelectedKeys.size;
  const allSelected =
    selectableItems.length > 0 && selectedCount === selectableItems.length;
  const partiallySelected = selectedCount > 0 && !allSelected;

  const hasUploadingSelected = useMemo(
    () =>
      activeMediaItems.some(
        (item) => validSelectedKeys.has(item.key) && item.asset?.status === 'uploading'
      ),
    [activeMediaItems, validSelectedKeys]
  );

  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = partiallySelected;
    }
  }, [partiallySelected]);

  const toggleSelectItem = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(selectableItems.map((i) => i.key)));
    }
  };

  const handleTriggerBatchDelete = () => {
    const targets: Array<
      { type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string }
    > = [];
    for (const item of activeMediaItems) {
      if (!validSelectedKeys.has(item.key)) continue;
      if (item.targetType === 'cover') {
        targets.push({ type: 'cover' });
      } else if (item.chapterId && item.paragraphId) {
        targets.push({
          type: 'paragraph',
          chapterId: item.chapterId,
          paragraphId: item.paragraphId,
        });
      }
    }
    if (targets.length > 0) {
      onBatchDeleteMediaItems(targets);
    }
  };

  // Previewable items for Lightbox navigation
  const previewableItems = useMemo(
    () =>
      activeMediaItems
        .map((item) => ({
          item,
          src: item.asset?.previewUrl || item.currentUrl,
        }))
        .filter((entry) => Boolean(entry.src)),
    [activeMediaItems]
  );

  const activeLightboxIndex = useMemo(() => {
    if (!lightboxItemKey) return -1;
    return previewableItems.findIndex((entry) => entry.item.key === lightboxItemKey);
  }, [lightboxItemKey, previewableItems]);

  const activeLightboxEntry =
    activeLightboxIndex >= 0 ? previewableItems[activeLightboxIndex] : null;

  useEffect(() => {
    setLightboxNaturalSize(null);
    setLightboxZoomActual(false);
  }, [lightboxItemKey]);

  useEffect(() => {
    if (!activeLightboxEntry) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxItemKey(null);
      } else if (e.key === 'ArrowLeft' && previewableItems.length > 1) {
        e.preventDefault();
        const prevIdx =
          (activeLightboxIndex - 1 + previewableItems.length) % previewableItems.length;
        setLightboxItemKey(previewableItems[prevIdx].item.key);
      } else if (e.key === 'ArrowRight' && previewableItems.length > 1) {
        e.preventDefault();
        const nextIdx = (activeLightboxIndex + 1) % previewableItems.length;
        setLightboxItemKey(previewableItems[nextIdx].item.key);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeLightboxEntry, activeLightboxIndex, previewableItems]);

  const openReplacePicker = (
    target: { type: 'cover' } | { type: 'paragraph'; chapterId: string; paragraphId: string }
  ) => {
    replaceTargetRef.current = target;
    replaceInputRef.current?.click();
  };

  const handleReplaceFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const target = replaceTargetRef.current;
    replaceTargetRef.current = null;
    e.target.value = '';
    if (!file || !target) return;

    if (target.type === 'cover') {
      onSelectLocalCover(file);
    } else {
      onSelectLocalParagraphImage(target.chapterId, target.paragraphId, file);
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-6 py-6 space-y-6">
      <input
        ref={coverInputRef}
        type="file"
        accept="image/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onSelectLocalCover(file);
          e.target.value = '';
        }}
        className="hidden"
      />

      <input
        ref={replaceInputRef}
        type="file"
        accept="image/*"
        onChange={handleReplaceFileChange}
        className="hidden"
      />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD3] pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-[#57534E]">步骤 04 / 图片上传与 URL 回填</p>
          <h1 className="text-2xl font-semibold text-[#1C1917] mt-0.5">
            封面与正文章节图片上传接口配置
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
            下一步：内容预览与校对
          </button>
        </div>
      </div>

      {/* Upload API Config */}
      <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-5 space-y-4">
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            !isConfigCollapsed ? 'border-b border-[#E5DFD3] pb-3' : ''
          }`}
        >
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <h2 className="text-sm font-semibold text-[#1C1917]">图片上传接口配置</h2>
            {isConfigCollapsed && (
              <>
                <span className="text-xs font-mono text-[#57534E] truncate max-w-[460px]">
                  {uploadConfig.method} · {uploadConfig.endpointUrl || '未配置接口 URL'} · 字段{' '}
                  {uploadConfig.fieldName || 'file'}
                </span>
                {!hasUploadEndpoint && (
                  <span className="text-xs font-medium text-[#B45309] whitespace-nowrap shrink-0">
                    请展开填写接口 URL
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() =>
                setIsConfigCollapsed((prev) => {
                  const next = !prev;
                  saveApiConfigCollapsed('media', next);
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
                  图片上传接口 URL
                </label>
                <input
                  type="text"
                  value={uploadConfig.endpointUrl}
                  onChange={(e) =>
                    onUpdateUploadConfig({ ...uploadConfig, endpointUrl: e.target.value })
                  }
                  placeholder="https://api.example.com/v1/upload"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">请求方法</label>
                <select
                  value={uploadConfig.method}
                  onChange={(e) =>
                    onUpdateUploadConfig({
                      ...uploadConfig,
                      method: e.target.value as 'POST' | 'PUT',
                    })
                  }
                  className="w-full px-3 py-1.5 text-xs bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                >
                  <option value="POST">POST (multipart/form-data)</option>
                  <option value="PUT">PUT (multipart/form-data)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">表单文件字段名</label>
                <input
                  type="text"
                  value={uploadConfig.fieldName}
                  onChange={(e) =>
                    onUpdateUploadConfig({ ...uploadConfig, fieldName: e.target.value })
                  }
                  placeholder="file"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">
                  响应 URL JSON 路径
                </label>
                <input
                  type="text"
                  value={uploadConfig.responseUrlPath}
                  onChange={(e) =>
                    onUpdateUploadConfig({ ...uploadConfig, responseUrlPath: e.target.value })
                  }
                  placeholder="data.url"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">超时 (ms)</label>
                <input
                  type="number"
                  step="5000"
                  min="3000"
                  value={uploadConfig.timeoutMs}
                  onChange={(e) =>
                    onUpdateUploadConfig({
                      ...uploadConfig,
                      timeoutMs: Number(e.target.value) || 120000,
                    })
                  }
                  className="w-full px-3 py-1.5 text-xs font-mono tabular-nums bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">
                  封面专用上传接口 URL（选填，例如区分 type=4 时填写，留空则共用上方接口）
                </label>
                <input
                  type="text"
                  value={uploadConfig.coverEndpointUrl || ''}
                  onChange={(e) =>
                    onUpdateUploadConfig({ ...uploadConfig, coverEndpointUrl: e.target.value })
                  }
                  placeholder="可选：https://api.fitread.cn/api/File/Upload?type=4"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">
                  自定义请求头 (JSON 格式，例如 Authorization)
                </label>
                <input
                  type="text"
                  value={uploadConfig.headersJson}
                  onChange={(e) =>
                    onUpdateUploadConfig({ ...uploadConfig, headersJson: e.target.value })
                  }
                  placeholder='{"Authorization": "Bearer your-token"}'
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Upload Queue Progress & Actions */}
      <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-[#1C1917]">
              现存有效图片上传与手动替换队列（已自动剔除已删章节图片）
            </div>
            <div className="text-xs text-[#57534E] font-mono tabular-nums flex flex-wrap items-center gap-2">
              <span>总计 {activeMediaItems.length} 项</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#15803D] font-sans">已回填 URL {uploadedCount} 项</span>
              {failedCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#B91C1C] font-sans">失败 {failedCount} 项</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="text-[#57534E] font-sans">
                {hasUploadEndpoint
                  ? '每张图均支持选择本地图片直接替换并自动上传'
                  : '选择本地图片可先替换预览，配置接口后即可上传'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={isBatchUploading}
              onClick={() => coverInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              {hasCoverUploadEndpoint ? '本地上传/替换封面图' : '手动选择/替换封面图'}
            </button>

            {failedCount > 0 && (
              <button
                type="button"
                disabled={isBatchUploading}
                onClick={onRetryFailedUploads}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#B91C1C] bg-[#B91C1C]/5 border border-[#B91C1C]/30 rounded-md hover:bg-[#B91C1C]/10 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RotateCw className="w-3.5 h-3.5" />
                重试全部失败 ({failedCount})
              </button>
            )}

            <button
              type="button"
              disabled={isBatchUploading || pendingCount === 0}
              onClick={onUploadAllPending}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {isBatchUploading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              {isBatchUploading ? '正在上传...' : `一键上传待传图片 (${pendingCount})`}
            </button>
          </div>
        </div>

        <div className="w-full h-1.5 bg-[#EBE6DF] rounded-full overflow-hidden">
          <div
            className="h-full bg-[#1E3A8A] transition-all duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {activeMediaItems.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#57534E] border border-dashed border-[#D6CEBE] rounded-md space-y-2">
            <p>当前现存章节和封面中没有待处理的图片资源。</p>
            <p className="text-xs text-[#78716C]">
              若需上传封面，可点击右上角「本地上传/替换封面图」，或在步骤 02 添加图片段落后在此上传替换。
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Multi-select batch action bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-[#FBF9F5] border border-[#E5DFD3] rounded-md">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-2 font-medium text-[#1C1917] cursor-pointer select-none">
                  <input
                    ref={selectAllCheckboxRef}
                    type="checkbox"
                    checked={allSelected}
                    disabled={isBatchUploading || selectableItems.length === 0}
                    onChange={handleToggleSelectAll}
                    className="w-4 h-4 accent-[#1E3A8A] rounded border-[#D6CEBE] cursor-pointer disabled:opacity-50"
                  />
                  <span>{allSelected ? '取消全选' : '全选'}</span>
                </label>
                <span aria-hidden="true" className="text-[#D6CEBE]">
                  ·
                </span>
                <span className="text-[#57534E] font-mono tabular-nums">
                  已选 {selectedCount} / {selectableItems.length} 项
                </span>
                {selectedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedKeys(new Set())}
                    className="text-[#1E3A8A] hover:underline whitespace-nowrap shrink-0"
                  >
                    清空选择
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <span className="hidden sm:inline text-xs text-[#78716C]">
                  点击左侧缩略图可查看大图
                </span>
                <button
                  type="button"
                  disabled={selectedCount === 0 || isBatchUploading || hasUploadingSelected}
                  onClick={handleTriggerBatchDelete}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#B91C1C] bg-white border border-[#B91C1C]/30 rounded hover:bg-[#B91C1C]/5 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  批量删除选中{selectedCount > 0 ? ` (${selectedCount})` : ''}
                </button>
              </div>
            </div>

            <div className="divide-y divide-[#E5DFD3] border border-[#E5DFD3] rounded-md">
              {activeMediaItems.map((item) => {
                const isUploading = item.asset?.status === 'uploading';
                const previewSrc = item.asset?.previewUrl || item.currentUrl;
                const isSelected = validSelectedKeys.has(item.key);
                const targetRef =
                  item.targetType === 'cover'
                    ? ({ type: 'cover' } as const)
                    : item.chapterId && item.paragraphId
                      ? ({
                          type: 'paragraph',
                          chapterId: item.chapterId,
                          paragraphId: item.paragraphId,
                        } as const)
                      : null;

                const canAutoUpload =
                  item.targetType === 'cover' ? hasCoverUploadEndpoint : hasUploadEndpoint;

                return (
                  <div
                    key={item.key}
                    className={`p-4 flex flex-col sm:flex-row sm:items-center gap-4 transition-colors ${
                      isSelected ? 'bg-[#1E3A8A]/[0.03]' : 'bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-3 shrink-0">
                      <label
                        className="inline-flex items-center justify-center p-1 cursor-pointer"
                        aria-label={`选择 ${item.label}`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={!targetRef || isUploading || isBatchUploading}
                          onChange={() => toggleSelectItem(item.key)}
                          className="w-4 h-4 accent-[#1E3A8A] rounded border-[#D6CEBE] cursor-pointer disabled:opacity-45"
                        />
                      </label>

                      {previewSrc ? (
                        <button
                          type="button"
                          onClick={() => setLightboxItemKey(item.key)}
                          title="点击查看大图"
                          aria-label={`查看大图：${item.label}`}
                          className="group relative w-20 h-20 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden shrink-0 flex items-center justify-center cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A8A]"
                        >
                          <img
                            src={previewSrc}
                            alt={item.asset?.fileName || item.label}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-contain transition-transform duration-150 group-hover:scale-105"
                          />
                          <span className="pointer-events-none absolute inset-0 bg-[#1C1917]/0 group-hover:bg-[#1C1917]/25 transition-colors flex items-center justify-center">
                            <ZoomIn className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
                          </span>
                        </button>
                      ) : (
                        <div className="w-20 h-20 rounded border border-[#D6CEBE] bg-[#F4F0E8] overflow-hidden shrink-0 flex items-center justify-center">
                          <ImageIcon className="w-5 h-5 text-[#A8A29E]" />
                        </div>
                      )}
                    </div>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-[#1C1917]">{item.label}</span>
                      {item.asset ? (
                        <>
                          <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
                          <span className="font-mono text-[#57534E]">{item.asset.fileName}</span>
                          <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
                          <span className="font-mono tabular-nums text-[#78716C]">
                            {(item.asset.size / 1024).toFixed(1)} KB
                          </span>
                        </>
                      ) : (
                        <>
                          <span aria-hidden="true" className="text-[#D6CEBE]">·</span>
                          <span className="text-[#78716C]">无本地文件缓存（可直接选择本地图替换上传）</span>
                        </>
                      )}
                    </div>

                    <input
                      type="text"
                      value={item.currentUrl}
                      onChange={(e) => {
                        if (item.targetType === 'cover') {
                          onUpdateDirectUrl({ type: 'cover' }, e.target.value);
                        } else if (item.chapterId && item.paragraphId) {
                          onUpdateDirectUrl(
                            {
                              type: 'paragraph',
                              chapterId: item.chapterId,
                              paragraphId: item.paragraphId,
                            },
                            e.target.value
                          );
                        }
                      }}
                      placeholder="上传后自动回填正式图片 URL，也可手动修改"
                      className="w-full px-2.5 py-1 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                    />

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {item.asset?.status === 'uploaded' && (
                        <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          已上传并回填
                        </span>
                      )}
                      {item.asset?.status === 'uploading' && (
                        <span className="inline-flex items-center gap-1 text-[#1E3A8A] font-medium">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          上传中...
                        </span>
                      )}
                      {item.asset?.status === 'error' && (
                        <span className="inline-flex items-center gap-1 text-[#B91C1C]">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          {item.asset.error || '上传失败'}
                        </span>
                      )}
                      {item.asset?.status === 'pending' && (
                        <span className="text-[#78716C]">等待上传</span>
                      )}
                      {!item.asset && item.currentUrl.startsWith('http') && (
                        <span className="inline-flex items-center gap-1 text-[#15803D] font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          已填入线上 URL
                        </span>
                      )}
                      {!item.asset && !item.currentUrl.startsWith('http') && (
                        <span className="text-[#B45309]">待选择图片或填写 URL</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {targetRef && (
                      <button
                        type="button"
                        disabled={isUploading || isBatchUploading}
                        onClick={() => openReplacePicker(targetRef)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded hover:bg-[#EBE6DF] disabled:opacity-45 whitespace-nowrap shrink-0"
                      >
                        <ImagePlus className="w-3.5 h-3.5" />
                        {canAutoUpload ? '本地替换并上传' : '选择本地图片替换'}
                      </button>
                    )}

                    {item.asset && (
                      <button
                        type="button"
                        disabled={isUploading || isBatchUploading}
                        onClick={() => onUploadSingleAsset(item.asset!.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5 disabled:opacity-45 whitespace-nowrap shrink-0"
                      >
                        {item.asset.status === 'error' ? (
                          <>
                            <RotateCw className="w-3.5 h-3.5" />
                            重试上传
                          </>
                        ) : item.asset.status === 'uploaded' ? (
                          <>
                            <Upload className="w-3.5 h-3.5" />
                            重新上传
                          </>
                        ) : (
                          <>
                            <Upload className="w-3.5 h-3.5" />
                            上传此图
                          </>
                        )}
                      </button>
                    )}

                    {targetRef && (
                      <button
                        type="button"
                        disabled={isUploading || isBatchUploading}
                        onClick={() => onDeleteMediaItem(targetRef)}
                        title={
                          targetRef.type === 'cover'
                            ? '移除封面图并清空 JSON 中 Cover 字段'
                            : '删除此图片及对应 JSON 段落'
                        }
                        aria-label={`删除 ${item.label}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#B91C1C] bg-white border border-[#B91C1C]/30 rounded hover:bg-[#B91C1C]/5 disabled:opacity-45 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        删除
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            </div>
          </div>
        )}
      </div>

      {/* Full-size Image Lightbox Modal */}
      {activeLightboxEntry && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-[#1C1917]/88 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`大图预览：${activeLightboxEntry.item.label}`}
          onClick={() => setLightboxItemKey(null)}
        >
          {/* Lightbox Top Bar */}
          <div
            className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 bg-[#1C1917]/90 border-b border-white/10 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-sm font-medium truncate">
                {activeLightboxEntry.item.label}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-white/70 font-mono tabular-nums">
                {activeLightboxEntry.item.asset?.fileName && (
                  <span>{activeLightboxEntry.item.asset.fileName}</span>
                )}
                {activeLightboxEntry.item.asset && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{(activeLightboxEntry.item.asset.size / 1024).toFixed(1)} KB</span>
                  </>
                )}
                {lightboxNaturalSize && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {lightboxNaturalSize.width} × {lightboxNaturalSize.height} px
                    </span>
                  </>
                )}
                {previewableItems.length > 1 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {activeLightboxIndex + 1} / {previewableItems.length}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {previewableItems.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const prevIdx =
                        (activeLightboxIndex - 1 + previewableItems.length) %
                        previewableItems.length;
                      setLightboxItemKey(previewableItems[prevIdx].item.key);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded transition-colors whitespace-nowrap shrink-0"
                    title="上一张 (←)"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    上一张
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextIdx = (activeLightboxIndex + 1) % previewableItems.length;
                      setLightboxItemKey(previewableItems[nextIdx].item.key);
                    }}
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
                onClick={() => setLightboxZoomActual((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-white/10 hover:bg-white/20 rounded transition-colors whitespace-nowrap shrink-0"
              >
                {lightboxZoomActual ? (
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
                onClick={() => setLightboxItemKey(null)}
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
              lightboxZoomActual
                ? 'overflow-auto items-start justify-start'
                : 'overflow-hidden items-center justify-center'
            }`}
          >
            <img
              src={activeLightboxEntry.src}
              alt={activeLightboxEntry.item.asset?.fileName || activeLightboxEntry.item.label}
              referrerPolicy="no-referrer"
              onClick={(e) => {
                e.stopPropagation();
                setLightboxZoomActual((prev) => !prev);
              }}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth && img.naturalHeight) {
                  setLightboxNaturalSize({
                    width: img.naturalWidth,
                    height: img.naturalHeight,
                  });
                }
              }}
              className={
                lightboxZoomActual
                  ? 'max-w-none max-h-none m-auto rounded shadow-2xl bg-white cursor-zoom-out'
                  : 'max-w-[92vw] max-h-[82vh] object-contain rounded shadow-2xl bg-white cursor-zoom-in'
              }
            />
          </div>
        </div>
      )}
    </div>
  );
};

