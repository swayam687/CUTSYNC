import {
  saveExploreTemplate,
  listExploreTemplates,
  deleteExploreTemplate,
  type ExploreTemplateRecord,
} from '@/lib/storage';
import { createId } from '@/lib/utils';
import type { BeatAnalysis, CaptionItem, TimelineSlot } from '@/types/project';

export interface PublishExploreParams {
  title: string;
  creator: string;
  duration: number;
  aspect: string;
  beforeFile: File;
  afterBlob: Blob;
  slots: TimelineSlot[];
  beats: BeatAnalysis;
  captions: CaptionItem[];
}

/**
 * Packages the Before video, After MP4, and anonymized Template Blueprint
 * (never exposing unreplaced private raw files) and persists to IndexedDB
 * (explore_templates).
 */
export async function publishToExplore(
  params: PublishExploreParams
): Promise<ExploreTemplateRecord> {
  const record: ExploreTemplateRecord = {
    id: createId('tpl'),
    title: params.title.trim() || 'My CUTSYNC Edit',
    creator: params.creator.trim() || 'Creator',
    createdAt: Date.now(),
    duration: params.duration,
    bpm: params.beats.bpm,
    slotCount: params.slots.length,
    captionCount: params.captions.length,
    aspect: params.aspect,
    beforeBlob: params.beforeFile,
    afterBlob: params.afterBlob,
    blueprint: {
      slots: params.slots.map((s) => ({
        index: s.index,
        startTime: s.startTime,
        endTime: s.endTime,
        duration: s.duration,
        cropMode: s.cropMode,
        panX: s.panX,
        panY: s.panY,
        zoom: s.zoom,
        alignedToBeat: s.alignedToBeat,
      })),
      beats: params.beats,
      captions: params.captions.map(({ id: _id, ...rest }) => rest),
    },
  };

  await saveExploreTemplate(record);
  return record;
}

export { listExploreTemplates, deleteExploreTemplate, type ExploreTemplateRecord };
