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
 * ERR_INTERNET_DISCONNECTED) or Render cold-start 502/503/504 responses,
 * with a hard timeout per attempt so buttons never spin forever.
 */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 2,
  timeoutMs = 75_000
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      window.clearTimeout(timer);
      if ([502, 503, 504].includes(res.status) && attempt < attempts) {
        await new Promise((r) => setTimeout(r, attempt * 2000));
        continue;
      }
      return res;
    } catch (err) {
      window.clearTimeout(timer);
      lastErr =
        (err as DOMException)?.name === 'AbortError'
          ? new Error('Upload timed out after 75s (video may be too large or connection is slow).')
          : err;
      if (attempt < attempts) {
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network error during upload.');
}

let isAutoSyncing = false;

/**
 * Automatically uploads any Local-only templates stuck in IndexedDB to Neon + Cloudinary.
 * Returns both how many succeeded and the last failure reason (if any) so the UI can show it.
 */
export async function autoSyncPendingLocalTemplates(): Promise<{
  syncedCount: number;
  failedCount: number;
  lastError?: string;
}> {
  if (isAutoSyncing) return { syncedCount: 0, failedCount: 0 };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { syncedCount: 0, failedCount: 0 };
  }
  isAutoSyncing = true;
  let syncedCount = 0;
  let failedCount = 0;
  let lastError: string | undefined;
  try {
    const locals = await listExploreTemplates();
    for (const local of locals) {
      const beforeMb = (local.beforeBlob.size / (1024 * 1024)).toFixed(1);
      const afterMb = (local.afterBlob.size / (1024 * 1024)).toFixed(1);
      if (local.beforeBlob.size > 95 * 1024 * 1024 || local.afterBlob.size > 95 * 1024 * 1024) {
        failedCount += 1;
        lastError = `"${local.title}" is too large for cloud (${beforeMb} MB + ${afterMb} MB; max 95 MB each).`;
        continue;
      }
      const res = await syncLocalTemplateToCloud(local);
      if (res.synced) {
        syncedCount += 1;
      } else {
        failedCount += 1;
        lastError = `"${local.title}" (${beforeMb}+${afterMb} MB): ${res.error || 'Upload failed'}`;
      }
    }
  } finally {
    isAutoSyncing = false;
  }
  return { syncedCount, failedCount, lastError };
}

interface CloudinarySignResponse {
  cloud_name: string;
  api_key: string;
  timestamp: number;
  folder: string;
  signature: string;
}

/**
 * Uploads a video/audio blob directly from the browser to Cloudinary's global CDN
 * using a short-lived signature from Render (bypasses Render's proxy & RAM limits completely).
 */
