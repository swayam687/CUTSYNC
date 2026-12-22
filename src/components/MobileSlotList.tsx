import React, { useRef, useState } from 'react';
import { Drawer } from 'vaul';
import { toast } from 'sonner';
import {
  Upload,
  RotateCcw,
  Crop,
  Image as ImageIcon,
  Film,
  CheckCircle2,
  Maximize,
  Minimize,
  X,
  AlertTriangle,
  Scissors,
  Type,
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
import type { TimelineSlot } from '@/types/project';

export function MobileSlotList({ onOpenTextTab }: { onOpenTextTab?: () => void }) {
  const {
    slots,
    selectedSlotId,
    selectSlot,
    replaceSlotWithAsset,
    keepOriginalSlot,
    updateSlotTransform,
    addCaption,
    selectCaption,
    setCurrentTime,
    setIsPlaying,
  } = useProjectStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingSlotRef = useRef<string | null>(null);
  const [drawerSlotId, setDrawerSlotId] = useState<string | null>(null);

  const openPickerForSlot = (slotId: string) => {
    pendingSlotRef.current = slotId;
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const slotId = pendingSlotRef.current;
    e.target.value = '';
    pendingSlotRef.current = null;
    if (!file || !slotId) return;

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

    replaceSlotWithAsset(slotId, file, kind, dur);
    const slot = slots.find((s) => s.id === slotId);
    if (slot) {
      setCurrentTime(slot.startTime);
      toast.success(`Slot #${slot.index + 1} replaced with ${kind}`);
    }
  };

  const handleKeepOriginal = (slot: TimelineSlot) => {
    keepOriginalSlot(slot.id);
    toast.message(`Slot #${slot.index + 1} reverted to original`);
  };

  const drawerSlot = slots.find((s) => s.id === drawerSlotId) ?? null;

  return (
    <div className="flex flex-col gap-2.5">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/mp4,video/quicktime,video/webm"
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />

      {slots.map((slot) => (
        <MobileSlotCard
          key={slot.id}
          slot={slot}
          isSelected={slot.id === selectedSlotId}
          onTap={() => {
            setIsPlaying(false);
            selectSlot(slot.id);
            setCurrentTime(slot.startTime);
          }}
          onOpenDrawer={() => {
            setIsPlaying(false);
            selectSlot(slot.id);
            setCurrentTime(slot.startTime);
            setDrawerSlotId(slot.id);
          }}
          onReplace={() => openPickerForSlot(slot.id)}
          onKeepOriginal={() => handleKeepOriginal(slot)}
          onAddText={() => {
            setIsPlaying(false);
            selectSlot(slot.id);
            setCurrentTime(slot.startTime);
            const id = addCaption({
              text: 'your caption here',
              startTime: slot.startTime,
              endTime: slot.endTime,
              fontPreset: 'handwritten',
              bgStyle: 'shadow',
              rotation: -2,
              animation: 'word-reveal',
            });
            selectCaption(id);
            onOpenTextTab?.();
            toast.success(`Caption added to Slot #${slot.index + 1}`);
          }}
        />
      ))}

      {/* Native swipe-to-dismiss Vaul Bottom Drawer */}
      <Drawer.Root
        open={Boolean(drawerSlot)}
        onOpenChange={(open) => {
          if (!open) setDrawerSlotId(null);
        }}
      >
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
          <Drawer.Content className="fixed inset-x-0 bottom-0 z-50 flex max-h-[88vh] flex-col rounded-t-2xl border-t border-white/10 bg-[#111114] text-text-primary outline-none">
            <div className="mx-auto mt-3 h-1 w-10 shrink-0 rounded-full bg-white/20" />
            {drawerSlot && (
              <DrawerBody
                slot={drawerSlot}
                onClose={() => setDrawerSlotId(null)}
                onReplace={() => openPickerForSlot(drawerSlot.id)}
                onKeepOriginal={() => handleKeepOriginal(drawerSlot)}
                onUpdate={(patch) => updateSlotTransform(drawerSlot.id, patch)}
                onSeekStart={() => setCurrentTime(drawerSlot.startTime)}
              />
            )}
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    </div>
  );
}

function MobileSlotCard({
  slot,
  isSelected,
  onTap,
  onOpenDrawer,
  onReplace,
  onKeepOriginal,
  onAddText,
}: {
  slot: TimelineSlot;
  isSelected: boolean;
  onTap: () => void;
  onOpenDrawer: () => void;
  onReplace: () => void;
  onKeepOriginal: () => void;
  onAddText: () => void;
}) {
  const longPressTimerRef = useRef<number | null>(null);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);
  const didLongPressRef = useRef(false);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    startPointRef.current = null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Ignore presses that start on action buttons
    if ((e.target as HTMLElement).closest('button')) return;
    didLongPressRef.current = false;
    startPointRef.current = { x: e.clientX, y: e.clientY };
    clearLongPress();
    startPointRef.current = { x: e.clientX, y: e.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      didLongPressRef.current = true;
      longPressTimerRef.current = null;
      onOpenDrawer();
    }, 450);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = startPointRef.current;
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) {
      clearLongPress();
    }
  };

  const handleClick = () => {
    if (didLongPressRef.current) {
      didLongPressRef.current = false;
      return;
    }
    onTap();
  };

  const isReplaced = slot.sourceType !== 'original';
  const repDuration = slot.replacementDuration ?? 0;
  const shortfall =
    slot.sourceType === 'video' && repDuration > 0 ? slot.duration - repDuration : 0;
  const isShorter = shortfall > 0.05;
  const isLonger =
    slot.sourceType === 'video' && repDuration > slot.duration + 0.05;

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearLongPress}
      onPointerCancel={clearLongPress}
      onPointerLeave={clearLongPress}
      onContextMenu={(e) => e.preventDefault()}
      onClick={handleClick}
      className={cn(
        'flex cursor-pointer select-none flex-col gap-2.5 rounded-xl border bg-panel p-3 transition-all active:scale-[0.99]',
        isSelected ? 'border-accent bg-[#161321]' : 'border-white/10 hover:border-white/20'
      )}
    >
      <div className="flex items-center gap-3">
        <div className="relative h-16 w-14 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-[#09090B]">
          <img
            src={
              slot.sourceType === 'photo' && slot.replacementUrl
                ? slot.replacementUrl
                : slot.thumbnailUrl
            }
            alt={`Slot ${slot.index + 1}`}
            className="h-full w-full object-cover"
          />
          <span className="absolute bottom-0.5 left-0.5 rounded bg-black/80 px-1 font-mono text-[9px] font-semibold tabular-nums text-white">
            #{slot.index + 1}
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={isReplaced ? 'default' : 'neutral'}>
              {slot.sourceType === 'photo' && <ImageIcon className="h-2.5 w-2.5" />}
              {slot.sourceType === 'video' && <Film className="h-2.5 w-2.5" />}
              {slot.sourceType === 'original' ? 'Original' : slot.sourceType}
            </Badge>
            <span className="font-mono text-[11px] font-medium tabular-nums text-text-secondary">
              {slot.duration.toFixed(2)}s
            </span>
            {slot.alignedToBeat && (
              <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-400">
                <CheckCircle2 className="h-2.5 w-2.5" />
                Beat
              </span>
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] tabular-nums text-text-muted">
            {isReplaced && slot.replacementName
              ? slot.replacementName
              : `${formatTime(slot.startTime)} – ${formatTime(slot.endTime)}`}
          </p>

          {isShorter && (
            <p className="mt-1 inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-amber-300">
              <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
              {shortfall.toFixed(2)}s shorter
            </p>
          )}
          {isLonger && (
            <p className="mt-1 inline-flex items-center gap-1 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#C4B5FD]">
              <Scissors className="h-2.5 w-2.5 shrink-0" />
              {repDuration.toFixed(1)}s clip — tap to trim
            </p>
          )}
        </div>
      </div>

      {/* Touch-friendly actions */}
      <div className="grid grid-cols-4 gap-1.5">
        <Button
          size="sm"
          className="h-9 px-1.5 text-[11px] font-semibold"
          onClick={(e) => {
            e.stopPropagation();
            onReplace();
          }}
        >
          <Upload className="h-3.5 w-3.5" />
          Replace
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!isReplaced}
          className="h-9 px-1.5 text-[11px]"
          onClick={(e) => {
            e.stopPropagation();
            onKeepOriginal();
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Orig
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-9 px-1.5 text-[11px]"
          onClick={(e) => {
            e.stopPropagation();
            onOpenDrawer();
          }}
        >
          <Crop className="h-3.5 w-3.5" />
          Crop
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-9 px-1.5 text-[11px]"
          onClick={(e) => {
            e.stopPropagation();
            onAddText();
          }}
        >
          <Type className="h-3.5 w-3.5" />
          Text
        </Button>
      </div>
    </div>
  );
}

