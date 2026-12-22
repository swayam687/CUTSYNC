import { create } from 'zustand';
import type {
  AppPhase,
  BeatAnalysis,
  CaptionItem,
  CutSampleCache,
  CutSensitivity,
  ExportOptions,
  MediaAsset,
  TimelineSlot,
  VideoMetadata,
} from '@/types/project';
import { createId, clamp } from '@/lib/utils';
import { emptyBeatAnalysis } from '@/engine/beatDetector';
import { saveProjectToIndexedDB, type RestoredProjectState } from '@/engine/projectStorage';
import type { ExploreTemplateRecord } from '@/lib/storage';

const MAX_HISTORY = 30;

interface HistorySnapshot {
  slots: TimelineSlot[];
  captions: CaptionItem[];
}

interface ProjectStore {
  projectId: string;
  projectName: string;
  activeRemoteTemplateId: number | null;
  phase: AppPhase;

  // Reference video
  referenceFile: File | null;
  referenceUrl: string | null;
  metadata: VideoMetadata | null;

  // Optional custom audio track
  customAudioFile: File | null;
  customAudioUrl: string | null;

  // Analysis state
  sensitivity: CutSensitivity;
  cutCache: CutSampleCache | null;
  beats: BeatAnalysis;
  analysisProgress: number;
  analysisStatus: string;
  analysisError: string | null;

  // Editable slots + captions + selection
  slots: TimelineSlot[];
  selectedSlotId: string | null;
  captions: CaptionItem[];
  selectedCaptionId: string | null;
  mediaLibrary: MediaAsset[];

  // Playback state
  currentTime: number;
  isPlaying: boolean;
  isMuted: boolean;

  // Export options
  exportOptions: ExportOptions;

  // Undo/Redo
  historyPast: HistorySnapshot[];
  historyFuture: HistorySnapshot[];

  // Save state
  lastSavedAt: number | null;
  isSaving: boolean;

  // Actions
  setProjectName: (name: string) => void;
  setReferenceVideo: (file: File, url: string, metadata: VideoMetadata) => void;
  clearProject: () => void;
  setPhase: (phase: AppPhase) => void;
  setAnalysisProgress: (pct: number, status: string) => void;
  setAnalysisError: (err: string | null) => void;
  setSensitivity: (sensitivity: CutSensitivity) => void;
  setCutCache: (cache: CutSampleCache | null) => void;
  setBeats: (beats: BeatAnalysis) => void;
  setCustomAudio: (file: File, url: string, beats: BeatAnalysis) => void;
  clearCustomAudio: () => void;
  setSlots: (slots: TimelineSlot[], resetHistory?: boolean) => void;
  selectSlot: (id: string | null) => void;

