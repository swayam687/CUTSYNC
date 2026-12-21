import type { CutSampleCache, CutSensitivity, TimelineSlot } from '@/types/project';
import { createId } from '@/lib/utils';

const ANALYSIS_WIDTH = 160;
const ANALYSIS_HEIGHT = 90;
const THUMB_WIDTH = 240;

const SENSITIVITY_CONFIG: Record<
  CutSensitivity,
  { kStd: number; minScore: number; minShotSec: number }
> = {
  low: { kStd: 2.35, minScore: 0.42, minShotSec: 0.45 },
  medium: { kStd: 1.55, minScore: 0.27, minShotSec: 0.28 },
  high: { kStd: 1.0, minScore: 0.16, minShotSec: 0.2 },
};

function computeCombinedScores(cache: CutSampleCache): number[] {
  const n = cache.times.length;
  const scores = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    // Combine Chi-Square color histogram difference with mean luminance delta
    scores[i] = cache.chiSquares[i] * 0.8 + cache.lumDeltas[i] * 0.9;
  }
  return scores;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function detectCutTimestampsFromCache(
  cache: CutSampleCache,
  sensitivity: CutSensitivity
): number[] {
  const { duration, times } = cache;
  if (times.length < 3 || duration <= 0) return [];

  const cfg = SENSITIVITY_CONFIG[sensitivity];
  const scores = computeCombinedScores(cache);
  const nonZero = scores.slice(1);

  const med = median(nonZero);
  const absDevs = nonZero.map((v) => Math.abs(v - med));
  const mad = median(absDevs) * 1.4826; // scaled MAD ~ robust std dev

  const adaptiveThreshold = Math.max(cfg.minScore, med + cfg.kStd * Math.max(mad, 0.04));

  const candidateCuts: Array<{ time: number; score: number }> = [];

  for (let i = 1; i < scores.length - 1; i++) {
    const s = scores[i];
    if (s < adaptiveThreshold) continue;

    // Local peak check to avoid double-triggering on a single cut
    const isPeak = s >= scores[i - 1] && s >= scores[i + 1];
    if (!isPeak) continue;

    // Guard against camera flashes/strobes (single isolated spike that returns immediately to same image is handled by minShotSec)
    const t = times[i];
    if (t < cfg.minShotSec || duration - t < cfg.minShotSec) continue;

    // Check minimum shot duration guard
    const last = candidateCuts[candidateCuts.length - 1];
    if (last && t - last.time < cfg.minShotSec) {
      if (s > last.score) {
        candidateCuts[candidateCuts.length - 1] = { time: t, score: s };
      }
      continue;
    }

    candidateCuts.push({ time: t, score: s });
  }

  return candidateCuts.map((c) => Number(c.time.toFixed(3)));
}

function createWorkerSafely(): Worker | null {
  try {
    return new Worker(new URL('./cutDetector.worker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    return null;
  }
}

function computeHistogramInline(rgba: Uint8ClampedArray, pixelCount: number) {
  const hist = new Float32Array(48);
  let lumSum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    hist[r >> 4] += 1;
    hist[16 + (g >> 4)] += 1;
    hist[32 + (b >> 4)] += 1;
    lumSum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  const inv = pixelCount > 0 ? 1 / pixelCount : 0;
  for (let i = 0; i < 48; i++) hist[i] *= inv;
  return { hist, lum: lumSum * inv };
}

function chiSquareInline(h1: Float32Array, h2: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < h1.length; i++) {
    const denom = h1[i] + h2[i];
    if (denom > 1e-6) {
      const d = h1[i] - h2[i];
      sum += (d * d) / denom;
    }
  }
  return sum / 3;
}

async function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  const clamped = Math.max(0, Math.min(Math.max(0, video.duration - 0.001), time));
  if (Math.abs(video.currentTime - clamped) < 0.002 && video.readyState >= 2) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve(); // proceed gracefully on slow decoders
    }, 3000);

    const onSeeked = () => {
      window.clearTimeout(timeout);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve();
    };
    const onError = () => {
      window.clearTimeout(timeout);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      reject(new Error('Video seek failed during analysis.'));
    };

    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.currentTime = clamped;
  });
}