function DrawerBody({
  slot,
  onClose,
  onReplace,
  onKeepOriginal,
  onUpdate,
  onSeekStart,
}: {
  slot: TimelineSlot;
  onClose: () => void;
  onReplace: () => void;
  onKeepOriginal: () => void;
  onUpdate: (
    patch: Partial<
      Pick<
        TimelineSlot,
        | 'cropMode'
        | 'panX'
        | 'panY'
        | 'zoom'
        | 'trimOffset'
        | 'shortClipMode'
        | 'transitionIn'
        | 'transitionOut'
        | 'transitionDuration'
        | 'filterPreset'
      >
    >
  ) => void;
  onSeekStart: () => void;
}) {
  const repDuration = slot.replacementDuration ?? 0;
  const isVideo = slot.sourceType === 'video' && repDuration > 0;
  const isReplaced = slot.sourceType !== 'original';
  const shortfall = isVideo ? slot.duration - repDuration : 0;
  const isShorter = isVideo && shortfall > 0.05;
  const isLonger = isVideo && repDuration > slot.duration + 0.05;
  const maxStart = isLonger ? Math.max(0, repDuration - slot.duration) : 0;
  const clampedStart = Math.min(slot.trimOffset, maxStart);
  const shortClipMode = slot.shortClipMode ?? 'freeze';

  return (
    <div className="overflow-y-auto px-5 pb-6 pt-3">
      <div className="flex items-center justify-between">
        <div>
          <Drawer.Title className="text-sm font-semibold text-text-primary">
            Slot #{slot.index + 1} · {slot.duration.toFixed(2)}s
          </Drawer.Title>
          <p className="font-mono text-[11px] tabular-nums text-text-muted">
            {formatTime(slot.startTime)} → {formatTime(slot.endTime)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-text-muted hover:bg-panel-hover hover:text-text-primary"
          aria-label="Close drawer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Replace / Keep Original */}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button size="sm" onClick={onReplace} className="h-10 font-semibold">
          <Upload className="h-3.5 w-3.5" />
          Replace Media
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!isReplaced}
          onClick={onKeepOriginal}
          className="h-10"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Keep Original
        </Button>
      </div>

      {isShorter && (
        <div className="mt-4 space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs">
          <p className="flex items-center gap-1.5 font-semibold tabular-nums text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            Clip is {shortfall.toFixed(2)}s shorter than slot ({repDuration.toFixed(2)}s vs{' '}
            {slot.duration.toFixed(2)}s)
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onUpdate({ shortClipMode: 'freeze' })}
              className={cn(
                'rounded-lg border py-2 text-[11px] font-medium',
                shortClipMode === 'freeze'
                  ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                  : 'border-white/10 bg-[#09090B] text-text-secondary'
              )}
            >
              Freeze Last Frame
            </button>
            <button
              type="button"
              onClick={() => onUpdate({ shortClipMode: 'loop' })}
              className={cn(
                'rounded-lg border py-2 text-[11px] font-medium',
                shortClipMode === 'loop'
                  ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                  : 'border-white/10 bg-[#09090B] text-text-secondary'
              )}
            >
              Loop Clip
            </button>
          </div>
        </div>
      )}

      {isLonger && (
        <div className="mt-4 space-y-2 rounded-xl border border-accent/35 bg-accent-soft/40 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#DDD6FE]">
              <Scissors className="h-3.5 w-3.5" />
              Pick Clip Part
            </span>
            <span className="font-mono text-[11px] tabular-nums text-[#C4B5FD]">
              {clampedStart.toFixed(2)}s – {(clampedStart + slot.duration).toFixed(2)}s
            </span>
          </div>
          <div className="relative h-5 w-full overflow-hidden rounded border border-white/10 bg-[#09090B]">
            <div
              style={{
                left: `${(clampedStart / repDuration) * 100}%`,
                width: `${Math.max(5, (slot.duration / repDuration) * 100)}%`,
              }}
              className="absolute inset-y-0 rounded-sm bg-accent/85 ring-1 ring-[#C4B5FD]"
            />
          </div>
          <input
            type="range"
            min={0}
            max={maxStart}
            step={0.05}
            value={clampedStart}
            onChange={(e) => {
              onUpdate({ trimOffset: parseFloat(e.target.value) });
              onSeekStart();
            }}
            className="cutsync-slider w-full"
          />
        </div>
      )}

      {/* Fit / Fill */}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onUpdate({ cropMode: 'fill' })}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-lg border py-2.5 text-xs font-semibold transition-colors',
            slot.cropMode === 'fill'
              ? 'border-accent bg-accent text-white'
              : 'border-white/10 bg-[#09090B] text-text-secondary'
          )}
        >
          <Maximize className="h-3.5 w-3.5" />
          Fill Frame
        </button>
        <button
          type="button"
          onClick={() => onUpdate({ cropMode: 'fit' })}
          className={cn(
            'flex items-center justify-center gap-1.5 rounded-lg border py-2.5 text-xs font-semibold transition-colors',
            slot.cropMode === 'fit'
              ? 'border-accent bg-accent text-white'
              : 'border-white/10 bg-[#09090B] text-text-secondary'
          )}
        >
          <Minimize className="h-3.5 w-3.5" />
          Fit Inside
        </button>
      </div>

      {/* Sliders */}
      <div className="mt-4 space-y-3.5">
        <MobileSlider
          label="Zoom"
          value={slot.zoom}
          min={1}
          max={3}
          step={0.05}
          display={`${slot.zoom.toFixed(2)}×`}
          onChange={(v) => onUpdate({ zoom: v })}
        />
        <MobileSlider
          label="Pan X"
          value={slot.panX}
          min={-1}
          max={1}
          step={0.02}
          display={slot.panX.toFixed(2)}
          onChange={(v) => onUpdate({ panX: v })}
        />
        <MobileSlider
          label="Pan Y"
          value={slot.panY}
          min={-1}
          max={1}
          step={0.02}
          display={slot.panY.toFixed(2)}
          onChange={(v) => onUpdate({ panY: v })}
        />
      </div>

      {/* Transitions */}
      <div className="mt-4 space-y-2 border-t border-white/10 pt-3">
        <span className="block text-xs font-medium text-text-secondary">Transitions</span>
        <div className="grid grid-cols-2 gap-1.5">
          {TRANSITION_IN_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onUpdate({ transitionIn: opt.id })}
              className={cn(
                'rounded-lg border py-1.5 text-[11px] font-medium transition-colors',
                (slot.transitionIn ?? 'none') === opt.id
                  ? 'border-accent bg-accent-soft text-white'
                  : 'border-white/10 bg-[#09090B] text-text-secondary'
              )}
            >
              In: {opt.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {TRANSITION_OUT_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onUpdate({ transitionOut: opt.id })}
              className={cn(
                'rounded-lg border py-1.5 text-[11px] font-medium transition-colors',
                (slot.transitionOut ?? 'none') === opt.id
                  ? 'border-accent bg-accent-soft text-white'
                  : 'border-white/10 bg-[#09090B] text-text-secondary'
              )}
            >
              Out: {opt.label === 'None' ? 'None' : opt.label.replace(' ', '\u00a0')}
            </button>
          ))}
        </div>
      </div>

      {/* Filter Look */}
      <div className="mt-4 space-y-2 border-t border-white/10 pt-3">
        <span className="block text-xs font-medium text-text-secondary">Filter Look</span>
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {SLOT_FILTER_PRESETS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => onUpdate({ filterPreset: f.id })}
              className={cn(
                'shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-medium transition-colors',
                (slot.filterPreset ?? 'none') === f.id
                  ? 'border-accent bg-accent text-white'
                  : 'border-white/10 bg-[#09090B] text-text-secondary'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-5 flex items-center justify-between gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onUpdate({ cropMode: 'fill', zoom: 1, panX: 0, panY: 0 })}
        >
          Reset Framing
        </Button>
        <Button size="sm" onClick={onClose} className="px-6">
          Done
        </Button>
      </div>
    </div>
  );
}

function MobileSlider({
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
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-secondary">{label}</span>
        <span className="font-mono font-semibold tabular-nums text-text-primary">{display}</span>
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
