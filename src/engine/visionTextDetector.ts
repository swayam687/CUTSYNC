import { GoogleGenAI } from '@google/genai';
import { createId, clamp } from '@/lib/utils';
import type {
  CaptionAnimation,
  CaptionFontPreset,
  CaptionItem,
  TimelineSlot,
} from '@/types/project';
import type { ExtractedKeyframe } from '@/engine/keyframeExtractor';

const VALID_PRESETS = new Set<CaptionFontPreset>([
  'handwritten',
  'bold',
  'clean',
  'serif',
  'mono',
]);

const VALID_ANIMATIONS = new Set<CaptionAnimation>(['none', 'word-reveal', 'pop']);

const GEMINI_KEY_STORAGE = 'cutsync_gemini_api_key';

export function getSavedGeminiApiKey(): string {
  try {
    const local = localStorage.getItem(GEMINI_KEY_STORAGE)?.trim();
    if (local) return local;
  } catch {
    // Ignore storage errors
  }
  const envKey = (import.meta.env?.VITE_GEMINI_API_KEY as string | undefined)?.trim();
  return envKey ?? '';
}

export function saveGeminiApiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
    } else {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
  } catch {
    // Ignore storage errors
  }
}

export function hasEnvGeminiApiKey(): boolean {
  return Boolean((import.meta.env?.VITE_GEMINI_API_KEY as string | undefined)?.trim());
}

interface RawGeminiCaption {
  text?: string;
  startTime?: number;
  endTime?: number;
  fontPreset?: string;
  color?: string;
  x?: number;
  y?: number;
  fontSize?: number;
  rotation?: number;
  animation?: string;
}

const VIDEO_PROMPT = `You are a precise video caption analyzer for short-form Instagram Reels.
Watch this entire video carefully and detect ALL intentional on-screen text overlays / captions / lyrics / handwritten quotes (IGNORE tiny corner social watermarks, usernames, or accidental background signs).

Because you have the full video, give EXACT startTime and endTime (to the tenth of a second) for when each caption actually appears and disappears.
Merge identical or progressively word-revealed text into a single CaptionItem spanning from its first word to when it disappears.

Return ONLY a valid JSON array (no markdown fences, no explanation) where each element has:
{
  "text": "exact text string",
  "startTime": number (seconds),
  "endTime": number (seconds),
  "fontPreset": "handwritten" | "bold" | "clean" | "serif" | "mono",
  "color": "#RRGGBB" (dominant text fill color),
  "x": number (0.1 to 0.9, horizontal center normalized),
  "y": number (0.08 to 0.92, vertical center normalized),
  "fontSize": number (56 to 110, estimated px for 1080px wide canvas),
  "rotation": number (-15 to 15 degrees),
  "animation": "word-reveal" | "pop" | "none"
}

If no intentional captions are visible, return [].`;

const KEYFRAME_PROMPT = `You are a precise video caption analyzer for short-form Instagram Reels.
Inspect the provided 720px video keyframes (each preceded by its exact timestamp in seconds).
Detect ALL intentional on-screen text overlays / captions / lyrics / handwritten quotes (IGNORE tiny corner social watermarks, usernames, or accidental background signs).

Return ONLY a valid JSON array (no markdown fences, no explanation) with keys:
text, startTime, endTime, fontPreset ("handwritten"|"bold"|"clean"|"serif"|"mono"), color ("#RRGGBB"), x (0.1-0.9), y (0.08-0.92), fontSize (56-110), rotation (-15 to 15), animation ("word-reveal"|"pop"|"none").
If no intentional captions are visible, return [].`;

const BATCH_SIZE = 4;
const MAX_INLINE_VIDEO_BYTES = 18 * 1024 * 1024;
const MODEL_CANDIDATES = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];

function extractJsonArray(raw: string): RawGeminiCaption[] {
  const cleaned = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    if (start >= 0 && end > start) {
      try {
        const sliced = JSON.parse(cleaned.slice(start, end + 1));
        if (Array.isArray(sliced)) return sliced;
      } catch {
        // Fall through
      }
    }
  }
  return [];
}

