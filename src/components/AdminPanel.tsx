import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Link2,
  Loader2,
  Lock,
  ScanLine,
  Trash2,
  Upload,
  CloudUpload,
  Type,
  KeyRound,
  Plus,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { extractVideoMetadata } from '@/engine/videoMeta';
import {
  analyzeVideoCuts,
  detectCutTimestampsFromCache,
  generateSlotThumbnails,
  refineCutTimestamps,
} from '@/engine/cutDetector';
import { analyzeAudioBeats, emptyBeatAnalysis } from '@/engine/beatDetector';
import { detectVideoTextOverlays, type TextDetectionMode } from '@/engine/textDetector';
import { getSavedGeminiApiKey, saveGeminiApiKey } from '@/engine/visionTextDetector';
import { CAPTION_FONT_LIST } from '@/engine/captionRenderer';
import {
  deleteRemoteTemplate,
  listAllExploreTemplates,
  publishOfficialTemplate,
  type RemoteExploreTemplate,
} from '@/lib/exploreStore';
import { formatDurationShort } from '@/lib/utils';
import type {
  BeatAnalysis,
  CaptionFontPreset,
  CaptionItem,
  TimelineSlot,
  VideoMetadata,
} from '@/types/project';

const ADMIN_SESSION_KEY = 'cutsync_admin_secret_session';
const ADMIN_API_KEYS_STORAGE = 'cutsync_admin_gemini_keys_v1';

function loadSavedKeyList(): string[] {
  try {
    const raw = localStorage.getItem(ADMIN_API_KEYS_STORAGE);
    const parsed = raw ? JSON.parse(raw) : [];
    const list: string[] = Array.isArray(parsed)
      ? parsed.filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
      : [];
    const active = getSavedGeminiApiKey();
    if (active && !list.includes(active)) {
      list.unshift(active);
    }
    return list;
  } catch {
    const active = getSavedGeminiApiKey();
    return active ? [active] : [];
  }
}

function persistKeyList(keys: string[]): void {
  try {
    localStorage.setItem(ADMIN_API_KEYS_STORAGE, JSON.stringify(keys));
  } catch {
    // Ignore storage errors
  }
}

function maskApiKey(key: string): string {
  const k = key.trim();
  if (k.length <= 10) return '••••••••';
  return `${k.slice(0, 6)}••••${k.slice(-4)}`;
}

