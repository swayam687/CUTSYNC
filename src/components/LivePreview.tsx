import { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  SkipBack,
  SkipForward,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PreviewRenderer } from '@/engine/previewRenderer';
import { formatTime } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';

export function LivePreview() {
  const {
    referenceUrl,
    customAudioUrl,
    metadata,
    slots,
    currentTime,
    isPlaying,
    isMuted,
    setCurrentTime,
    setIsPlaying,
    setIsMuted,
    selectSlot,
    exportOptions,
  } = useProjectStore();

  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const refVideoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const rendererRef = useRef<PreviewRenderer | null>(null);

  const [volume, setVolume] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const duration = metadata?.duration ?? 0;

  const canvasW =
    exportOptions.aspect === '9:16'
      ? 540
      : Math.min(720, metadata?.width || 540);
  const canvasH =
    exportOptions.aspect === '9:16'
      ? 960
      : Math.round(canvasW * ((metadata?.height || 960) / (metadata?.width || 540)));

  // Instantiate PreviewRenderer once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderer = new PreviewRenderer(canvas, {
      onTimeUpdate: (t) => setCurrentTime(t),
      onEnded: () => setIsPlaying(false),
    });
    rendererRef.current = renderer;

    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [setCurrentTime, setIsPlaying]);

  // Keep canvas size synced to aspect ratio
  useEffect(() => {
    rendererRef.current?.setSize(canvasW, canvasH);
  }, [canvasW, canvasH]);

  // Keep master media elements synced
  useEffect(() => {
    rendererRef.current?.setMediaElements(
      refVideoRef.current,
      audioRef.current,
      Boolean(customAudioUrl),
      duration
    );
  }, [referenceUrl, customAudioUrl, duration]);

  // Keep volume & mute synced
  useEffect(() => {
    rendererRef.current?.setAudio(isMuted, volume);
  }, [isMuted, volume]);

  // Sync slots (replacement media + crop/pan/zoom + timing changes)
  useEffect(() => {
    rendererRef.current?.syncSlots(slots);
  }, [slots]);

  // Sync Play / Pause
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (isPlaying) {
      renderer.play();
    } else {
      renderer.pause();
    }
  }, [isPlaying]);

  // Sync external scrubs when paused
  useEffect(() => {
    if (!isPlaying) {
      rendererRef.current?.seek(currentTime);
    }
  }, [currentTime, isPlaying]);

  // Listen for Fullscreen changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    const el = viewportRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen rejections on restricted mobile browsers
    }
  };

  const activeSlot =
    slots.find((s) => currentTime >= s.startTime && currentTime < s.endTime) ?? slots[0];

  const jumpPrevCut = () => {
    if (!slots.length) return;
    const prev = [...slots].reverse().find((s) => s.startTime < currentTime - 0.15);
    const target = prev ?? slots[0];
    setCurrentTime(target.startTime);
    selectSlot(target.id);
    rendererRef.current?.seek(target.startTime);
  };

  const jumpNextCut = () => {
    if (!slots.length) return;
    const next = slots.find((s) => s.startTime > currentTime + 0.08);
    const target = next ?? slots[slots.length - 1];
    setCurrentTime(target.startTime);
    selectSlot(target.id);
    rendererRef.current?.seek(target.startTime);
  };

  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-between gap-2.5">
      {/* Hidden synchronized master media elements */}
      {referenceUrl && (
        <video
          ref={refVideoRef}
          src={referenceUrl}
          playsInline
          preload="auto"
          className="hidden"
          onSeeked={() => rendererRef.current?.renderFrameAt(useProjectStore.getState().currentTime)}
          onLoadedData={() => rendererRef.current?.renderFrameAt(useProjectStore.getState().currentTime)}
        />
      )}
      {customAudioUrl && (
        <audio ref={audioRef} src={customAudioUrl} preload="auto" className="hidden" />
      )}

      {/* Canvas Viewport */}
      <div
        ref={viewportRef}
        className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-xl border border-border bg-[#060609] p-2"
      >
        <canvas
          ref={canvasRef}
          width={canvasW}
          height={canvasH}
          onClick={() => setIsPlaying(!isPlaying)}
          className="max-h-full max-w-full cursor-pointer rounded-md object-contain shadow-2xl"
        />

        {activeSlot && (
          <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5">
            <Badge variant={activeSlot.sourceType === 'original' ? 'neutral' : 'default'}>
              Slot #{activeSlot.index + 1} ·{' '}
              {activeSlot.sourceType === 'original'
                ? 'Original'
                : activeSlot.sourceType === 'photo'
                ? 'Photo'
                : 'Video'}
            </Badge>
            {activeSlot.alignedToBeat && (
              <Badge variant="success" className="hidden sm:inline-flex">
                On Beat
              </Badge>
            )}
          </div>
        )}

        <div className="pointer-events-none absolute bottom-3 right-3 rounded bg-black/70 px-2 py-0.5 font-mono text-[10px] text-text-secondary">
          {exportOptions.aspect === '9:16'
            ? '1080×1920'
            : `${metadata?.width ?? 0}×${metadata?.height ?? 0}`}
        </div>
      </div>

      {/* Transport Controls */}
      <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-panel px-2.5 py-2 sm:px-3">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={jumpPrevCut}
            title="Previous cut"
            aria-label="Previous cut"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="default"
            size="icon"
            onClick={() => setIsPlaying(!isPlaying)}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="h-8 w-8 rounded-full"
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={jumpNextCut}
            title="Next cut"
            aria-label="Next cut"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="hidden items-center gap-1 lg:flex">
          <span className="kbd-cap" title="Previous cut">←</span>
          <span className="kbd-cap" title="Play / Pause">Space</span>
          <span className="kbd-cap" title="Next cut">→</span>
        </div>

        <div className="font-mono text-xs tabular-nums text-text-primary">
          <span>{formatTime(currentTime)}</span>
          <span className="mx-1 text-text-muted">/</span>
          <span className="text-text-secondary">{formatTime(duration)}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setIsMuted(!isMuted)}
            title={isMuted ? 'Unmute' : 'Mute'}
            aria-label={isMuted ? 'Unmute' : 'Mute'}
          >
            {isMuted || volume === 0 ? (
              <VolumeX className="h-4 w-4 text-text-muted" />
            ) : (
              <Volume2 className="h-4 w-4 text-text-secondary" />
            )}
          </Button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={isMuted ? 0 : volume}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              setVolume(next);
              if (next > 0 && isMuted) setIsMuted(false);
              if (next === 0 && !isMuted) setIsMuted(true);
            }}
            aria-label="Volume"
            className="cutsync-slider hidden w-16 sm:block"
          />
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void toggleFullscreen()}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen preview'}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen preview'}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5 text-text-secondary" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5 text-text-secondary" />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
