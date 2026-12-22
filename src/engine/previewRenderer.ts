import { drawSlotFrameToCanvas } from '@/engine/exporter';
import { renderCaptionsToContext } from '@/engine/captionRenderer';
import {
  drawSlotTransitionOverlay,
  getFilterCss,
  getTransitionZoomMultiplier,
} from '@/engine/slotEffects';
import type { CaptionItem, TimelineSlot } from '@/types/project';

export interface PreviewRendererCallbacks {
  onTimeUpdate: (time: number) => void;
  onEnded: () => void;
}

/**
 * Deterministic, continuous canvas preview renderer with:
 * - Master audio clock synchronization (custom <audio> or reference <video>)
 * - Lookahead pre-buffering for upcoming replacement video slots
 * - Last-valid-frame retention to prevent black frames at cut boundaries
 */
export class PreviewRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private callbacks: PreviewRendererCallbacks;

  private refVideo: HTMLVideoElement | null = null;
  private masterAudio: HTMLAudioElement | null = null;
  private replacementVideos = new Map<string, HTMLVideoElement>();
  private replacementImages = new Map<string, HTMLImageElement>();

  private slots: TimelineSlot[] = [];
  private captions: CaptionItem[] = [];
  private duration = 0;
  private currentTime = 0;
  private isPlaying = false;
  private isMuted = false;
  private volume = 1;
  private useCustomAudio = false;

  private rafId: number | null = null;
  private lastWallMs = 0;
  private lastUiSyncMs = 0;
  private prebufferedSlotId: string | null = null;
  private hasDrawnFrame = false;

  constructor(canvas: HTMLCanvasElement, callbacks: PreviewRendererCallbacks) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable for preview renderer.');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    this.ctx = ctx;
    this.callbacks = callbacks;
  }

  public setSize(width: number, height: number): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      // Resizing a canvas resets its 2D context state — re-enable high-quality resampling
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
      this.renderFrameAt(this.currentTime);
    }
  }

  public setMediaElements(
    refVideo: HTMLVideoElement | null,
    masterAudio: HTMLAudioElement | null,
    useCustomAudio: boolean,
    duration: number
  ): void {
    this.refVideo = refVideo;
    this.masterAudio = masterAudio;
    this.useCustomAudio = useCustomAudio;
    this.duration = Math.max(0, duration);
    this.applyAudioSettings();
  }

  public setAudio(isMuted: boolean, volume: number): void {
    this.isMuted = isMuted;
    this.volume = Math.max(0, Math.min(1, volume));
    this.applyAudioSettings();
  }

  private applyAudioSettings(): void {
    if (this.refVideo) {
      this.refVideo.muted = this.isMuted || this.useCustomAudio;
      this.refVideo.volume = this.volume;
    }
    if (this.masterAudio) {
      this.masterAudio.muted = this.isMuted;
      this.masterAudio.volume = this.volume;
    }
  }

  public syncCaptions(captions: CaptionItem[]): void {
    this.captions = captions;
    this.renderFrameAt(this.currentTime);
  }

  /** Sync cached replacement <video> and <img> elements whenever slots change. */
  public syncSlots(slots: TimelineSlot[]): void {
    this.slots = slots;
    const activeIds = new Set(slots.map((s) => s.id));

    // Release removed slot media
    for (const [id, v] of this.replacementVideos.entries()) {
      if (!activeIds.has(id)) {
        v.pause();
        v.removeAttribute('src');
        v.load();
        this.replacementVideos.delete(id);
      }
    }
    for (const [id] of this.replacementImages.entries()) {
      if (!activeIds.has(id)) {
        this.replacementImages.delete(id);
      }
    }

    for (const slot of slots) {
      if (slot.sourceType === 'photo' && slot.replacementUrl) {
        const existing = this.replacementImages.get(slot.id);
        if (!existing || existing.dataset.url !== slot.replacementUrl) {
          const img = new Image();
          img.dataset.url = slot.replacementUrl;
          img.onload = () => {
            if (!this.isPlaying) {
              this.renderFrameAt(this.currentTime);
            }
          };
          img.src = slot.replacementUrl;
          this.replacementImages.set(slot.id, img);
        }
        const staleVid = this.replacementVideos.get(slot.id);
        if (staleVid) {
          staleVid.pause();
          staleVid.removeAttribute('src');
          staleVid.load();
          this.replacementVideos.delete(slot.id);
        }
      } else if (slot.sourceType === 'video' && slot.replacementUrl) {
        const existing = this.replacementVideos.get(slot.id);
        if (!existing || existing.dataset.url !== slot.replacementUrl) {
          const v = document.createElement('video');
          v.dataset.url = slot.replacementUrl;
          v.muted = true;
          v.playsInline = true;
          v.loop = true;
          // Use 'metadata' initially so multi-clip timelines don't exhaust mobile hardware decoders
          v.preload = 'metadata';
          v.onloadeddata = () => {
            if (!this.isPlaying) {
              this.renderFrameAt(this.currentTime);
            }
          };
          v.src = slot.replacementUrl;
          this.replacementVideos.set(slot.id, v);
        }
        this.replacementImages.delete(slot.id);
      } else {
        const staleVid = this.replacementVideos.get(slot.id);
        if (staleVid) {
          staleVid.pause();
          staleVid.removeAttribute('src');
          staleVid.load();
          this.replacementVideos.delete(slot.id);
        }
        this.replacementImages.delete(slot.id);
      }
    }

    // Immediate visual update when a slot is swapped or transformed
    this.renderFrameAt(this.currentTime);
  }

  public seek(time: number): void {
    const clamped = Math.max(0, Math.min(Math.max(0, this.duration - 0.005), time));
    this.currentTime = clamped;

    const activeSlot = this.findSlotAt(clamped);
    const refTargetTime =
      activeSlot && activeSlot.sourceType === 'original' && activeSlot.sourceStartTime !== undefined
        ? activeSlot.sourceStartTime + Math.max(0, clamped - activeSlot.startTime)
        : clamped;

    if (this.refVideo && Math.abs(this.refVideo.currentTime - refTargetTime) > 0.03) {
      const maxRef = Number.isFinite(this.refVideo.duration) ? this.refVideo.duration : this.duration;
      this.refVideo.currentTime = Math.min(Math.max(0, refTargetTime), Math.max(0, maxRef - 0.01));
    }

    if (this.masterAudio && this.useCustomAudio) {
      const targetAudio = Math.min(
        clamped,
        Math.max(0, (this.masterAudio.duration || this.duration) - 0.01)
      );
      if (Math.abs(this.masterAudio.currentTime - targetAudio) > 0.04) {
        this.masterAudio.currentTime = targetAudio;
      }
    }

    if (activeSlot && activeSlot.sourceType === 'video') {
      const repV = this.replacementVideos.get(activeSlot.id);
      if (repV) {
        const desired = this.computeReplacementVideoTime(activeSlot, clamped, repV);
        if (Math.abs(repV.currentTime - desired) > 0.04) {
          repV.currentTime = desired;
        }
      }
    }

    this.prebufferNextSlot(activeSlot, clamped);
    this.renderFrameAt(clamped);
  }

  public play(): void {
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.lastWallMs = performance.now();
    this.applyAudioSettings();

    if (this.refVideo) {
      this.refVideo.muted = this.isMuted || this.useCustomAudio;
      this.refVideo.currentTime = Math.min(
        this.currentTime,
        Math.max(0, this.duration - 0.02)
      );
      void this.refVideo.play().catch(() => {});
    }

    if (this.masterAudio && this.useCustomAudio) {
      this.masterAudio.muted = this.isMuted;
      const maxAud = Number.isFinite(this.masterAudio.duration)
        ? this.masterAudio.duration
        : this.duration;
      this.masterAudio.currentTime = Math.min(this.currentTime, Math.max(0, maxAud - 0.02));
      void this.masterAudio.play().catch(() => {});
    }

    const activeSlot = this.findSlotAt(this.currentTime);
    if (activeSlot?.sourceType === 'video') {
      const repV = this.replacementVideos.get(activeSlot.id);
      if (repV) {
        repV.currentTime = this.computeReplacementVideoTime(
          activeSlot,
          this.currentTime,
          repV
        );
        void repV.play().catch(() => {});
      }
    }

    this.rafId = requestAnimationFrame(this.loop);
  }

  public pause(): void {
    this.isPlaying = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.refVideo?.pause();
    this.masterAudio?.pause();
    for (const v of this.replacementVideos.values()) {
      v.pause();
    }
  }

  public destroy(): void {
    this.pause();
    for (const v of this.replacementVideos.values()) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    this.replacementVideos.clear();
    this.replacementImages.clear();
  }

  private loop = (nowMs: number): void => {
    if (!this.isPlaying) return;

    const dt = Math.min(0.1, (nowMs - this.lastWallMs) / 1000);
    this.lastWallMs = nowMs;

    // Master clock selection: custom <audio> > reference <video> > wall clock
    let nextTime = this.currentTime + dt;
    if (this.useCustomAudio && this.masterAudio && !this.masterAudio.paused) {
      if (Number.isFinite(this.masterAudio.currentTime)) {
        nextTime = this.masterAudio.currentTime;
      }
    } else if (this.refVideo && !this.refVideo.paused) {
      if (Number.isFinite(this.refVideo.currentTime)) {
        nextTime = this.refVideo.currentTime;
      }
    }

    if (nextTime >= this.duration && this.duration > 0) {
      this.pause();
      this.currentTime = 0;
      this.seek(0);
      this.callbacks.onTimeUpdate(0);
      this.callbacks.onEnded();
      return;
    }

    this.currentTime = nextTime;
    const activeSlot = this.findSlotAt(nextTime);

    // Keep reference video aligned if custom audio is master clock
    if (this.useCustomAudio && this.refVideo) {
      const refTarget =
        activeSlot && activeSlot.sourceType === 'original' && activeSlot.sourceStartTime !== undefined
          ? activeSlot.sourceStartTime + Math.max(0, nextTime - activeSlot.startTime)
          : nextTime;
      const maxRef = Number.isFinite(this.refVideo.duration) ? this.refVideo.duration : this.duration;
      if (Math.abs(this.refVideo.currentTime - refTarget) > 0.2) {
        this.refVideo.currentTime = Math.min(Math.max(0, refTarget), Math.max(0, maxRef - 0.02));
      }
    }

    // Drive active replacement video and pause inactive ones
    for (const [id, v] of this.replacementVideos.entries()) {
      if (activeSlot && id === activeSlot.id && activeSlot.sourceType === 'video') {
        const desired = this.computeReplacementVideoTime(activeSlot, nextTime, v);
        if (Math.abs(v.currentTime - desired) > 0.2) {
          v.currentTime = desired;
        }
        if (v.paused) {
          void v.play().catch(() => {});
        }
      } else if (!v.paused) {
        // Leave pre-buffered next slot primed right at its start offset
        v.pause();
      }
    }

    this.prebufferNextSlot(activeSlot, nextTime);
    this.renderFrameAt(nextTime);

    // Throttle React store / timeline / waveform updates to ~20 Hz so the 60fps canvas never stutters
    if (nowMs - this.lastUiSyncMs >= 50) {
      this.lastUiSyncMs = nowMs;
      this.callbacks.onTimeUpdate(nextTime);
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  /**
   * Lookahead pre-buffer: prime the next replacement video slot at its trimOffset
   * well before the playhead reaches the cut point to eliminate black frames/stutter.
   */
  private prebufferNextSlot(activeSlot: TimelineSlot | undefined, t: number): void {
    if (!activeSlot) return;
    const nextIdx = activeSlot.index + 1;
    if (nextIdx >= this.slots.length) return;
    const nextSlot = this.slots[nextIdx];
    if (nextSlot.sourceType !== 'video') return;

    const timeUntilCut = nextSlot.startTime - t;
    if (timeUntilCut > 1.5 || timeUntilCut < 0) return;
    if (this.prebufferedSlotId === nextSlot.id) return;

    const nextVid = this.replacementVideos.get(nextSlot.id);
    if (!nextVid) return;

    const targetStart = nextVid.duration > 0 ? nextSlot.trimOffset % nextVid.duration : 0;
    if (Math.abs(nextVid.currentTime - targetStart) > 0.05) {
      nextVid.currentTime = targetStart;
    }
    this.prebufferedSlotId = nextSlot.id;
  }

  private findSlotAt(t: number): TimelineSlot | undefined {
    if (this.slots.length === 0) return undefined;
    return (
      this.slots.find((s) => t >= s.startTime && t < s.endTime) ??
      this.slots[this.slots.length - 1]
    );
  }

  private computeReplacementVideoTime(
    slot: TimelineSlot,
    globalTime: number,
    video: HTMLVideoElement
  ): number {
    const localOffset = Math.max(0, globalTime - slot.startTime) + slot.trimOffset;
    if (video.duration > 0 && Number.isFinite(video.duration)) {
      if (slot.shortClipMode === 'loop') {
        return localOffset % video.duration;
      }
      // Default 'freeze': clamp to last frame so shorter clips never loop unexpectedly
      // and never bleed back into the original reference footage.
      return Math.min(localOffset, Math.max(0, video.duration - 0.02));
    }
    return localOffset;
  }

  public renderFrameAt(t: number): void {
    const slot = this.findSlotAt(t);
    if (!slot) return;

    const w = this.canvas.width;
    const h = this.canvas.height;
    const zoomMult = getTransitionZoomMultiplier(slot, t);
    const effectiveSlot = zoomMult === 1 ? slot : { ...slot, zoom: slot.zoom * zoomMult };
    const filterCss = getFilterCss(slot.filterPreset);

    if (slot.sourceType === 'photo') {
      const img = this.replacementImages.get(slot.id);
      if (img && img.complete && img.naturalWidth > 0) {
        if (filterCss !== 'none') this.ctx.filter = filterCss;
        drawSlotFrameToCanvas(this.ctx, img, img.naturalWidth, img.naturalHeight, w, h, effectiveSlot);
        if (filterCss !== 'none') this.ctx.filter = 'none';
        drawSlotTransitionOverlay(this.ctx, slot, t, w, h);
        renderCaptionsToContext(this.ctx, this.captions, t, w, h, slot.sourceType);
        this.hasDrawnFrame = true;
        return;
      }
      // Retain previous valid frame while photo decodes
      if (this.hasDrawnFrame) return;
    }

    if (slot.sourceType === 'video') {
      const repV = this.replacementVideos.get(slot.id);
      if (repV && repV.readyState >= 2 && repV.videoWidth > 0) {
        if (filterCss !== 'none') this.ctx.filter = filterCss;
        drawSlotFrameToCanvas(this.ctx, repV, repV.videoWidth, repV.videoHeight, w, h, effectiveSlot);
        if (filterCss !== 'none') this.ctx.filter = 'none';
        drawSlotTransitionOverlay(this.ctx, slot, t, w, h);
        renderCaptionsToContext(this.ctx, this.captions, t, w, h, slot.sourceType);
        this.hasDrawnFrame = true;
        return;
      }
      // Retain previous valid frame while replacement video finishes seeking
      if (this.hasDrawnFrame) return;
    }

    if (this.refVideo && this.refVideo.readyState >= 2 && this.refVideo.videoWidth > 0) {
      if (filterCss !== 'none') this.ctx.filter = filterCss;
      drawSlotFrameToCanvas(
        this.ctx,
        this.refVideo,
        this.refVideo.videoWidth,
        this.refVideo.videoHeight,
        w,
        h,
        effectiveSlot
      );
      if (filterCss !== 'none') this.ctx.filter = 'none';
      drawSlotTransitionOverlay(this.ctx, slot, t, w, h);
      renderCaptionsToContext(this.ctx, this.captions, t, w, h, slot.sourceType);
      this.hasDrawnFrame = true;
    }
  }
}
