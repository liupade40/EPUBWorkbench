import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Image as ImageIcon,
  Loader2,
  Send,
} from 'lucide-react';
import { EpubWorkflowStatus, SubmitApiConfig, TargetBookJson } from '../types/epub';
import { EPUB_STATUS_META, JsonValidationResult } from '../utils/jsonTransform';
import { buildSubmitWirePayload } from '../utils/apiClients';
import { loadApiConfigCollapsed, saveApiConfigCollapsed } from '../utils/storage';

interface StepSubmitCenterProps {
  targetJson: TargetBookJson;
  validation: JsonValidationResult;
  submitConfig: SubmitApiConfig;
  isSubmitting: boolean;
  submitStageText?: string | null;
  pendingImageCount?: number;
  hasUploadEndpoint?: boolean;
  compressToWebp?: boolean;
  submitResult: {
    ok: boolean;
    status?: number;
    message: string;
    responseBody?: string;
    submittedAt: number;
    archivedId?: string;
  } | null;
  hasOriginalEpub: boolean;
  activeWorkflowStatus?: EpubWorkflowStatus | null;
  submitCount?: number;
  lastSubmittedAt?: number | null;
  onUpdateSubmitConfig: (next: SubmitApiConfig) => void;
  onSubmitFinalJson: () => void;
  onDownloadCurrentJson: () => void;
  onDownloadCurrentEpub: () => void;
  onGoToMediaStep?: () => void;
  onGoToArchives: () => void;
  onPrevStep: () => void;
}

