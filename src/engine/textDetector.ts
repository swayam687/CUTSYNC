import { createId, clamp } from '@/lib/utils';
import { extractKeyframes } from '@/engine/keyframeExtractor';
import { detectTextWithGeminiVision } from '@/engine/visionTextDetector';
import type { CaptionFontPreset, CaptionItem, TimelineSlot } from '@/types/project';

export type TextDetectionMode = 'vision' | 'local' | 'off';

interface RawOcrDetection {
  time: number;
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  color: string;
  fontPreset: CaptionFontPreset;
  fontSize: number;
  x: number;
  y: number;
}

interface GroupedDetection {
  text: string;
  startTime: number;
  endTime: number;
  color: string;
  fontPreset: CaptionFontPreset;
  fontSize: number;
  x: number;
  y: number;
  samples: number;
}

/** Deterministic Levenshtein similarity (0..1) */
function levenshteinSimilarity(a: string, b: string): number {
  const s1 = a.toLowerCase().trim();
  const s2 = b.toLowerCase().trim();
  if (s1 === s2) return 1;
  if (!s1.length || !s2.length) return 0;

  const matrix: number[][] = Array.from({ length: s1.length + 1 }, () =>
    new Array<number>(s2.length + 1).fill(0)
  );
  for (let i = 0; i <= s1.length; i++) matrix[i][0] = i;
  for (let j = 0; j <= s2.length; j++) matrix[0][j] = j;

  for (let i = 1; i <= s1.length; i++) {
    for (let j = 1; j <= s2.length; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }

  const distance = matrix[s1.length][s2.length];
  return 1 - distance / Math.max(s1.length, s2.length);
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

/**
 * Sample brightest / most prominent foreground text pixels inside bbox
 * (ignoring outer border pixels that represent the video background).
 */
function sampleTextColorAndInkDensity(
  originalData: ImageData,
  bbox: { x0: number; y0: number; x1: number; y1: number }
): { color: string; inkDensity: number } {
  const { width, height, data } = originalData;
  const x0 = clamp(Math.floor(bbox.x0), 0, width - 1);
  const x1 = clamp(Math.ceil(bbox.x1), x0 + 1, width);
  const y0 = clamp(Math.floor(bbox.y0), 0, height - 1);
  const y1 = clamp(Math.ceil(bbox.y1), y0 + 1, height);

  // Average luminance on the 1px outer ring to approximate local background
  let bgLumSum = 0;
  let bgCount = 0;
  for (let x = x0; x < x1; x++) {
    for (const y of [y0, y1 - 1]) {
      const idx = (y * width + x) * 4;
      bgLumSum += 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
      bgCount++;
    }
  }
  const bgLum = bgCount > 0 ? bgLumSum / bgCount : 40;

  // Inspect interior pixels far from background luminance
  let fgCount = 0;
  let totalPixels = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let avgFgLum = 0;

  for (let y = y0 + 1; y < y1 - 1; y++) {
    for (let x = x0 + 1; x < x1 - 1; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      totalPixels++;

      if (Math.abs(lum - bgLum) > 55) {
        fgCount++;
        sumR += r;
        sumG += g;
        sumB += b;
        avgFgLum += lum;
      }
    }
  }

  const inkDensity = totalPixels > 0 ? fgCount / totalPixels : 0.2;
  if (fgCount < 10) {
    return { color: '#FFFFFF', inkDensity };
  }

  const r = sumR / fgCount;
  const g = sumG / fgCount;
  const b = sumB / fgCount;
  const fgLum = avgFgLum / fgCount;

  // Default to crisp white if foreground is light/desaturated (most reel captions)
  const sat = Math.max(r, g, b) - Math.min(r, g, b);
  if (fgLum > 195 && sat < 45) {
    return { color: '#FFFFFF', inkDensity };
  }

  return { color: rgbToHex(r, g, b), inkDensity };
}

/**
 * Heuristic font style matcher based on stroke ink density & bbox proportions.
 */
function estimateFontPreset(
  text: string,
  bbox: { x0: number; y0: number; x1: number; y1: number },
  inkDensity: number
): CaptionFontPreset {
  const w = Math.max(1, bbox.x1 - bbox.x0);
  const h = Math.max(1, bbox.y1 - bbox.y0);
  const chars = Math.max(1, text.replace(/\s+/g, '').length);
  const avgCharWidthRatio = w / chars / h;

  const isAllCaps = text === text.toUpperCase() && /[A-Z]/.test(text);
  const looksTimestamp = /[\d:._-]{4,}/.test(text) && avgCharWidthRatio > 0.48 && avgCharWidthRatio < 0.72;

  if (looksTimestamp) return 'mono';
  if (inkDensity > 0.34 || (isAllCaps && inkDensity > 0.28)) return 'bold';
  if (inkDensity < 0.16 && avgCharWidthRatio < 0.48) return 'handwritten';
  if (avgCharWidthRatio >= 0.42 && avgCharWidthRatio <= 0.54 && inkDensity < 0.24) return 'serif';
  return 'clean';
}

function isNoiseOrWatermark(
  text: string,
  bbox: { x0: number; y0: number; x1: number; y1: number },
  frameW: number,
  frameH: number
): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 2) return true;
  // Require at least 2 alphanumeric chars
  const alnum = cleaned.replace(/[^a-zA-Z0-9]/g, '');
  if (alnum.length < 2) return true;

  const hNorm = (bbox.y1 - bbox.y0) / frameH;
  const xCenter = (bbox.x0 + bbox.x1) / 2 / frameW;
  const yCenter = (bbox.y0 + bbox.y1) / 2 / frameH;

  // Filter tiny extreme-corner watermarks
  const inCorner =
    (xCenter < 0.2 || xCenter > 0.8) && (yCenter < 0.12 || yCenter > 0.88);
  if (inCorner && hNorm < 0.035) return true;

  // Filter implausibly tiny text (< 1.6% of screen height)
  if (hNorm < 0.016) return true;

  return false;
}