  replaceSlotWithAsset: (
    slotId: string,
    file: File,
    kind: 'video' | 'photo',
    duration?: number,
    thumbnailUrl?: string
  ) => void;
  replaceSlotFromLibrary: (slotId: string, assetId: string) => void;
  keepOriginalSlot: (slotId: string) => void;
  updateSlotTransform: (
    slotId: string,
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
  moveCutBoundary: (boundaryIndex: number, nextTime: number, pushHistory?: boolean) => void;
  splitSlotAtTime: (time: number, rightThumbnailUrl?: string) => string | null;
  mergeSlotWithPrevious: (slotId: string) => void;
  deleteRange: (
    startTime: number,
    endTime: number,
    opts?: { cutAudio?: boolean; nextAudioFile?: File; nextAudioUrl?: string }
  ) => boolean;
  snapshotHistory: () => void;

  addMediaLibraryAssets: (assets: MediaAsset[]) => void;
  removeMediaLibraryAsset: (assetId: string) => void;

  // Captions
  setCaptions: (captions: CaptionItem[]) => void;
  addCaption: (partial?: Partial<Omit<CaptionItem, 'id'>>) => string;
  updateCaption: (id: string, patch: Partial<Omit<CaptionItem, 'id'>>, pushHistory?: boolean) => void;
  applyStyleToAllCaptions: (sourceId: string) => void;
  deleteCaption: (id: string) => void;
  selectCaption: (id: string | null) => void;

  setCurrentTime: (t: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsMuted: (muted: boolean) => void;
  updateExportOptions: (patch: Partial<ExportOptions>) => void;

  undo: () => void;
  redo: () => void;
  saveToIndexedDB: () => Promise<void>;
  hydrateRestoredProject: (state: RestoredProjectState) => void;
  loadTemplateFromExplore: (template: ExploreTemplateRecord) => void;
}

function revokeSlotThumbnails(slots: TimelineSlot[]) {
  for (const s of slots) {
    if (s.thumbnailUrl && s.thumbnailUrl.startsWith('blob:')) {
      URL.revokeObjectURL(s.thumbnailUrl);
    }
  }
}

export const useProjectStore = create<ProjectStore>((set, get) => ({
  projectId: createId('proj'),
  projectName: 'Untitled Reel',
  activeRemoteTemplateId: null,
  phase: 'upload',

  referenceFile: null,
  referenceUrl: null,
  metadata: null,

  customAudioFile: null,
  customAudioUrl: null,

  sensitivity: 'medium',
  cutCache: null,
  beats: emptyBeatAnalysis(),
  analysisProgress: 0,
  analysisStatus: '',
  analysisError: null,

  slots: [],
  selectedSlotId: null,
  captions: [],
  selectedCaptionId: null,
  mediaLibrary: [],

  currentTime: 0,
  isPlaying: false,
  isMuted: false,

  exportOptions: {
    qualityPreset: 'instagram-best',
    resolution: '1080p',
    aspect: '9:16',
    fps: 30,
    bitrateMbps: 14,
    includeAudio: true,
  },

  historyPast: [],
  historyFuture: [],

  lastSavedAt: null,
  isSaving: false,

  setProjectName: (projectName) => set({ projectName }),

  setReferenceVideo: (file, url, metadata) => {
    const prev = get();
    if (prev.referenceUrl && prev.referenceUrl.startsWith('blob:')) {
      URL.revokeObjectURL(prev.referenceUrl);
    }
    revokeSlotThumbnails(prev.slots);

    const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Untitled Reel';
    set({
      projectId: createId('proj'),
      projectName: baseName,
      activeRemoteTemplateId: null,
      phase: 'upload',
      referenceFile: file,
      referenceUrl: url,
      metadata,
      cutCache: null,
      beats: emptyBeatAnalysis(),
      slots: [],
      selectedSlotId: null,
      captions: [],
      selectedCaptionId: null,
      currentTime: 0,
      isPlaying: false,
      analysisProgress: 0,
      analysisStatus: '',
      analysisError: null,
      historyPast: [],
      historyFuture: [],
      lastSavedAt: null,
    });
  },

  clearProject: () => {
    const prev = get();
    if (prev.referenceUrl?.startsWith('blob:')) URL.revokeObjectURL(prev.referenceUrl);
    if (prev.customAudioUrl?.startsWith('blob:')) URL.revokeObjectURL(prev.customAudioUrl);
    revokeSlotThumbnails(prev.slots);
    for (const a of prev.mediaLibrary) {
      if (a.url.startsWith('blob:')) URL.revokeObjectURL(a.url);
      if (a.thumbnailUrl?.startsWith('blob:')) URL.revokeObjectURL(a.thumbnailUrl);
    }

    set({
      projectId: createId('proj'),
      projectName: 'Untitled Reel',
      activeRemoteTemplateId: null,
      phase: 'upload',
      referenceFile: null,
      referenceUrl: null,
      metadata: null,
      customAudioFile: null,
      customAudioUrl: null,
      cutCache: null,
      beats: emptyBeatAnalysis(),
      slots: [],
      selectedSlotId: null,
      mediaLibrary: [],
      currentTime: 0,
      isPlaying: false,
      analysisProgress: 0,
      analysisStatus: '',
      analysisError: null,
      historyPast: [],
      historyFuture: [],
      lastSavedAt: null,
    });
  },

  setPhase: (phase) => set({ phase }),
  setAnalysisProgress: (analysisProgress, analysisStatus) =>
    set({ analysisProgress, analysisStatus }),
  setAnalysisError: (analysisError) => set({ analysisError }),
  setSensitivity: (sensitivity) => set({ sensitivity }),
  setCutCache: (cutCache) => set({ cutCache }),
  setBeats: (beats) => set({ beats }),

  setCustomAudio: (file, url, beats) => {
    const prev = get();
    if (prev.customAudioUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(prev.customAudioUrl);
    }
    const updatedSlots = prev.slots.map((slot) => ({
      ...slot,
      alignedToBeat: beats.beats.some((b) => Math.abs(b - slot.startTime) <= 0.14),
    }));
    set({
      customAudioFile: file,
      customAudioUrl: url,
      beats,
      slots: updatedSlots,
    });
  },

  clearCustomAudio: () => {
    const prev = get();
    if (prev.customAudioUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(prev.customAudioUrl);
    }
    set({
      customAudioFile: null,
      customAudioUrl: null,
      beats: emptyBeatAnalysis(),
    });
  },

  setSlots: (slots, resetHistory = false) => {
    const prev = get();
    // Preserve matching slot thumbnails? Cleanly revoke old ones replaced by new generation
    if (resetHistory) {
      revokeSlotThumbnails(prev.slots);
    }
    const selectedSlotId =
      prev.selectedSlotId && slots.some((s) => s.id === prev.selectedSlotId)
        ? prev.selectedSlotId
        : slots[0]?.id ?? null;
    set({
      slots,
      selectedSlotId,
      ...(resetHistory ? { historyPast: [], historyFuture: [] } : {}),
    });
  },

  selectSlot: (selectedSlotId) => set({ selectedSlotId }),

  replaceSlotWithAsset: (slotId, file, kind, duration, thumbnailUrl) => {
    const prev = get();
    const assetUrl = URL.createObjectURL(file);

    // Ensure it also appears in media library if not already there
    const existsInLib = prev.mediaLibrary.some(
      (a) => a.name === file.name && a.size === file.size
    );
    const nextLibrary = existsInLib
      ? prev.mediaLibrary
      : [
          {
            id: createId('asset'),
            name: file.name,
            kind,
            file,
            url: assetUrl,
            size: file.size,
            duration,
            thumbnailUrl: thumbnailUrl ?? (kind === 'photo' ? assetUrl : undefined),
          },
          ...prev.mediaLibrary,
        ];

    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }];
    const nextSlots = prev.slots.map((slot) => {
      if (slot.id !== slotId) return slot;
      return {
        ...slot,
        sourceType: kind,
        replacementFile: file,
        replacementUrl: assetUrl,
        replacementName: file.name,
        replacementDuration: duration,
        cropMode: 'fill' as const,
        panX: 0,
        panY: 0,
        zoom: 1,
        trimOffset: 0,
        shortClipMode: 'freeze' as const,
      };
    });

    set({
      slots: nextSlots,
      mediaLibrary: nextLibrary,
      selectedSlotId: slotId,
      historyPast: past,
      historyFuture: [],
    });
  },

  replaceSlotFromLibrary: (slotId, assetId) => {
    const prev = get();
    const asset = prev.mediaLibrary.find((a) => a.id === assetId);
    if (!asset || asset.kind === 'audio') return;

    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }];
    const nextSlots = prev.slots.map((slot) => {
      if (slot.id !== slotId) return slot;
      return {
        ...slot,
        sourceType: asset.kind as 'video' | 'photo',
        replacementFile: asset.file,
        replacementUrl: asset.url,
        replacementName: asset.name,
        replacementDuration: asset.duration,
        cropMode: 'fill' as const,
        panX: 0,
        panY: 0,
        zoom: 1,
        trimOffset: 0,
      };
    });

    set({
      slots: nextSlots,
      selectedSlotId: slotId,
      historyPast: past,
      historyFuture: [],
    });
  },