function similarity(a: string, b: string): number {
  const s1 = a.toLowerCase().trim();
  const s2 = b.toLowerCase().trim();
  if (s1 === s2) return 1;
  if (!s1.length || !s2.length) return 0;
  const dp: number[][] = Array.from({ length: s1.length + 1 }, () =>
    new Array<number>(s2.length + 1).fill(0)
  );
  for (let i = 0; i <= s1.length; i++) dp[i][0] = i;
  for (let j = 0; j <= s2.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s1.length; i++) {
    for (let j = 1; j <= s2.length; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return 1 - dp[s1.length][s2.length] / Math.max(s1.length, s2.length);
}

function mergeAndSnapCaptions(
  items: CaptionItem[],
  duration: number,
  slots: TimelineSlot[],
  beats: number[]
): CaptionItem[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => a.startTime - b.startTime);
  const merged: CaptionItem[] = [];

  for (const cap of sorted) {
    const existing = merged.find(
      (m) =>
        similarity(m.text, cap.text) > 0.78 &&
        cap.startTime <= m.endTime + 1.0 &&
        Math.abs(m.y - cap.y) < 0.2
    );
    if (existing) {
      existing.endTime = Math.max(existing.endTime, cap.endTime);
      if (cap.text.length > existing.text.length) {
        existing.text = cap.text;
      }
    } else {
      merged.push({ ...cap });
    }
  }

  const snapPoints: number[] = [...beats];
  for (const s of slots) {
    snapPoints.push(s.startTime, s.endTime);
  }
  const snapToNearest = (t: number): number => {
    let best = t;
    let bestDist = 0.35;
    for (const p of snapPoints) {
      const d = Math.abs(p - t);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return Number(clamp(best, 0, duration).toFixed(2));
  };

  return merged.map((c) => {
    const start = snapToNearest(c.startTime);
    const end = Math.max(start + 0.35, snapToNearest(c.endTime));
    return {
      ...c,
      startTime: start,
      endTime: Number(Math.min(duration, end).toFixed(2)),
    };
  });
}

function normalizeCaptionItems(
  parsed: RawGeminiCaption[],
  duration: number,
  fallbackStart = 0
): CaptionItem[] {
  const out: CaptionItem[] = [];
  for (const item of parsed) {
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (!text) continue;

    const startTime = clamp(
      Number(item.startTime ?? fallbackStart),
      0,
      Math.max(0, duration - 0.2)
    );
    const endTime = clamp(
      Number(item.endTime ?? startTime + 1.5),
      startTime + 0.3,
      duration
    );
    const fontPreset: CaptionFontPreset = VALID_PRESETS.has(item.fontPreset as CaptionFontPreset)
      ? (item.fontPreset as CaptionFontPreset)
      : 'clean';
    const animation: CaptionAnimation = VALID_ANIMATIONS.has(item.animation as CaptionAnimation)
      ? (item.animation as CaptionAnimation)
      : fontPreset === 'handwritten'
      ? 'word-reveal'
      : 'none';
    const color =
      typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color)
        ? item.color.toUpperCase()
        : '#FFFFFF';

    out.push({
      id: createId('cap'),
      text,
      startTime: Number(startTime.toFixed(2)),
      endTime: Number(endTime.toFixed(2)),
      fontPreset,
      color,
      bgStyle: fontPreset === 'handwritten' || fontPreset === 'bold' ? 'shadow' : 'none',
      fontSize: Math.round(
        clamp(
          Number(item.fontSize ?? (fontPreset === 'handwritten' ? 125 : 110)),
          48,
          240
        )
      ),
      x: Number(clamp(Number(item.x ?? 0.5), 0.1, 0.9).toFixed(3)),
      y: Number(clamp(Number(item.y ?? 0.5), 0.08, 0.92).toFixed(3)),
      rotation: Math.round(clamp(Number(item.rotation ?? 0), -15, 15)),
      animation,
      visible: true,
    });
  }
  return out;
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result ?? '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('Failed to read video file for Vision AI.'));
    reader.readAsDataURL(file);
  });
}