export async function analyzeVideoCuts(
  videoUrl: string,
  duration: number,
  onProgress: (pct: number, status: string) => void
): Promise<CutSampleCache> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Video failed to load for analysis.')), 15000);
    video.onloadeddata = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    video.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error('Video failed to load for analysis.'));
    };
  });

  // Choose 12 fps sampling normally, gracefully lower to 10 fps on long videos (>90s)
  const sampleRate = duration > 90 ? 10 : 12;
  const totalSteps = Math.max(2, Math.floor(duration * sampleRate));

  const canvas = document.createElement('canvas');
  canvas.width = ANALYSIS_WIDTH;
  canvas.height = ANALYSIS_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  const worker = createWorkerSafely();
  const times: number[] = [];
  const chiSquares: number[] = [];
  const lumDeltas: number[] = [];

  let prevInlineHist: Float32Array | null = null;
  let prevInlineLum: number | null = null;

  const analyzeWithWorker = (rgba: Uint8ClampedArray, seq: number) =>
    new Promise<{ chiSquare: number; lumDelta: number }>((resolve) => {
      if (!worker) {
        resolve({ chiSquare: 0, lumDelta: 0 });
        return;
      }
      const onMsg = (e: MessageEvent<{ type: string; seq: number; chiSquare: number; lumDelta: number }>) => {
        if (e.data.type === 'frame-result' && e.data.seq === seq) {
          worker.removeEventListener('message', onMsg);
          resolve({ chiSquare: e.data.chiSquare, lumDelta: e.data.lumDelta });
        }
      };
      worker.addEventListener('message', onMsg);
      const copy = new Uint8ClampedArray(rgba);
      worker.postMessage(
        {
          type: 'frame',
          seq,
          rgba: copy,
          width: ANALYSIS_WIDTH,
          height: ANALYSIS_HEIGHT,
        },
        [copy.buffer]
      );
    });

  try {
    if (worker) {
      worker.postMessage({ type: 'reset' });
    }

    for (let i = 0; i <= totalSteps; i++) {
      const t = Math.min(duration - 0.01, i / sampleRate);
      await seekVideo(video, t);
      ctx.drawImage(video, 0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT);
      const imageData = ctx.getImageData(0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT);

      let chiSquare = 0;
      let lumDelta = 0;

      if (worker) {
        const res = await analyzeWithWorker(imageData.data, i);
        chiSquare = res.chiSquare;
        lumDelta = res.lumDelta;
      } else {
        const { hist, lum } = computeHistogramInline(
          imageData.data,
          ANALYSIS_WIDTH * ANALYSIS_HEIGHT
        );
        if (prevInlineHist && prevInlineLum !== null) {
          chiSquare = chiSquareInline(prevInlineHist, hist);
          lumDelta = Math.abs(lum - prevInlineLum);
        }
        prevInlineHist = hist;
        prevInlineLum = lum;
      }

      times.push(t);
      chiSquares.push(chiSquare);
      lumDeltas.push(lumDelta);

      if (i % 4 === 0 || i === totalSteps) {
        const pct = Math.min(72, Math.round((i / totalSteps) * 72));
        onProgress(pct, `Scanning frames (${i}/${totalSteps})…`);
        // Yield to UI event loop so mobile browsers never freeze
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  } finally {
    worker?.terminate();
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  return {
    sampleRate,
    duration,
    chiSquares,
    lumDeltas,
    times,
  };
}

export async function refineCutTimestamps(
  videoUrl: string,
  coarseCuts: number[],
  duration: number
): Promise<number[]> {
  if (coarseCuts.length === 0) return [];

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  const canvas = document.createElement('canvas');
  canvas.width = ANALYSIS_WIDTH;
  canvas.height = ANALYSIS_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return coarseCuts;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Refine timeout')), 10000);
      video.onloadeddata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Refine load error'));
      };
    });

    const step = 1 / 30; // ~33ms frame-accurate refinement step
    const refined: number[] = [];

    for (const c of coarseCuts) {
      const winStart = Math.max(0.05, c - 0.14);
      const winEnd = Math.min(duration - 0.05, c + 0.14);

      let prevHist: Float32Array | null = null;
      let prevLum: number | null = null;
      let bestTime = c;
      let bestScore = -1;

      for (let t = winStart; t <= winEnd; t += step) {
        await seekVideo(video, t);
        ctx.drawImage(video, 0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT);
        const imageData = ctx.getImageData(0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT);
        const { hist, lum } = computeHistogramInline(
          imageData.data,
          ANALYSIS_WIDTH * ANALYSIS_HEIGHT
        );

        if (prevHist && prevLum !== null) {
          const score =
            chiSquareInline(prevHist, hist) * 0.8 + Math.abs(lum - prevLum) * 0.9;
          if (score > bestScore) {
            bestScore = score;
            bestTime = t;
          }
        }
        prevHist = hist;
        prevLum = lum;
      }

      refined.push(Number(bestTime.toFixed(3)));
    }

    return refined;
  } catch {
    return coarseCuts;
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

export async function captureFrameThumbnail(
  videoUrl: string,
  time: number,
  sourceWidth: number,
  sourceHeight: number
): Promise<string> {
  const aspect = sourceWidth && sourceHeight ? sourceHeight / sourceWidth : 16 / 9;
  const thumbW = THUMB_WIDTH;
  const thumbH = Math.max(90, Math.min(440, Math.round(thumbW * aspect)));

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Thumbnail timeout')), 8000);
      video.onloadeddata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Thumbnail load failed'));
      };
    });

    await seekVideo(video, time);
    const canvas = document.createElement('canvas');
    canvas.width = thumbW;
    canvas.height = thumbH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(video, 0, 0, thumbW, thumbH);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.72)
    );
    return blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/jpeg', 0.7);
  } catch {
    return '';
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

export async function generateSlotThumbnails(
  videoUrl: string,
  cutTimestamps: number[],
  duration: number,
  sourceWidth: number,
  sourceHeight: number,
  beats: number[],
  onProgress?: (pct: number, status: string) => void
): Promise<TimelineSlot[]> {
  const boundaries = [0, ...cutTimestamps.filter((t) => t > 0.05 && t < duration - 0.05), duration];
  const aspect = sourceWidth && sourceHeight ? sourceHeight / sourceWidth : 16 / 9;
  const thumbW = THUMB_WIDTH;
  const thumbH = Math.max(90, Math.min(440, Math.round(thumbW * aspect)));

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Thumbnail loader timed out.')), 15000);
    video.onloadeddata = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    video.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error('Thumbnail loader failed.'));
    };
  });

  const canvas = document.createElement('canvas');
  canvas.width = thumbW;
  canvas.height = thumbH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  const slots: TimelineSlot[] = [];

  try {
    const total = boundaries.length - 1;
    for (let i = 0; i < total; i++) {
      const startTime = Number(boundaries[i].toFixed(3));
      const endTime = Number(boundaries[i + 1].toFixed(3));
      const segDuration = Math.max(0.05, Number((endTime - startTime).toFixed(3)));
      const sampleTime = startTime + Math.min(0.12, segDuration * 0.35);

      await seekVideo(video, sampleTime);
      ctx.drawImage(video, 0, 0, thumbW, thumbH);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.72)
      );
      const thumbnailUrl = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/jpeg', 0.7);

      const alignedToBeat = beats.some((b) => Math.abs(b - startTime) <= 0.14);

      slots.push({
        id: createId('slot'),
        index: i,
        startTime,
        endTime,
        duration: segDuration,
        sourceType: 'original',
        thumbnailUrl,
        cropMode: 'fill',
        panX: 0,
        panY: 0,
        zoom: 1,
        trimOffset: 0,
        alignedToBeat,
      });

      if (onProgress) {
        const pct = 75 + Math.round(((i + 1) / Math.max(1, total)) * 23);
        onProgress(pct, `Generating segment thumbnails (${i + 1}/${total})…`);
      }
    }
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  return slots;
}