function buildSampleTimes(duration: number, slots: TimelineSlot[]): number[] {
  const times: number[] = [];

  // 2 FPS base sampling (every 0.5s)
  for (let t = 0.2; t < duration - 0.1; t += 0.5) {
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

  // Deduplicate timestamps closer than 0.18s
  const unique: number[] = [];
  for (const t of times) {
    if (unique.length === 0 || t - unique[unique.length - 1] >= 0.18) {
      unique.push(t);
    }
  }

  // Cap total OCR passes for mobile safety on long videos
  const MAX_SAMPLES = 36;
  if (unique.length <= MAX_SAMPLES) return unique;

  const stride = unique.length / MAX_SAMPLES;
  const capped: number[] = [];
  for (let i = 0; i < MAX_SAMPLES; i++) {
    capped.push(unique[Math.floor(i * stride)]);
  }
  return capped;
}

async function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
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

function preprocessForOcr(
  sourceCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement
): void {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  targetCanvas.width = w;
  targetCanvas.height = h;
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const dstCtx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx || !dstCtx) return;

  const img = srcCtx.getImageData(0, 0, w, h);
  const d = img.data;

  // High-contrast grayscale stretch so bright/dark text over busy clips pops cleanly
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    const stretched = lum > 165 ? 255 : lum < 95 ? 0 : Math.round(((lum - 95) / 70) * 255);
    d[i] = stretched;
    d[i + 1] = stretched;
    d[i + 2] = stretched;
  }

  dstCtx.putImageData(img, 0, 0);
}

/**
 * Local browser OCR pipeline using Tesseract.js.
 * Samples frames at 2 FPS + cut midpoints, extracts text/bboxes/color/font heuristic,
 * and groups consecutive detections into timed CaptionItem[] entries.
 */
