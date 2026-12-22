import React, { useRef, useState } from 'react';
import {
  Film,
  Image as ImageIcon,
  Layers,
  Music2,
  Activity,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Type,
  Scissors,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { WaveformTrack } from '@/components/WaveformTrack';
import { CutRangeModal } from '@/components/CutRangeModal';
import { cn, formatDurationShort } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';

function formatRulerTick(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins > 0) {
    return `${mins}:${secs.toFixed(secs % 1 === 0 ? 0 : 1).padStart(secs % 1 === 0 ? 2 : 4, '0')}`;
  }
  return `${secs.toFixed(secs % 1 === 0 ? 0 : 1)}s`;
}

function getTickStep(duration: number, zoom: number): number {
  const effective = duration / zoom;
  if (effective <= 4) return 0.5;
  if (effective <= 10) return 1;
  if (effective <= 25) return 2;
  if (effective <= 60) return 5;
  return 10;
}

export function Timeline({ onCaptionSelect }: { onCaptionSelect?: () => void } = {}) {
  const {
    metadata,
    referenceUrl,
    customAudioUrl,
    slots,
    captions,
    selectedCaptionId,
    selectCaption,
    updateCaption,
    beats,
    selectedSlotId,
    selectSlot,
    currentTime,
    setCurrentTime,
    setIsPlaying,
    moveCutBoundary,
    snapshotHistory,
  } = useProjectStore();

  const trackAreaRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [draggingBoundary, setDraggingBoundary] = useState<number | null>(null);
  const [snapToBeat, setSnapToBeat] = useState(true);
  const [cutRangeOpen, setCutRangeOpen] = useState(false);

  const duration = Math.max(0.1, metadata?.duration ?? 0.1);

  const snapTime = (t: number): number => {
    if (!snapToBeat || beats.beats.length === 0) return t;
    const nearest = beats.beats.find((b) => Math.abs(b - t) <= 0.1);
    return nearest !== undefined ? nearest : t;
  };

  const startCaptionDrag = (
    e: React.PointerEvent,
    captionId: string,
    mode: 'move' | 'start' | 'end'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const cap = useProjectStore.getState().captions.find((c) => c.id === captionId);
    if (!cap) return;

    setIsPlaying(false);
    selectCaption(captionId);
    onCaptionSelect?.();
    snapshotHistory();

    const originX = e.clientX;
    const originStart = cap.startTime;
    const originEnd = cap.endTime;
    const capLen = originEnd - originStart;

    const onMove = (ev: PointerEvent) => {
      const el = trackAreaRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const dt = ((ev.clientX - originX) / rect.width) * duration;

      if (mode === 'move') {
        const rawStart = Math.max(0, Math.min(duration - capLen, originStart + dt));
        const snapped = snapTime(rawStart);
        updateCaption(
          captionId,
          { startTime: snapped, endTime: Math.min(duration, snapped + capLen) },
          false
        );
      } else if (mode === 'start') {
        const rawStart = Math.max(0, Math.min(originEnd - 0.2, originStart + dt));
        updateCaption(captionId, { startTime: snapTime(rawStart) }, false);
      } else {
        const rawEnd = Math.max(originStart + 0.2, Math.min(duration, originEnd + dt));
        updateCaption(captionId, { endTime: snapTime(rawEnd) }, false);
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const clientXToTime = (clientX: number): number => {
    const el = trackAreaRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const onTrackPointerDown = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    if (
      target.closest('button[data-slot-btn="true"]') ||
      target.closest('[data-cut-handle="true"]')
    ) {
      return;
    }

    setIsPlaying(false);
    setCurrentTime(clientXToTime(e.clientX));

    const onMove = (ev: PointerEvent) => {
      setCurrentTime(clientXToTime(ev.clientX));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const onCutHandlePointerDown = (
    e: React.PointerEvent,
    boundaryIndex: number
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setIsPlaying(false);
    snapshotHistory();
    setDraggingBoundary(boundaryIndex);

    const onMove = (ev: PointerEvent) => {
      const nextTime = clientXToTime(ev.clientX);
      moveCutBoundary(boundaryIndex, nextTime, false);
      setCurrentTime(nextTime);
    };
    const onUp = () => {
      setDraggingBoundary(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const playheadPct = Math.max(0, Math.min(100, (currentTime / duration) * 100));

  const tickStep = getTickStep(duration, zoom);
  const ticks: number[] = [];
  for (let t = 0; t <= duration + 0.001; t += tickStep) {
    ticks.push(Number(t.toFixed(2)));
  }

  return (
    <section className="flex w-full shrink-0 flex-col rounded-xl border border-border bg-panel">
      {/* Header strip with zoom controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
            Timeline
          </span>
          <Badge variant="neutral">{slots.length} cuts</Badge>
          {beats.bpm > 0 ? (
            <Badge variant="default">{beats.bpm} BPM</Badge>
          ) : (
            <Badge variant="warning">No audio / BPM</Badge>
          )}
          <span className="hidden text-[10px] text-text-muted md:inline">
            Drag cut borders to adjust timing
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCutRangeOpen(true)}
            className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10px] font-medium text-red-300 transition-colors hover:border-red-400/50 hover:bg-red-500/20 hover:text-red-200"
            title="Delete a selected range or beat segment (with optional audio cut)"
          >
            <Scissors className="h-3 w-3" />
            <span className="hidden sm:inline">Delete Part</span>
            <span className="sm:hidden">Cut</span>
          </button>
          <button
            type="button"
            onClick={() => setSnapToBeat((v) => !v)}
            className={cn(
              'rounded border px-2 py-0.5 text-[10px] font-medium transition-colors',
              snapToBeat
                ? 'border-accent/50 bg-accent-soft text-[#C4B5FD]'
                : 'border-white/10 bg-[#0F0F14] text-text-muted hover:text-text-primary'
            )}
            title="Toggle snap-to-beat while dragging captions"
          >
            Snap
          </button>
          <span className="mr-1 font-mono text-[11px] text-text-muted">
            {formatDurationShort(duration)}
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
            disabled={zoom <= 1}
            className="rounded border border-border bg-[#0F0F14] p-1 text-text-secondary hover:bg-panel-hover hover:text-text-primary disabled:opacity-40"
            title="Zoom out timeline"
            aria-label="Zoom out timeline"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="w-9 text-center font-mono text-[11px] text-text-primary">
            {zoom.toFixed(1)}×
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(5, Number((z + 0.5).toFixed(1))))}
            disabled={zoom >= 5}
            className="rounded border border-border bg-[#0F0F14] p-1 text-text-secondary hover:bg-panel-hover hover:text-text-primary disabled:opacity-40"
            title="Zoom in timeline"
            aria-label="Zoom in timeline"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          {zoom > 1 && (
            <button
              type="button"
              onClick={() => setZoom(1)}
              className="rounded border border-border bg-[#0F0F14] p-1 text-text-secondary hover:bg-panel-hover hover:text-text-primary"
              title="Reset zoom"
              aria-label="Reset zoom"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Tracks Grid */}
      <div className="flex min-w-0">
        {/* Sticky Track Labels */}
        <div className="flex w-24 shrink-0 flex-col divide-y divide-border border-r border-border bg-[#101015] sm:w-32">
          <div className="flex h-6 items-center px-3 font-mono text-[10px] text-text-muted">
            Time
          </div>
          <TrackLabel icon={<Type className="h-3 w-3" />} label="Text" heightClass="h-8" />
          <TrackLabel icon={<Film className="h-3 w-3" />} label="Video Track" heightClass="h-12" />
          <TrackLabel icon={<Layers className="h-3 w-3" />} label="Slot Source" heightClass="h-9" />
          <TrackLabel icon={<Music2 className="h-3 w-3" />} label="Audio" heightClass="h-10" />
          <TrackLabel icon={<Activity className="h-3 w-3" />} label="Beats" heightClass="h-7" />
        </div>

        {/* Scrollable Zoomed Track Area */}
        <div className="min-w-0 flex-1 overflow-x-auto">
          <div
            ref={trackAreaRef}
            onPointerDown={onTrackPointerDown}
            style={{ width: `${Math.max(100, zoom * 100)}%`, minWidth: '520px' }}
            className="relative cursor-ew-resize select-none divide-y divide-border bg-[#0C0C10]"
          >
            {/* Track 0: Time Ruler */}
            <div className="relative h-6 w-full bg-[#111117]">
              {ticks.map((t) => {
                const left = (t / duration) * 100;
                return (
                  <div
                    key={t}
                    style={{ left: `${left}%` }}
                    className="pointer-events-none absolute inset-y-0 flex flex-col justify-end"
                  >
                    <span className="pl-1 font-mono text-[9px] text-text-muted">
                      {formatRulerTick(t)}
                    </span>
                    <div className="h-1.5 w-px bg-border-strong" />
                  </div>
                );
              })}
            </div>

            {/* Track 0.5: Text / Captions Track (drag body + resize start/end handles) */}
            <div className="relative h-8 w-full bg-[#0E0E13]">
              {captions.map((cap) => {
                const left = (cap.startTime / duration) * 100;
                const width = Math.max(1.8, ((cap.endTime - cap.startTime) / duration) * 100);
                const isSelected = cap.id === selectedCaptionId;
                return (
                  <div
                    key={cap.id}
                    data-slot-btn="true"
                    onPointerDown={(e) => startCaptionDrag(e, cap.id, 'move')}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    title={`${cap.text} (${cap.startTime.toFixed(2)}s – ${cap.endTime.toFixed(2)}s)`}
                    className={cn(
                      'group absolute inset-y-1 flex cursor-grab items-center overflow-hidden rounded border px-2 text-[10px] font-medium active:cursor-grabbing',
                      isSelected
                        ? 'z-20 border-[#C4B5FD] bg-accent/85 text-white ring-1 ring-[#C4B5FD]/50'
                        : 'z-10 border-accent/60 bg-accent/30 text-[#DDD6FE] hover:bg-accent/45'
                    )}
                  >
                    {/* Left resize handle */}
                    <div
                      onPointerDown={(e) => startCaptionDrag(e, cap.id, 'start')}
                      className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-white/15 opacity-0 transition-opacity hover:bg-white/40 group-hover:opacity-100"
                    />
                    <span className="truncate">{cap.text || 'Caption'}</span>
                    {/* Right resize handle */}
                    <div
                      onPointerDown={(e) => startCaptionDrag(e, cap.id, 'end')}
                      className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-white/15 opacity-0 transition-opacity hover:bg-white/40 group-hover:opacity-100"
                    />
                  </div>
                );
              })}
              {captions.length === 0 && (
                <span className="pointer-events-none flex h-full items-center px-2 text-[10px] text-text-muted">
                  Click &quot;Add Text&quot; to place captions here
                </span>
              )}
            </div>

            {/* Track 1: Video Track (Reference Segments + Draggable Cut Boundaries) */}
            <div className="relative h-12 w-full">
              {slots.map((slot) => {
                const left = (slot.startTime / duration) * 100;
                const width = Math.max(0.6, (slot.duration / duration) * 100);
                const isSelected = slot.id === selectedSlotId;
                return (
                  <button
                    key={slot.id}
                    data-slot-btn="true"
                    type="button"
                    onClick={() => {
                      selectSlot(slot.id);
                      setCurrentTime(slot.startTime);
                    }}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    className={cn(
                      'absolute inset-y-1 overflow-hidden rounded border text-left transition-colors',
                      isSelected
                        ? 'z-10 border-accent ring-1 ring-accent'
                        : 'border-border-strong/70 hover:border-text-secondary'
                    )}
                    title={`Slot #${slot.index + 1}: ${slot.startTime.toFixed(2)}s – ${slot.endTime.toFixed(2)}s (${slot.duration.toFixed(2)}s)`}
                  >
                    {slot.thumbnailUrl && (
                      <img
                        src={
                          slot.sourceType === 'photo' && slot.replacementUrl
                            ? slot.replacementUrl
                            : slot.thumbnailUrl
                        }
                        alt={`Slot ${slot.index + 1}`}
                        className="h-full w-full object-cover opacity-85"
                      />
                    )}
                    <span className="absolute bottom-0.5 left-1 rounded bg-black/80 px-1 font-mono text-[9px] font-semibold text-white">
                      #{slot.index + 1}
                    </span>
                    <span className="absolute bottom-0.5 right-1 hidden rounded bg-black/75 px-1 font-mono text-[8px] text-text-secondary sm:inline">
                      {slot.duration.toFixed(1)}s
                    </span>
                  </button>
                );
              })}

              {/* Manual draggable cut boundary handles between adjacent slots */}
              {slots.slice(0, -1).map((slot, idx) => {
                const pct = (slot.endTime / duration) * 100;
                const isActive = draggingBoundary === idx;
                return (
                  <div
                    key={`cut-${slot.id}`}
                    data-cut-handle="true"
                    onPointerDown={(e) => onCutHandlePointerDown(e, idx)}
                    style={{ left: `${pct}%` }}
                    className="group absolute inset-y-0 z-20 flex w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
                    title={`Drag to adjust cut between Slot #${idx + 1} and #${idx + 2}`}
                  >
                    <div
                      className={cn(
                        'h-full w-[2px] transition-all',
                        isActive
                          ? 'bg-[#C4B5FD] shadow-[0_0_8px_#7C3AED]'
                          : 'bg-accent/70 group-hover:w-[3px] group-hover:bg-[#A78BFA]'
                      )}
                    />
                  </div>
                );
              })}
            </div>

            {/* Track 2: Replacement Media Status */}
            <div className="relative h-9 w-full">
              {slots.map((slot) => {
                const left = (slot.startTime / duration) * 100;
                const width = Math.max(0.6, (slot.duration / duration) * 100);
                const isReplaced = slot.sourceType !== 'original';
                const isSelected = slot.id === selectedSlotId;
                return (
                  <button
                    key={`rep-${slot.id}`}
                    data-slot-btn="true"
                    type="button"
                    onClick={() => {
                      selectSlot(slot.id);
                      setCurrentTime(slot.startTime);
                    }}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    className={cn(
                      'absolute inset-y-1 flex items-center gap-1 overflow-hidden rounded border px-1.5 text-[10px] font-medium transition-colors',
                      isReplaced
                        ? isSelected
                          ? 'z-10 border-[#C4B5FD] bg-accent text-white'
                          : 'border-accent/70 bg-accent/30 text-[#DDD6FE] hover:bg-accent/45'
                        : isSelected
                        ? 'z-10 border-border-strong bg-[#1F1F2A] text-text-primary'
                        : 'border-dashed border-border bg-[#121218] text-text-muted hover:text-text-secondary'
                    )}
                  >
                    {slot.sourceType === 'photo' ? (
                      <ImageIcon className="h-2.5 w-2.5 shrink-0" />
                    ) : slot.sourceType === 'video' ? (
                      <Film className="h-2.5 w-2.5 shrink-0" />
                    ) : null}
                    <span className="truncate">
                      {slot.sourceType === 'original'
                        ? 'Orig'
                        : slot.replacementName ?? slot.sourceType}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Track 3: Real Audio Waveform (WaveSurfer.js + Beat Overlay) */}
            <WaveformTrack
              audioUrl={customAudioUrl ?? referenceUrl}
              hasAudio={Boolean(customAudioUrl || metadata?.hasAudio)}
              duration={duration}
              currentTime={currentTime}
              energyEnvelope={beats.energyEnvelope}
              beats={beats.beats}
            />

            {/* Track 4: Beat Markers */}
            <div className="relative h-7 w-full">
              {beats.beats.map((bt, idx) => {
                const left = Math.max(0, Math.min(100, (bt / duration) * 100));
                return (
                  <div
                    key={`${bt}-${idx}`}
                    style={{ left: `${left}%` }}
                    className="absolute bottom-1 top-1 w-0.5 -translate-x-1/2 rounded-full bg-[#A78BFA]/85"
                    title={`Beat at ${bt.toFixed(2)}s`}
                  />
                );
              })}
              {beats.beats.length === 0 && (
                <span className="flex h-full items-center px-2 text-[10px] text-text-muted">
                  No beat markers detected
                </span>
              )}
            </div>

            {/* Movable Playhead */}
            <div
              style={{ left: `${playheadPct}%` }}
              className="pointer-events-none absolute inset-y-0 z-30 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_8px_rgba(255,255,255,0.65)]"
            >
              <div className="absolute -left-[5px] top-0 h-2.5 w-3 rounded-b-sm bg-white" />
            </div>
          </div>
        </div>
      </div>
      <CutRangeModal open={cutRangeOpen} onClose={() => setCutRangeOpen(false)} />
    </section>
  );
}

function TrackLabel({
  icon,
  label,
  heightClass,
}: {
  icon: React.ReactNode;
  label: string;
  heightClass: string;
}) {
  return (
    <div
      className={cn(
        'flex items-center gap-2 px-3 text-[11px] font-medium text-text-secondary',
        heightClass
      )}
    >
      <span className="shrink-0 text-text-muted">{icon}</span>
      <span className="truncate">{label}</span>
    </div>
  );
}
