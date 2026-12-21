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
  supportsWebCodecsExport,
  triggerMp4Download,
  type ExportProgress,
} from '@/engine/exportEngine';
import { cn, formatBytes } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { ExportOptions } from '@/types/project';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
}

const ASPECT_OPTIONS: Array<{ value: ExportOptions['aspect']; label: string }> = [
  { value: '9:16', label: '9:16' },
  { value: '16:9', label: '16:9' },
  { value: '4:5', label: '4:5' },
  { value: '1:1', label: '1:1' },
  { value: 'source', label: 'Source' },
];

export function ExportModal({ open, onClose }: ExportModalProps) {
  const {
    projectName,
    referenceFile,
    referenceUrl,
    customAudioFile,
    metadata,
    slots,
    exportOptions,
    updateExportOptions,
  } = useProjectStore();

  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outputBlob, setOutputBlob] = useState<Blob | null>(null);
  const [isMobile, setIsMobile] = useState(
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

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
        options: exportOptions,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      setOutputBlob(blob);
      triggerMp4Download(blob, projectName);
      toast.success(`MP4 exported (${formatBytes(blob.size)})`);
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

      <div>
        <label className="text-xs font-medium text-text-secondary">Resolution</label>
        <div className="mt-1.5 grid grid-cols-2 gap-2">
          {(['720p', '1080p'] as const).map((res) => (
            <button
              key={res}
              type="button"
              disabled={isExporting}
              onClick={() => updateExportOptions({ resolution: res })}
              className={cn(
                'rounded-lg border px-3 py-2 font-mono text-xs font-semibold tabular-nums transition-colors',
                exportOptions.resolution === res
                  ? 'border-accent bg-accent-soft text-white'
                  : 'border-white/10 bg-[#09090B] text-text-secondary hover:text-text-primary'
              )}
            >
              {res} {res === '1080p' ? '(Reels)' : '(Fast)'}
            </button>
          ))}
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
              onClick={() => updateExportOptions({ fps })}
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
          max={16}
          step={1}
          disabled={isExporting}
          value={exportOptions.bitrateMbps}
          onChange={(e) => updateExportOptions({ bitrateMbps: parseFloat(e.target.value) })}
          className="cutsync-slider mt-2 w-full"
        />
        <div className="mt-1 flex justify-between font-mono text-[10px] tabular-nums text-text-muted">
          <span>6 Mbps</span>
          <span>Est. {formatBytes(estimatedBytes)} · 10–12 Sharp</span>
          <span>16 Mbps</span>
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
          <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-text-secondary">{progress.message}</span>
            <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
              {progress.etaSeconds !== null && isExporting && (
                <span className="inline-flex items-center gap-1 text-text-muted">
                  <Clock className="h-3 w-3" />~{progress.etaSeconds}s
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

      <div className="flex items-center justify-end gap-2 pt-1">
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
            <Button size="sm" onClick={() => void startExport()}>
              <Download className="h-3.5 w-3.5" />
              {outputBlob ? 'Re-Export MP4' : 'Render & Download MP4'}
            </Button>
          </>
        )}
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

  // Desktop: centered studio modal
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.16, ease: 'easeOut' }}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111114] p-6 shadow-2xl"
      >
        {content}
      </motion.div>
    </div>
  );
}
