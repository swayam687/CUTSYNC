import { useEffect, useMemo, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { Play, Pause, Zap, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { findBeatDropTime } from '@/engine/audioSlicer';
import { cn, formatTime } from '@/lib/utils';
import type { BeatAnalysis } from '@/types/project';

type DurationPreset = '15' | '30' | 'custom';

function formatClockTenths(seconds: number): string {
  const s = Math.max(0, seconds);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function parseClockInput(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.includes(':')) {
    const parts = cleaned.split(':');
    if (parts.length !== 2) return null;
    const mins = parseFloat(parts[0]);
    const secs = parseFloat(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) return null;
    return mins * 60 + secs;
  }
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

interface SongClipPickerProps {
  audioUrl: string;
  songTitle: string;
  duration: number;
  beats: BeatAnalysis;
  regionStart: number;
  regionEnd: number;
  onRegionChange: (start: number, end: number) => void;
}

export function SongClipPicker({
  audioUrl,
  songTitle,
  duration,
  beats,
  regionStart,
  regionEnd,
  onRegionChange,
}: SongClipPickerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionRef = useRef<Region | null>(null);
  const isUpdatingProgrammaticallyRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [preset, setPreset] = useState<DurationPreset>('15');
  const [startInput, setStartInput] = useState(() => formatClockTenths(regionStart));
  const durationRef = useRef(duration);
  durationRef.current = duration;

  const dropTime = useMemo(
    () => findBeatDropTime(beats.energyEnvelope, duration),
    [beats.energyEnvelope, duration]
  );

  // Keep local text input synced with external region changes
  useEffect(() => {
    setStartInput(formatClockTenths(regionStart));
  }, [regionStart]);

  // Mount WaveSurfer + Regions plugin
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !audioUrl) return;

    const regions = RegionsPlugin.create();
    const ws = WaveSurfer.create({
      container,
      height: 88,
      waveColor: '#3F3F46',
      progressColor: '#7C3AED',
      cursorColor: '#FAFAFA',
      cursorWidth: 2,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      normalize: true,
      plugins: [regions],
    });

    wsRef.current = ws;

    ws.on('ready', () => {
      const dur = ws.getDuration() || durationRef.current;
      durationRef.current = dur;
      const initEnd = Math.min(dur, regionStart + Math.min(15, dur));
      const reg = regions.addRegion({
        id: 'song-clip-region',
        start: Math.min(regionStart, Math.max(0, dur - 1)),
        end: initEnd,
        color: 'rgba(124, 58, 237, 0.28)',
        drag: true,
        resize: true,
      });
      regionRef.current = reg;
      onRegionChange(Number(reg.start.toFixed(2)), Number(reg.end.toFixed(2)));
    });

    regions.on('region-updated', (reg) => {
      if (isUpdatingProgrammaticallyRef.current) return;
      const dur = durationRef.current;
      const s = Number(Math.max(0, reg.start).toFixed(2));
      const e = Number(Math.min(dur, reg.end).toFixed(2));
      if (e - s < 1) return;
      onRegionChange(s, e);
      const len = e - s;
      if (Math.abs(len - 15) > 0.4 && Math.abs(len - 30) > 0.4) {
        setPreset('custom');
      }
    });

    // Click anywhere on waveform to snap start point there
    ws.on('interaction', (newTime) => {
      const reg = regionRef.current;
      if (!reg) return;
      const dur = durationRef.current;
      const len = Math.max(1, reg.end - reg.start);
      const nextStart = Math.max(0, Math.min(Math.max(0, dur - len), newTime));
      const nextEnd = Math.min(dur, nextStart + len);
      isUpdatingProgrammaticallyRef.current = true;
      reg.setOptions({ start: nextStart, end: nextEnd });
      isUpdatingProgrammaticallyRef.current = false;
      onRegionChange(Number(nextStart.toFixed(2)), Number(nextEnd.toFixed(2)));
    });

    // Loop ONLY the selected highlight region during playback
    ws.on('timeupdate', (t) => {
      const reg = regionRef.current;
      if (reg && ws.isPlaying() && t >= reg.end) {
        ws.setTime(reg.start);
      }
    });

    ws.on('play', () => setIsPlaying(true));
    ws.on('pause', () => setIsPlaying(false));
    ws.on('finish', () => setIsPlaying(false));

    void ws.load(audioUrl).catch(() => {});

    return () => {
      ws.destroy();
      wsRef.current = null;
      regionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioUrl]);

  const applyRegion = (nextStart: number, nextEnd: number, autoPlay = false) => {
    const clampedStart = Math.max(0, Math.min(Math.max(0, duration - 1), nextStart));
    const clampedEnd = Math.min(duration, Math.max(clampedStart + 1, nextEnd));
    onRegionChange(Number(clampedStart.toFixed(2)), Number(clampedEnd.toFixed(2)));

    const reg = regionRef.current;
    if (reg) {
      isUpdatingProgrammaticallyRef.current = true;
      reg.setOptions({ start: clampedStart, end: clampedEnd });
      isUpdatingProgrammaticallyRef.current = false;
    }

    const ws = wsRef.current;
    if (ws) {
      ws.setTime(clampedStart);
      if (autoPlay) {
        void ws.play().catch(() => {});
      }
    }
  };

  const applyPreset = (nextPreset: DurationPreset) => {
    setPreset(nextPreset);
    if (nextPreset === 'custom') return;
    const len = nextPreset === '15' ? 15 : 30;
    const targetLen = Math.min(duration, len);
    const nextStart = Math.min(regionStart, Math.max(0, duration - targetLen));
    applyRegion(nextStart, nextStart + targetLen);
  };

  const nudgeStart = (delta: number) => {
    const len = Math.max(1, regionEnd - regionStart);
    const nextStart = Math.max(0, Math.min(Math.max(0, duration - len), regionStart + delta));
    applyRegion(nextStart, nextStart + len);
  };

  const handleJumpToDrop = () => {
    const len = Math.max(1, regionEnd - regionStart);
    // Position the beat drop ~2.5s into the clip so buildup leads straight into the drop!
    const nextStart = Math.max(0, Math.min(Math.max(0, duration - len), dropTime - 2.5));
    applyRegion(nextStart, nextStart + len, true);
  };

  const togglePlayRegion = () => {
    const ws = wsRef.current;
    if (!ws) return;
    if (ws.isPlaying()) {
      ws.pause();
    } else {
      const cur = ws.getCurrentTime();
      if (cur < regionStart || cur >= regionEnd - 0.1) {
        ws.setTime(regionStart);
      }
      void ws.play().catch(() => {});
    }
  };

  const selectedLen = Math.max(0, regionEnd - regionStart);

  return (
    <div className="space-y-3 rounded-2xl border border-white/10 bg-[#111114] p-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-[#FAFAFA]">{songTitle}</p>
          <p className="font-mono text-[11px] tabular-nums text-[#A1A1AA]">
            Full track: {formatTime(duration)}
            {beats.bpm > 0 ? ` · ${beats.bpm} BPM` : ''}
          </p>
        </div>

        {/* Duration Presets */}
        <div className="flex overflow-hidden rounded-lg border border-white/10 bg-[#09090B] p-0.5 text-[11px]">
          {(['15', '30', 'custom'] as DurationPreset[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => applyPreset(p)}
              className={cn(
                'rounded-md px-2.5 py-1 font-mono font-medium transition-colors',
                preset === p
                  ? 'bg-[#7C3AED] text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              )}
            >
              {p === 'custom' ? 'Custom' : `${p}s`}
            </button>
          ))}
        </div>
      </div>

      {/* WaveSurfer Waveform + Draggable Region */}
      <div className="relative overflow-hidden rounded-xl border border-white/10 bg-[#09090B] px-2 py-2">
        <div ref={containerRef} className="w-full" />
        {duration > 4 && dropTime > 0 && (
          <div
            className="pointer-events-none absolute inset-y-0 z-10 flex flex-col items-center"
            style={{ left: `${Math.min(98, Math.max(2, (dropTime / duration) * 100))}%` }}
            title={`Detected beat drop at ${formatClockTenths(dropTime)}`}
          >
            <div className="rounded-b bg-amber-500/90 px-1 py-0.5 font-mono text-[8px] font-bold leading-none text-black">
              DROP
            </div>
            <div className="h-full w-px bg-amber-400/70" />
          </div>
        )}
      </div>

      {/* Live Timestamps + Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {/* Play / Pause Region Loop + Jump to Beat Drop */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={togglePlayRegion}
            className="min-h-[38px]"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {isPlaying ? 'Pause' : 'Preview Clip'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={handleJumpToDrop}
            className="min-h-[38px] border-[#7C3AED]/40 text-[#C4B5FD] hover:bg-[#7C3AED]/15"
          >
            <Zap className="h-3.5 w-3.5" />
            Jump to Beat Drop
          </Button>
        </div>

        {/* Precision Start Time Stepper (-0.5s / +0.5s) */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => nudgeStart(-0.5)}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 bg-[#09090B] text-[#A1A1AA] hover:border-white/20 hover:text-white sm:h-9 sm:w-9"
            title="Nudge start -0.5s"
            aria-label="Decrease start time by 0.5 seconds"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <div className="flex h-11 items-center gap-1.5 rounded-lg border border-white/10 bg-[#09090B] px-2.5 sm:h-9">
            <span className="text-[10px] text-[#71717A]">Start</span>
            <input
              type="text"
              inputMode="decimal"
              value={startInput}
              onChange={(e) => setStartInput(e.target.value)}
              onBlur={() => {
                const parsed = parseClockInput(startInput);
                if (parsed !== null) {
                  const len = Math.max(1, regionEnd - regionStart);
                  applyRegion(parsed, parsed + len);
                } else {
                  setStartInput(formatClockTenths(regionStart));
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.target as HTMLInputElement).blur();
                }
              }}
              title="Enter MM:SS.d (e.g. 00:42.5) or seconds (e.g. 42.5)"
              className="w-16 bg-transparent text-center font-mono text-xs font-semibold tabular-nums text-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => nudgeStart(0.5)}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 bg-[#09090B] text-[#A1A1AA] hover:border-white/20 hover:text-white sm:h-9 sm:w-9"
            title="Nudge start +0.5s"
            aria-label="Increase start time by 0.5 seconds"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Summary readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-[11px]">
        <span className="font-mono tabular-nums text-[#A1A1AA]">
          Selected: <strong className="text-white">{formatTime(regionStart)}</strong> →{' '}
          <strong className="text-white">{formatTime(regionEnd)}</strong>
        </span>
        <Badge variant="default" className="tabular-nums">
          {selectedLen.toFixed(1)}s Reel Clip
        </Badge>
      </div>
    </div>
  );
}
