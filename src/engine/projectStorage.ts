import {
  saveMediaBlob,
  loadMediaBlob,
  saveProjectRecord,
  listProjectRecords,
} from '@/lib/storage';
import type {
  BeatAnalysis,
  CaptionItem,
  CutSensitivity,
  SavedProjectRecord,
  TimelineSlot,
  VideoMetadata,
} from '@/types/project';

const ACTIVE_PROJECT_KEY = 'cutsync_active_project_id';

export interface SaveProjectPayload {
  projectId: string;
  projectName: string;
  referenceFile: File;
  customAudioFile: File | null;
  metadata: VideoMetadata;
  sensitivity: CutSensitivity;
  slots: TimelineSlot[];
  captions: CaptionItem[];
  beats: BeatAnalysis;
}

export interface RestoredProjectState {
  projectId: string;
  projectName: string;
  referenceFile: File;
  referenceUrl: string;
  customAudioFile: File | null;
  customAudioUrl: string | null;
  metadata: VideoMetadata;
  sensitivity: CutSensitivity;
  slots: TimelineSlot[];
  captions: CaptionItem[];
  beats: BeatAnalysis;
  updatedAt: number;
}

async function blobUrlToDataUrl(url: string): Promise<string | undefined> {
  if (!url) return undefined;
  if (url.startsWith('data:')) return url;
  if (!url.startsWith('blob:')) return undefined;
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Thumbnail encode failed'));
      reader.readAsDataURL(blob);
    });
  } catch {
    return undefined;
  }
}

export async function saveProjectToIndexedDB(
  payload: SaveProjectPayload
): Promise<number> {
  const refKey = `ref_${payload.projectId}`;
  await saveMediaBlob(refKey, payload.referenceFile, payload.referenceFile.name);

  let customAudioBlobKey: string | undefined;
  if (payload.customAudioFile) {
    customAudioBlobKey = `aud_${payload.projectId}`;
    await saveMediaBlob(
      customAudioBlobKey,
      payload.customAudioFile,
      payload.customAudioFile.name
    );
  }

  const persistedSlots: SavedProjectRecord['slots'] = [];
  for (const s of payload.slots) {
    let replacementBlobKey: string | undefined;
    if (s.replacementFile) {
      replacementBlobKey = `slot_${payload.projectId}_${s.id}`;
      await saveMediaBlob(replacementBlobKey, s.replacementFile, s.replacementFile.name);
    }

    const thumbnailDataUrl = await blobUrlToDataUrl(s.thumbnailUrl);

    persistedSlots.push({
      id: s.id,
      index: s.index,
      startTime: s.startTime,
      endTime: s.endTime,
      duration: s.duration,
      sourceType: s.sourceType,
      replacementName: s.replacementName,
      replacementDuration: s.replacementDuration,
      cropMode: s.cropMode,
      panX: s.panX,
      panY: s.panY,
      zoom: s.zoom,
      trimOffset: s.trimOffset,
      alignedToBeat: s.alignedToBeat,
      thumbnailDataUrl,
      replacementBlobKey,
    });
  }

  const updatedAt = Date.now();
  await saveProjectRecord({
    id: payload.projectId,
    name: payload.projectName,
    updatedAt,
    metadata: payload.metadata,
    sensitivity: payload.sensitivity,
    customAudioBlobKey,
    slots: persistedSlots,
    captions: payload.captions,
    beats: payload.beats,
  });

  try {
    localStorage.setItem(ACTIVE_PROJECT_KEY, payload.projectId);
  } catch {
    // Ignore storage quota errors on private browsing
  }

  return updatedAt;
}

export async function restoreLatestProjectFromIndexedDB(): Promise<RestoredProjectState | null> {
  try {
    const records = await listProjectRecords();
    if (!records.length) return null;

    let preferredId: string | null = null;
    try {
      preferredId = localStorage.getItem(ACTIVE_PROJECT_KEY);
    } catch {
      preferredId = null;
    }

    const record =
      (preferredId ? records.find((r) => r.id === preferredId) : undefined) ??
      records[0];

    const referenceFile = await loadMediaBlob(`ref_${record.id}`);
    if (!referenceFile) return null;

    const referenceUrl = URL.createObjectURL(referenceFile);

    let customAudioFile: File | null = null;
    let customAudioUrl: string | null = null;
    if (record.customAudioBlobKey) {
      customAudioFile = await loadMediaBlob(record.customAudioBlobKey);
      if (customAudioFile) {
        customAudioUrl = URL.createObjectURL(customAudioFile);
      }
    }

    const slots: TimelineSlot[] = [];
    for (const s of record.slots) {
      let replacementFile: File | undefined;
      let replacementUrl: string | undefined;

      if (s.replacementBlobKey) {
        const loaded = await loadMediaBlob(s.replacementBlobKey);
        if (loaded) {
          replacementFile = loaded;
          replacementUrl = URL.createObjectURL(loaded);
        }
      }

      slots.push({
        id: s.id,
        index: s.index,
        startTime: s.startTime,
        endTime: s.endTime,
        duration: s.duration,
        sourceType: replacementFile ? s.sourceType : 'original',
        replacementFile,
        replacementUrl,
        replacementName: replacementFile ? s.replacementName : undefined,
        replacementDuration: replacementFile ? s.replacementDuration : undefined,
        thumbnailUrl: s.thumbnailDataUrl ?? '',
        cropMode: s.cropMode,
        panX: s.panX,
        panY: s.panY,
        zoom: s.zoom,
        trimOffset: s.trimOffset,
        alignedToBeat: s.alignedToBeat,
      });
    }

    return {
      projectId: record.id,
      projectName: record.name,
      referenceFile,
      referenceUrl,
      customAudioFile,
      customAudioUrl,
      metadata: record.metadata,
      sensitivity: record.sensitivity,
      slots,
      captions: record.captions ?? [],
      beats: record.beats,
      updatedAt: record.updatedAt,
    };
  } catch (err) {
    console.warn('Could not restore project from IndexedDB:', err);
    return null;
  }
}
