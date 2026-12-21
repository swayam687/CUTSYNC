import React, { useRef, useState } from 'react';
import { Plus, Film, Image as ImageIcon, Music2, Trash2, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { analyzeAudioBeats } from '@/engine/beatDetector';
import { probeMediaDuration } from '@/engine/videoMeta';
import { createId, formatBytes, formatDurationShort } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { MediaAsset } from '@/types/project';

export function MediaLibraryPanel() {
  const {
    mediaLibrary,
    addMediaLibraryAssets,
    removeMediaLibraryAsset,
    selectedSlotId,
    replaceSlotFromLibrary,
    customAudioFile,
    setCustomAudio,
    clearCustomAudio,
    beats,
  } = useProjectStore();

  const mediaInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const [isAnalyzingAudio, setIsAnalyzingAudio] = useState(false);

  const handleImportMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;

    const added: MediaAsset[] = [];
    for (const file of files) {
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

    addMediaLibraryAssets(added);
  };

  const handleUploadCustomAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsAnalyzingAudio(true);
    try {
      const url = URL.createObjectURL(file);
      const detected = await analyzeAudioBeats(file, 'custom');
      setCustomAudio(file, url, detected);
    } finally {
      setIsAnalyzingAudio(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 rounded-xl border border-border bg-panel p-3.5">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-text-secondary">
          Media Library
        </h3>
        <Button
          variant="secondary"
          size="sm"
          className="h-7 px-2.5 text-[11px]"
          onClick={() => mediaInputRef.current?.click()}
        >
          <Plus className="h-3 w-3" />
          Add Clips
        </Button>
      </div>

      <input
        ref={mediaInputRef}
        type="file"
        multiple
        accept="image/*,video/mp4,video/quicktime,video/webm"
        className="hidden"
        onChange={(e) => void handleImportMedia(e)}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept=".mp3,.wav,.m4a,audio/*"
        className="hidden"
        onChange={(e) => void handleUploadCustomAudio(e)}
      />

      {/* Custom Audio Track */}
      <div className="rounded-lg border border-border bg-[#101015] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Music2 className="h-3.5 w-3.5 shrink-0 text-[#A78BFA]" />
            <span className="truncate text-[11px] font-medium text-text-primary">
              {customAudioFile
                ? customAudioFile.name
                : beats.source === 'reference'
                  ? 'Reference Audio'
                  : 'No Audio Track'}
            </span>
          </div>
          {customAudioFile ? (
            <button
              type="button"
              onClick={clearCustomAudio}
              className="rounded p-1 text-text-muted hover:bg-panel-hover hover:text-red-300"
              title="Remove custom audio"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[10px] text-[#C4B5FD]"
              onClick={() => audioInputRef.current?.click()}
              disabled={isAnalyzingAudio}
            >
              {isAnalyzingAudio ? 'Analysing…' : 'Upload MP3/WAV'}
            </Button>
          )}
        </div>
        {beats.bpm > 0 && (
          <p className="mt-1 font-mono text-[10px] text-text-muted">
            {beats.bpm} BPM · {beats.beats.length} beat markers detected
          </p>
        )}
      </div>

      {/* Assets Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        {mediaLibrary.length === 0 ? (
          <div className="flex h-28 flex-col items-center justify-center rounded-lg border border-dashed border-border text-center text-[11px] text-text-muted">
            <p>Import photos or video clips</p>
            <p className="mt-0.5 text-[10px]">Tap any clip to fill the selected slot</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {mediaLibrary.map((asset) => (
              <div
                key={asset.id}
                className="group relative overflow-hidden rounded-lg border border-border bg-[#0C0C10]"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (selectedSlotId) {
                      replaceSlotFromLibrary(selectedSlotId, asset.id);
                    }
                  }}
                  className="block w-full text-left"
                  title={`Apply ${asset.name} to selected slot`}
                >
                  <div className="relative flex aspect-video w-full items-center justify-center bg-[#08080B]">
                    {asset.kind === 'photo' && asset.thumbnailUrl ? (
                      <img
                        src={asset.thumbnailUrl}
                        alt={asset.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Film className="h-5 w-5 text-text-muted" />
                    )}
                    <span className="absolute left-1 top-1 rounded bg-black/75 p-0.5 text-[#C4B5FD]">
                      {asset.kind === 'photo' ? (
                        <ImageIcon className="h-2.5 w-2.5" />
                      ) : (
                        <Film className="h-2.5 w-2.5" />
                      )}
                    </span>
                    <span className="absolute inset-0 flex items-center justify-center bg-accent/70 opacity-0 transition-opacity group-hover:opacity-100">
                      <Check className="h-4 w-4 text-white" />
                    </span>
                  </div>
                  <div className="p-1.5">
                    <p className="truncate text-[10px] font-medium text-text-primary">
                      {asset.name}
                    </p>
                    <p className="font-mono text-[9px] text-text-muted">
                      {asset.duration
                        ? formatDurationShort(asset.duration)
                        : formatBytes(asset.size)}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => removeMediaLibraryAsset(asset.id)}
                  className="absolute right-1 top-1 rounded bg-black/75 p-1 text-text-muted opacity-0 transition-opacity hover:text-red-300 group-hover:opacity-100"
                  title="Remove from library"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
