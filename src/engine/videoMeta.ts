import type { VideoMetadata } from '@/types/project';
import { computeAspectRatioLabel } from '@/lib/utils';

interface ExtendedVideoElement extends HTMLVideoElement {
  mozHasAudio?: boolean;
  webkitAudioDecodedByteCount?: number;
  audioTracks?: { length: number };
}

export async function extractVideoMetadata(file: File): Promise<{
  metadata: VideoMetadata;
  url: string;
}> {
  const url = URL.createObjectURL(file);

  try {
    const video = document.createElement('video') as ExtendedVideoElement;
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = url;

    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new Error('Timed out reading video metadata.'));
      }, 15000);

      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Could not decode this video file. Try MP4 (H.264), MOV, or WebM.'));
      };
    });

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const width = video.videoWidth || 0;
    const height = video.videoHeight || 0;

    // Detect audio presence using browser properties + lightweight decode check fallback
    let hasAudio = false;
    if (typeof video.mozHasAudio === 'boolean') {
      hasAudio = video.mozHasAudio;
    } else if (video.audioTracks && video.audioTracks.length > 0) {
      hasAudio = true;
    } else if (
      typeof video.webkitAudioDecodedByteCount === 'number' &&
      video.webkitAudioDecodedByteCount > 0
    ) {
      hasAudio = true;
    } else {
      hasAudio = await probeAudioTrackViaWebAudio(file);
    }

    return {
      url,
      metadata: {
        name: file.name,
        size: file.size,
        type: file.type || 'video/mp4',
        duration,
        width,
        height,
        aspectRatioLabel: computeAspectRatioLabel(width, height),
        hasAudio,
      },
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

async function probeAudioTrackViaWebAudio(file: File): Promise<boolean> {
  // Only decode the entire file if it's reasonably small; for large files assume true and verify during beat detection
  if (file.size > 120 * 1024 * 1024) return true;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return true;

  let ctx: AudioContext | null = null;
  try {
    const buffer = await file.arrayBuffer();
    ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(buffer.slice(0));
    return decoded.numberOfChannels > 0 && decoded.length > 0;
  } catch {
    return false;
  } finally {
    if (ctx) {
      void ctx.close().catch(() => {});
    }
  }
}

export async function probeMediaDuration(file: File, kind: 'video' | 'audio'): Promise<number> {
  const url = URL.createObjectURL(file);
  try {
    const el = document.createElement(kind);
    el.preload = 'metadata';
    el.src = url;
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Metadata timeout')), 8000);
      el.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      el.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Unreadable media file'));
      };
    });
    return Number.isFinite(el.duration) ? el.duration : 0;
  } finally {
    URL.revokeObjectURL(url);
  }
}