async function uploadBlobDirectToCloudinary(
  blob: Blob,
  fileName: string
): Promise<{ secure_url: string; public_id: string }> {
  const signRes = await fetchWithRetry(`${getApiBaseUrl()}/api/cloudinary-sign`, {
    method: 'GET',
  }, 2, 20_000);
  if (!signRes.ok) {
    throw new Error(`Could not sign Cloudinary upload (${signRes.status})`);
  }
  const sign = (await signRes.json()) as CloudinarySignResponse;

  const form = new FormData();
  form.append('file', blob, fileName);
  form.append('api_key', sign.api_key);
  form.append('timestamp', String(sign.timestamp));
  form.append('folder', sign.folder);
  form.append('signature', sign.signature);

  const uploadUrl = `https://api.cloudinary.com/v1_1/${sign.cloud_name}/video/upload`;
  const res = await fetchWithRetry(uploadUrl, { method: 'POST', body: form }, 2, 120_000);
  if (!res.ok) {
    let msg = `Cloudinary upload failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: { message?: string } };
      if (data?.error?.message) msg = data.error.message;
    } catch {
      // keep default
    }
    throw new Error(msg);
  }
  const json = (await res.json()) as { secure_url: string; public_id: string };
  return { secure_url: json.secure_url, public_id: json.public_id };
}

/**
 * Packages the Before video, After MP4, and anonymized Template Blueprint.
 * Uploads videos DIRECTLY to Cloudinary in parallel (no Render proxy timeouts/resets),
 * then saves the tiny JSON blueprint to Neon PostgreSQL.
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
    const beforeExt = params.beforeFile.type.startsWith('audio/') ? 'wav' : 'mp4';
    const [beforeUp, afterUp] = await Promise.all([
      uploadBlobDirectToCloudinary(params.beforeFile, params.beforeFile.name || `before.${beforeExt}`),
      uploadBlobDirectToCloudinary(params.afterBlob, 'after.mp4'),
    ]);

    const res = await fetchWithRetry(`${getApiBaseUrl()}/api/templates/direct`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: record.title,
        creator_name: record.creator,
        tags: params.aspect,
        blueprint_json: JSON.stringify({
          duration: record.duration,
          aspect: record.aspect,
          ...blueprint,
        }),
        before_video_url: beforeUp.secure_url,
        after_video_url: afterUp.secure_url,
        before_public_id: beforeUp.public_id,
        after_public_id: afterUp.public_id,
      }),
    }, 2, 30_000);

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
      err instanceof Error ? err.message : 'Network error — could not upload to Cloudinary.';
    console.warn('[CUTSYNC Explore] Direct upload failed (saving locally in IndexedDB):', err);
  }

  // Only keep a local IndexedDB copy when cloud sync failed (prevents duplicates!)
  if (!syncedRemote) {
    await saveExploreTemplate(record);
  }

  return { record, syncedRemote, error: errorMsg };
}

/**
 * Retries uploading a previously Local-only template directly to Cloudinary + Neon.
 * On success, removes the duplicate local IndexedDB copy.
 */
export async function syncLocalTemplateToCloud(
  record: ExploreTemplateRecord
): Promise<{ synced: boolean; error?: string }> {
  try {
    const beforeExt = record.beforeBlob.type.startsWith('audio/') ? 'wav' : 'mp4';
    const [beforeUp, afterUp] = await Promise.all([
      uploadBlobDirectToCloudinary(record.beforeBlob, `before.${beforeExt}`),
      uploadBlobDirectToCloudinary(record.afterBlob, 'after.mp4'),
    ]);

    const res = await fetchWithRetry(`${getApiBaseUrl()}/api/templates/direct`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: record.title,
        creator_name: record.creator,
        tags: record.aspect,
        blueprint_json: JSON.stringify({
          duration: record.duration,
          aspect: record.aspect,
          ...record.blueprint,
        }),
        before_video_url: beforeUp.secure_url,
        after_video_url: afterUp.secure_url,
        before_public_id: beforeUp.public_id,
        after_public_id: afterUp.public_id,
      }),
    }, 2, 30_000);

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
      error: err instanceof Error ? err.message : 'Could not upload to Cloudinary.',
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
    const uploaded = await uploadBlobDirectToCloudinary(afterBlob, 'after.mp4');
    const res = await fetchWithRetry(
      `${getApiBaseUrl()}/api/templates/${templateId}/after/direct`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          after_video_url: uploaded.secure_url,
          after_public_id: uploaded.public_id,
        }),
      },
      2,
      30_000
    );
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
  const uploaded = await uploadBlobDirectToCloudinary(
    params.beforeFile,
    params.beforeFile.name || 'reference.mp4'
  );

  const res = await fetchWithRetry(
    `${getApiBaseUrl()}/api/templates/direct`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': params.adminSecret,
      },
      body: JSON.stringify({
        title: params.title.trim() || 'Official CUTSYNC Template',
        creator_name: params.creator.trim() || 'CUTSYNC Official',
        tags: params.tags.trim(),
        blueprint_json: JSON.stringify(params.blueprint),
        before_video_url: uploaded.secure_url,
        before_public_id: uploaded.public_id,
        source_url: params.sourceUrl || null,
        is_official: true,
        is_featured: params.isFeatured,
      }),
    },
    2,
    30_000
  );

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
