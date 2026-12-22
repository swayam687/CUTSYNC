import type { TimelineSlot } from '@/types/project';

export interface ExtractedKeyframe {
  time: number;
  jpegBase64: string; // raw base64 without data: prefix
  dataUrl: string;
  width: number;
  height: number;
}

const KEYFRAME_WIDTH = 720;
const KEYFRAME_QUALITY = 0.8;
const DIFF_WIDTH = 64;
const DIFF_HEIGHT = 36;

function computeFrameSignatureDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let diffSum = 0;
  const pixels = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const la = 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
    const lb = 0.2126 * b[i] + 0.7152 * b[i + 1] + 0.0722 * b[i + 2];
    diffSum += Math.abs(la - lb) / 255;
  }
  return pixels > 0 ? diffSum / pixels : 1;
}

function buildKeyframeTimestamps(duration: number, slots: TimelineSlot[]): number[] {
  const times: number[] = [];

  // 1 FPS base sampling
  for (let t = 0.3; t < duration - 0.1; t += 1.0) {
    times.push(Number(t.toFixed(2)));
  }

  // Plus 1 frame at the midpoint of every detected visual cut
  for (const s of slots) {
    const mid = Number(((s.startTime + s.endTime) / 2).toFixed(2));
    if (mid > 0.05 && mid < duration - 0.05) {
      times.push(mid);
    }
  }

  times.sort((a, b) => a - b);

  // Deduplicate timestamps closer than 0.35s
  const unique: number[] = [];
  for (const t of times) {
    if (unique.length === 0 || t - unique[unique.length - 1] >= 0.35) {
      unique.push(t);
    }
  }

  // Safety cap for mobile RAM & API batch efficiency
  const MAX_FRAMES = 24;
  if (unique.length <= MAX_FRAMES) return unique;

  const stride = unique.length / MAX_FRAMES;
  const capped: number[] = [];
  for (let i = 0; i < MAX_FRAMES; i++) {
    capped.push(unique[Math.floor(i * stride)]);
  }
  return capped;
}

async function seekVideoFrame(video: HTMLVideoElement, time: number): Promise<void> {
  const clamped = Math.max(0, Math.min(Math.max(0, video.duration - 0.01), time));
  if (Math.abs(video.currentTime - clamped) < 0.02 && video.readyState >= 2) return;
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }, 1500);
    const onSeeked = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = clamped;
  });
}

/**
 * Extracts compressed JPEG keyframes (540px wide, quality 0.75) at 1 FPS +
 * every detected cut midpoint, deduplicating nearly identical consecutive frames.
 */
export async function extractKeyframes(params: {
  videoUrl: string;
  duration: number;
  width: number;
  height: number;
  slots: TimelineSlot[];
  onProgress?: (pct: number, status: string) => void;
}): Promise<ExtractedKeyframe[]> {
  const { videoUrl, duration, width, height, slots, onProgress } = params;
  if (duration <= 0.1 || width <= 0 || height <= 0) return [];

  const timestamps = buildKeyframeTimestamps(duration, slots);
  if (timestamps.length === 0) return [];

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  const targetW = Math.min(KEYFRAME_WIDTH, width);
  const targetH = Math.max(120, Math.round(targetW * (height / width)));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');

  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = DIFF_WIDTH;
  diffCanvas.height = DIFF_HEIGHT;
  const diffCtx = diffCanvas.getContext('2d', { willReadFrequently: true });

  const keyframes: ExtractedKeyframe[] = [];
  let prevSig: Uint8ClampedArray | null = null;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Keyframe video load timeout')), 12000);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('Keyframe video load failed'));
      };
    });

    if (!ctx || !diffCtx) return [];

    for (let i = 0; i < timestamps.length; i++) {
      const t = timestamps[i];
      await seekVideoFrame(video, t);

      // Deduplicate nearly identical consecutive frames
      diffCtx.drawImage(video, 0, 0, DIFF_WIDTH, DIFF_HEIGHT);
      const sig = new Uint8ClampedArray(
        diffCtx.getImageData(0, 0, DIFF_WIDTH, DIFF_HEIGHT).data
      );

      if (prevSig && computeFrameSignatureDiff(prevSig, sig) < 0.025) {
        continue;
      }
      prevSig = sig;

      ctx.drawImage(video, 0, 0, targetW, targetH);
      const dataUrl = canvas.toDataURL('image/jpeg', KEYFRAME_QUALITY);
      const base64Idx = dataUrl.indexOf(',');
      const jpegBase64 = base64Idx >= 0 ? dataUrl.slice(base64Idx + 1) : dataUrl;

      keyframes.push({
        time: t,
        jpegBase64,
        dataUrl,
        width: targetW,
        height: targetH,
      });

      onProgress?.(
        79 + Math.round(((i + 1) / timestamps.length) * 5),
        `Extracting keyframes (${i + 1}/${timestamps.length})…`
      );
    }
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  return keyframes;
}
