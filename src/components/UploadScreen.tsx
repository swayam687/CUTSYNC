import React, { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { toast } from 'sonner';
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
  Sparkles,
  Wifi,
  WifiOff,
  KeyRound,
  ChevronDown,
  ChevronUp,
  Link2,
  Loader2,
  ClipboardPaste,
  Music2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CreateFromSong } from '@/components/CreateFromSong';
import { extractVideoMetadata } from '@/engine/videoMeta';
import { checkNetworkQuality } from '@/utils/networkCheck';
import {
  getSavedGeminiApiKey,
  hasEnvGeminiApiKey,
  saveGeminiApiKey,
} from '@/engine/visionTextDetector';
import { formatBytes, formatDurationShort, cn } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { CutSensitivity } from '@/types/project';
import type { TextDetectionMode } from '@/engine/textDetector';

interface UploadScreenProps {
  onStartAnalysis: (opts: { textMode: TextDetectionMode; geminiApiKey: string }) => void;
}

const ACCEPTED_VIDEO = '.mp4,.mov,.webm,video/mp4,video/quicktime,video/webm';

function detectPlatform(url: string): { label: string; colorClass: string } | null {
  const low = url.trim().toLowerCase();
  if (!low) return null;
  if (low.includes('instagram.com/')) {
    return {
      label: 'Instagram Reel',
      colorClass: 'border-pink-500/35 bg-pink-500/10 text-pink-300',
    };
  }
  if (low.includes('youtube.com/') || low.includes('youtu.be/')) {
    return {
      label: 'YouTube Short',
      colorClass: 'border-red-500/35 bg-red-500/10 text-red-300',
    };
  }
  if (low.includes('tiktok.com/')) {
    return {
      label: 'TikTok',
      colorClass: 'border-cyan-500/35 bg-cyan-500/10 text-cyan-300',
    };
  }
  if (low.split('?')[0].endsWith('.mp4')) {
    return {
      label: 'Direct MP4',
      colorClass: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
    };
  }
  return null;
}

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
  const [isFetchingUrl, setIsFetchingUrl] = useState(false);
  const [fetchStage, setFetchStage] = useState('');
  const [highlightDropzone, setHighlightDropzone] = useState(false);
  const [reelUrl, setReelUrl] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [showIgHelper, setShowIgHelper] = useState(false);
  const [entryMode, setEntryMode] = useState<'reel' | 'song'>('reel');

  const apiBaseUrl =
    (import.meta.env?.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ||
    'http://localhost:8000';

  const network = checkNetworkQuality();
  const [textMode, setTextMode] = useState<TextDetectionMode>(
    network.tier === 'fast_stable' ? 'vision' : 'local'
  );
  const [apiKey, setApiKey] = useState<string>(() => getSavedGeminiApiKey());
  const [showKeyInput, setShowKeyInput] = useState<boolean>(
    () => !getSavedGeminiApiKey() && network.tier === 'fast_stable'
  );
  const envKeyPresent = hasEnvGeminiApiKey();

  const platformBadge = detectPlatform(reelUrl);

  const handleFile = async (file: File | undefined, sourceUrl?: string) => {
    if (!file) return;
    setLocalError(null);
    setHighlightDropzone(false);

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
      setReferenceVideo(file, url, sourceUrl ? { ...meta, sourceUrl } : meta);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to load video metadata.');
    } finally {
      setIsReading(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        setReelUrl(text.trim());
        toast.success('Link pasted from clipboard');
      } else {
        toast.message('Clipboard is empty');
      }
    } catch {
      toast.warning('Clipboard access blocked — paste manually in the box.');
    }
  };

  const pulseManualDropzone = () => {
    setHighlightDropzone(true);
    window.setTimeout(() => setHighlightDropzone(false), 2600);
  };

  const handleFetchReelUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = reelUrl.trim();
    if (!trimmed) {
      toast.warning('Paste an Instagram Reel, YouTube Short, TikTok, or https:// .mp4 URL.');
      return;
    }

    setLocalError(null);
    setIsFetchingUrl(true);
    setFetchStage('Validating link...');

    const stageTimer1 = window.setTimeout(() => setFetchStage('Extracting HD stream...'), 750);
    const stageTimer2 = window.setTimeout(() => setFetchStage('Preparing Studio...'), 3200);

    try {
      const response = await fetch(`${apiBaseUrl}/api/fetch-reel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });

      if (!response.ok) {
        let message = 'Could not extract video from this link.';
        try {
          const data = (await response.json()) as { error?: string; detail?: string };
          message = data.error || data.detail || message;
        } catch {
          // Keep fallback message
        }
        const isIgBlocked =
          trimmed.toLowerCase().includes('instagram.com/') &&
          (message.toLowerCase().includes('login') ||
            message.toLowerCase().includes('cookies') ||
            message.toLowerCase().includes('extract'));
        setShowIgHelper(isIgBlocked);
        if (isIgBlocked) {
          toast.message('Instagram blocked direct fetch — use the quick download steps below.');
        } else {
          toast.error(message);
        }
        setLocalError(message);
        pulseManualDropzone();
        return;
      }
      setShowIgHelper(false);

      setFetchStage('Preparing Studio...');
      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        toast.error('Received an empty video file.');
        pulseManualDropzone();
        return;
      }

      const file = new File([blob], 'fetched-reel.mp4', { type: 'video/mp4' });
      await handleFile(file, trimmed);
      // Auto-analyse immediately after fetching URL so user lands straight in Studio!
      const effectiveTextMode: TextDetectionMode =
        textMode === 'vision' && !apiKey.trim() ? 'local' : textMode;
      toast.success('Video fetched — starting auto-analysis...');
      onStartAnalysis({ textMode: effectiveTextMode, geminiApiKey: apiKey.trim() });
    } catch {
      const msg = 'Backend not running. Start it with: uvicorn main:app --port 8000';
      toast.error(msg);
      setLocalError(msg);
      pulseManualDropzone();
    } finally {
      window.clearTimeout(stageTimer1);
      window.clearTimeout(stageTimer2);
      setIsFetchingUrl(false);
      setFetchStage('');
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
    <main className="relative mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center overflow-x-hidden px-4 py-6 sm:px-6 sm:py-10">
      {/* Subtle obsidian radial ambient glow behind hero */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-0 -z-0 h-[360px] w-[720px] -translate-x-1/2 rounded-full blur-3xl"
        style={{
          background:
            'radial-gradient(ellipse at center, rgba(124, 58, 237, 0.14) 0%, rgba(124, 58, 237, 0.04) 45%, transparent 72%)',
        }}
      />

      {/* Hero Header */}
      <div className="relative z-10 mb-6 text-center sm:mb-8">
        <p className="mb-2 font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#A78BFA]">
          Obsidian Studio · Cut · Beat · Caption
        </p>
        <h1 className="text-2xl font-bold tracking-tight text-[#FAFAFA] sm:text-4xl">
          Every edit has a rhythm.
        </h1>
        <p className="mx-auto mt-2 max-w-xl text-sm text-[#A1A1AA] sm:text-base">
          Paste a Reel link or upload a reference video to detect cuts, beats, and captions — swap in your own clips and export crisp 1080p MP4.
        </p>
      </div>

      {activeError && (
        <div className="relative z-10 mb-4 flex items-center gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span className="flex-1">{activeError}</span>
          <button
            type="button"
            onClick={() => setLocalError(null)}
            className="rounded p-1 hover:bg-red-500/20"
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
        <div className="relative z-10 space-y-4">
          {/* Sleek Obsidian Segmented Mode Switcher */}
          <div className="mx-auto grid w-full max-w-md grid-cols-2 gap-1 rounded-xl border border-white/10 bg-[#111114] p-1">
            <button
              type="button"
              onClick={() => setEntryMode('reel')}
              className={cn(
                'flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors',
                entryMode === 'reel'
                  ? 'bg-[#7C3AED] text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              )}
            >
              <Film className="h-3.5 w-3.5" />
              Copy a Reel
            </button>
            <button
              type="button"
              onClick={() => setEntryMode('song')}
              className={cn(
                'flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors',
                entryMode === 'song'
                  ? 'bg-[#7C3AED] text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              )}
            >
              <Music2 className="h-3.5 w-3.5" />
              Create from Song
            </button>
          </div>

          {entryMode === 'song' ? (
            <CreateFromSong />
          ) : (
        <div className="space-y-3.5">
          {/* Active Paste Reel URL Hero Bar */}
          <form
            onSubmit={(e) => void handleFetchReelUrl(e)}
            className="overflow-hidden rounded-2xl border border-white/10 bg-[#111114] p-2.5 shadow-xl sm:p-3"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-xl border border-white/10 bg-[#09090B] px-3 focus-within:border-[#7C3AED]">
                <Link2 className="h-4 w-4 shrink-0 text-[#A78BFA]" />
                <input
                  type="url"
                  value={reelUrl}
                  onChange={(e) => setReelUrl(e.target.value)}
                  disabled={isFetchingUrl}
                  placeholder="Paste Instagram Reel, YouTube Short, TikTok, or .mp4 URL..."
                  className="min-w-0 flex-1 bg-transparent text-xs text-[#FAFAFA] placeholder:text-[#71717A] focus:outline-none sm:text-sm"
                />

                <AnimatePresence>
                  {platformBadge && (
                    <motion.span
                      key={platformBadge.label}
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.9 }}
                      transition={{ duration: 0.16 }}
                      className={cn(
                        'hidden shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium sm:inline-flex',
                        platformBadge.colorClass
                      )}
                    >
                      {platformBadge.label}
                    </motion.span>
                  )}
                </AnimatePresence>

                <button
                  type="button"
                  onClick={() => void handlePasteClipboard()}
                  disabled={isFetchingUrl}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-white/10 bg-[#18181B] px-2 text-[11px] font-medium text-[#A1A1AA] transition-colors hover:border-white/20 hover:text-white disabled:opacity-40"
                  title="Paste from clipboard"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Paste</span>
                </button>
              </div>

              <button
                type="submit"
                disabled={isFetchingUrl || !reelUrl.trim()}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#7C3AED] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#6D28D9] disabled:opacity-45 sm:min-w-[132px]"
              >
                {isFetchingUrl ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Fetching...
                  </>
                ) : (
                  'Fetch Video'
                )}
              </button>
            </div>

            {/* Mobile platform badge + animated shimmer progress */}
            <AnimatePresence>
              {platformBadge && !isFetchingUrl && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="mt-2 flex items-center gap-2 px-1 sm:hidden"
                >
                  <span
                    className={cn(
                      'inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium',
                      platformBadge.colorClass
                    )}
                  >
                    Detected: {platformBadge.label}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>

            {isFetchingUrl && (
              <div className="mt-2.5 space-y-1.5 px-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#27272A]">
                  <motion.div
                    className="h-full w-2/3 rounded-full bg-gradient-to-r from-[#7C3AED] via-[#A78BFA] to-[#7C3AED]"
                    initial={{ x: '-65%' }}
                    animate={{ x: '150%' }}
                    transition={{ repeat: Infinity, duration: 1.25, ease: 'easeInOut' }}
                  />
                </div>
                <p className="font-mono text-[11px] text-[#C4B5FD]">
                  {fetchStage || 'Fetching Reel...'}
                </p>
              </div>
            )}

            {/* Quick 3-step Instagram download helper when Instagram blocks datacenter IP */}
            <AnimatePresence>
              {showIgHelper && !isFetchingUrl && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100"
                >
                  <p className="font-semibold">
                    Quick workaround for login-walled Instagram Reels:
                  </p>
                  <ol className="mt-1.5 list-inside list-decimal space-y-1 text-[11px] text-amber-100/85">
                    <li>Copy your Reel link below.</li>
                    <li>Save the MP4 using a downloader in a new tab.</li>
                    <li>Drop the downloaded MP4 into the upload box right below.</li>
                  </ol>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(reelUrl.trim());
                        toast.success('Reel link copied!');
                      }}
                      className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1.5 text-[11px] font-semibold text-amber-50 hover:bg-amber-500/30"
                    >
                      1. Copy Reel Link
                    </button>
                    <a
                      href="https://fastvideosave.net"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-lg border border-white/15 bg-[#111114] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#18181B]"
                    >
                      2. Open Downloader ↗
                    </a>
                    <button
                      type="button"
                      onClick={() => inputRef.current?.click()}
                      className="rounded-lg bg-[#7C3AED] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#6D28D9]"
                    >
                      3. Upload MP4
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </form>

          {/* Dropzone (pulses gently if URL fetch fails) */}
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
              'group flex min-h-[220px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed bg-[#111114] px-6 py-10 text-center transition-all sm:min-h-[270px]',
              isDragging
                ? 'border-[#7C3AED] bg-[#7C3AED]/15'
                : highlightDropzone
                ? 'animate-pulse border-[#A78BFA] bg-[#7C3AED]/10 ring-2 ring-[#7C3AED]/40'
                : 'border-white/15 hover:border-[#7C3AED]/70 hover:bg-[#18181B]'
            )}
          >
            <div
              className={cn(
                'mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-[#09090B] transition-transform',
                isDragging ? 'scale-105 border-[#7C3AED] text-[#C4B5FD]' : 'text-[#A1A1AA] group-hover:text-[#C4B5FD]'
              )}
            >
              <UploadCloud className="h-6 w-6" />
            </div>

            <p className="text-base font-semibold text-[#FAFAFA]">
              {isReading ? 'Reading video metadata…' : 'Or upload video manually'}
            </p>
            <p className="mt-1 text-xs text-[#A1A1AA]">
              Drag &amp; drop or tap to browse MP4, MOV, or WebM from your device
            </p>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <Badge>MP4</Badge>
              <Badge>MOV</Badge>
              <Badge>WebM</Badge>
              <Badge variant="default">Processed locally</Badge>
            </div>
          </div>
        </div>
          )}
        </div>
      ) : (
        /* Metadata Review + Playable Preview + Analyse Button */
        <div className="relative z-10 grid grid-cols-1 gap-4 rounded-2xl border border-white/10 bg-[#111114] p-4 sm:gap-6 sm:p-6 md:grid-cols-12">
          <div className="flex flex-col items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-[#09090B] md:col-span-5">
            <video
              src={referenceUrl}
              controls
              playsInline
              className="max-h-[360px] w-full object-contain md:max-h-[420px]"
            />
          </div>

          <div className="flex flex-col justify-between gap-5 md:col-span-7">
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#C4B5FD]">
                    <Film className="h-3.5 w-3.5" />
                    <span>Reference Ready</span>
                  </div>
                  <h2 className="mt-1 truncate text-lg font-semibold text-[#FAFAFA]">
                    {metadata.name}
                  </h2>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearProject}
                  className="shrink-0 text-xs text-[#A1A1AA]"
                >
                  Change
                </Button>
              </div>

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
              <div className="mt-5 rounded-xl border border-white/10 bg-[#09090B] p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#FAFAFA]">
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
                        'min-h-[38px] rounded-lg border px-2.5 py-2 text-xs font-medium capitalize transition-colors',
                        sensitivity === lvl
                          ? 'border-accent bg-accent-soft text-white'
                          : 'border-white/10 bg-[#111114] text-[#A1A1AA] hover:text-white'
                      )}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Hybrid Text Detection Mode Selector */}
              <div className="mt-3.5 rounded-xl border border-white/10 bg-[#09090B] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#FAFAFA]">
                    Text Detection Mode
                  </span>
                  {network.tier === 'fast_stable' ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <Wifi className="h-3 w-3" />
                      Fast connection — Vision AI recommended
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      <WifiOff className="h-3 w-3" />
                      Slow/offline — Local Mode recommended
                    </span>
                  )}
                </div>

                <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTextMode('vision')}
                    className={cn(
                      'flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-lg border px-2 py-2 text-center transition-colors',
                      textMode === 'vision'
                        ? 'border-accent bg-accent-soft text-white'
                        : 'border-white/10 bg-[#111114] text-[#A1A1AA] hover:text-white'
                    )}
                  >
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
                      <Sparkles className="h-3 w-3" />
                      Vision AI
                    </span>
                    <span className="text-[9px] opacity-75">Gemini Flash</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTextMode('local')}
                    className={cn(
                      'flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-lg border px-2 py-2 text-center transition-colors',
                      textMode === 'local'
                        ? 'border-accent bg-accent-soft text-white'
                        : 'border-white/10 bg-[#111114] text-[#A1A1AA] hover:text-white'
                    )}
                  >
                    <span className="text-[11px] font-semibold">Local OCR</span>
                    <span className="text-[9px] opacity-75">Offline / No AI</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTextMode('off')}
                    className={cn(
                      'flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-lg border px-2 py-2 text-center transition-colors',
                      textMode === 'off'
                        ? 'border-accent bg-accent-soft text-white'
                        : 'border-white/10 bg-[#111114] text-[#A1A1AA] hover:text-white'
                    )}
                  >
                    <span className="text-[11px] font-semibold">Off (Skip)</span>
                    <span className="text-[9px] opacity-75">Fastest</span>
                  </button>
                </div>

                {textMode === 'vision' && (
                  <div className="mt-2.5 border-t border-white/10 pt-2.5">
                    <button
                      type="button"
                      onClick={() => setShowKeyInput((v) => !v)}
                      className="flex w-full items-center justify-between text-[11px] text-[#A1A1AA] hover:text-white"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRound className="h-3 w-3 text-[#8B5CF6]" />
                        {apiKey
                          ? envKeyPresent
                            ? 'Gemini API Key loaded from .env'
                            : 'Gemini API Key saved locally'
                          : 'Enter Gemini API Key (required for Vision AI)'}
                      </span>
                      {showKeyInput ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>

                    {showKeyInput && (
                      <div className="mt-2 space-y-2">
                        <input
                          type="password"
                          value={apiKey}
                          onChange={(e) => {
                            const val = e.target.value;
                            setApiKey(val);
                            saveGeminiApiKey(val);
                          }}
                          placeholder="Paste your Gemini API key..."
                          className="w-full rounded-lg border border-white/10 bg-[#111114] px-2.5 py-1.5 font-mono text-xs text-[#FAFAFA] placeholder:text-[#71717A] focus:border-accent focus:outline-none"
                        />
                        {!apiKey.trim() && (
                          <div className="flex items-center justify-between gap-2 text-[10px] text-amber-300">
                            <span>Stored only in your browser&apos;s localStorage.</span>
                            <button
                              type="button"
                              onClick={() => setTextMode('local')}
                              className="shrink-0 font-semibold text-[#C4B5FD] hover:underline"
                            >
                              Switch to Local Mode
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-[#71717A]">
                {textMode === 'vision'
                  ? 'Full video is sent directly to Gemini Flash (≤18 MB) for exact caption timing.'
                  : 'Frame and audio decoding run locally inside this browser tab.'}
              </p>
              <Button
                size="lg"
                onClick={() => {
                  if (textMode === 'vision' && !apiKey.trim()) {
                    setShowKeyInput(true);
                    setLocalError(
                      'Enter your Gemini API key for Vision AI, or switch to Local OCR / Off.'
                    );
                    return;
                  }
                  setLocalError(null);
                  onStartAnalysis({ textMode, geminiApiKey: apiKey.trim() });
                }}
                className="min-h-[44px] w-full shrink-0 sm:w-auto"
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
    <div className="rounded-lg border border-white/10 bg-[#09090B] px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
        {icon}
        <span>{label}</span>
      </div>
      <p className="mt-1 truncate font-mono text-xs font-semibold tabular-nums text-[#FAFAFA] sm:text-[13px]">
        {value}
      </p>
    </div>
  );
}