  keepOriginalSlot: (slotId) => {
    const prev = get();
    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }];
    const nextSlots = prev.slots.map((slot) => {
      if (slot.id !== slotId) return slot;
      return {
        ...slot,
        sourceType: 'original' as const,
        replacementFile: undefined,
        replacementUrl: undefined,
        replacementName: undefined,
        replacementDuration: undefined,
        cropMode: 'fill' as const,
        panX: 0,
        panY: 0,
        zoom: 1,
        trimOffset: 0,
      };
    });
    set({
      slots: nextSlots,
      historyPast: past,
      historyFuture: [],
    });
  },

  updateSlotTransform: (slotId, patch) => {
    const prev = get();
    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }];
    const nextSlots = prev.slots.map((slot) => {
      if (slot.id !== slotId) return slot;
      return {
        ...slot,
        ...patch,
        panX: patch.panX !== undefined ? clamp(patch.panX, -1, 1) : slot.panX,
        panY: patch.panY !== undefined ? clamp(patch.panY, -1, 1) : slot.panY,
        zoom: patch.zoom !== undefined ? clamp(patch.zoom, 1, 3) : slot.zoom,
        trimOffset:
          patch.trimOffset !== undefined ? Math.max(0, patch.trimOffset) : slot.trimOffset,
      };
    });
    set({
      slots: nextSlots,
      historyPast: past,
      historyFuture: [],
    });
  },

  snapshotHistory: () => {
    const prev = get();
    set({
      historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }],
      historyFuture: [],
    });
  },

  moveCutBoundary: (boundaryIndex, nextTime, pushHistory = false) => {
    const prev = get();
    if (boundaryIndex < 0 || boundaryIndex >= prev.slots.length - 1) return;

    const left = prev.slots[boundaryIndex];
    const right = prev.slots[boundaryIndex + 1];
    const minDuration = 0.2;
    const minTime = left.startTime + minDuration;
    const maxTime = right.endTime - minDuration;
    if (maxTime <= minTime) return;

    // Optional light snap to nearest beat marker within 0.08s
    let targetTime = clamp(nextTime, minTime, maxTime);
    const nearestBeat = prev.beats.beats.find((b) => Math.abs(b - targetTime) <= 0.08);
    if (nearestBeat !== undefined && nearestBeat >= minTime && nearestBeat <= maxTime) {
      targetTime = nearestBeat;
    }

    const rounded = Number(targetTime.toFixed(3));
    const nextSlots = prev.slots.map((slot, idx) => {
      if (idx === boundaryIndex) {
        return {
          ...slot,
          endTime: rounded,
          duration: Number((rounded - slot.startTime).toFixed(3)),
        };
      }
      if (idx === boundaryIndex + 1) {
        return {
          ...slot,
          startTime: rounded,
          duration: Number((slot.endTime - rounded).toFixed(3)),
          alignedToBeat: prev.beats.beats.some((b) => Math.abs(b - rounded) <= 0.14),
        };
      }
      return slot;
    });

    set({
      slots: nextSlots,
      ...(pushHistory
        ? {
            historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }],
            historyFuture: [],
          }
        : {}),
    });
  },

  splitSlotAtTime: (time, rightThumbnailUrl) => {
    const prev = get();
    const minDuration = 0.2;
    const idx = prev.slots.findIndex((s) => time > s.startTime && time < s.endTime);
    if (idx === -1) return null;

    const target = prev.slots[idx];
    const cutTime = Number(time.toFixed(3));
    if (cutTime - target.startTime < minDuration || target.endTime - cutTime < minDuration) {
      return null;
    }

    const leftSlot: TimelineSlot = {
      ...target,
      endTime: cutTime,
      duration: Number((cutTime - target.startTime).toFixed(3)),
    };

    const newSlotId = createId('slot');
    const rightSlot: TimelineSlot = {
      id: newSlotId,
      index: idx + 1,
      startTime: cutTime,
      endTime: target.endTime,
      duration: Number((target.endTime - cutTime).toFixed(3)),
      sourceType: 'original',
      thumbnailUrl: rightThumbnailUrl || target.thumbnailUrl,
      cropMode: 'fill',
      panX: 0,
      panY: 0,
      zoom: 1,
      trimOffset: 0,
      alignedToBeat: prev.beats.beats.some((b) => Math.abs(b - cutTime) <= 0.14),
    };

    const nextSlots = [
      ...prev.slots.slice(0, idx),
      leftSlot,
      rightSlot,
      ...prev.slots.slice(idx + 1),
    ].map((s, i) => ({ ...s, index: i }));

    set({
      slots: nextSlots,
      selectedSlotId: newSlotId,
      historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }],
      historyFuture: [],
    });

    return newSlotId;
  },

  mergeSlotWithPrevious: (slotId) => {
    const prev = get();
    const idx = prev.slots.findIndex((s) => s.id === slotId);
    if (idx <= 0) return;

    const left = prev.slots[idx - 1];
    const right = prev.slots[idx];

    const merged: TimelineSlot = {
      ...left,
      endTime: right.endTime,
      duration: Number((right.endTime - left.startTime).toFixed(3)),
    };

    const nextSlots = [
      ...prev.slots.slice(0, idx - 1),
      merged,
      ...prev.slots.slice(idx + 1),
    ].map((s, i) => ({ ...s, index: i }));

    set({
      slots: nextSlots,
      selectedSlotId: merged.id,
      historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots, captions: prev.captions }],
      historyFuture: [],
    });
  },

  deleteRange: (rawStart, rawEnd, opts) => {
    const prev = get();
    const totalDuration =
      prev.slots.length > 0
        ? prev.slots[prev.slots.length - 1].endTime
        : prev.metadata?.duration ?? 0;
    if (totalDuration <= 0.4) return false;

    const startTime = Number(clamp(Math.min(rawStart, rawEnd), 0, totalDuration).toFixed(3));
    const endTime = Number(clamp(Math.max(rawStart, rawEnd), 0, totalDuration).toFixed(3));
    const removed = Number((endTime - startTime).toFixed(3));
    if (removed < 0.1 || totalDuration - removed < 0.25) return false;

    const cutAudio = opts?.cutAudio ?? true;

    if (!cutAudio) {
      const kept = prev.slots.filter(
        (s) => !(s.startTime >= startTime - 0.02 && s.endTime <= endTime + 0.02)
      );
      if (kept.length === 0 || kept.length === prev.slots.length) return false;

      const stitched: TimelineSlot[] = kept.map((s, i) => {
        const nextStart = i === 0 ? 0 : kept[i - 1].endTime;
        const nextEnd = i === kept.length - 1 ? totalDuration : s.endTime;
        return {
          ...s,
          index: i,
          startTime: Number(nextStart.toFixed(3)),
          endTime: Number(nextEnd.toFixed(3)),
          duration: Math.max(0.1, Number((nextEnd - nextStart).toFixed(3))),
        };
      });

      set({
        slots: stitched,
        selectedSlotId: stitched[0]?.id ?? null,
        historyPast: [
          ...prev.historyPast.slice(-(MAX_HISTORY - 1)),
          { slots: prev.slots, captions: prev.captions },
        ],
        historyFuture: [],
      });
      return true;
    }

    // Ripple delete: trim/remove slots overlapping [startTime, endTime] and shift later slots left
    const nextSlots: TimelineSlot[] = [];
    for (const slot of prev.slots) {
      const origSourceStart = slot.sourceStartTime ?? slot.startTime;

      if (slot.endTime <= startTime + 0.005) {
        nextSlots.push({ ...slot, sourceStartTime: origSourceStart });
      } else if (slot.startTime >= endTime - 0.005) {
        const newStart = Math.max(0, Number((slot.startTime - removed).toFixed(3)));
        const newEnd = Math.max(newStart + 0.05, Number((slot.endTime - removed).toFixed(3)));
        nextSlots.push({
          ...slot,
          startTime: newStart,
          endTime: newEnd,
          duration: Number((newEnd - newStart).toFixed(3)),
          sourceStartTime: origSourceStart,
        });
      } else {
        if (slot.startTime < startTime - 0.05) {
          const headEnd = Number(startTime.toFixed(3));
          nextSlots.push({
            ...slot,
            endTime: headEnd,
            duration: Number((headEnd - slot.startTime).toFixed(3)),
            sourceStartTime: origSourceStart,
          });
        }
        if (slot.endTime > endTime + 0.05) {
          const tailOffset = Number((endTime - slot.startTime).toFixed(3));
          const newStart = Number(startTime.toFixed(3));
          const newEnd = Number((slot.endTime - removed).toFixed(3));
          const tailId = slot.startTime < startTime - 0.05 ? createId('slot') : slot.id;
          nextSlots.push({
            ...slot,
            id: tailId,
            startTime: newStart,
            endTime: newEnd,
            duration: Math.max(0.05, Number((newEnd - newStart).toFixed(3))),
            sourceStartTime: Number((origSourceStart + tailOffset).toFixed(3)),
            trimOffset:
              slot.sourceType === 'video'
                ? Number((slot.trimOffset + tailOffset).toFixed(3))
                : slot.trimOffset,
          });
        }
      }
    }

    if (nextSlots.length === 0) return false;

    const normalizedSlots = nextSlots.map((s, i) => ({ ...s, index: i }));
    const nextDuration = normalizedSlots[normalizedSlots.length - 1].endTime;

    const nextBeatsList = prev.beats.beats
      .filter((b) => b < startTime || b > endTime)
      .map((b) => (b > endTime ? Number((b - removed).toFixed(3)) : b));

    const nextCaptions: CaptionItem[] = [];
    for (const c of prev.captions) {
      if (c.endTime <= startTime) {
        nextCaptions.push(c);
      } else if (c.startTime >= endTime) {
        nextCaptions.push({
          ...c,
          startTime: Math.max(0, Number((c.startTime - removed).toFixed(3))),
          endTime: Math.max(0.1, Number((c.endTime - removed).toFixed(3))),
        });
      } else {
        const s = Math.min(c.startTime, startTime);
        const e = c.endTime > endTime ? c.endTime - removed : startTime;
        if (e - s >= 0.15) {
          nextCaptions.push({
            ...c,
            startTime: Number(s.toFixed(3)),
            endTime: Number(e.toFixed(3)),
          });
        }
      }
    }

    set({
      slots: normalizedSlots,
      captions: nextCaptions,
      beats: {
        ...prev.beats,
        beats: nextBeatsList,
        ...(opts?.nextAudioFile ? { source: 'custom' as const } : {}),
      },
      metadata: prev.metadata
        ? { ...prev.metadata, duration: nextDuration }
        : prev.metadata,
      ...(opts?.nextAudioFile && opts?.nextAudioUrl
        ? {
            customAudioFile: opts.nextAudioFile,
            customAudioUrl: opts.nextAudioUrl,
          }
        : {}),
      selectedSlotId: normalizedSlots[0]?.id ?? null,
      currentTime: Math.min(prev.currentTime, Math.max(0, nextDuration - 0.05)),
      historyPast: [
        ...prev.historyPast.slice(-(MAX_HISTORY - 1)),
        { slots: prev.slots, captions: prev.captions },
      ],
      historyFuture: [],
    });

    return true;
  },

  addMediaLibraryAssets: (assets) =>
    set((s) => ({ mediaLibrary: [...assets, ...s.mediaLibrary] })),

  setCaptions: (captions) =>
    set({
      captions,
      selectedCaptionId: captions[0]?.id ?? null,
    }),

  addCaption: (partial) => {
    const prev = get();
    const duration = prev.metadata?.duration ?? 10;
    const start = clamp(partial?.startTime ?? prev.currentTime, 0, Math.max(0, duration - 0.3));
    const end = clamp(partial?.endTime ?? start + 2.5, start + 0.3, Math.max(start + 0.3, duration));
    const id = createId('cap');
    const fontPreset = partial?.fontPreset ?? 'handwritten';
    const defaultSize = fontPreset === 'handwritten' ? 125 : 110;
    const item: CaptionItem = {
      id,
      text: partial?.text ?? 'your caption here',
      startTime: Number(start.toFixed(2)),
      endTime: Number(end.toFixed(2)),
      fontPreset,
      color: partial?.color ?? '#FFFFFF',
      bgStyle: partial?.bgStyle ?? 'shadow',
      fontSize: partial?.fontSize ?? defaultSize,
      x: partial?.x ?? 0.5,
      y: partial?.y ?? 0.5,
      rotation: partial?.rotation ?? -2,
      animation: partial?.animation ?? 'word-reveal',
    };
    set({
      captions: [...prev.captions, item],
      selectedCaptionId: id,
      historyPast: [
        ...prev.historyPast.slice(-(MAX_HISTORY - 1)),
        { slots: prev.slots, captions: prev.captions },
      ],
      historyFuture: [],
    });
    return id;
  },

  updateCaption: (id, patch, pushHistory = false) => {
    const prev = get();
    const nextCaptions = prev.captions.map((c) => {
      if (c.id !== id) return c;
      const merged = { ...c, ...patch };
      return {
        ...merged,
        fontSize: clamp(merged.fontSize, 48, 240),
        x: clamp(merged.x, 0.05, 0.95),
        y: clamp(merged.y, 0.05, 0.95),
        rotation: clamp(merged.rotation, -15, 15),
        startTime: Math.max(0, Number(merged.startTime.toFixed(2))),
        endTime: Math.max(merged.startTime + 0.2, Number(merged.endTime.toFixed(2))),
      };
    });
    set({
      captions: nextCaptions,
      ...(pushHistory
        ? {
            historyPast: [
              ...prev.historyPast.slice(-(MAX_HISTORY - 1)),
              { slots: prev.slots, captions: prev.captions },
            ],
            historyFuture: [],
          }
        : {}),
    });
  },

  applyStyleToAllCaptions: (sourceId) => {
    const prev = get();
    const src = prev.captions.find((c) => c.id === sourceId);
    if (!src) return;
    set({
      captions: prev.captions.map((c) => ({
        ...c,
        fontPreset: src.fontPreset,
        color: src.color,
        bgStyle: src.bgStyle,
        fontSize: src.fontSize,
        rotation: src.rotation,
        animation: src.animation,
        onlyOnReplaced: src.onlyOnReplaced,
      })),
      historyPast: [
        ...prev.historyPast.slice(-(MAX_HISTORY - 1)),
        { slots: prev.slots, captions: prev.captions },
      ],
      historyFuture: [],
    });
  },

  deleteCaption: (id) => {
    const prev = get();
    const next = prev.captions.filter((c) => c.id !== id);
    set({
      captions: next,
      selectedCaptionId: prev.selectedCaptionId === id ? next[0]?.id ?? null : prev.selectedCaptionId,
      historyPast: [
        ...prev.historyPast.slice(-(MAX_HISTORY - 1)),
        { slots: prev.slots, captions: prev.captions },
      ],
      historyFuture: [],
    });
  },

  selectCaption: (selectedCaptionId) => set({ selectedCaptionId }),

  removeMediaLibraryAsset: (assetId) => {
    const prev = get();
    const asset = prev.mediaLibrary.find((a) => a.id === assetId);
    if (!asset) return;
    // Keep URL alive if still referenced by any slot
    const stillUsed = prev.slots.some((s) => s.replacementUrl === asset.url);
    if (!stillUsed && asset.url.startsWith('blob:')) {
      URL.revokeObjectURL(asset.url);
    }
    set({
      mediaLibrary: prev.mediaLibrary.filter((a) => a.id !== assetId),
    });
  },

  setCurrentTime: (currentTime) => set({ currentTime }),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setIsMuted: (isMuted) => set({ isMuted }),
  updateExportOptions: (patch) =>
    set((s) => ({ exportOptions: { ...s.exportOptions, ...patch } })),

  undo: () => {
    const prev = get();
    if (prev.historyPast.length === 0) return;
    const last = prev.historyPast[prev.historyPast.length - 1];
    set({
      slots: last.slots,
      captions: last.captions,
      historyPast: prev.historyPast.slice(0, -1),
      historyFuture: [
        { slots: prev.slots, captions: prev.captions },
        ...prev.historyFuture.slice(0, MAX_HISTORY - 1),
      ],
    });
  },

  redo: () => {
    const prev = get();
    if (prev.historyFuture.length === 0) return;
    const next = prev.historyFuture[0];
    set({
      slots: next.slots,
      captions: next.captions,
      historyPast: [...prev.historyPast, { slots: prev.slots, captions: prev.captions }],
      historyFuture: prev.historyFuture.slice(1),
    });
  },

  saveToIndexedDB: async () => {
    const state = get();
    if (!state.metadata || !state.referenceFile) return;
    set({ isSaving: true });
    try {
      const updatedAt = await saveProjectToIndexedDB({
        projectId: state.projectId,
        projectName: state.projectName,
        referenceFile: state.referenceFile,
        customAudioFile: state.customAudioFile,
        metadata: state.metadata,
        sensitivity: state.sensitivity,
        slots: state.slots,
        captions: state.captions,
        beats: state.beats,
      });
      set({ lastSavedAt: updatedAt, isSaving: false });
    } catch (err) {
      console.error('Failed to save project to IndexedDB:', err);
      set({ isSaving: false });
    }
  },

  hydrateRestoredProject: (restored) => {
    set({
      projectId: restored.projectId,
      projectName: restored.projectName,
      phase: restored.slots.length > 0 ? 'studio' : 'upload',
      referenceFile: restored.referenceFile,
      referenceUrl: restored.referenceUrl,
      customAudioFile: restored.customAudioFile,
      customAudioUrl: restored.customAudioUrl,
      metadata: restored.metadata,
      sensitivity: restored.sensitivity,
      slots: restored.slots,
      selectedSlotId: restored.slots[0]?.id ?? null,
      captions: restored.captions ?? [],
      selectedCaptionId: restored.captions?.[0]?.id ?? null,
      beats: restored.beats,
      currentTime: 0,
      isPlaying: false,
      historyPast: [],
      historyFuture: [],
      lastSavedAt: restored.updatedAt,
      analysisError: null,
    });
  },

  loadTemplateFromExplore: (template) => {
    const prev = get();
    if (prev.referenceUrl?.startsWith('blob:')) URL.revokeObjectURL(prev.referenceUrl);
    if (prev.customAudioUrl?.startsWith('blob:')) URL.revokeObjectURL(prev.customAudioUrl);
    revokeSlotThumbnails(prev.slots);

    const file = new File(
      [template.beforeBlob],
      `${template.title.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'template'}.mp4`,
      { type: template.beforeBlob.type || 'video/mp4' }
    );
    const url = URL.createObjectURL(file);

    const clonedSlots: TimelineSlot[] = template.blueprint.slots.map((s) => ({
      id: createId('slot'),
      index: s.index,
      startTime: s.startTime,
      endTime: s.endTime,
      duration: s.duration,
      sourceType: 'original',
      thumbnailUrl: '',
      cropMode: s.cropMode,
      panX: s.panX,
      panY: s.panY,
      zoom: s.zoom,
      trimOffset: 0,
      alignedToBeat: s.alignedToBeat,
    }));

    const clonedCaptions: CaptionItem[] = template.blueprint.captions.map((c) => ({
      ...c,
      id: createId('cap'),
    }));

    const isVertical = template.aspect === '9:16' || template.aspect === '4:5';
    const meta: VideoMetadata = {
      name: file.name,
      size: file.size,
      type: file.type,
      duration: template.duration,
      width: isVertical ? 1080 : 1920,
      height: isVertical ? 1920 : 1080,
      aspectRatioLabel: template.aspect === 'source' ? 'Source' : template.aspect,
      hasAudio: template.blueprint.beats.source !== 'none',
    };

    const remoteMatch = template.id.startsWith('remote_')
      ? Number(template.id.replace('remote_', ''))
      : NaN;
    const activeRemoteTemplateId = Number.isFinite(remoteMatch) ? remoteMatch : null;

    set({
      projectId: createId('proj'),
      projectName: `${template.title} (Remix)`,
      activeRemoteTemplateId,
      phase: 'studio', // Jump straight into Editor — NO loading/analysis screen!
      referenceFile: file,
      referenceUrl: url,
      customAudioFile: null,
      customAudioUrl: null,
      metadata: meta,
      slots: clonedSlots,
      selectedSlotId: clonedSlots[0]?.id ?? null,
      captions: clonedCaptions,
      selectedCaptionId: clonedCaptions[0]?.id ?? null,
      beats: template.blueprint.beats,
      currentTime: 0,
      isPlaying: false,
      historyPast: [],
      historyFuture: [],
      analysisError: null,
    });
  },
}));
