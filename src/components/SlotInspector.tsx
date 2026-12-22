import React, { useRef } from 'react';
import { toast } from 'sonner';
import {
  Upload,
  RotateCcw,
  Image as ImageIcon,
  Film,
  Maximize,
  Minimize,
  CheckCircle2,
  AlertTriangle,
  Scissors,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { probeMediaDuration } from '@/engine/videoMeta';
import {
  SLOT_FILTER_PRESETS,
  TRANSITION_IN_OPTIONS,
  TRANSITION_OUT_OPTIONS,
} from '@/engine/slotEffects';
import { cn, formatTime } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';

export function SlotInspector() {
  const {
    slots,
    selectedSlotId,
    replaceSlotWithAsset,
    keepOriginalSlot,
    updateSlotTransform,
    setCurrentTime,
  } = useProjectStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const slot = slots.find((s) => s.id === selectedSlotId) ?? slots[0];

  if (!slot) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-border bg-panel p-4 text-center text-xs text-text-muted">
        Select a cut slot to edit it.
      </div>
    );
  }

  const handleReplaceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
    const kind: 'video' | 'photo' = isVideo ? 'video' : 'photo';

    let dur: number | undefined;
    if (kind === 'video') {
      try {
        dur = await probeMediaDuration(file, 'video');
      } catch {
        dur = undefined;
      }
    }

    replaceSlotWithAsset(slot.id, file, kind, dur);
    setCurrentTime(slot.startTime);
    toast.success(`Slot #${slot.index + 1} replaced with ${kind}`);
  };

  const isVideoReplacement =
    slot.sourceType === 'video' && (slot.replacementDuration ?? 0) > 0;
  const repDuration = slot.replacementDuration ?? 0;
  const shortfall = isVideoReplacement ? slot.duration - repDuration : 0;
  const isShorter = isVideoReplacement && shortfall > 0.05;
  const isLonger = isVideoReplacement && repDuration > slot.duration + 0.05;
  const maxStartOffset = isLonger ? Math.max(0, repDuration - slot.duration) : 0;
  const clampedStart = Math.min(slot.trimOffset, maxStartOffset);
  const sliceEnd = Math.min(repDuration, clampedStart + slot.duration);
  const shortClipMode = slot.shortClipMode ?? 'freeze';

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-panel p-3.5">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/mp4,video/quicktime,video/webm"
        className="hidden"
        onChange={(e) => void handleReplaceFile(e)}
      />

      {/* Slot Header */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-text-primary">
              Slot #{slot.index + 1}
            </h3>
            <Badge variant={slot.sourceType === 'original' ? 'neutral' : 'default'}>
              {slot.sourceType}
            </Badge>
          </div>
          <p className="mt-0.5 font-mono text-[11px] text-text-muted">
            {formatTime(slot.startTime)} → {formatTime(slot.endTime)} ({slot.duration.toFixed(2)}s)
          </p>
        </div>

        {slot.alignedToBeat && (
          <Badge variant="success">
            <CheckCircle2 className="h-3 w-3" />
            Beat
          </Badge>
        )}
      </div>

      {/* Preview Thumbnail */}
      <div className="relative flex h-28 w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-[#08080B]">
        <img
          src={
            slot.sourceType === 'photo' && slot.replacementUrl
              ? slot.replacementUrl
              : slot.thumbnailUrl
          }
          alt={`Slot ${slot.index + 1}`}
          className="h-full w-full object-contain"
        />
        {slot.sourceType !== 'original' && (
          <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded bg-black/75 px-2 py-0.5 text-[10px] text-white">
            {slot.sourceType === 'photo' ? (
              <ImageIcon className="h-2.5 w-2.5 text-[#C4B5FD]" />
            ) : (
              <Film className="h-2.5 w-2.5 text-[#C4B5FD]" />
            )}
            <span className="max-w-[160px] truncate">{slot.replacementName}</span>
          </div>
        )}
      </div>

      {/* Primary Actions */}
      <div className="grid grid-cols-2 gap-2">
        <Button
          size="sm"
          onClick={() => fileInputRef.current?.click()}
          className="w-full"
        >
          <Upload className="h-3.5 w-3.5" />
          Replace
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={slot.sourceType === 'original'}
          onClick={() => {
            keepOriginalSlot(slot.id);
            toast.message(`Slot #${slot.index + 1} reverted to original`);
          }}
          className="w-full"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Keep Original
        </Button>
      </div>

      {/* Case 1: Replacement Video is SHORTER than Slot */}
      {isShorter && (
        <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px]">
          <div className="flex items-start gap-2 text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <div>
              <p className="font-semibold">
                Clip is {shortfall.toFixed(2)}s shorter than this slot
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-amber-200/80">
                Your clip: {repDuration.toFixed(2)}s · Slot: {slot.duration.toFixed(2)}s
              </p>
              <p className="mt-1 text-[10px] text-amber-200/80">
                Old reference video will NOT show through. Choose how to fill the remaining{' '}
                {shortfall.toFixed(2)}s:
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => updateSlotTransform(slot.id, { shortClipMode: 'freeze' })}
              className={cn(
                'rounded-md border px-2 py-1.5 text-[10px] font-medium transition-colors',
                shortClipMode === 'freeze'
                  ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                  : 'border-border bg-[#0F0F14] text-text-secondary hover:text-text-primary'
              )}
            >
              Freeze Last Frame
            </button>
            <button
              type="button"
              onClick={() => updateSlotTransform(slot.id, { shortClipMode: 'loop' })}
              className={cn(
                'rounded-md border px-2 py-1.5 text-[10px] font-medium transition-colors',
                shortClipMode === 'loop'
                  ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                  : 'border-border bg-[#0F0F14] text-text-secondary hover:text-text-primary'
              )}
            >
              Loop Clip
            </button>
          </div>
        </div>
      )}

      {/* Case 2: Replacement Video is LONGER than Slot — Visual Range / Slice Picker */}
      {isLonger && (
        <div className="space-y-2 rounded-lg border border-accent/35 bg-accent-soft/40 p-2.5 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#DDD6FE]">
              <Scissors className="h-3 w-3" />
              Select Clip Part
            </span>
            <span className="font-mono text-[10px] text-[#C4B5FD]">
              {clampedStart.toFixed(2)}s – {sliceEnd.toFixed(2)}s
            </span>
          </div>

          <p className="text-[10px] text-text-secondary">
            Your video is {repDuration.toFixed(2)}s ({(repDuration - slot.duration).toFixed(2)}s
            longer than this slot). Pick which part plays:
          </p>

          {/* Visual slice bar */}
          <div className="relative h-5 w-full overflow-hidden rounded border border-border bg-[#0B0B0F]">
            <div
              style={{
                left: `${(clampedStart / repDuration) * 100}%`,
                width: `${Math.max(4, (slot.duration / repDuration) * 100)}%`,
              }}
              className="absolute inset-y-0 rounded-sm bg-accent/80 ring-1 ring-[#C4B5FD]"
            />
          </div>

          <input
            type="range"
            min={0}
            max={maxStartOffset}
            step={0.05}
            value={clampedStart}
            onChange={(e) => {
              const nextOffset = parseFloat(e.target.value);
              updateSlotTransform(slot.id, { trimOffset: nextOffset });
              setCurrentTime(slot.startTime);
            }}
            aria-label="Select start point inside replacement video"
            className="cutsync-slider w-full"
          />

          <div className="flex justify-between font-mono text-[9px] text-text-muted">
            <span>0.00s</span>
            <span>Using {slot.duration.toFixed(2)}s slice</span>
            <span>{repDuration.toFixed(2)}s</span>
          </div>
        </div>
      )}

      {/* Crop / Pan / Zoom controls */}
      <div className="space-y-3 border-t border-border pt-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-text-secondary">Framing</span>
          <div className="flex overflow-hidden rounded-md border border-border">
            <button
              type="button"
              onClick={() => updateSlotTransform(slot.id, { cropMode: 'fill' })}
              className={cn(
                'flex items-center gap-1 px-2 py-1 text-[10px] font-medium transition-colors',
                slot.cropMode === 'fill'
                  ? 'bg-accent text-white'
                  : 'bg-[#0F0F14] text-text-secondary hover:text-text-primary'
              )}
            >
              <Maximize className="h-2.5 w-2.5" /> Fill
            </button>
            <button
              type="button"
              onClick={() => updateSlotTransform(slot.id, { cropMode: 'fit' })}
              className={cn(
                'flex items-center gap-1 px-2 py-1 text-[10px] font-medium transition-colors',
                slot.cropMode === 'fit'
                  ? 'bg-accent text-white'
                  : 'bg-[#0F0F14] text-text-secondary hover:text-text-primary'
              )}
            >
              <Minimize className="h-2.5 w-2.5" /> Fit
            </button>
          </div>
        </div>

        <SliderField
          label="Zoom"
          value={slot.zoom}
          min={1}
          max={3}
          step={0.05}
          display={`${slot.zoom.toFixed(2)}×`}
          onChange={(v) => updateSlotTransform(slot.id, { zoom: v })}
        />
        <SliderField
          label="Pan X"
          value={slot.panX}
          min={-1}
          max={1}
          step={0.02}
          display={slot.panX.toFixed(2)}
          onChange={(v) => updateSlotTransform(slot.id, { panX: v })}
        />
        <SliderField
          label="Pan Y"
          value={slot.panY}
          min={-1}
          max={1}
          step={0.02}
          display={slot.panY.toFixed(2)}
          onChange={(v) => updateSlotTransform(slot.id, { panY: v })}
        />
      </div>

      {/* Transitions (Fade In/Out Black, Flash White, Zoom In) */}
      <div className="space-y-2.5 border-t border-white/10 pt-3">
        <span className="block text-[11px] font-medium text-text-secondary">Transitions</span>

        <div className="space-y-1">
          <span className="text-[10px] text-text-muted">Appear (In)</span>
          <div className="grid grid-cols-2 gap-1">
            {TRANSITION_IN_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateSlotTransform(slot.id, { transitionIn: opt.id })}
                className={cn(
                  'rounded-md border px-2 py-1 text-[10px] font-medium transition-colors',
                  (slot.transitionIn ?? 'none') === opt.id
                    ? 'border-accent bg-accent-soft text-white'
                    : 'border-white/10 bg-[#09090B] text-text-secondary hover:text-text-primary'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <span className="text-[10px] text-text-muted">Disappear (Out)</span>
          <div className="grid grid-cols-3 gap-1">
            {TRANSITION_OUT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateSlotTransform(slot.id, { transitionOut: opt.id })}
                className={cn(
                  'rounded-md border px-2 py-1 text-[10px] font-medium transition-colors',
                  (slot.transitionOut ?? 'none') === opt.id
                    ? 'border-accent bg-accent-soft text-white'
                    : 'border-white/10 bg-[#09090B] text-text-secondary hover:text-text-primary'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {((slot.transitionIn && slot.transitionIn !== 'none') ||
          (slot.transitionOut && slot.transitionOut !== 'none')) && (
          <SliderField
            label="Duration"
            value={slot.transitionDuration ?? 0.35}
            min={0.15}
            max={0.8}
            step={0.05}
            display={`${(slot.transitionDuration ?? 0.35).toFixed(2)}s`}
            onChange={(v) => updateSlotTransform(slot.id, { transitionDuration: v })}
          />
        )}
      </div>

      {/* Filters */}
      <div className="space-y-2 border-t border-white/10 pt-3">
        <span className="block text-[11px] font-medium text-text-secondary">Filter Look</span>
        <div className="grid grid-cols-3 gap-1">
          {SLOT_FILTER_PRESETS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => updateSlotTransform(slot.id, { filterPreset: f.id })}
              className={cn(
                'rounded-md border px-2 py-1.5 text-[10px] font-medium transition-colors',
                (slot.filterPreset ?? 'none') === f.id
                  ? 'border-accent bg-accent text-white'
                  : 'border-white/10 bg-[#09090B] text-text-secondary hover:text-text-primary'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function SliderField({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (val: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-text-secondary">{label}</span>
        <span className="font-mono text-text-primary">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="cutsync-slider w-full"
      />
    </div>
  );
}