async function callGeminiWithFallback(
  ai: GoogleGenAI,
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>,
  label: string
): Promise<string> {
  let lastError: unknown = null;
  for (const model of MODEL_CANDIDATES) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      });
      console.info(`[CUTSYNC Vision] ${label} succeeded with ${model}`);
      return response.text?.trim() ?? '[]';
    } catch (err) {
      lastError = err;
      console.warn(`[CUTSYNC Vision] ${model} failed on ${label}:`, err);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Gemini Vision API request failed on ${label}.`);
}

export async function detectTextWithGeminiVision(params: {
  referenceFile?: File;
  keyframes?: ExtractedKeyframe[];
  duration: number;
  slots?: TimelineSlot[];
  beats?: number[];
  apiKey?: string;
  onProgress?: (pct: number, status: string) => void;
}): Promise<CaptionItem[]> {
  const { referenceFile, keyframes = [], duration, slots = [], beats = [], onProgress } = params;
  const apiKey = (params.apiKey?.trim() || getSavedGeminiApiKey()).trim();

  if (!apiKey) {
    throw new Error('Gemini API key is required for Vision AI text detection.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { apiVersion: 'v1beta' },
  });

  // 1) DIRECT FULL-VIDEO MODE (when <= 18 MB)
  if (referenceFile && referenceFile.size <= MAX_INLINE_VIDEO_BYTES) {
    onProgress?.(85, 'Sending full video directly to Gemini Vision…');
    try {
      const base64Video = await fileToBase64(referenceFile);
      const mimeType = referenceFile.type?.startsWith('video/')
        ? referenceFile.type
        : 'video/mp4';

      const rawText = await callGeminiWithFallback(
        ai,
        [
          { text: VIDEO_PROMPT },
          { inlineData: { mimeType, data: base64Video } },
        ],
        'direct-video'
      );

      const parsed = extractJsonArray(rawText);
      const normalized = normalizeCaptionItems(parsed, duration, 0);
      const finalItems = mergeAndSnapCaptions(normalized, duration, slots, beats);
      console.info(
        `[CUTSYNC Vision] Direct video: ${parsed.length} raw → ${finalItems.length} merged captions`
      );
      return finalItems;
    } catch (err) {
      console.warn('[CUTSYNC Vision] Direct video failed, falling back to 720p keyframes:', err);
      if (keyframes.length === 0) throw err;
    }
  }

  // 2) FALLBACK: 720p KEYFRAMES + CROSS-BATCH MERGING
  if (keyframes.length === 0) return [];
  const rawResults: CaptionItem[] = [];
  const totalBatches = Math.ceil(keyframes.length / BATCH_SIZE);

  for (let b = 0; b < totalBatches; b++) {
    const batch = keyframes.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
    const pct = 86 + Math.round(((b + 0.5) / totalBatches) * 11);
    onProgress?.(pct, `Analysing 720p keyframes (${b + 1}/${totalBatches})…`);

    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [{ text: KEYFRAME_PROMPT }];

    for (const kf of batch) {
      parts.push({ text: `Keyframe at t = ${kf.time.toFixed(2)}s:` });
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: kf.jpegBase64,
        },
      });
    }

    const rawText = await callGeminiWithFallback(ai, parts, `batch ${b + 1}/${totalBatches}`);
    const parsed = extractJsonArray(rawText);
    rawResults.push(...normalizeCaptionItems(parsed, duration, batch[0].time));
  }

  const finalItems = mergeAndSnapCaptions(rawResults, duration, slots, beats);
  console.info(
    `[CUTSYNC Vision] Keyframes: ${rawResults.length} raw → ${finalItems.length} merged captions`
  );
  return finalItems;
}