export async function detectVideoTextOverlays(params: {
  mode?: TextDetectionMode;
  geminiApiKey?: string;
  referenceFile?: File;
  videoUrl: string;
  duration: number;
  width: number;
  height: number;
  slots: TimelineSlot[];
  beats?: number[];
  onProgress?: (pct: number, status: string) => void;
}): Promise<CaptionItem[]> {
  const {
    mode = 'local',
    geminiApiKey,
    referenceFile,
    videoUrl,
    duration,
    width,
    height,
    slots,
    beats = [],
    onProgress,
  } = params;

  if (mode === 'off') {
    onProgress?.(98, 'Skipping text detection…');
    return [];
  }

  if (mode === 'vision') {
    // Only extract 720p fallback keyframes when direct video upload is too large (>18 MB)
    const needsKeyframes = !referenceFile || referenceFile.size > 18 * 1024 * 1024;
    const keyframes = needsKeyframes
      ? await extractKeyframes({
          videoUrl,
          duration,
          width,
          height,
          slots,
          onProgress,
        })
      : [];
    return detectTextWithGeminiVision({
      referenceFile,
      keyframes,
      duration,
      slots,
      beats,
      apiKey: geminiApiKey,
      onProgress,
    });
  }

  return detectTextLocallyWithOcr({ videoUrl, duration, width, height, slots, onProgress });
}

