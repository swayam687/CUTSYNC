import { useEffect, useRef, useState } from 'react';
import { Drawer } from 'vaul';
import { motion } from 'motion/react';
import { toast } from 'sonner';
import { X, Download, CheckCircle2, AlertCircle, Cpu, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  exportTimelineToMp4,
  getExportDimensions,
  getRecommendedBitrateMbps,
  supportsWebCodecsExport,
  triggerMp4Download,
  type ExportProgress,
} from '@/engine/exportEngine';
import { attachAfterVideoToTemplate, publishToExplore } from '@/lib/exploreStore';
import { cn, formatBytes } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { ExportOptions, ExportQualityPreset } from '@/types/project';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  onOpenExplore?: () => void;
}

const QUALITY_PRESETS: Array<{
  id: ExportQualityPreset;
  title: string;
  badge?: string;
  resolution: ExportOptions['resolution'];
  detail: (fps: 30 | 60) => string;
}> = [
  {
    id: 'studio-master',
    title: 'Studio Master (Near-Lossless)',
    badge: 'Max Quality',
    resolution: '1080p',
    detail: (fps) =>
      `1080p • ${fps >= 60 ? 32 : 24} Mbps • Keyframe-per-cut • Largest file`,
  },
  {
    id: 'instagram-best',
    title: 'Instagram Best',
    badge: 'Recommended',
    resolution: '1080p',
    detail: (fps) =>
      `1080p • ${fps >= 60 ? 18 : 14} Mbps • H.264 High Profile (VBR)`,
  },
  {
    id: 'balanced',
    title: 'Balanced',
    resolution: '1080p',
    detail: () => '1080p • 8 Mbps • Faster / Smaller file',
  },
  {
    id: 'mobile-fast',
    title: 'Mobile Fast',
    resolution: '720p',
    detail: () => '720p • 8 Mbps • Quick share & low RAM',
  },
];

const ASPECT_OPTIONS: Array<{ value: ExportOptions['aspect']; label: string }> = [
  { value: '9:16', label: '9:16' },
  { value: '16:9', label: '16:9' },
  { value: '4:5', label: '4:5' },
  { value: '1:1', label: '1:1' },
  { value: 'source', label: 'Source' },
];

