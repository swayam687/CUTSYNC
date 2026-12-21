import React, { useRef, useState } from 'react';
import {
  UploadCloud,
  Film,
  Clock,
  Maximize2,
  HardDrive,
  Volume2,
  VolumeX,
  ScanLine,
  AlertCircle,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { extractVideoMetadata } from '@/engine/videoMeta';
import { formatBytes, formatDurationShort, cn } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { CutSensitivity } from '@/types/project';

interface UploadScreenProps {
  onStartAnalysis: () => void;
}

const ACCEPTED_VIDEO = '.mp4,.mov,.webm,video/mp4,video/quicktime,video/webm';

export function UploadScreen({ onStartAnalysis }: UploadScreenProps) {
  const {
    referenceFile,
    referenceUrl,
    metadata,
    sensitivity,
    setSensitivity,
    setReferenceVideo,
    clearProject,
    analysisError,
  } = useProjectStore();

  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setLocalError(null);

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const isValidExt = ['mp4', 'mov', 'webm', 'm4v'].includes(ext);
    const isValidMime = file.type.startsWith('video/');

    if (!isValidExt && !isValidMime) {
      setLocalError('Unsupported format. Please upload an MP4, MOV, or WebM video file.');
      return;
    }

    setIsReading(true);
    try {
      const { metadata: meta, url } = await extractVideoMetadata(file);
      if (meta.duration <= 0) {
        URL.revokeObjectURL(url);
        throw new Error('Could not read a valid duration from this video.');
      }
      setReferenceVideo(file, url, meta);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to load video metadata.');
    } finally {
      setIsReading(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    void handleFile(file);
  };

  const activeError = localError || analysisError;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-4 py-6 sm:px-6 sm:py-10">
      {/* Compact Hero */}
      <div className="mb-6 text-center sm:mb-8">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#A78BFA]">
          Zero AI · 100% Local Signal Processing
        </p>
        <h1 className="text-2xl font-bold tracking-tight text-text-primary sm:text-4xl">
          Every edit has a rhythm.
        </h1>
        <p className="mx-auto mt-2 max-w-xl text-sm text-text-secondary sm:text-base">
          Find it. Replace it. Make it yours. Upload a reference reel to detect cuts and beats right in your browser.
        </p>
      </div>

      {activeError && (
        <div className="mb-4 flex items-center gap-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span className="flex-1">{activeError}</span>
          <button
            type="button"
            onClick={() => setLocalError(null)}
            className="rounded p-0.5 hover:bg-red-500/20"
            aria-label="Dismiss error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_VIDEO}
        className="hidden"
        onChange={(e) => {
          void handleFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {!referenceFile || !metadata || !referenceUrl ? (
        /* Dropzone */
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={onDrop}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          className={cn(
            'group flex min-h-[260px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed bg-panel px-6 py-12 text-center transition-all sm:min-h-[320px]',
            isDragging
              ? 'border-accent bg-accent-soft'
              : 'border-border-strong hover:border-accent/70 hover:bg-[#17171E]'
          )}
        >
          <div
            className={cn(
              'mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-border bg-[#0E0E14] transition-transform',
              isDragging ? 'scale-105 border-accent text-[#C4B5FD]' : 'text-text-secondary group-hover:text-[#C4B5FD]'
            )}
          >
            <UploadCloud className="h-7 w-7" />
          </div>

          <p className="text-base font-semibold text-text-primary sm:text-lg">
            {isReading ? 'Reading video metadata…' : 'Drop your reference video here'}
          </p>
          <p className="mt-1.5 text-xs text-text-secondary sm:text-sm">
            or tap to browse from your phone or computer
          </p>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Badge>MP4</Badge>
            <Badge>MOV</Badge>
            <Badge>WebM</Badge>
            <Badge variant="default">Processed locally</Badge>
          </div>
        </div>
      ) : (
        /* Metadata Review + Playable Preview + Analyse Button */
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-border bg-panel p-4 sm:gap-6 sm:p-6 md:grid-cols-12">
          {/* Playable Reference Preview */}
          <div className="flex flex-col items-center justify-center overflow-hidden rounded-xl border border-border bg-[#08080B] md:col-span-5">
            <video
              src={referenceUrl}
              controls
              playsInline
              className="max-h-[360px] w-full object-contain md:max-h-[420px]"
            />
          </div>

          {/* Metadata & Analyse Panel */}
          <div className="flex flex-col justify-between gap-5 md:col-span-7">
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#C4B5FD]">
                    <Film className="h-3.5 w-3.5" />
                    <span>Reference Ready</span>
                  </div>
                  <h2 className="mt-1 truncate text-lg font-semibold text-text-primary">
                    {metadata.name}
                  </h2>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearProject}
                  className="shrink-0 text-xs text-text-secondary"
                >
                  Change
                </Button>
              </div>

              {/* Real Extracted Metadata Grid */}
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <MetaCell
                  icon={<Clock className="h-3.5 w-3.5" />}
                  label="Duration"
                  value={formatDurationShort(metadata.duration)}
                />
                <MetaCell
                  icon={<Maximize2 className="h-3.5 w-3.5" />}
                  label="Resolution"
                  value={`${metadata.width}×${metadata.height}`}
                />
                <MetaCell
                  icon={<ScanLine className="h-3.5 w-3.5" />}
                  label="Aspect Ratio"
                  value={metadata.aspectRatioLabel}
                />
                <MetaCell
                  icon={<HardDrive className="h-3.5 w-3.5" />}
                  label="File Size"
                  value={formatBytes(metadata.size)}
                />
                <MetaCell
                  icon={
                    metadata.hasAudio ? (
                      <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <VolumeX className="h-3.5 w-3.5 text-amber-400" />
                    )
                  }
                  label="Audio Track"
                  value={metadata.hasAudio ? 'Detected' : 'None'}
                />
              </div>

              {/* Sensitivity Selector */}
              <div className="mt-5 rounded-xl border border-border bg-[#101016] p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-text-primary">
                    Cut Detection Sensitivity
                  </span>
                  <span className="font-mono text-[11px] uppercase text-[#C4B5FD]">
                    {sensitivity}
                  </span>
                </div>
                <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                  {(['low', 'medium', 'high'] as CutSensitivity[]).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setSensitivity(lvl)}
                      className={cn(
                        'rounded-lg border px-2.5 py-2 text-xs font-medium capitalize transition-colors',
                        sensitivity === lvl
                          ? 'border-accent bg-accent-soft text-white'
                          : 'border-border bg-panel text-text-secondary hover:bg-panel-hover hover:text-text-primary'
                      )}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-text-muted">
                  Uses Chi-Square histogram delta + luminance spike analysis with a minimum shot guard to ignore flashes. You can adjust this later instantaneously.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-text-muted">
                No uploads. Frame and audio decoding run inside this browser tab.
              </p>
              <Button
                size="lg"
                onClick={onStartAnalysis}
                className="w-full shrink-0 sm:w-auto"
              >
                <ScanLine className="h-4 w-4" />
                Analyse Video
              </Button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function MetaCell({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-[#0F0F14] px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
        {icon}
        <span>{label}</span>
      </div>
      <p className="mt-1 truncate font-mono text-xs font-semibold text-text-primary sm:text-[13px]">
        {value}
      </p>
    </div>
  );
}
