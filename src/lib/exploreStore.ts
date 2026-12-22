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
 * Retries a fetch request on transient network drops (ERR_NETWORK_CHANGED,
 * ERR_INTERNET_DISCONNECTED) or Render cold-start 502/503/504 responses.
 */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 3
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, init);
      if ([502, 503, 504].includes(res.status) && attempt < attempts) {
        await new Promise((r) => setTimeout(r, attempt * 2000));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < attempts) {
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network error during upload.');
}

let isAutoSyncing = false;

/**
 * Automatically uploads any Local-only templates stuck in IndexedDB to Neon + Cloudinary
 * (runs silently on app load, when internet reconnects, and when opening Explore).
 */
export async function autoSyncPendingLocalTemplates(): Promise<number> {
  if (isAutoSyncing) return 0;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  isAutoSyncing = true;
  let syncedCount = 0;
  try {
    const locals = await listExploreTemplates();
    for (const local of locals) {
      const res = await syncLocalTemplateToCloud(local);
      if (res.synced) {
        syncedCount += 1;
      }
    }
  } finally {
    isAutoSyncing = false;
  }
  return syncedCount;
}

/**
 * Packages the Before video, After MP4, and anonymized Template Blueprint.
 * Uploads to the shared Neon/Cloudinary backend FIRST so all devices see it.
 * Falls back to local IndexedDB ONLY if the cloud upload fails, and returns
 * the exact error message so the UI can explain why.
 */
export async function publishToExplore(
  params: PublishExploreParams
): Promise<{ record: ExploreTemplateRecord; syncedRemote: boolean; error?: string }> {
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

  let syncedRemote = false;
  let errorMsg: string | undefined;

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

    const res = await fetchWithRetry(`${getApiBaseUrl()}/api/templates`, {
      method: 'POST',
      body: form,
    });
    if (res.ok) {
      syncedRemote = true;
    } else {
      try {
        const errData = (await res.json()) as { detail?: string; error?: string };
        errorMsg = errData.detail || errData.error || `Server error (${res.status})`;
      } catch {
        errorMsg = `Server error (${res.status})`;
      }
      console.warn('[CUTSYNC Explore] Cloud publish failed:', errorMsg);
    }
  } catch (err) {
    errorMsg =
      err instanceof Error ? err.message : 'Network error — could not reach backend server.';
    console.warn('[CUTSYNC Explore] Remote publish failed (saving locally in IndexedDB):', err);
  }

  // Only keep a local IndexedDB copy when cloud sync failed (prevents duplicates!)
  if (!syncedRemote) {
    await saveExploreTemplate(record);
  }

  return { record, syncedRemote, error: errorMsg };
}

/**
 * Retries uploading a previously Local-only template to the shared Cloud backend.
 * On success, removes the duplicate local IndexedDB copy.
 */
export async function syncLocalTemplateToCloud(
  record: ExploreTemplateRecord
): Promise<{ synced: boolean; error?: string }> {
  try {
    const form = new FormData();
    form.append('title', record.title);
    form.append('creator_name', record.creator);
    form.append('tags', record.aspect);
    form.append(
      'blueprint_json',
      JSON.stringify({
        duration: record.duration,
        aspect: record.aspect,
        ...record.blueprint,
      })
    );
    const beforeExt = record.beforeBlob.type.startsWith('audio/') ? 'wav' : 'mp4';
    form.append('before_video', record.beforeBlob, `before.${beforeExt}`);
    form.append('after_video', record.afterBlob, 'after.mp4');

    const res = await fetchWithRetry(`${getApiBaseUrl()}/api/templates`, {
      method: 'POST',
      body: form,
    });

    if (!res.ok) {
      let msg = `Server error (${res.status})`;
      try {
        const data = (await res.json()) as { detail?: string; error?: string };
        msg = data.detail || data.error || msg;
      } catch {
        // keep default
      }
      return { synced: false, error: msg };
    }

    await deleteExploreTemplate(record.id);
    return { synced: true };
  } catch (err) {
    return {
      synced: false,
      error: err instanceof Error ? err.message : 'Could not reach backend server.',
    };
  }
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

export async function attachAfterVideoToTemplate(
  templateId: number,
  afterBlob: Blob
): Promise<{ updated: boolean; after_video_url?: string }> {
  try {
    const form = new FormData();
    form.append('after_video', afterBlob, 'after.mp4');
    const res = await fetchWithRetry(`${getApiBaseUrl()}/api/templates/${templateId}/after`, {
      method: 'PATCH',
      body: form,
    });
    if (!res.ok) return { updated: false };
    return (await res.json()) as { updated: boolean; after_video_url?: string };
  } catch {
    return { updated: false };
  }
}

export async function deleteRemoteTemplate(
  templateId: number,
  adminSecret: string
): Promise<boolean> {
  const res = await fetch(`${getApiBaseUrl()}/api/templates/${templateId}`, {
    method: 'DELETE',
    headers: { 'X-Admin-Secret': adminSecret },
  });
  return res.ok;
}

export async function publishOfficialTemplate(params: {
  adminSecret: string;
  title: string;
  creator: string;
  tags: string;
  sourceUrl?: string;
  isFeatured: boolean;
  beforeFile: File;
  blueprint: ExploreTemplateRecord['blueprint'] & { duration: number; aspect: string };
}): Promise<RemoteExploreTemplate> {
  const form = new FormData();
  form.append('title', params.title.trim() || 'Official CUTSYNC Template');
  form.append('creator_name', params.creator.trim() || 'CUTSYNC Official');
  form.append('tags', params.tags.trim());
  form.append('blueprint_json', JSON.stringify(params.blueprint));
  if (params.sourceUrl) form.append('source_url', params.sourceUrl);
  form.append('is_official', 'true');
  form.append('is_featured', params.isFeatured ? 'true' : 'false');
  form.append('before_video', params.beforeFile, params.beforeFile.name || 'reference.mp4');

  const res = await fetch(`${getApiBaseUrl()}/api/templates`, {
    method: 'POST',
    headers: { 'X-Admin-Secret': params.adminSecret },
    body: form,
  });

  if (!res.ok) {
    let msg = `Publish failed (${res.status})`;
    try {
      const data = (await res.json()) as { detail?: string; error?: string };
      msg = data.detail || data.error || msg;
    } catch {
      // keep default
    }
    throw new Error(msg);
  }

  return (await res.json()) as RemoteExploreTemplate;
}

export { listExploreTemplates, deleteExploreTemplate, type ExploreTemplateRecord };