export const StepSubmitCenter: React.FC<StepSubmitCenterProps> = ({
  targetJson,
  validation,
  submitConfig,
  isSubmitting,
  submitStageText,
  pendingImageCount = 0,
  hasUploadEndpoint = true,
  compressToWebp = true,
  submitResult,
  hasOriginalEpub,
  activeWorkflowStatus,
  submitCount = 0,
  lastSubmittedAt,
  onUpdateSubmitConfig,
  onSubmitFinalJson,
  onDownloadCurrentJson,
  onDownloadCurrentEpub,
  onGoToMediaStep,
  onGoToArchives,
  onPrevStep,
}) => {
  const [isConfigCollapsed, setIsConfigCollapsed] = useState(() =>
    loadApiConfigCollapsed('submit')
  );
  const canSubmit = validation.valid && Boolean(submitConfig.endpointUrl.trim()) && !isSubmitting;
  const formattedWirePayload = useMemo(
    () => JSON.stringify(buildSubmitWirePayload(targetJson), null, 2),
    [targetJson]
  );

  return (
    <div className="max-w-[1440px] mx-auto px-6 py-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5DFD3] pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-[#57534E]">步骤 06 / 校验、接口提交与本地归档</p>
          <h1 className="text-2xl font-semibold text-[#1C1917] mt-0.5">
            最终结构校验与内容接口提交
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
            onClick={onDownloadCurrentJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-[#1C1917] bg-[#F4F0E8] border border-[#D6CEBE] rounded-md hover:bg-[#EBE6DF] whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            导出最终 JSON
          </button>
        </div>
      </div>

      {/* Submit API Config */}
      <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-5 space-y-4">
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            !isConfigCollapsed ? 'border-b border-[#E5DFD3] pb-3' : ''
          }`}
        >
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <h2 className="text-sm font-semibold text-[#1C1917]">内容提交接口配置</h2>
            {isConfigCollapsed && (
              <>
                <span className="text-xs font-mono text-[#57534E] truncate max-w-[460px]">
                  {submitConfig.method} · {submitConfig.endpointUrl || '未配置接口 URL'} · 浏览器直连
                </span>
                {!submitConfig.endpointUrl.trim() && (
                  <span className="text-xs font-medium text-[#B45309] whitespace-nowrap shrink-0">
                    请展开填写 URL
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-4">

            <button
              type="button"
              onClick={() =>
                setIsConfigCollapsed((prev) => {
                  const next = !prev;
                  saveApiConfigCollapsed('submit', next);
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
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="lg:col-span-2">
                <label className="block text-xs font-medium text-[#44403C] mb-1">
                  内容提交接口 URL
                </label>
                <input
                  type="text"
                  value={submitConfig.endpointUrl}
                  onChange={(e) =>
                    onUpdateSubmitConfig({ ...submitConfig, endpointUrl: e.target.value })
                  }
                  placeholder="https://api.example.com/v1/books/import"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">请求方法</label>
                <select
                  value={submitConfig.method}
                  onChange={(e) =>
                    onUpdateSubmitConfig({
                      ...submitConfig,
                      method: e.target.value as 'POST' | 'PUT' | 'PATCH',
                    })
                  }
                  className="w-full px-3 py-1.5 text-xs bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                >
                  <option value="POST">POST (application/json)</option>
                  <option value="PUT">PUT (application/json)</option>
                  <option value="PATCH">PATCH (application/json)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#44403C] mb-1">超时 (秒)</label>
                <input
                  type="number"
                  step="5"
                  min="3"
                  max="600"
                  value={submitConfig.timeoutMs > 0 ? Math.round(submitConfig.timeoutMs / 1000) : ''}
                  onChange={(e) =>
                    onUpdateSubmitConfig({
                      ...submitConfig,
                      timeoutMs:
                        e.target.value === ''
                          ? 0
                          : Math.max(0, Math.round(Number(e.target.value))) * 1000,
                    })
                  }
                  onBlur={() => {
                    const clampedSec = Math.min(
                      600,
                      Math.max(3, Math.round((submitConfig.timeoutMs || 120000) / 1000))
                    );
                    if (clampedSec * 1000 !== submitConfig.timeoutMs) {
                      onUpdateSubmitConfig({ ...submitConfig, timeoutMs: clampedSec * 1000 });
                    }
                  }}
                  placeholder="120"
                  className="w-full px-3 py-1.5 text-xs font-mono tabular-nums bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#44403C] mb-1">
                自定义请求头 (JSON 格式，例如 Authorization)
              </label>
              <input
                type="text"
                value={submitConfig.headersJson}
                onChange={(e) =>
                  onUpdateSubmitConfig({ ...submitConfig, headersJson: e.target.value })
                }
                placeholder='{"Authorization": "Bearer your-token"}'
                className="w-full px-3 py-1.5 text-xs font-mono bg-[#FBF9F5] border border-[#D6CEBE] rounded focus:outline-none focus:border-[#1E3A8A]"
              />
            </div>
          </>
        )}
      </div>

      {/* Validation & Submit Control */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#1C1917]">提交前结构与必填项校验</h3>
              {activeWorkflowStatus && (
                <span
                  className={`text-xs font-semibold ${EPUB_STATUS_META[activeWorkflowStatus].toneClass}`}
                >
                  {EPUB_STATUS_META[activeWorkflowStatus].label}
                </span>
              )}
            </div>

            {activeWorkflowStatus === 'completed' && (
              <div className="p-3 rounded-md bg-[#15803D]/5 border border-[#15803D]/25 text-xs text-[#15803D] leading-relaxed">
                本书已完成提交并标记为「已完结」（累计提交 {submitCount} 次
                {lastSubmittedAt
                  ? `，最近提交于 ${new Date(lastSubmittedAt).toLocaleString('zh-CN', { hour12: false })}`
                  : ''}
                ）。你仍可随时返回修改章节、译文或图片，并再次提交更新。
              </div>
            )}

            {activeWorkflowStatus === 'completed_modified' && (
              <div className="p-3 rounded-md bg-[#B45309]/5 border border-[#B45309]/25 text-xs text-[#B45309] leading-relaxed">
                本书此前已完结（累计提交 {submitCount} 次），但检测到你在完结后进行了新的修改，当前状态为「已完结 · 有新修改」，确认无误后可点击下方按钮重新提交。
              </div>
            )}

            {!validation.valid && (
              <div className="p-3.5 rounded-md bg-[#B91C1C]/5 border border-[#B91C1C]/25 text-xs text-[#B91C1C] space-y-1.5">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>存在 {validation.errors.length} 项阻断提交的问题，必须全部通过才能提交：</span>
                </div>
                <ul className="list-disc pl-5 space-y-1 max-h-56 overflow-y-auto">
                  {validation.errors.map((e, idx) => (
                    <li key={idx}>{e}</li>
                  ))}
                </ul>
              </div>
            )}

            {validation.valid && (
              <div className="p-3.5 rounded-md bg-[#15803D]/5 border border-[#15803D]/25 text-xs text-[#15803D] space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    全书元数据、完整译文与 Chapters（共 {targetJson.Chapters.length} 章）校验全部通过。
                  </span>
                </div>
                {validation.boundaryCheckedCount > 0 && (
                  <div className="pl-6 text-[11px]">
                    EPUB 章节开头/结尾与解析后 JSON 一致性校验：{validation.boundaryPassedCount}/
                    {validation.boundaryCheckedCount} 章完全一致。
                  </div>
                )}
              </div>
            )}

            {pendingImageCount > 0 && (
              <div className="p-3.5 rounded-md bg-[#1E3A8A]/5 border border-[#1E3A8A]/25 text-xs text-[#1E3A8A] space-y-1.5">
                <div className="flex items-center gap-2 font-medium">
                  <ImageIcon className="w-4 h-4 shrink-0" />
                  <span>
                    检测到 {pendingImageCount} 张本地图片待上传：点击下方按钮后将先自动
                    {compressToWebp ? '压缩为 WebP 并' : ''}
                    上传全部图片，全部成功后立即提交结构化 JSON 数据。
                  </span>
                </div>
                {!hasUploadEndpoint && (
                  <div className="pl-6 text-[11px] text-[#B45309] flex flex-wrap items-center gap-2">
                    <span>尚未配置图床上传接口 URL，请先前往步骤 04 配置。</span>
                    {onGoToMediaStep && (
                      <button
                        type="button"
                        onClick={onGoToMediaStep}
                        className="font-medium underline hover:text-[#92400E]"
                      >
                        去配置图床接口
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {validation.warnings.length > 0 && (
              <div className="p-3.5 rounded-md bg-[#B45309]/5 border border-[#B45309]/25 text-xs text-[#B45309] space-y-1.5">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>提醒事项（不阻断提交，请确认）：</span>
                </div>
                <ul className="list-disc pl-5 space-y-1 max-h-36 overflow-y-auto">
                  {validation.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {!submitConfig.endpointUrl.trim() && (
              <p className="text-xs text-[#B45309] flex flex-wrap items-center gap-2">
                <span>请在上方填写内容提交接口 URL 后发起提交。</span>
                {isConfigCollapsed && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsConfigCollapsed(false);
                      saveApiConfigCollapsed('submit', false);
                    }}
                    className="font-medium underline hover:text-[#92400E]"
                  >
                    展开接口配置
                  </button>
                )}
              </p>
            )}

            <button
              type="button"
              disabled={!canSubmit}
              onClick={onSubmitFinalJson}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#1E3A8A] rounded-md hover:bg-[#1E3A8A]/90 disabled:opacity-45 transition-colors"
            >
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Send className="w-4 h-4 shrink-0" />
              )}
              <span className="truncate">
                {isSubmitting
                  ? submitStageText || '正在提交完整 JSON...'
                  : pendingImageCount > 0
                    ? submitCount > 0
                      ? `上传 ${pendingImageCount} 张图片并重新提交 JSON`
                      : `上传 ${pendingImageCount} 张图片并提交完整 JSON`
                    : submitCount > 0
                      ? '重新提交完整 JSON 并更新归档'
                      : '确认提交完整 JSON 并自动归档'}
              </span>
            </button>
          </div>

          {/* Submission Result & Auto-Archive Confirmation */}
          {submitResult && (
            <div
              className={`rounded-lg border p-5 space-y-3 ${
                submitResult.ok
                  ? 'bg-[#15803D]/5 border-[#15803D]/30'
                  : 'bg-[#B91C1C]/5 border-[#B91C1C]/30'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  {submitResult.ok ? (
                    <CheckCircle2 className="w-5 h-5 text-[#15803D] shrink-0" />
                  ) : (
                    <AlertCircle className="w-5 h-5 text-[#B91C1C] shrink-0" />
                  )}
                  <div>
                    <div
                      className={`text-sm font-semibold ${
                        submitResult.ok ? 'text-[#15803D]' : 'text-[#B91C1C]'
                      }`}
                    >
                      {submitResult.message}
                    </div>
                    <div className="text-xs font-mono text-[#57534E] mt-0.5">
                      {new Date(submitResult.submittedAt).toLocaleString('zh-CN', { hour12: false })}
                      {submitResult.status ? ` · HTTP ${submitResult.status}` : ''}
                    </div>
                  </div>
                </div>
              </div>

              {submitResult.responseBody && (
                <pre className="p-3 rounded bg-white border border-[#E5DFD3] text-[11px] font-mono text-[#1C1917] max-h-40 overflow-auto whitespace-pre-wrap break-all">
                  {submitResult.responseBody}
                </pre>
              )}

              {submitResult.ok ? (
                <div className="pt-2 border-t border-[#15803D]/20 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[#15803D]">
                    <Archive className="w-4 h-4 shrink-0" />
                    <span>本次原 EPUB 文件与最终结构化 JSON 已自动保存至本地归档库，方便随时重载再次提交。</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={onDownloadCurrentJson}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-white border border-[#D6CEBE] rounded hover:bg-[#F4F0E8]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载 JSON
                    </button>
                    {hasOriginalEpub && (
                      <button
                        type="button"
                        onClick={onDownloadCurrentEpub}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-white border border-[#D6CEBE] rounded hover:bg-[#F4F0E8]"
                      >
                        <Download className="w-3.5 h-3.5" />
                        下载原 EPUB
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onGoToArchives}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1E3A8A] bg-white border border-[#1E3A8A]/30 rounded hover:bg-[#1E3A8A]/5"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      查看书库与流程记录
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={onSubmitFinalJson}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#B91C1C] rounded hover:bg-[#991B1B]"
                >
                  重试提交
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right: Final JSON Payload Preview */}
        <div className="lg:col-span-7 bg-[#FFFFFF] border border-[#E5DFD3] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E5DFD3] bg-[#F4F0E8]/60 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#1C1917]">待提交完整 JSON 预览</h3>
            <span className="text-xs font-mono tabular-nums text-[#57534E]">
              Chapters: {targetJson.Chapters.length}
            </span>
          </div>
          <pre className="p-4 text-xs font-mono leading-relaxed text-[#1C1917] bg-[#FBF9F5] max-h-[560px] overflow-auto">
            {formattedWirePayload}
          </pre>
        </div>
      </div>
    </div>
  );
};
