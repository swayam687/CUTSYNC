import type { CaptionFontPreset, CaptionItem } from '@/types/project';

export interface FontPresetMeta {
  id: CaptionFontPreset;
  label: string;
  family: string;
  weight: string;
  style: 'normal' | 'italic';
  sample: string;
}

export const CAPTION_FONT_PRESETS: Record<CaptionFontPreset, FontPresetMeta> = {
  handwritten: {
    id: 'handwritten',
    label: 'Handwritten Marker',
    family: 'Caveat',
    weight: '700',
    style: 'normal',
    sample: 'late night vibes',
  },
  bold: {
    id: 'bold',
    label: 'Bold Reel',
    family: 'Montserrat',
    weight: '800',
    style: 'normal',
    sample: 'WAIT FOR IT',
  },
  clean: {
    id: 'clean',
    label: 'Clean Modern',
    family: 'Inter',
    weight: '600',
    style: 'normal',
    sample: 'Moments like this',
  },
  serif: {
    id: 'serif',
    label: 'Cinematic Serif',
    family: 'Playfair Display',
    weight: '600',
    style: 'italic',
    sample: 'golden hour',
  },
  mono: {
    id: 'mono',
    label: 'Typewriter',
    family: 'JetBrains Mono',
    weight: '600',
    style: 'normal',
    sample: 'REC 00:04.20',
  },
};

export const CAPTION_FONT_LIST: FontPresetMeta[] = [
  CAPTION_FONT_PRESETS.handwritten,
  CAPTION_FONT_PRESETS.bold,
  CAPTION_FONT_PRESETS.clean,
  CAPTION_FONT_PRESETS.serif,
  CAPTION_FONT_PRESETS.mono,
];

function buildCanvasFont(preset: FontPresetMeta, px: number): string {
  return `${preset.style} ${preset.weight} ${Math.round(px)}px "${preset.family}", sans-serif`;
}

/**
 * Ensures all Google Font presets are fully loaded before canvas export
 * so rendered captions never fall back to Arial.
 */
export async function ensureCaptionFontsLoaded(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  try {
    await Promise.all(
      CAPTION_FONT_LIST.map((p) =>
        document.fonts.load(`${p.style} ${p.weight} 64px "${p.family}"`).catch(() => [])
      )
    );
    await document.fonts.ready;
  } catch {
    // Proceed gracefully if offline
  }
}

function wrapLines(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }

  return lines;
}

function computeAnimatedText(caption: CaptionItem, time: number): string {
  if (caption.animation !== 'word-reveal') return caption.text;

  const words = caption.text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return caption.text;

  const duration = Math.max(0.15, caption.endTime - caption.startTime);
  // Reveal all words smoothly across the first 75% of the caption duration
  const revealWindow = duration * 0.75;
  const elapsed = Math.max(0, time - caption.startTime);
  const ratio = Math.min(1, elapsed / Math.max(0.1, revealWindow));
  const visibleCount = Math.max(1, Math.ceil(ratio * words.length));
  return words.slice(0, visibleCount).join(' ');
}

function computePopScale(caption: CaptionItem, time: number): number {
  if (caption.animation !== 'pop') return 1;
  const elapsed = Math.max(0, time - caption.startTime);
  const popDuration = 0.12; // 120ms subtle scale-in (0.85 -> 1.0)
  if (elapsed >= popDuration) return 1;
  const p = elapsed / popDuration;
  const eased = 1 - Math.pow(1 - p, 3);
  return 0.85 + 0.15 * eased;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Shared deterministic caption renderer used by BOTH LivePreview and ExportEngine
 * so 540px preview and 1080p MP4 export match pixel-for-pixel.
 */
export function renderCaptionsToContext(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  captions: CaptionItem[],
  time: number,
  canvasW: number,
  canvasH: number,
  activeSlotSourceType?: 'original' | 'video' | 'photo'
): void {
  if (!captions || captions.length === 0) return;

  for (const caption of captions) {
    if (caption.visible === false) continue;
    if (caption.onlyOnReplaced && activeSlotSourceType === 'original') continue;
    if (!caption.text.trim()) continue;
    if (time < caption.startTime || time > caption.endTime) continue;

    const preset = CAPTION_FONT_PRESETS[caption.fontPreset] ?? CAPTION_FONT_PRESETS.clean;
    const scaledSize = Math.round(caption.fontSize * (canvasW / 1080));
    const fontPx = Math.max(12, scaledSize);
    const lineHeight = fontPx * 1.15;
    const maxWidth = canvasW * 0.88;
    const textToDraw = computeAnimatedText(caption, time);
    const scale = computePopScale(caption, time);

    ctx.save();
    ctx.font = buildCanvasFont(preset, fontPx);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const lines = wrapLines(ctx, textToDraw, maxWidth);
    const totalHeight = lines.length * lineHeight;

    ctx.translate(caption.x * canvasW, caption.y * canvasH);
    if (caption.rotation !== 0) {
      ctx.rotate((caption.rotation * Math.PI) / 180);
    }
    if (scale !== 1) {
      ctx.scale(scale, scale);
    }

    if (caption.bgStyle === 'pill') {
      const padX = fontPx * 0.42;
      const padY = fontPx * 0.2;
      const widest = lines.reduce(
        (acc, line) => Math.max(acc, ctx.measureText(line).width),
        0
      );
      ctx.fillStyle = 'rgba(9, 9, 11, 0.72)';
      drawRoundedRect(
        ctx,
        -widest / 2 - padX,
        -totalHeight / 2 - padY,
        widest + padX * 2,
        totalHeight + padY * 2,
        fontPx * 0.34
      );
      ctx.fill();
    } else if (caption.bgStyle === 'shadow') {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
      ctx.shadowBlur = fontPx * 0.22;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = fontPx * 0.05;
    } else {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
    }

    ctx.fillStyle = caption.color || '#FFFFFF';
    const startY = -totalHeight / 2 + lineHeight / 2;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], 0, startY + i * lineHeight);
    }

    ctx.restore();
  }
}