export function AdminPanel({ onBack }: { onBack: () => void }) {
  const [adminSecret, setAdminSecret] = useState(
    () => sessionStorage.getItem(ADMIN_SESSION_KEY) ?? ''
  );
  const [unlocked, setUnlocked] = useState(
    () => Boolean(sessionStorage.getItem(ADMIN_SESSION_KEY))
  );

  const [reelUrl, setReelUrl] = useState('');
  const [isFetching, setIsFetching] = useState(false);
  const [showIgHelper, setShowIgHelper] = useState(false);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);

  const [textMode, setTextMode] = useState<TextDetectionMode>('local');
  const [apiKeys, setApiKeys] = useState<string[]>(() => loadSavedKeyList());
  const [activeApiKey, setActiveApiKey] = useState<string>(() => {
    const list = loadSavedKeyList();
    return getSavedGeminiApiKey() || list[0] || '';
  });
  const [newApiKey, setNewApiKey] = useState('');
  const [isAnalysing, setIsAnalysing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState('');

  const [slots, setSlots] = useState<TimelineSlot[]>([]);
  const [beats, setBeats] = useState<BeatAnalysis>(emptyBeatAnalysis());
  const [captions, setCaptions] = useState<CaptionItem[]>([]);

  const [title, setTitle] = useState('');
  const [creator, setCreator] = useState('CUTSYNC Official');
  const [tags, setTags] = useState('9:16');
  const [isFeatured, setIsFeatured] = useState(true);
  const [isPublishing, setIsPublishing] = useState(false);

  const [remoteTemplates, setRemoteTemplates] = useState<RemoteExploreTemplate[]>([]);
  const [previewTemplateId, setPreviewTemplateId] = useState<number | null>(null);
  const [isRefreshingTemplates, setIsRefreshingTemplates] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const cancelRunIdRef = useRef(0);

  const apiBaseUrl =
    (import.meta.env?.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ||
    'http://localhost:8000';

  const loadPublished = async () => {
    setIsRefreshingTemplates(true);
    try {
      const all = await listAllExploreTemplates();
      setRemoteTemplates(
        all
          .filter((i): i is Extract<typeof i, { kind: 'remote' }> => i.kind === 'remote')
          .map((i) => i.remote)
      );
    } finally {
      setIsRefreshingTemplates(false);
    }
  };

  useEffect(() => {
    if (unlocked) void loadPublished();
  }, [unlocked]);

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = adminSecret.trim();
    if (!trimmed) {
      toast.error('Enter your ADMIN_SECRET passcode.');
      return;
    }
    sessionStorage.setItem(ADMIN_SESSION_KEY, trimmed);
    setUnlocked(true);
    toast.success('Admin panel unlocked');
  };

  const handleAddApiKey = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newApiKey.trim();
    if (!trimmed) return;
    if (apiKeys.includes(trimmed)) {
      setActiveApiKey(trimmed);
      saveGeminiApiKey(trimmed);
      setNewApiKey('');
      toast.message('Key already saved — set as active');
      return;
    }
    const next = [trimmed, ...apiKeys];
    setApiKeys(next);
    persistKeyList(next);
    setActiveApiKey(trimmed);
    saveGeminiApiKey(trimmed);
    setNewApiKey('');
    toast.success('API key added & set as active');
  };

  const handleDeleteApiKey = (target: string) => {
    const next = apiKeys.filter((k) => k !== target);
    setApiKeys(next);
    persistKeyList(next);
    if (activeApiKey === target) {
      const fallback = next[0] || '';
      setActiveApiKey(fallback);
      saveGeminiApiKey(fallback);
    }
    toast.message('API key deleted');
  };

  const handleCancelAnalysis = () => {
    cancelRunIdRef.current += 1;
    setIsAnalysing(false);
    setProgress(0);
    setStatus('');
    toast.message('Analysis cancelled');
  };

  const ingestFileAndAnalyse = async (file: File, sourceUrl?: string) => {
    const runId = cancelRunIdRef.current + 1;
    cancelRunIdRef.current = runId;
    const isCancelled = () => cancelRunIdRef.current !== runId;

    try {
      const { metadata: meta, url } = await extractVideoMetadata(file);
      if (isCancelled()) {
        URL.revokeObjectURL(url);
        return;
      }
      if (videoUrl) {
        const oldUrl = videoUrl;
        window.setTimeout(() => URL.revokeObjectURL(oldUrl), 1000);
      }
      setVideoFile(file);
      setVideoUrl(url);
      setMetadata(sourceUrl ? { ...meta, sourceUrl } : meta);
      setTitle(file.name.replace(/\.[^.]+$/, '') || 'Official Template');

      // Auto-analyse blueprint immediately
      setIsAnalysing(true);
      setProgress(5);
      setStatus('Scanning cuts…');

      const beatPromise = meta.hasAudio
        ? analyzeAudioBeats(file, 'reference')
        : Promise.resolve(emptyBeatAnalysis());

      const cache = await analyzeVideoCuts(url, meta.duration, (p, s) => {
        if (!isCancelled()) {
          setProgress(p);
          setStatus(s);
        }
      });
      if (isCancelled()) return;

      const beatRes = await beatPromise;
      if (isCancelled()) return;

      const coarse = detectCutTimestampsFromCache(cache, 'medium');
      setStatus('Refining cuts to frame accuracy…');
      const refined = await refineCutTimestamps(url, coarse, meta.duration);
      if (isCancelled()) return;

      const builtSlots = await generateSlotThumbnails(
        url,
        refined,
        meta.duration,
        meta.width,
        meta.height,
        beatRes.beats,
        (p, s) => {
          if (!isCancelled()) {
            setProgress(p);
            setStatus(s);
          }
        }
      );
      if (isCancelled()) return;

      setSlots(builtSlots);
      setBeats(beatRes);

      let detectedCount = 0;
      if (textMode !== 'off') {
        try {
          const detected = await detectVideoTextOverlays({
            mode: textMode,
            geminiApiKey: activeApiKey || undefined,
            referenceFile: file,
            videoUrl: url,
            duration: meta.duration,
            width: meta.width,
            height: meta.height,
            slots: builtSlots,
            beats: beatRes.beats,
            onProgress: (p, s) => {
              if (!isCancelled()) {
                setProgress(p);
                setStatus(s);
              }
            },
          });
          if (isCancelled()) return;
          setCaptions(detected);
          detectedCount = detected.length;
        } catch {
          if (!isCancelled()) setCaptions([]);
        }
      } else {
        setCaptions([]);
      }

      if (isCancelled()) return;
      setProgress(100);
      setStatus('Blueprint ready!');
      toast.success(
        `Detected ${builtSlots.length} cuts • ${beatRes.bpm} BPM • ${detectedCount} captions`
      );
    } catch (err) {
      if (!isCancelled()) {
        toast.error(err instanceof Error ? err.message : 'Failed to analyse video');
      }
    } finally {
      if (!isCancelled()) {
        setIsAnalysing(false);
      }
    }
  };

  const handleFetchUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = reelUrl.trim();
    if (!trimmed) return;
    setIsFetching(true);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/fetch-reel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      if (!resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as { error?: string; detail?: string };
        const msg = data.error || data.detail || 'Could not fetch video';
        const isIgBlocked =
          trimmed.toLowerCase().includes('instagram.com/') &&
          (msg.toLowerCase().includes('login') ||
            msg.toLowerCase().includes('cookies') ||
            msg.toLowerCase().includes('extract'));
        setShowIgHelper(isIgBlocked);
        if (isIgBlocked) {
          toast.message('Instagram blocked direct fetch — use the quick download steps below.');
        } else {
          toast.error(msg);
        }
        return;
      }
      setShowIgHelper(false);
      const blob = await resp.blob();
      const file = new File([blob], 'official-reel.mp4', { type: 'video/mp4' });
      await ingestFileAndAnalyse(file, trimmed);
    } catch {
      toast.error('Backend unreachable. Check VITE_API_URL.');
    } finally {
      setIsFetching(false);
    }
  };

  const handlePublish = async () => {
    if (!videoFile || !metadata || slots.length === 0) {
      toast.warning('Fetch or upload & analyse a video first.');
      return;
    }
    setIsPublishing(true);
    try {
      await publishOfficialTemplate({
        adminSecret: adminSecret.trim(),
        title: title.trim() || 'Official CUTSYNC Template',
        creator: creator.trim() || 'CUTSYNC Official',
        tags: tags.trim(),
        sourceUrl: metadata.sourceUrl,
        isFeatured,
        beforeFile: videoFile,
        blueprint: {
          duration: metadata.duration,
          aspect: tags.trim() || '9:16',
          slots: slots.map((s) => ({
            index: s.index,
            startTime: s.startTime,
            endTime: s.endTime,
            duration: s.duration,
            cropMode: s.cropMode,
            panX: s.panX,
            panY: s.panY,
            zoom: s.zoom,
            alignedToBeat: s.alignedToBeat,
          })),
          beats,
          captions: captions.map(({ id: _id, ...rest }) => rest),
        },
      });
      toast.success('Published official template to Explore!');
      setVideoFile(null);
      if (videoUrl) {
        const oldUrl = videoUrl;
        window.setTimeout(() => URL.revokeObjectURL(oldUrl), 1000);
      }
      setVideoUrl(null);
      setMetadata(null);
      setSlots([]);
      setCaptions([]);
      setReelUrl('');
      await loadPublished();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Publish failed');
    } finally {
      setIsPublishing(false);
    }
  };

  const handleDeleteRemote = async (id: number) => {
    const ok = await deleteRemoteTemplate(id, adminSecret.trim());
    if (ok) {
      setRemoteTemplates((prev) => prev.filter((t) => t.id !== id));
      toast.success('Deleted template from Neon + Cloudinary');
    } else {
      toast.error('Delete failed — check your ADMIN_SECRET.');
    }
  };

  return (
    <div className="min-h-screen bg-[#09090B] text-[#FAFAFA]">
      <header className="flex h-14 items-center justify-between border-b border-white/10 bg-[#09090B]/95 px-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" />
            Back
          </Button>
          <span className="h-4 w-px bg-white/10" />
          <span className="text-sm font-semibold tracking-tight">CUTSYNC Admin</span>
          <Badge variant="default">Official Templates</Badge>
        </div>
        {unlocked && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              sessionStorage.removeItem(ADMIN_SESSION_KEY);
              setUnlocked(false);
            }}
          >
            Lock
          </Button>
        )}
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-8">
        {!unlocked ? (
          <form
            onSubmit={handleUnlock}
            className="mx-auto max-w-sm space-y-4 rounded-2xl border border-white/10 bg-[#111114] p-6"
          >
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-soft text-[#C4B5FD]">
                <Lock className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-base font-semibold">Admin Access</h1>
                <p className="text-xs text-text-muted">Enter your Render ADMIN_SECRET</p>
              </div>
            </div>
            <input
              type="password"
              value={adminSecret}
              onChange={(e) => setAdminSecret(e.target.value)}
              placeholder="ADMIN_SECRET passcode"
              className="w-full rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 text-sm text-white focus:border-accent focus:outline-none"
            />
            <Button type="submit" className="w-full">
              Unlock Admin Panel
            </Button>
          </form>
        ) : (
          <>
            {/* 1. Fetch or Upload Reference Reel */}
            <section className="space-y-4 rounded-2xl border border-white/10 bg-[#111114] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">1. Paste &amp; Auto-Fetch Reference Reel</h2>
                <div className="flex overflow-hidden rounded-lg border border-white/10 text-[11px]">
                  {(['local', 'vision', 'off'] as TextDetectionMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setTextMode(m)}
                      className={`px-2.5 py-1 capitalize ${
                        textMode === m
                          ? 'bg-accent text-white'
                          : 'bg-[#09090B] text-text-secondary hover:text-white'
                      }`}
                    >
                      Text: {m}
                    </button>
                  ))}
                </div>
              </div>

              <form onSubmit={(e) => void handleFetchUrl(e)} className="flex flex-col gap-2 sm:flex-row">
                <div className="flex flex-1 items-center gap-2 rounded-lg border border-white/10 bg-[#09090B] px-3 py-2">
                  <Link2 className="h-4 w-4 text-[#A78BFA]" />
                  <input
                    type="url"
                    value={reelUrl}
                    onChange={(e) => setReelUrl(e.target.value)}
                    placeholder="Paste Instagram Reel, YouTube Short, TikTok, or .mp4 URL..."
                    className="min-w-0 flex-1 bg-transparent text-xs text-white focus:outline-none"
                  />
                </div>
                <Button type="submit" disabled={isFetching || isAnalysing || !reelUrl.trim()}>
                  {isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanLine className="h-4 w-4" />}
                  Fetch &amp; Analyse
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={isAnalysing}
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload className="h-4 w-4" />
                  MP4
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void ingestFileAndAnalyse(f);
                  }}
                />
              </form>

              {isAnalysing && (
                <div className="space-y-1.5">
                  <Progress value={progress} />
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-mono text-[11px] tabular-nums text-[#C4B5FD]">
                      {status} ({Math.round(progress)}%)
                    </p>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={handleCancelAnalysis}
                      className="h-7 px-3 text-[11px]"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {showIgHelper && !isFetching && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
                  <p className="font-semibold">
                    Quick workaround for login-walled Instagram Reels:
                  </p>
                  <ol className="mt-1.5 list-inside list-decimal space-y-1 text-[11px] text-amber-100/85">
                    <li>Copy your Reel link below.</li>
                    <li>Save the MP4 using fastvideosave.net in a new tab.</li>
                    <li>Upload the downloaded MP4 right here to auto-analyse it.</li>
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
                      onClick={() => fileRef.current?.click()}
                      className="rounded-lg bg-[#7C3AED] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#6D28D9]"
                    >
                      3. Upload MP4
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* 2. Blueprint Review & Quick Caption Tweaks */}
            {metadata && slots.length > 0 && (
              <section className="space-y-4 rounded-2xl border border-white/10 bg-[#111114] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">2. Review Blueprint &amp; Publish</h2>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="neutral">{formatDurationShort(metadata.duration)}</Badge>
                    <Badge variant="neutral">{slots.length} Cuts</Badge>
                    <Badge variant="default">{beats.bpm} BPM</Badge>
                    <Badge variant="success">{captions.length} Captions</Badge>
                  </div>
                </div>

                {/* Quick Edit Captions */}
                {captions.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-white/10 bg-[#09090B] p-3">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
                      <Type className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      Fix any caption typos or fonts before publishing
                    </p>
                    {captions.map((cap) => (
                      <div key={cap.id} className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={cap.text}
                          onChange={(e) =>
                            setCaptions((prev) =>
                              prev.map((c) =>
                                c.id === cap.id ? { ...c, text: e.target.value } : c
                              )
                            )
                          }
                          className="min-w-[160px] flex-1 rounded border border-white/10 bg-[#111114] px-2 py-1 text-xs text-white focus:border-accent focus:outline-none"
                        />
                        <select
                          value={cap.fontPreset}
                          onChange={(e) =>
                            setCaptions((prev) =>
                              prev.map((c) =>
                                c.id === cap.id
                                  ? { ...c, fontPreset: e.target.value as CaptionFontPreset }
                                  : c
                              )
                            )
                          }
                          className="rounded border border-white/10 bg-[#111114] px-2 py-1 text-xs text-white"
                        >
                          {CAPTION_FONT_LIST.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => setCaptions((prev) => prev.filter((c) => c.id !== cap.id))}
                          className="rounded p-1 text-text-muted hover:text-red-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Title (e.g. Slow-Mo Sunset Beat Drop)"
                    className="rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 text-xs text-white focus:border-accent focus:outline-none sm:col-span-2"
                  />
                  <input
                    type="text"
                    value={creator}
                    onChange={(e) => setCreator(e.target.value)}
                    placeholder="Creator"
                    className="rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 text-xs text-white focus:border-accent focus:outline-none"
                  />
                  <input
                    type="text"
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder="Tags (e.g. 9:16, travel)"
                    className="rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 text-xs text-white focus:border-accent focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs text-text-secondary">
                    <input
                      type="checkbox"
                      checked={isFeatured}
                      onChange={(e) => setIsFeatured(e.target.checked)}
                      className="h-4 w-4 accent-[#7C3AED]"
                    />
                    Mark as Featured (shows first in Explore)
                  </label>
                  <Button disabled={isPublishing} onClick={() => void handlePublish()}>
                    {isPublishing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CloudUpload className="h-4 w-4" />
                    )}
                    Publish to Explore (After = Empty)
                  </Button>
                </div>
              </section>
            )}

            {/* API Key Manager (Browser LocalStorage — Never Stored on Server) */}
            <section className="space-y-3 rounded-2xl border border-white/10 bg-[#111114] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <KeyRound className="h-4 w-4 text-[#8B5CF6]" />
                  Gemini API Keys (Local Browser Only)
                </h2>
                <Badge variant={apiKeys.length > 0 ? 'default' : 'neutral'} className="tabular-nums">
                  {apiKeys.length} {apiKeys.length === 1 ? 'key' : 'keys'} saved
                </Badge>
              </div>
              <p className="text-[11px] text-text-muted">
                Add your own Gemini key for Vision AI text detection. Keys are stored only in this browser&apos;s{' '}
                <code className="font-mono">localStorage</code> — other users&apos; private keys are never sent to the server.
              </p>

              <form onSubmit={handleAddApiKey} className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="password"
                  value={newApiKey}
                  onChange={(e) => setNewApiKey(e.target.value)}
                  placeholder="Paste Gemini API key..."
                  className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#09090B] px-3 py-2 font-mono text-xs text-white focus:border-accent focus:outline-none"
                />
                <Button type="submit" size="sm" disabled={!newApiKey.trim()}>
                  <Plus className="h-3.5 w-3.5" />
                  Add Key
                </Button>
              </form>

              {apiKeys.length > 0 && (
                <div className="space-y-1.5">
                  {apiKeys.map((key) => {
                    const isActive = key === activeApiKey;
                    return (
                      <div
                        key={key}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                          isActive
                            ? 'border-accent bg-accent-soft/40 text-white'
                            : 'border-white/10 bg-[#09090B] text-text-secondary'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveApiKey(key);
                            saveGeminiApiKey(key);
                            toast.success('Active Gemini API key updated');
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span className="font-mono text-[11px]">{maskApiKey(key)}</span>
                          {isActive && <Badge variant="success">Active</Badge>}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteApiKey(key)}
                          className="rounded p-1 text-text-muted hover:bg-panel-hover hover:text-red-300"
                          title="Delete API key"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 3. Published Cloud Templates */}
            <section className="space-y-3 rounded-2xl border border-white/10 bg-[#111114] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">
                    All Explore Templates in Neon ({remoteTemplates.length})
                  </h2>
                  <p className="text-[11px] text-text-muted">
                    Includes Official &amp; Community uploads from all devices. Preview or delete any template.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={isRefreshingTemplates}
                  onClick={() => void loadPublished()}
                >
                  {isRefreshingTemplates ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : null}
                  {isRefreshingTemplates ? 'Refreshing…' : 'Refresh'}
                </Button>
              </div>
              {remoteTemplates.length === 0 ? (
                <p className="text-xs text-text-muted">No cloud templates yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {remoteTemplates.map((t) => {
                    const isPreviewOpen = previewTemplateId === t.id;
                    return (
                      <div
                        key={t.id}
                        className="rounded-lg border border-white/10 bg-[#09090B] p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="truncate font-semibold text-white">{t.title}</p>
                              <Badge
                                variant={t.is_official ? 'default' : 'neutral'}
                                className="px-1.5 py-0 text-[9px]"
                              >
                                {t.is_official ? 'Official' : 'Community'}
                              </Badge>
                            </div>
                            <p className="mt-0.5 font-mono text-[10px] text-text-muted">
                              #{t.id} · by {t.creator_name || 'Creator'} ·{' '}
                              {t.after_video_url ? 'Side-by-Side' : 'Waiting for first recreation'} ·{' '}
                              {t.uses_count} uses
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() =>
                                setPreviewTemplateId(isPreviewOpen ? null : t.id)
                              }
                            >
                              {isPreviewOpen ? 'Hide' : 'Preview'}
                            </Button>
                            <Button
                              variant="destructive"
                              size="sm"
                              onClick={() => void handleDeleteRemote(t.id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </Button>
                          </div>
                        </div>

                        {isPreviewOpen && (
                          <div className="mt-3 grid grid-cols-1 gap-2 border-t border-white/10 pt-3 sm:grid-cols-2">
                            <div className="space-y-1">
                              <p className="font-mono text-[10px] uppercase tracking-wider text-[#A1A1AA]">
                                Before (Original)
                              </p>
                              <video
                                src={t.before_video_url}
                                controls
                                playsInline
                                className="aspect-[9/16] max-h-72 w-full rounded-lg bg-black object-contain"
                              />
                            </div>
                            <div className="space-y-1">
                              <p className="font-mono text-[10px] uppercase tracking-wider text-[#A1A1AA]">
                                After (Recreated)
                              </p>
                              {t.after_video_url ? (
                                <video
                                  src={t.after_video_url}
                                  controls
                                  playsInline
                                  className="aspect-[9/16] max-h-72 w-full rounded-lg bg-black object-contain"
                                />
                              ) : (
                                <div className="flex aspect-[9/16] max-h-72 w-full items-center justify-center rounded-lg border border-dashed border-white/15 bg-[#111114] p-3 text-center text-[11px] text-[#71717A]">
                                  No recreation uploaded yet
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
