import React, { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  Link2,
  ClipboardPaste,
  Loader2,
  Music2,
  Upload,
  Shuffle,
  Sparkles,
  Film,
  Image as ImageIcon,
  Trash2,
  Copy,
  ExternalLink,
  X,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { SongClipPicker } from '@/components/SongClipPicker';
import { analyzeAudioBeats } from '@/engine/beatDetector';
import {
  buildBeatSyncSlots,
  computeBeatCutBoundaries,
  decodeAudioFile,
  sliceAudioBufferToWavFile,
  type BeatPacing,
} from '@/engine/audioSlicer';
import { probeMediaDuration } from '@/engine/videoMeta';
import { cn, createId, formatDurationShort } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { BeatAnalysis, MediaAsset, VideoMetadata } from '@/types/project';

function detectAudioPlatform(url: string): string | null {
  const low = url.trim().toLowerCase();
  if (!low) return null;
  if (low.includes('open.spotify.com/') || low.includes('spotify.com/')) return 'Spotify';
  if (low.includes('instagram.com/')) return 'Instagram Audio';
  if (low.includes('youtube.com/') || low.includes('youtu.be/')) return 'YouTube';
  if (low.includes('tiktok.com/')) return 'TikTok';
  if (/\.(mp3|wav|m4a|aac|ogg)(\?|$)/i.test(low)) return 'Direct Audio';
  return null;
}

const PACING_OPTIONS: Array<{
  id: BeatPacing;
  title: string;
  badge?: string;
  desc: string;
}> = [
  { id: 'chill', title: 'Chill / Aesthetic', desc: 'Cut every 4 beats · cinematic' },
  {
    id: 'balanced',
    title: 'Balanced Reel',
    badge: 'Recommended',
    desc: 'Every 2 beats, 1 beat on drops',
  },
  { id: 'hype', title: 'Fast Hype', desc: 'Cut on every strong beat' },
];

export function CreateFromSong() {
  const { setCustomAudio, setReferenceVideo, setSlots, setBeats, setPhase, addMediaLibraryAssets } =
    useProjectStore();

  const [songUrl, setSongUrl] = useState('');
  const [isFetching, setIsFetching] = useState(false);
  const [isDecoding, setIsDecoding] = useState(false);
  const [isDraggingAudio, setIsDraggingAudio] = useState(false);
  const [showAudioHelper, setShowAudioHelper] = useState(false);
  const [fetchErrorMsg, setFetchErrorMsg] = useState<string | null>(null);

  const [songTitle, setSongTitle] = useState('');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [fullDuration, setFullDuration] = useState(0);
  const [beats, setLocalBeats] = useState<BeatAnalysis | null>(null);

  const [regionStart, setRegionStart] = useState(0);
  const [regionEnd, setRegionEnd] = useState(15);
  const [pacing, setPacing] = useState<BeatPacing>('balanced');

  const [bulkAssets, setBulkAssets] = useState<MediaAsset[]>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [isDraggingMedia, setIsDraggingMedia] = useState(false);

  const audioInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);

  const apiBaseUrl =
    (import.meta.env?.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ||
    'http://localhost:8000';

  const platformBadge = detectAudioPlatform(songUrl);

  const loadAudioIntoPicker = async (file: File, titleOverride?: string) => {
    setIsDecoding(true);
    try {
      const url = URL.createObjectURL(file);
      const [buffer, analysis] = await Promise.all([
        decodeAudioFile(file),
        analyzeAudioBeats(file, 'custom'),
      ]);

      if (audioUrl) {
        const old = audioUrl;
        window.setTimeout(() => URL.revokeObjectURL(old), 500);
      }

      const dur = buffer.duration;
      setAudioUrl(url);
      setAudioBuffer(buffer);
      setFullDuration(dur);
      setLocalBeats(analysis);
      setSongTitle(titleOverride || file.name.replace(/\.[^.]+$/, '') || 'Song Track');
      setRegionStart(0);
      setRegionEnd(Math.min(15, dur));
      setShowAudioHelper(false);
      setFetchErrorMsg(null);
      toast.success(
        `Loaded audio (${formatDurationShort(dur)})${analysis.bpm > 0 ? ` • ${analysis.bpm} BPM` : ''}`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not decode audio file.');
    } finally {
      setIsDecoding(false);
    }
  };

  const handleFetchAudio = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = songUrl.trim();
    if (!trimmed) {
      toast.warning('Paste a Spotify, YouTube, Instagram, TikTok, or direct audio URL.');
      return;
    }

    setIsFetching(true);
    setFetchErrorMsg(null);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/fetch-audio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });

      if (!resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as { error?: string; detail?: string };
        const msg = data.error || data.detail || 'Could not fetch audio from this link.';
        setFetchErrorMsg(msg);
        setShowAudioHelper(true);
        toast.error(msg);
        return;
      }

      const encodedTitle = resp.headers.get('X-Song-Title');
      const decodedTitle = encodedTitle ? decodeURIComponent(encodedTitle) : 'Fetched Song';
      const blob = await resp.blob();
      const file = new File([blob], `${decodedTitle}.m4a`, { type: blob.type || 'audio/mp4' });
      await loadAudioIntoPicker(file, decodedTitle);
    } catch {
      const msg = 'Could not reach the audio fetcher. Download the audio below and upload it.';
      setFetchErrorMsg(msg);
      setShowAudioHelper(true);
      toast.error(msg);
    } finally {
      setIsFetching(false);
    }
  };

  const handlePaste = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t.trim()) {
        setSongUrl(t.trim());
        toast.success('Song link pasted');
      }
    } catch {
      toast.warning('Clipboard blocked — paste manually.');
    }
  };

  const handleAudioDrop = (e: React.DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setIsDraggingAudio(false);
    if (isDecoding || isFetching) return;
    const f = e.dataTransfer.files?.[0];
    if (!f) return;
    const ok = f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg)$/i.test(f.name);
    if (!ok) {
      toast.error('Unsupported audio format. Drop an .mp3, .wav, or .m4a file.');
      return;
    }
    void loadAudioIntoPicker(f);
  };

  const appendBulkFiles = async (files: File[]) => {
    const valid = files.filter(
      (f) =>
        f.type.startsWith('video/') ||
        f.type.startsWith('image/') ||
        /\.(mp4|mov|webm|m4v|jpg|jpeg|png|webp|heic)$/i.test(f.name)
    );
    if (!valid.length) {
      toast.error('Please select image or video files.');
      return;
    }

    const added: MediaAsset[] = [];
    for (const file of valid) {
      const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
      const kind: 'video' | 'photo' = isVideo ? 'video' : 'photo';
      const url = URL.createObjectURL(file);
      let duration: number | undefined;
      if (kind === 'video') {
        try {
          duration = await probeMediaDuration(file, 'video');
        } catch {
          duration = undefined;
        }
      }
      added.push({
        id: createId('asset'),
        name: file.name,
        kind,
        file,
        url,
        size: file.size,
        duration,
        thumbnailUrl: kind === 'photo' ? url : undefined,
      });
    }
    setBulkAssets((prev) => [...prev, ...added]);
    toast.success(`Added ${added.length} media ${added.length === 1 ? 'clip' : 'clips'}`);
  };

  const handleBulkFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    await appendBulkFiles(files);
  };

  const handleShuffle = () => {
    setBulkAssets((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [next[i], next[j]] = [next[j], next[i]];
      }
      return next;
    });
    toast.message('Clip order shuffled');
  };

  const previewCuts = useMemo(() => {
    if (!beats) return [];
    return computeBeatCutBoundaries({
      beats: beats.beats,
      energyEnvelope: beats.energyEnvelope,
      fullDuration,
      regionStart,
      regionEnd,
      pacing,
    });
  }, [beats, fullDuration, regionStart, regionEnd, pacing]);

  const slotCount = previewCuts.length + 1;

  const handleGenerate = () => {
    if (!audioBuffer || !beats) {
      toast.warning('Load a song first.');
      return;
    }

    const clipDuration = Math.max(1, Number((regionEnd - regionStart).toFixed(3)));
    const trimmedWav = sliceAudioBufferToWavFile(
      audioBuffer,
      regionStart,
      regionEnd,
      `${songTitle.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'song'}-clip.wav`
    );
    const trimmedUrl = URL.createObjectURL(trimmedWav);

    const shiftedBeats: BeatAnalysis = {
      ...beats,
      beats: beats.beats
        .filter((b) => b >= regionStart && b <= regionEnd)
        .map((b) => Number((b - regionStart).toFixed(3))),
      source: 'custom',
      audioName: songTitle,
    };

    const meta: VideoMetadata = {
      name: `${songTitle} (${clipDuration.toFixed(1)}s)`,
      size: trimmedWav.size,
      type: trimmedWav.type,
      duration: clipDuration,
      width: 1080,
      height: 1920,
      aspectRatioLabel: '9:16 (Vertical)',
      hasAudio: true,
    };

    const slots = buildBeatSyncSlots({
      cutBoundaries: previewCuts,
      clipDuration,
      assets: bulkAssets,
    });

    setReferenceVideo(trimmedWav, trimmedUrl, meta);
    setCustomAudio(trimmedWav, trimmedUrl, shiftedBeats);
    setBeats(shiftedBeats);
    addMediaLibraryAssets(bulkAssets);
    setSlots(slots, true);
    setPhase('studio');
    toast.success(`Generated ${slots.length} beat-synced slots!`);
  };

  return (
    <div className="space-y-4">
      {/* 1. Audio Loader: Paste Song Link OR Upload Local Audio */}
      <div className="space-y-3 rounded-2xl border border-white/10 bg-[#111114] p-3.5 sm:p-4">
        <form onSubmit={(e) => void handleFetchAudio(e)} className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-xl border border-white/10 bg-[#09090B] px-3 focus-within:border-[#7C3AED]">
              <Link2 className="h-4 w-4 shrink-0 text-[#A78BFA]" />
              <input
                type="url"
                value={songUrl}
                onChange={(e) => setSongUrl(e.target.value)}
                disabled={isFetching || isDecoding}
                placeholder="Paste Spotify, YouTube, Instagram, or .mp3 URL..."
                className="min-w-0 flex-1 bg-transparent text-xs text-[#FAFAFA] placeholder:text-[#71717A] focus:outline-none sm:text-sm"
              />
              {platformBadge && (
                <Badge variant="default" className="hidden shrink-0 text-[10px] sm:inline-flex">
                  {platformBadge}
                </Badge>
              )}
              <button
                type="button"
                onClick={() => void handlePaste()}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-white/10 bg-[#18181B] px-2 text-[11px] font-medium text-[#A1A1AA] hover:text-white"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Paste</span>
              </button>
            </div>
            <Button
              type="submit"
              disabled={isFetching || isDecoding || !songUrl.trim()}
              className="min-h-[44px] shrink-0 px-5 font-semibold"
            >
              {isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music2 className="h-4 w-4" />}
              {isFetching ? 'Fetching…' : 'Fetch Audio'}
            </Button>
          </div>
          {platformBadge && (
            <div className="flex items-center sm:hidden">
              <Badge variant="default" className="text-[10px]">
                Detected: {platformBadge}
              </Badge>
            </div>
          )}
        </form>

        <input
          ref={audioInputRef}
          type="file"
          accept=".mp3,.wav,.m4a,audio/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void loadAudioIntoPicker(f);
          }}
        />

        <button
          type="button"
          disabled={isDecoding}
          onClick={() => audioInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDraggingAudio) setIsDraggingAudio(true);
          }}
          onDragLeave={() => setIsDraggingAudio(false)}
          onDrop={handleAudioDrop}
          className={cn(
            'flex w-full items-center justify-center gap-2 rounded-xl border border-dashed bg-[#09090B] py-3.5 text-xs font-medium transition-colors',
            isDraggingAudio
              ? 'border-[#7C3AED] bg-[#7C3AED]/10 text-white'
              : 'border-white/15 text-[#A1A1AA] hover:border-[#7C3AED]/70 hover:text-white'
          )}
        >
          <Upload className="h-4 w-4 text-[#A78BFA]" />
          {isDecoding
            ? 'Decoding audio & detecting beats…'
            : isDraggingAudio
              ? 'Drop your audio file here…'
              : 'Drag & drop or upload local .mp3 / .wav / .m4a (offline)'}
        </button>

        {showAudioHelper && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-100">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <p className="font-semibold text-amber-200">
                    Audio fetch failed — download &amp; upload instead
                  </p>
                  {fetchErrorMsg && (
                    <p className="mt-0.5 text-[11px] text-amber-200/80">{fetchErrorMsg}</p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAudioHelper(false)}
                aria-label="Dismiss helper"
                className="rounded p-0.5 text-amber-200/70 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <ol className="mt-2 list-inside list-decimal space-y-1 text-[11px] text-amber-100/85">
              <li>Copy your song or Reel link below.</li>
              <li>Download the MP3/audio using reelsave.app in a new tab.</li>
              <li>Upload the downloaded audio file right here to continue.</li>
            </ol>
            <div className="mt-3 flex flex-wrap gap-2">
              {songUrl.trim() && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="min-h-[38px] border-amber-400/30 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(songUrl.trim())
                      .then(() => toast.success('Song link copied!'))
                      .catch(() => toast.warning('Copy manually from the input box above.'));
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                  1. Copy Link
                </Button>
              )}
              <a
                href="https://reelsave.app/audio-downloader"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#18181B] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:border-[#7C3AED]/60 hover:bg-[#222228]"
              >
                <ExternalLink className="h-3.5 w-3.5 text-[#A78BFA]" />
                {songUrl.trim() ? '2. Open Audio Downloader' : 'Open Audio Downloader'}
              </a>
              <Button
                type="button"
                size="sm"
                className="min-h-[38px]"
                onClick={() => audioInputRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                {songUrl.trim() ? '3. Upload Audio' : 'Upload Audio'}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 2. Waveform Scrubber + Region Picker */}
      {audioUrl && beats && fullDuration > 0 && (
        <>
          <SongClipPicker
            audioUrl={audioUrl}
            songTitle={songTitle}
            duration={fullDuration}
            beats={beats}
            regionStart={regionStart}
            regionEnd={regionEnd}
            onRegionChange={(s, e) => {
              setRegionStart(s);
              setRegionEnd(e);
            }}
          />

          {/* 3. Cut Pacing Selector */}
          <div className="space-y-2.5 rounded-2xl border border-white/10 bg-[#111114] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#FAFAFA]">Cut Pacing Vibe</span>
              <Badge variant="default" className="tabular-nums">
                {slotCount} Beat-Synced Slots{beats.bpm > 0 ? ` • ${beats.bpm} BPM` : ''}
              </Badge>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {PACING_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPacing(opt.id)}
                  className={cn(
                    'rounded-xl border p-3 text-left transition-colors',
                    pacing === opt.id
                      ? 'border-[#7C3AED] bg-[#7C3AED]/15 text-white'
                      : 'border-white/10 bg-[#09090B] text-[#A1A1AA] hover:border-white/20 hover:text-white'
                  )}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <span>{opt.title}</span>
                    {opt.badge && (
                      <span className="rounded bg-[#7C3AED]/30 px-1.5 py-0.5 text-[9px] uppercase text-[#DDD6FE]">
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] opacity-80">{opt.desc}</p>
                </button>
              ))}
            </div>
          </div>

          {/* 4. Bulk Media Dropzone + Reorder Strip */}
          <div className="space-y-3 rounded-2xl border border-white/10 bg-[#111114] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#FAFAFA]">
                Your Photos &amp; Videos ({bulkAssets.length})
              </span>
              <div className="flex items-center gap-2">
                {bulkAssets.length > 1 && (
                  <Button type="button" size="sm" variant="secondary" onClick={handleShuffle}>
                    <Shuffle className="h-3.5 w-3.5" />
                    Shuffle Order
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => mediaInputRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Add Clips
                </Button>
              </div>
            </div>

            <input
              ref={mediaInputRef}
              type="file"
              multiple
              accept="video/*,image/*"
              className="hidden"
              onChange={(e) => void handleBulkFiles(e)}
            />

            {bulkAssets.length === 0 ? (
              <div
                onClick={() => mediaInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!isDraggingMedia) setIsDraggingMedia(true);
                }}
                onDragLeave={() => setIsDraggingMedia(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingMedia(false);
                  void appendBulkFiles(Array.from(e.dataTransfer.files ?? []));
                }}
                className={cn(
                  'flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed bg-[#09090B] py-7 text-center text-xs transition-colors',
                  isDraggingMedia
                    ? 'border-[#7C3AED] bg-[#7C3AED]/10 text-white'
                    : 'border-white/15 text-[#A1A1AA] hover:border-[#7C3AED]/70'
                )}
              >
                <p>
                  {isDraggingMedia
                    ? 'Drop photos or videos here…'
                    : 'Tap or drag & drop multiple photos or videos at once'}
                </p>
                <p className="mt-0.5 text-[10px] text-[#71717A]">
                  Clips auto-fill your {slotCount} beat-synced slots (drag to reorder)
                </p>
              </div>
            ) : (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {bulkAssets.map((asset, idx) => (
                  <div
                    key={asset.id}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragIdx === null || dragIdx === idx) return;
                      setBulkAssets((prev) => {
                        const copy = [...prev];
                        const [moved] = copy.splice(dragIdx, 1);
                        copy.splice(idx, 0, moved);
                        return copy;
                      });
                      setDragIdx(null);
                    }}
                    className="group relative h-20 w-16 shrink-0 cursor-grab overflow-hidden rounded-lg border border-white/10 bg-[#09090B]"
                  >
                    {asset.kind === 'photo' && asset.thumbnailUrl ? (
                      <img
                        src={asset.thumbnailUrl}
                        alt={asset.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <Film className="h-5 w-5 text-[#71717A]" />
                      </div>
                    )}
                    <span className="absolute left-1 top-1 flex items-center gap-0.5 rounded bg-black/75 px-1 py-0.5 font-mono text-[9px] font-semibold text-[#C4B5FD]">
                      {asset.kind === 'photo' ? (
                        <ImageIcon className="h-2.5 w-2.5" />
                      ) : (
                        <Film className="h-2.5 w-2.5" />
                      )}
                      {idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setBulkAssets((prev) => prev.filter((a) => a.id !== asset.id))
                      }
                      aria-label={`Remove ${asset.name}`}
                      className="absolute right-0.5 top-0.5 rounded bg-black/75 p-0.5 text-white/80 hover:text-red-300 sm:opacity-0 sm:group-hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <Button size="lg" onClick={handleGenerate} className="min-h-[46px] w-full font-semibold">
              <Sparkles className="h-4 w-4" />
              Generate Beat-Synced Edit ({slotCount} Slots)
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
