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

export interface RemoteExploreTemplate {
  id: number;
  title: string;
  creator_name: string;
  tags: string;
  blueprint_json: string;
  before_video_url: string;
  after_video_url: string | null;
  source_url: string | null;
  uses_count: number;
  is_official: boolean;
  is_featured: boolean;
  created_at: string | null;
}

export type UnifiedExploreTemplate =
  | {
      kind: 'local';
      key: string;
      local: ExploreTemplateRecord;
    }
  | {
      kind: 'remote';
      key: string;
      remote: RemoteExploreTemplate;
      parsedBlueprint: ExploreTemplateRecord['blueprint'];
    };

function getApiBaseUrl(): string {
  return (
    (import.meta.env?.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ||
    'http://localhost:8000'
  );
}

/**
 * Packages the Before video, After MP4, and anonymized Template Blueprint.
 * Always saves locally to IndexedDB AND attempts to publish to the Neon/Cloudinary
 * backend at ${VITE_API_URL}/api/templates.
 */
export async function publishToExplore(
  params: PublishExploreParams
): Promise<{ record: ExploreTemplateRecord; syncedRemote: boolean }> {
  const blueprint: ExploreTemplateRecord['blueprint'] = {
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
  };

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
    blueprint,
  };

  await saveExploreTemplate(record);

  let syncedRemote = false;
  try {
    const form = new FormData();
    form.append('title', record.title);
    form.append('creator_name', record.creator);
    form.append('tags', params.aspect);
    form.append(
      'blueprint_json',
      JSON.stringify({
        duration: record.duration,
        aspect: record.aspect,
        ...blueprint,
      })
    );
    form.append('before_video', params.beforeFile, params.beforeFile.name || 'before.mp4');
    form.append('after_video', params.afterBlob, 'after.mp4');

    const res = await fetch(`${getApiBaseUrl()}/api/templates`, {
      method: 'POST',
      body: form,
    });
    syncedRemote = res.ok;
  } catch (err) {
    console.warn('[CUTSYNC Explore] Remote publish skipped (saved locally in IndexedDB):', err);
  }

  return { record, syncedRemote };
}

export async function listAllExploreTemplates(): Promise<UnifiedExploreTemplate[]> {
  const localRecords = await listExploreTemplates();
  const unified: UnifiedExploreTemplate[] = [];

  try {
    const res = await fetch(`${getApiBaseUrl()}/api/templates`);
    if (res.ok) {
      const data = (await res.json()) as { templates?: RemoteExploreTemplate[] };
      const remotes = Array.isArray(data.templates) ? data.templates : [];
      for (const remote of remotes) {
        let parsedBlueprint: ExploreTemplateRecord['blueprint'] = {
          slots: [],
          beats: {
            bpm: 0,
            beats: [],
            confidence: 0,
            energyEnvelope: [],
            source: 'none',
          },
          captions: [],
        };
        try {
          const parsed = JSON.parse(remote.blueprint_json) as Partial<
            ExploreTemplateRecord['blueprint']
          >;
          parsedBlueprint = {
            slots: Array.isArray(parsed.slots) ? parsed.slots : [],
            beats: parsed.beats ?? parsedBlueprint.beats,
            captions: Array.isArray(parsed.captions) ? parsed.captions : [],
          };
        } catch {
          // Keep default empty blueprint if malformed
        }
        unified.push({
          kind: 'remote',
          key: `remote_${remote.id}`,
          remote,
          parsedBlueprint,
        });
      }
    }
  } catch {
    // Offline or backend sleeping — still show local templates cleanly
  }

  for (const local of localRecords) {
    unified.push({
      kind: 'local',
      key: `local_${local.id}`,
      local,
    });
  }

  return unified;
}

export async function incrementRemoteTemplateUse(templateId: number): Promise<void> {
  try {
    await fetch(`${getApiBaseUrl()}/api/templates/${templateId}/use`, {
      method: 'POST',
    });
  } catch {
    // Non-blocking
  }
}

export { listExploreTemplates, deleteExploreTemplate, type ExploreTemplateRecord };