async function detectTextLocallyWithOcr(params: {
  videoUrl: string;
  duration: number;
  width: number;
  height: number;
  slots: TimelineSlot[];
  onProgress?: (pct: number, status: string) => void;
}): Promise<CaptionItem[]> {
  const { videoUrl, duration, width, height, slots, onProgress } = params;
  if (duration <= 0.2 || width <= 0 || height <= 0) return [];

  const sampleTimes = buildSampleTimes(duration, slots);
  if (sampleTimes.length === 0) return [];

  onProgress?.(80, 'Loading local OCR engine (first run downloads ~12 MB)…');

  const Tesseract = await import('tesseract.js');
  let worker: Awaited<ReturnType<typeof Tesseract.createWorker>> | null = null;

  try {
    const workerPromise = Tesseract.createWorker('eng', 1, {
      logger: (m) => {
        if (m.status === 'loading language traineddata' && typeof m.progress === 'number') {
          const dlPct = Math.round(m.progress * 100);
          onProgress?.(80, `Downloading OCR language data (${dlPct}%)…`);
        } else if (m.status === 'initializing tesseract' || m.status === 'initializing api') {
          onProgress?.(81, 'Initializing local OCR engine…');
        }
      },
    });

    const timeoutPromise = new Promise<never>((_, reject) =>
      window.setTimeout(() => reject(new Error('OCR engine load timed out (20s)')), 20000)
    );

    worker = await Promise.race([workerPromise, timeoutPromise]);
  } catch (err) {
    console.warn('[CUTSYNC OCR] Could not initialize Tesseract.js in time:', err);
    onProgress?.(98, 'Skipped OCR (slow network/offline) — opening studio…');
    return [];
  }

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = videoUrl;

  // Cap OCR frame width to 640px for fast mobile-safe performance
  const scale = width > 640 ? 640 / width : 1;
  const ocrW = Math.max(160, Math.round(width * scale));
  const ocrH = Math.max(160, Math.round(height * scale));

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = ocrW;
  colorCanvas.height = ocrH;
  const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });

  const prepCanvas = document.createElement('canvas');
  prepCanvas.width = ocrW;
  prepCanvas.height = ocrH;

  const rawDetections: RawOcrDetection[] = [];

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('OCR video timeout')), 12000);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('OCR video load failed'));
      };
    });

    if (!colorCtx) return [];

    for (let i = 0; i < sampleTimes.length; i++) {
      const t = sampleTimes[i];
      await seekVideo(video, t);
      colorCtx.drawImage(video, 0, 0, ocrW, ocrH);
      const originalData = colorCtx.getImageData(0, 0, ocrW, ocrH);
      preprocessForOcr(colorCanvas, prepCanvas);

      const pct = 82 + Math.round(((i + 1) / sampleTimes.length) * 16);
      onProgress?.(pct, `Scanning on-screen text (${i + 1}/${sampleTimes.length})…`);

      const result = await worker.recognize(prepCanvas);
      const lines = (result.data as unknown as {
        lines?: Array<{
          text?: string;
          confidence?: number;
          bbox?: { x0: number; y0: number; x1: number; y1: number };
        }>;
      }).lines;

      if (!lines || !Array.isArray(lines)) continue;

      for (const line of lines) {
        const text = (line.text ?? '').replace(/\s+/g, ' ').trim();
        const confidence = line.confidence ?? 0;
        const bbox = line.bbox;
        if (!bbox || confidence <= 55) continue;
        if (isNoiseOrWatermark(text, bbox, ocrW, ocrH)) continue;

        const { color, inkDensity } = sampleTextColorAndInkDensity(originalData, bbox);
        const fontPreset = estimateFontPreset(text, bbox, inkDensity);
        const x = clamp(((bbox.x0 + bbox.x1) / 2) / ocrW, 0.1, 0.9);
        const y = clamp(((bbox.y0 + bbox.y1) / 2) / ocrH, 0.08, 0.92);
        const rawFontPx = ((bbox.y1 - bbox.y0) / ocrH) * 1920 * 0.92;
        const defaultSz = fontPreset === 'handwritten' ? 125 : 110;
        const fontSize = Math.round(clamp(rawFontPx || defaultSz, 48, 240));

        rawDetections.push({
          time: t,
          text,
          confidence,
          bbox,
          color,
          fontPreset,
          fontSize,
          x,
          y,
        });
      }

      // Yield briefly to keep UI responsive on mobile
      await new Promise((r) => setTimeout(r, 0));
    }
  } catch (err) {
    console.warn('[CUTSYNC OCR] Text detection skipped:', err);
    return [];
  } finally {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  // Group identical or near-identical text (Levenshtein > 80%) across consecutive samples
  const groups: GroupedDetection[] = [];
  for (const det of rawDetections) {
    const match = groups.find(
      (g) =>
        det.time - g.endTime <= 1.25 &&
        levenshteinSimilarity(g.text, det.text) > 0.8 &&
        Math.abs(g.y - det.y) < 0.18
    );

    if (match) {
      match.endTime = Math.max(match.endTime, det.time);
      match.x = (match.x * match.samples + det.x) / (match.samples + 1);
      match.y = (match.y * match.samples + det.y) / (match.samples + 1);
      match.fontSize = Math.round(
        (match.fontSize * match.samples + det.fontSize) / (match.samples + 1)
      );
      match.samples += 1;
    } else {
      groups.push({
        text: det.text,
        startTime: det.time,
        endTime: det.time,
        color: det.color,
        fontPreset: det.fontPreset,
        fontSize: det.fontSize,
        x: det.x,
        y: det.y,
        samples: 1,
      });
    }
  }

  return groups.map((g) => ({
    id: createId('cap'),
    text: g.text,
    startTime: Number(Math.max(0, g.startTime - 0.25).toFixed(2)),
    endTime: Number(Math.min(duration, Math.max(g.endTime + 0.35, g.startTime + 0.9)).toFixed(2)),
    fontPreset: g.fontPreset,
    color: g.color,
    bgStyle: g.fontPreset === 'handwritten' || g.fontPreset === 'bold' ? 'shadow' : 'none',
    fontSize: g.fontSize,
    x: Number(g.x.toFixed(3)),
    y: Number(g.y.toFixed(3)),
    rotation: 0,
    animation: g.fontPreset === 'handwritten' ? 'word-reveal' : 'none',
    visible: true,
  }));
}
