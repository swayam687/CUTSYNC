import type {
  SlotFilterPreset,
  SlotTransitionIn,
  SlotTransitionOut,
  TimelineSlot,
} from '@/types/project';

export interface FilterPresetMeta {
  id: SlotFilterPreset;
  label: string;
  css: string;
}

export const SLOT_FILTER_PRESETS: FilterPresetMeta[] = [
  { id: 'none', label: 'None', css: 'none' },
  { id: 'moody', label: 'Moody', css: 'brightness(0.86) contrast(1.18) saturate(0.78)' },
  { id: 'warm', label: 'Warm', css: 'brightness(1.03) contrast(1.06) sepia(0.24) saturate(1.18)' },
  { id: 'bw', label: 'B&W', css: 'grayscale(1) contrast(1.22)' },
  { id: 'contrast', label: 'Punch', css: 'contrast(1.26) saturate(1.14)' },
  { id: 'vintage', label: 'Film', css: 'sepia(0.32) contrast(0.95) brightness(0.96) saturate(0.88)' },
];

export const TRANSITION_IN_OPTIONS: Array<{ id: SlotTransitionIn; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'fade-black', label: 'Fade Black' },
  { id: 'flash-white', label: 'Flash White' },
  { id: 'zoom-in', label: 'Zoom In' },
];

export const TRANSITION_OUT_OPTIONS: Array<{ id: SlotTransitionOut; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'fade-black', label: 'Fade Black' },
  { id: 'flash-white', label: 'Flash White' },
];

export function getFilterCss(preset?: SlotFilterPreset): string {
  if (!preset || preset === 'none') return 'none';
  return SLOT_FILTER_PRESETS.find((f) => f.id === preset)?.css ?? 'none';
}

/**
 * Returns subtle zoom-in entry multiplier (1.10 -> 1.0) when transitionIn === 'zoom-in'.
 */
export function getTransitionZoomMultiplier(
  slot: Pick<TimelineSlot, 'startTime' | 'duration' | 'transitionIn' | 'transitionDuration'>,
  globalTime: number
): number {
  if (slot.transitionIn !== 'zoom-in') return 1;
  const td = Math.min(slot.duration * 0.5, slot.transitionDuration ?? 0.35);
  if (td <= 0.01) return 1;
  const elapsed = globalTime - slot.startTime;
  if (elapsed < 0 || elapsed >= td) return 1;
  const p = elapsed / td;
  const eased = 1 - Math.pow(1 - p, 3);
  return 1.12 - 0.12 * eased;
}

/**
 * Draws deterministic fade-to-black / flash-white overlays on top of the active slot frame.
 * Used identically by BOTH LivePreview and 1080p MP4 Export.
 */
export function drawSlotTransitionOverlay(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  slot: Pick<
    TimelineSlot,
    'startTime' | 'endTime' | 'duration' | 'transitionIn' | 'transitionOut' | 'transitionDuration'
  >,
  globalTime: number,
  canvasW: number,
  canvasH: number
): void {
  const td = Math.min(slot.duration * 0.5, Math.max(0.1, slot.transitionDuration ?? 0.35));

  // Entry transition
  const elapsed = globalTime - slot.startTime;
  if (elapsed >= 0 && elapsed < td) {
    const p = elapsed / td;
    const alpha = Math.pow(1 - p, 1.8); // smooth ease-out fade in
    if (slot.transitionIn === 'fade-black') {
      ctx.save();
      ctx.fillStyle = `rgba(0, 0, 0, ${alpha.toFixed(4)})`;
      ctx.fillRect(0, 0, canvasW, canvasH);
      ctx.restore();
    } else if (slot.transitionIn === 'flash-white') {
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.92).toFixed(4)})`;
      ctx.fillRect(0, 0, canvasW, canvasH);
      ctx.restore();
    }
  }

  // Exit transition
  const remaining = slot.endTime - globalTime;
  if (remaining >= 0 && remaining < td) {
    const p = remaining / td;
    const alpha = Math.pow(1 - p, 1.8); // smooth ease-in fade out
    if (slot.transitionOut === 'fade-black') {
      ctx.save();
      ctx.fillStyle = `rgba(0, 0, 0, ${alpha.toFixed(4)})`;
      ctx.fillRect(0, 0, canvasW, canvasH);
      ctx.restore();
    } else if (slot.transitionOut === 'flash-white') {
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.92).toFixed(4)})`;
      ctx.fillRect(0, 0, canvasW, canvasH);
      ctx.restore();
    }
  }
}