export function ExportModal({ open, onClose, onOpenExplore }: ExportModalProps) {
  const {
    projectName,
    activeRemoteTemplateId,
    referenceFile,
    referenceUrl,
    customAudioFile,
    metadata,
    slots,
    beats,
    captions,
    exportOptions,
    updateExportOptions,
  } = useProjectStore();

  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outputBlob, setOutputBlob] = useState<Blob | null>(null);
  const [exportElapsedSec, setExportElapsedSec] = useState(0);
  const [templateTitle, setTemplateTitle] = useState('');
  const [creatorName, setCreatorName] = useState('');
  const [consentChecked, setConsentChecked] = useState(false);
  const [isMobile, setIsMobile] = useState(
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setTemplateTitle(projectName || 'My CUTSYNC Edit');
    }
  }, [open, projectName]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Real wall-clock elapsed timer during export
  useEffect(() => {
    if (!isExporting) return;
    const startMs = performance.now();
    setExportElapsedSec(0);
    const id = window.setInterval(() => {
      setExportElapsedSec(Math.floor((performance.now() - startMs) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isExporting]);

  if (!open || !metadata || !referenceFile || !referenceUrl) return null;

  const hasWebCodecs = supportsWebCodecsExport();
  const dims = getExportDimensions(metadata, exportOptions);

  const startExport = async () => {
    setError(null);
    setOutputBlob(null);
    setIsExporting(true);
    const controller = new AbortController();
    abortRef.current = controller;

    toast.message(`Export started (${dims.width}×${dims.height} @ ${exportOptions.fps}fps)`);

    try {
      const blob = await exportTimelineToMp4({
        referenceFile,
        referenceUrl,
        customAudioFile,
        metadata,
        slots,
        captions,
        options: exportOptions,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      setOutputBlob(blob);
      triggerMp4Download(blob, projectName);

      // If user remixed an official template without an After video yet, upgrade it in place!
      const uploadToastId = toast.loading('Uploading to Explore Cloud so all devices can see it…');
      try {
        let message = 'Exported & published to Explore for all devices!';
        let cloudFailedReason: string | undefined;

        if (activeRemoteTemplateId !== null) {
          const upgraded = await attachAfterVideoToTemplate(activeRemoteTemplateId, blob);
          if (upgraded.updated) {
            message = 'Exported & featured side-by-side in Explore for all devices!';
          } else {
            const { syncedRemote, error: syncErr } = await publishToExplore({
              title: templateTitle.trim() || projectName || 'My CUTSYNC Edit',
              creator: creatorName.trim() || 'Creator',
              duration: metadata.duration,
              aspect: exportOptions.aspect,
              beforeFile: referenceFile,
              afterBlob: blob,
              slots,
              beats,
              captions,
            });
            message = syncedRemote
              ? 'Exported & published to Explore for all devices!'
              : 'Exported & saved locally (cloud sync failed)';
            cloudFailedReason = syncedRemote ? undefined : syncErr;
          }
        } else {
          const { syncedRemote, error: syncErr } = await publishToExplore({
            title: templateTitle.trim() || projectName || 'My CUTSYNC Edit',
            creator: creatorName.trim() || 'Creator',
            duration: metadata.duration,
            aspect: exportOptions.aspect,
            beforeFile: referenceFile,
            afterBlob: blob,
            slots,
            beats,
            captions,
          });
          message = syncedRemote
            ? 'Exported & published to Explore for all devices!'
            : 'Exported & saved locally (cloud sync failed)';
          cloudFailedReason = syncedRemote ? undefined : syncErr;
        }

        if (cloudFailedReason) {
          toast.warning(message, {
            id: uploadToastId,
            description: `${cloudFailedReason}. Open Explore to retry uploading to Cloud.`,
            action: onOpenExplore
              ? {
                  label: 'Open Explore',
                  onClick: () => {
                    onClose();
                    onOpenExplore();
                  },
                }
              : undefined,
          });
        } else {
          toast.success(message, {
            id: uploadToastId,
            action: onOpenExplore
              ? {
                  label: 'View in Explore',
                  onClick: () => {
                    onClose();
                    onOpenExplore();
                  },
                }
              : undefined,
          });
        }
      } catch {
        toast.success(`MP4 exported (${formatBytes(blob.size)})`, { id: uploadToastId });
      }
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') {
        setError('Export cancelled.');
        toast.warning('Export cancelled');
      } else {
        const msg = err instanceof Error ? err.message : 'Export failed.';
        setError(msg);
        toast.error(msg);
      }
    } finally {
      setIsExporting(false);
      abortRef.current = null;
    }
  };

  const estimatedBytes =
    ((exportOptions.bitrateMbps * 1_000_000) / 8) * metadata.duration +
    (exportOptions.includeAudio ? (192_000 / 8) * metadata.duration : 0);

  const content = (
    <div className="space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-text-primary">
            Export Instagram-Ready MP4
          </h2>
          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-text-secondary">
            {dims.width}×{dims.height} · H.264 + AAC · Faststart
          </p>
        </div>
        <button
          type="button"
          disabled={isExporting}
          onClick={onClose}
          className="rounded-lg p-1.5 text-text-muted hover:bg-panel-hover hover:text-text-primary disabled:opacity-40"
          aria-label="Close export modal"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex items-center justify-between rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 text-xs">
        <div className="flex items-center gap-2 text-text-secondary">
          <Cpu className="h-3.5 w-3.5 text-[#8B5CF6]" />
          <span>Encoder Engine</span>
        </div>
        <Badge variant={hasWebCodecs ? 'success' : 'warning'}>
          {hasWebCodecs ? 'WebCodecs + mp4-muxer' : 'FFmpeg.wasm fallback'}
        </Badge>
      </div>

      {/* Quality Preset Selector */}
      <div>
        <label className="text-xs font-medium text-text-secondary">Export Quality</label>
        <div className="mt-1.5 space-y-1.5">
          {QUALITY_PRESETS.map((preset) => {
            const active = exportOptions.qualityPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={isExporting}
                onClick={() => {
                  const bitrateMbps = getRecommendedBitrateMbps({
                    qualityPreset: preset.id,
                    resolution: preset.resolution,
                    fps: exportOptions.fps,
                  });
                  updateExportOptions({
                    qualityPreset: preset.id,
                    resolution: preset.resolution,
                    bitrateMbps,
                  });
                }}
                className={cn(
                  'flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors',
                  active
                    ? 'border-accent bg-accent-soft text-white'
                    : 'border-white/10 bg-[#09090B] text-text-secondary hover:border-white/20 hover:text-text-primary'
                )}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    <span>{preset.title}</span>
                    {preset.badge && (
                      <span className="rounded bg-accent/30 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#DDD6FE]">
                        {preset.badge}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums opacity-80">
                    {preset.detail(exportOptions.fps)}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <label className="text-xs font-medium text-text-secondary">Aspect Ratio</label>
        <div className="mt-1.5 grid grid-cols-5 gap-1.5">
          {ASPECT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={isExporting}
              onClick={() => updateExportOptions({ aspect: opt.value })}
              className={cn(
                'rounded-lg border px-2 py-2 font-mono text-[11px] font-medium transition-colors',
                exportOptions.aspect === opt.value
                  ? 'border-accent bg-accent-soft text-white'
                  : 'border-white/10 bg-[#09090B] text-text-secondary hover:text-text-primary'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label className="text-xs font-medium text-text-secondary">Frame Rate</label>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          {([30, 60] as const).map((fps) => (
            <button
              key={fps}
              type="button"
              disabled={isExporting || (fps === 60 && isMobile)}
              onClick={() =>
                updateExportOptions({
                  fps,
                  bitrateMbps: getRecommendedBitrateMbps({
                    qualityPreset: exportOptions.qualityPreset,
                    resolution: exportOptions.resolution,
                    fps,
                  }),
                })
              }
              className={cn(
                'rounded-lg border px-3 py-2 font-mono text-xs font-medium tabular-nums transition-colors disabled:opacity-40',
                exportOptions.fps === fps
                  ? 'border-accent bg-accent-soft text-white'
                  : 'border-white/10 bg-[#09090B] text-text-secondary hover:text-text-primary'
              )}
            >
              {fps} fps {fps === 30 ? '(Default)' : '(Desktop)'}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-text-secondary">Video Bitrate</span>
          <span className="font-mono font-semibold tabular-nums text-[#C4B5FD]">
            {exportOptions.bitrateMbps} Mbps
          </span>
        </div>
        <input
          type="range"
          min={6}
          max={20}
          step={1}
          disabled={isExporting}
          value={exportOptions.bitrateMbps}
          onChange={(e) => updateExportOptions({ bitrateMbps: parseFloat(e.target.value) })}
          className="cutsync-slider mt-2 w-full"
        />
        <div className="mt-1 flex justify-between font-mono text-[10px] tabular-nums text-text-muted">
          <span>6 Mbps</span>
          <span>Est. {formatBytes(estimatedBytes)} · VBR High</span>
          <span>20 Mbps</span>
        </div>
      </div>

      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/10 bg-[#09090B] px-3 py-2.5 text-xs">
        <span className="text-text-primary">Include audio track (AAC 192 kbps)</span>
        <input
          type="checkbox"
          disabled={isExporting}
          checked={exportOptions.includeAudio}
          onChange={(e) => updateExportOptions({ includeAudio: e.target.checked })}
          className="h-4 w-4 accent-[#7C3AED]"
        />
      </label>

      {/* Explore Template Metadata */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-[11px] font-medium text-text-secondary">
            Template Title
          </label>
          <input
            type="text"
            disabled={isExporting}
            value={templateTitle}
            onChange={(e) => setTemplateTitle(e.target.value)}
            placeholder="My CUTSYNC Edit"
            className="mt-1 w-full rounded-lg border border-white/10 bg-[#09090B] px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
          />
        </div>
        <div>
          <label className="text-[11px] font-medium text-text-secondary">
            Creator Name
          </label>
          <input
            type="text"
            disabled={isExporting}
            value={creatorName}
            onChange={(e) => setCreatorName(e.target.value)}
            placeholder="Creator"
            className="mt-1 w-full rounded-lg border border-white/10 bg-[#09090B] px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
          />
        </div>
      </div>

      {/* Required Explore Consent Checkbox */}
      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-accent/30 bg-accent-soft/30 px-3 py-2.5 text-[11px] leading-relaxed text-text-primary">
        <input
          type="checkbox"
          disabled={isExporting}
          checked={consentChecked}
          onChange={(e) => setConsentChecked(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-[#7C3AED]"
        />
        <span>
          I accept that my Before &amp; After edit and template structure will be shared in
          the Explore tab so other users can try it out.
        </span>
      </label>

      {progress && (isExporting || outputBlob) && (
        <div className="rounded-lg border border-white/10 bg-[#09090B] p-3">
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#27272A]">
            <motion.div
              className="h-full rounded-full bg-gradient-to-r from-[#7C3AED] to-[#8B5CF6]"
              initial={{ width: 0 }}
              animate={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-text-secondary">{progress.message}</span>
            <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
              <span className="text-text-muted" title="Actual elapsed time">
                {Math.floor(exportElapsedSec / 60)}:{String(exportElapsedSec % 60).padStart(2, '0')}
              </span>
              {progress.etaSeconds !== null && isExporting && (
                <span className="inline-flex items-center gap-1 text-text-muted" title="Estimated remaining from measured frame speed">
                  <Clock className="h-3 w-3" />~{progress.etaSeconds}s left
                </span>
              )}
              <span className="font-semibold text-[#C4B5FD]">
                {Math.round(progress.percent)}%
              </span>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {outputBlob && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200">
          <div className="flex items-center gap-2 tabular-nums">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            <span>Downloaded · {formatBytes(outputBlob.size)} MP4</span>
          </div>
          <Button size="sm" onClick={() => triggerMp4Download(outputBlob, projectName)}>
            <Download className="h-3.5 w-3.5" />
            Save Again
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1.5 pt-1">
        {!consentChecked && !isExporting && (
          <p className="text-right text-[10px] text-amber-300">
            Tick the box above to unlock export
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          {isExporting ? (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => abortRef.current?.abort()}
            >
              Cancel Export
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" onClick={onClose}>
                Close
              </Button>
              <Button
                size="sm"
                disabled={!consentChecked}
                onClick={() => void startExport()}
              >
                <Download className="h-3.5 w-3.5" />
                {outputBlob ? 'Re-Export MP4' : 'Export MP4'}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );

  // Mobile: native Vaul swipe-to-dismiss drawer
  if (isMobile) {
    return (
      <Drawer.Root
        open={open}
        onOpenChange={(next) => {
          if (!next && !isExporting) onClose();
        }}
      >
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm" />
          <Drawer.Content className="fixed inset-x-0 bottom-0 z-50 flex max-h-[90vh] flex-col rounded-t-2xl border-t border-white/10 bg-[#111114] text-text-primary outline-none">
            <div className="mx-auto mt-3 h-1 w-10 shrink-0 rounded-full bg-white/20" />
            <div className="overflow-y-auto px-5 pb-6 pt-3">{content}</div>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    );
  }

  // Desktop: centered studio modal (scrollable on shorter laptop screens)
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/75 p-4 backdrop-blur-sm">
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.16, ease: 'easeOut' }}
        className="my-auto max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#111114] p-6 shadow-2xl"
      >
        {content}
      </motion.div>
    </div>
  );
}
