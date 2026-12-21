import { create } from 'zustand';
import type {
  AppPhase,
  BeatAnalysis,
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

const MAX_HISTORY = 30;

interface HistorySnapshot {
  slots: TimelineSlot[];
}

interface ProjectStore {
  projectId: string;
  projectName: string;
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

  // Editable slots + selection
  slots: TimelineSlot[];
  selectedSlotId: string | null;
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
      Pick<TimelineSlot, 'cropMode' | 'panX' | 'panY' | 'zoom' | 'trimOffset' | 'shortClipMode'>
    >
  ) => void;
  moveCutBoundary: (boundaryIndex: number, nextTime: number, pushHistory?: boolean) => void;
  splitSlotAtTime: (time: number, rightThumbnailUrl?: string) => string | null;
  mergeSlotWithPrevious: (slotId: string) => void;
  snapshotHistory: () => void;

  addMediaLibraryAssets: (assets: MediaAsset[]) => void;
  removeMediaLibraryAsset: (assetId: string) => void;

  setCurrentTime: (t: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsMuted: (muted: boolean) => void;
  updateExportOptions: (patch: Partial<ExportOptions>) => void;

  undo: () => void;
  redo: () => void;
  saveToIndexedDB: () => Promise<void>;
  hydrateRestoredProject: (state: RestoredProjectState) => void;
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
  mediaLibrary: [],

  currentTime: 0,
  isPlaying: false,
  isMuted: false,

  exportOptions: {
    resolution: '1080p',
    aspect: '9:16',
    fps: 30,
    bitrateMbps: 10,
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
      phase: 'upload',
      referenceFile: file,
      referenceUrl: url,
      metadata,
      cutCache: null,
      beats: emptyBeatAnalysis(),
      slots: [],
      selectedSlotId: null,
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

    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }];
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

    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }];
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
    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }];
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
    const past = [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }];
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
      historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }],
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
            historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }],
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
      historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }],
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
      historyPast: [...prev.historyPast.slice(-(MAX_HISTORY - 1)), { slots: prev.slots }],
      historyFuture: [],
    });
  },

  addMediaLibraryAssets: (assets) =>
    set((s) => ({ mediaLibrary: [...assets, ...s.mediaLibrary] })),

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
      historyPast: prev.historyPast.slice(0, -1),
      historyFuture: [{ slots: prev.slots }, ...prev.historyFuture.slice(0, MAX_HISTORY - 1)],
    });
  },

  redo: () => {
    const prev = get();
    if (prev.historyFuture.length === 0) return;
    const next = prev.historyFuture[0];
    set({
      slots: next.slots,
      historyPast: [...prev.historyPast, { slots: prev.slots }],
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
      beats: restored.beats,
      currentTime: 0,
      isPlaying: false,
      historyPast: [],
      historyFuture: [],
      lastSavedAt: restored.updatedAt,
      analysisError: null,
    });
  },
}));
