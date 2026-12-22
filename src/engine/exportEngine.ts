import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { ensureCaptionFontsLoaded, renderCaptionsToContext } from '@/engine/captionRenderer';
import {
  drawSlotTransitionOverlay,
  getFilterCss,
  getTransitionZoomMultiplier,
} from '@/engine/slotEffects';
import type { CaptionItem, ExportOptions, TimelineSlot, VideoMetadata } from '@/types/project';

export interface ExportProgress {
  phase: 'preparing' | 'encoding' | 'muxing' | 'done';
  percent: number;
  etaSeconds: number | null;
  elapsedSeconds?: number;
  message: string;
  engine: 'webcodecs' | 'ffmpeg';
}

export function supportsWebCodecsExport(): boolean {
  return (
    typeof window !== 'undefined' &&
    'VideoEncoder' in window &&
    'VideoFrame' in window &&
    typeof VideoEncoder.isConfigSupported === 'function'
  );
}

export function getExportDimensions(
  metadata: VideoMetadata,
  options: Pick<ExportOptions, 'resolution' | 'aspect'>
): { width: number; height: number } {
  const shortEdge = options.resolution === '720p' ? 720 : 1080;

  let width = 1080;
  let height = 1920;

  switch (options.aspect) {
    case '9:16':
      width = shortEdge;
      height = Math.round((shortEdge * 16) / 9);
      break;
    case '16:9':
      width = Math.round((shortEdge * 16) / 9);
      height = shortEdge;
      break;
    case '1:1':
      width = shortEdge;
      height = shortEdge;
      break;
    case '4:5':
      width = shortEdge;
      height = Math.round((shortEdge * 5) / 4);
      break;
    case 'source':
    default: {
      const srcW = metadata.width || 1080;
      const srcH = metadata.height || 1920;
      const minSrc = Math.min(srcW, srcH);
      const scale = minSrc > shortEdge ? shortEdge / minSrc : 1;
      width = Math.round(srcW * scale);
      height = Math.round(srcH * scale);
      break;
    }
  }

  // H.264 yuv420p requires even dimensions
  width = Math.max(2, width - (width % 2));
  height = Math.max(2, height - (height % 2));
  return { width, height };
}

function drawFrameToAnyContext(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  slot: Pick<TimelineSlot, 'cropMode' | 'panX' | 'panY' | 'zoom'>
): void {
  // Enable high-quality resampling so scaled photos/videos stay crisp at 1080p
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#0B0B0F';
  ctx.fillRect(0, 0, canvasW, canvasH);

  if (srcW <= 0 || srcH <= 0) return;

  const srcAspect = srcW / srcH;
  const dstAspect = canvasW / canvasH;

  let baseW = canvasW;
  let baseH = canvasH;

  if (slot.cropMode === 'fill') {
    if (srcAspect > dstAspect) {
      baseH = canvasH;
      baseW = canvasH * srcAspect;
    } else {
      baseW = canvasW;
      baseH = canvasW / srcAspect;
    }
  } else {
    if (srcAspect > dstAspect) {
      baseW = canvasW;
      baseH = canvasW / srcAspect;
    } else {
      baseH = canvasH;
      baseW = canvasH * srcAspect;
    }
  }

  const drawW = baseW * slot.zoom;
  const drawH = baseH * slot.zoom;

  const maxOffsetX = Math.max(0, (drawW - canvasW) / 2);
  const maxOffsetY = Math.max(0, (drawH - canvasH) / 2);

  const centerX = (canvasW - drawW) / 2;
  const centerY = (canvasH - drawH) / 2;

  ctx.drawImage(
    source,
    centerX + slot.panX * maxOffsetX,
    centerY + slot.panY * maxOffsetY,
    drawW,
    drawH
  );
}

function createRenderSurface(width: number, height: number): {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
} {
  if (typeof OffscreenCanvas !== 'undefined') {
    const off = new OffscreenCanvas(width, height);
    const ctx = off.getContext('2d', { alpha: false, colorSpace: 'srgb' });
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      return { canvas: off, ctx };
    }
  }
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  const ctx = el.getContext('2d', { alpha: false, colorSpace: 'srgb' });
  if (!ctx) throw new Error('Could not initialize export render canvas.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas: el, ctx };
}

async function waitForDecodedFrame(video: HTMLVideoElement): Promise<void> {
  if (typeof video.requestVideoFrameCallback === 'function') {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(fallbackTimer);
        resolve();
      };
      const handle = video.requestVideoFrameCallback(() => done());
      const fallbackTimer = window.setTimeout(() => {
        if (typeof video.cancelVideoFrameCallback === 'function') {
          video.cancelVideoFrameCallback(handle);
        }
        done();
      }, 60);
    });
  } else {
    await new Promise<void>((resolve) => setTimeout(resolve, 16));
  }
}

async function seekVideoExact(
  video: HTMLVideoElement,
  time: number,
  strict = false
): Promise<void> {
  const clamped = Math.max(0, Math.min(Math.max(0, video.duration - 0.002), time));
  const tolerance = strict ? 0.002 : 0.008;
  // Skip seeking only when already at the exact target (or frozen last frame)
  if (Math.abs(video.currentTime - clamped) < tolerance && video.readyState >= 2) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }, strict ? 1200 : 800);
    const onSeeked = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = clamped;
  });

  // Ensure the crisp decoded frame is fully presented before VideoFrame capture
  await waitForDecodedFrame(video);
}

async function loadImage(url: string, label?: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () =>
      reject(
        new Error(
          `Failed to load replacement photo${label ? ` "${label}"` : ''} for export.`
        )
      );
  });
  return img;
}

async function loadVideo(url: string, label?: string): Promise<HTMLVideoElement> {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(
      () =>
        reject(
          new Error(`Video load timeout${label ? ` for "${label}"` : ''} during export.`)
        ),
      20000
    );
    v.onloadeddata = () => {
      window.clearTimeout(timer);
      resolve();
    };
    v.onerror = () => {
      window.clearTimeout(timer);
      const code = v.error?.code;
      const hint =
        code === 4
          ? ' Format/codec may not be supported by this browser.'
          : code === 3
            ? ' Video decode error (try re-uploading as MP4).'
            : '';
      reject(
        new Error(
          `Failed to load video${label ? ` "${label}"` : ''} for export.${hint}`
        )
      );
    };
  });
  return v;
}

function releaseVideoElement(v: HTMLVideoElement | null): void {
  if (!v) return;
  v.pause();
  v.removeAttribute('src');
  v.load();
}

export function getRecommendedBitrateMbps(
  options: Pick<ExportOptions, 'qualityPreset' | 'resolution' | 'fps'>
): number {
  if (options.qualityPreset === 'studio-master') {
    if (options.resolution === '720p') return 14;
    return options.fps >= 60 ? 32 : 24;
  }
  if (options.qualityPreset === 'balanced') return 8;
  if (options.qualityPreset === 'mobile-fast') return 8;
  // Instagram Best (Recommended)
  if (options.resolution === '720p') return 8;
  return options.fps >= 60 ? 18 : 14;
}

async function selectH264Codec(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  // Prefer H.264 High Profile L4.0 (avc1.640028), then High L4.2 (for 60fps),
  // then Main Profile L4.0 (avc1.4d0028), and Baseline only as a last resort.
  const candidates =
    fps >= 60
      ? ['avc1.64002a', 'avc1.640028', 'avc1.4d002a', 'avc1.4d0028', 'avc1.42e028', 'avc1.42001f']
      : ['avc1.640028', 'avc1.64002a', 'avc1.4d0028', 'avc1.42e028', 'avc1.42001f'];

  const hwModes: HardwareAcceleration[] = [
    'prefer-hardware',
    'no-preference',
    'prefer-software',
  ];

  for (const hardwareAcceleration of hwModes) {
    for (const codec of candidates) {
      try {
        const cfg: VideoEncoderConfig = {
          codec,
          width,
          height,
          bitrate,
          bitrateMode: 'variable',
          framerate: fps,
          latencyMode: 'quality',
          hardwareAcceleration,
        };
        const support = await VideoEncoder.isConfigSupported(cfg);
        if (support.supported) {
          return support.config ?? cfg;
        }
      } catch {
        // Try next codec / acceleration mode
      }
    }
  }
  return null;
}

async function resampleTo48kStereo(buffer: AudioBuffer): Promise<AudioBuffer> {
  if (buffer.sampleRate === 48000 && buffer.numberOfChannels === 2) {
    return buffer;
  }
  const targetFrames = Math.max(1, Math.ceil(buffer.duration * 48000));
  const offline = new OfflineAudioContext(2, targetFrames, 48000);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start(0);
  return offline.startRendering();
}

export function triggerMp4Download(blob: Blob, projectName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName =
    projectName.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'cutsync-reel';
  a.href = url;
  a.download = `${safeName}.mp4`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function exportTimelineToMp4(params: {
  referenceFile: File;
  referenceUrl: string;
  customAudioFile: File | null;
  metadata: VideoMetadata;
  slots: TimelineSlot[];
  captions?: CaptionItem[];
  options: ExportOptions;
  onProgress: (p: ExportProgress) => void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const {
    referenceFile,
    referenceUrl: _referenceUrl,
    customAudioFile,
    metadata,
    slots,
    captions = [],
    options,
    onProgress,
    signal,
  } = params;

  const { width, height } = getExportDimensions(metadata, options);
  const fps = options.fps;
  const bitrate = Math.round(options.bitrateMbps * 1_000_000);

  if (!supportsWebCodecsExport()) {
    return exportWithFfmpegFallback({
      referenceFile,
      customAudioFile,
      slots,
      metadata,
      width,
      height,
      options,
      onProgress,
    });
  }

  const encoderConfig = await selectH264Codec(width, height, fps, bitrate);
  if (!encoderConfig) {
    console.info('[CUTSYNC Export] Fallback to FFmpeg.wasm', {
      dimensions: `${width}x${height}`,
      fps,
      preset: options.qualityPreset,
    });
    return exportWithFfmpegFallback({
      referenceFile,
      customAudioFile,
      slots,
      metadata,
      width,
      height,
      options,
      onProgress,
    });
  }

  console.info('[CUTSYNC Export] Starting WebCodecs export', {
    dimensions: `${width}x${height}`,
    codec: encoderConfig.codec,
    bitrate: `${((encoderConfig.bitrate ?? bitrate) / 1_000_000).toFixed(1)} Mbps`,
    bitrateMode: encoderConfig.bitrateMode ?? 'variable',
    latencyMode: encoderConfig.latencyMode ?? 'quality',
    hardwareAcceleration: encoderConfig.hardwareAcceleration ?? 'prefer-hardware',
    fps,
    audioTarget: options.includeAudio ? 'mp4a.40.2 @ 192 kbps / 48000 Hz stereo' : 'disabled',
  });

  // Preload Google Fonts so canvas never falls back to Arial during export
  if (captions.length > 0) {
    await ensureCaptionFontsLoaded();
  }

  onProgress({
    phase: 'preparing',
    percent: 4,
    etaSeconds: null,
    message: `Preparing ${width}×${height} ${fps}fps (${encoderConfig.codec})…`,
    engine: 'webcodecs',
  });

  // Decode audio and resample to 48000 Hz stereo for reliable AAC 192 kbps output
  let audioBuffer: AudioBuffer | null = null;
  let audioSupported = false;
  const audioSourceFile = customAudioFile ?? (metadata.hasAudio ? referenceFile : null);

  if (options.includeAudio && audioSourceFile && 'AudioEncoder' in window) {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      try {
        const raw = await audioSourceFile.arrayBuffer();
        const decoded = await ctx.decodeAudioData(raw.slice(0));
        audioBuffer = await resampleTo48kStereo(decoded);
      } finally {
        void ctx.close().catch(() => {});
      }

      const audioSupport = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 192_000,
      });
      audioSupported = Boolean(audioSupport.supported);
    } catch {
      audioBuffer = null;
      audioSupported = false;
    }
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    ...(audioSupported && audioBuffer
      ? {
          audio: {
            codec: 'aac',
            sampleRate: 48000,
            numberOfChannels: 2,
          },
        }
      : {}),
    fastStart: 'in-memory',
  });

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      throw err;
    },
  });
  videoEncoder.configure(encoderConfig);

  let audioEncoder: AudioEncoder | null = null;
  if (audioSupported && audioBuffer) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => {
        console.warn('AAC encode error:', err);
      },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 192_000,
    });
  }

  const tempUrls: string[] = [];
  const isAudioOnlyReference = referenceFile.type.startsWith('audio/');
  const freshRefUrl = isAudioOnlyReference ? null : URL.createObjectURL(referenceFile);
  if (freshRefUrl) tempUrls.push(freshRefUrl);

  const hasOriginalSlots = slots.some((s) => s.sourceType === 'original');
  const refVideo =
    !isAudioOnlyReference && hasOriginalSlots && freshRefUrl
      ? await loadVideo(freshRefUrl, referenceFile.name || 'reference video')
      : null;

  // Keep at most ONE active replacement <video> decoder open at a time (prevents
  // Chrome Android hardware decoder exhaustion on multi-slot timelines!).
  let activeRepSlotId: string | null = null;
  let activeRepVideo: HTMLVideoElement | null = null;
  const replacementImages = new Map<string, HTMLImageElement>();
  const { canvas, ctx } = createRenderSurface(width, height);

  try {
    for (const slot of slots) {
      if (slot.sourceType === 'photo') {
        const url = slot.replacementFile
          ? URL.createObjectURL(slot.replacementFile)
          : slot.replacementUrl || null;
        if (slot.replacementFile && url) tempUrls.push(url);
        if (url) {
          replacementImages.set(slot.id, await loadImage(url, slot.replacementName));
        }
      }
    }

    const totalDuration = metadata.duration;
    const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));
    const frameDurationUs = Math.round(1_000_000 / fps);
    const encodeStartMs = performance.now();

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) {
        throw new DOMException('Export cancelled', 'AbortError');
      }

      const t = Math.min(totalDuration - 0.001, frameIdx / fps);
      const slot =
        slots.find((s) => t >= s.startTime && t < s.endTime) ?? slots[slots.length - 1];
      const isSlotStart = t - slot.startTime < 1 / fps + 0.005;
      const zoomMult = getTransitionZoomMultiplier(slot, t);
      const effectiveSlot = zoomMult === 1 ? slot : { ...slot, zoom: slot.zoom * zoomMult };
      const filterCss = getFilterCss(slot.filterPreset);

      ctx.filter = filterCss;
      if (slot.sourceType === 'photo' && replacementImages.has(slot.id)) {
        const img = replacementImages.get(slot.id)!;
        drawFrameToAnyContext(ctx, img, img.naturalWidth, img.naturalHeight, width, height, effectiveSlot);
      } else if (slot.sourceType === 'video' && (slot.replacementFile || slot.replacementUrl)) {
        if (activeRepSlotId !== slot.id) {
          releaseVideoElement(activeRepVideo);
          activeRepVideo = null;
          activeRepSlotId = slot.id;
          const url = slot.replacementFile
            ? URL.createObjectURL(slot.replacementFile)
            : slot.replacementUrl!;
          if (slot.replacementFile) tempUrls.push(url);
          activeRepVideo = await loadVideo(url, slot.replacementName || `Slot #${slot.index + 1}`);
        }
        const v = activeRepVideo!;
        const localOffset = Math.max(0, t - slot.startTime) + slot.trimOffset;
        const targetTime =
          v.duration > 0
            ? slot.shortClipMode === 'loop'
              ? localOffset % v.duration
              : Math.min(localOffset, Math.max(0, v.duration - 0.02))
            : 0;
        await seekVideoExact(v, targetTime, isSlotStart);
        drawFrameToAnyContext(ctx, v, v.videoWidth, v.videoHeight, width, height, effectiveSlot);
      } else if (refVideo) {
        const refTime =
          slot.sourceStartTime !== undefined
            ? slot.sourceStartTime + Math.max(0, t - slot.startTime)
            : t;
        await seekVideoExact(refVideo, refTime, isSlotStart);
        drawFrameToAnyContext(
          ctx,
          refVideo,
          refVideo.videoWidth,
          refVideo.videoHeight,
          width,
          height,
          effectiveSlot
        );
      } else {
        ctx.fillStyle = '#09090B';
        ctx.fillRect(0, 0, width, height);
      }
      ctx.filter = 'none';

      // Render fade-black / flash-white transitions identically to preview
      drawSlotTransitionOverlay(ctx, slot, t, width, height);

      // Render captions synced to timeline on top of the full-resolution frame
      if (captions.length > 0) {
        renderCaptionsToContext(ctx, captions, t, width, height, slot.sourceType);
      }

      const frame = new VideoFrame(canvas as CanvasImageSource, {
        timestamp: frameIdx * frameDurationUs,
        duration: frameDurationUs,
      });

      // Force a keyframe at EVERY hard cut AND every 2 seconds so P-frames never smear after cuts
      const keyFrame = isSlotStart || frameIdx % (fps * 2) === 0;
      videoEncoder.encode(frame, { keyFrame });
      frame.close();

      while (videoEncoder.encodeQueueSize > 24) {
        await new Promise((r) => setTimeout(r, 2));
      }

      if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
        const elapsedSec = (performance.now() - encodeStartMs) / 1000;
        const doneFrames = frameIdx + 1;
        const rate = doneFrames > 0 ? elapsedSec / doneFrames : 0;
        const remainingFrames = Math.max(0, totalFrames - doneFrames);
        const etaSeconds = doneFrames >= 12 ? Math.ceil(rate * remainingFrames) : null;
        const pct = 8 + Math.round((doneFrames / totalFrames) * 78);

        onProgress({
          phase: 'encoding',
          percent: pct,
          etaSeconds,
          elapsedSeconds: Math.floor(elapsedSec),
          message: `Encoding frame ${doneFrames} / ${totalFrames}…`,
          engine: 'webcodecs',
        });
      }
    }

    if (audioEncoder && audioBuffer) {
      onProgress({
        phase: 'muxing',
        percent: 88,
        etaSeconds: null,
        elapsedSeconds: Math.floor((performance.now() - encodeStartMs) / 1000),
        message: 'Encoding AAC audio track…',
        engine: 'webcodecs',
      });

      const numChannels = Math.min(2, audioBuffer.numberOfChannels);
      const sampleRate = audioBuffer.sampleRate;
      const maxSamples = Math.min(audioBuffer.length, Math.floor(totalDuration * sampleRate));
      const chunkSize = 1024 * 4;

      for (let offset = 0; offset < maxSamples; offset += chunkSize) {
        const count = Math.min(chunkSize, maxSamples - offset);
        const planar = new Float32Array(count * numChannels);
        for (let ch = 0; ch < numChannels; ch++) {
          const channelData = audioBuffer.getChannelData(ch);
          planar.set(channelData.subarray(offset, offset + count), ch * count);
        }
        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: count,
          numberOfChannels: numChannels,
          timestamp: Math.round((offset / sampleRate) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
      }
      await audioEncoder.flush();
      audioEncoder.close();
    }

    onProgress({
      phase: 'muxing',
      percent: 96,
      etaSeconds: null,
      elapsedSeconds: Math.floor((performance.now() - encodeStartMs) / 1000),
      message: 'Muxing faststart MP4…',
      engine: 'webcodecs',
    });

    await videoEncoder.flush();
    videoEncoder.close();
    muxer.finalize();

    onProgress({
      phase: 'done',
      percent: 100,
      etaSeconds: 0,
      elapsedSeconds: Math.floor((performance.now() - encodeStartMs) / 1000),
      message: 'Export complete!',
      engine: 'webcodecs',
    });

    return new Blob([target.buffer], { type: 'video/mp4' });
  } finally {
    releaseVideoElement(refVideo);
    releaseVideoElement(activeRepVideo);
    activeRepVideo = null;
    activeRepSlotId = null;
    replacementImages.clear();
    for (const u of tempUrls) {
      URL.revokeObjectURL(u);
    }
  }
}

async function exportWithFfmpegFallback(params: {
  referenceFile: File;
  customAudioFile: File | null;
  slots: TimelineSlot[];
  metadata: VideoMetadata;
  width: number;
  height: number;
  options: ExportOptions;
  onProgress: (p: ExportProgress) => void;
}): Promise<Blob> {
  const { referenceFile, customAudioFile, slots, metadata, width, height, options, onProgress } =
    params;

  onProgress({
    phase: 'preparing',
    percent: 10,
    etaSeconds: null,
    message: 'Loading FFmpeg.wasm fallback encoder…',
    engine: 'ffmpeg',
  });

  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const { fetchFile } = await import('@ffmpeg/util');

  const ffmpeg = new FFmpeg();
  const startMs = performance.now();
  ffmpeg.on('progress', ({ progress }) => {
    const clamped = Math.max(0, Math.min(1, progress));
    const elapsed = (performance.now() - startMs) / 1000;
    const eta = clamped > 0.05 ? Math.ceil((elapsed / clamped) * (1 - clamped)) : null;
    const pct = 20 + Math.round(clamped * 75);
    onProgress({
      phase: 'encoding',
      percent: pct,
      etaSeconds: eta,
      message: `Compositing & encoding with FFmpeg.wasm (${pct}%)…`,
      engine: 'ffmpeg',
    });
  });

  await ffmpeg.load();
  await ffmpeg.writeFile('ref.mp4', await fetchFile(referenceFile));

  const audioFile = customAudioFile ?? (metadata.hasAudio ? referenceFile : null);
  let audioInputIdx = 0;
  const inputArgs: string[] = ['-i', 'ref.mp4'];

  if (customAudioFile && options.includeAudio) {
    const ext = customAudioFile.name.split('.').pop()?.toLowerCase() || 'mp3';
    const audName = `custom_audio.${ext}`;
    await ffmpeg.writeFile(audName, await fetchFile(customAudioFile));
    audioInputIdx = 1;
    inputArgs.push('-i', audName);
  }

  let nextInputIdx = customAudioFile && options.includeAudio ? 2 : 1;
  const filterParts: string[] = [];
  const concatLabels: string[] = [];

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const dur = Math.max(0.1, slot.duration).toFixed(3);
    const outLabel = `v${i}`;
    const fitFilter =
      slot.cropMode === 'fit'
        ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B0B0F`
        : `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;

    if (slot.sourceType === 'photo' && slot.replacementFile) {
      const ext = slot.replacementFile.name.split('.').pop()?.toLowerCase() || 'jpg';
      const fileName = `slot_${i}.${ext}`;
      await ffmpeg.writeFile(fileName, await fetchFile(slot.replacementFile));
      inputArgs.push('-loop', '1', '-t', dur, '-i', fileName);
      filterParts.push(
        `[${nextInputIdx}:v]${fitFilter},fps=${options.fps},setsar=1,format=yuv420p,trim=duration=${dur},setpts=PTS-STARTPTS[${outLabel}]`
      );
      nextInputIdx += 1;
    } else if (slot.sourceType === 'video' && slot.replacementFile) {
      const ext = slot.replacementFile.name.split('.').pop()?.toLowerCase() || 'mp4';
      const fileName = `slot_${i}.${ext}`;
      await ffmpeg.writeFile(fileName, await fetchFile(slot.replacementFile));
      if (slot.shortClipMode === 'loop') {
        inputArgs.push('-stream_loop', '-1');
      }
      inputArgs.push('-i', fileName);
      const start = Math.max(0, slot.trimOffset).toFixed(3);
      const pad =
        slot.shortClipMode === 'loop' ? '' : `,tpad=stop_mode=clone:stop_duration=${dur}`;
      filterParts.push(
        `[${nextInputIdx}:v]trim=start=${start},setpts=PTS-STARTPTS${pad},trim=duration=${dur},setpts=PTS-STARTPTS,${fitFilter},fps=${options.fps},setsar=1,format=yuv420p[${outLabel}]`
      );
      nextInputIdx += 1;
    } else {
      const baseStart = slot.sourceStartTime ?? slot.startTime;
      const start = Math.max(0, baseStart).toFixed(3);
      const end = Math.max(baseStart + 0.1, baseStart + slot.duration).toFixed(3);
      filterParts.push(
        `[0:v]trim=start=${start}:end=${end},setpts=PTS-STARTPTS,${fitFilter},fps=${options.fps},setsar=1,format=yuv420p[${outLabel}]`
      );
    }

    concatLabels.push(`[${outLabel}]`);
  }

  filterParts.push(
    `${concatLabels.join('')}concat=n=${slots.length}:v=1:a=0[outv]`
  );

  const execArgs: string[] = [
    ...inputArgs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[outv]',
  ];

  if (options.includeAudio && audioFile) {
    execArgs.push('-map', `${audioInputIdx}:a?`, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-shortest');
  }

  execArgs.push(
    '-r',
    String(options.fps),
    '-c:v',
    'libx264',
    '-profile:v',
    'high',
    '-level',
    '4.0',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    options.qualityPreset === 'studio-master' ? '14' : '17',
    '-preset',
    options.qualityPreset === 'studio-master' ? 'slow' : 'medium',
    '-movflags',
    '+faststart',
    'output.mp4'
  );

  await ffmpeg.exec(execArgs);

  const data = await ffmpeg.readFile('output.mp4');
  const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);

  onProgress({
    phase: 'done',
    percent: 100,
    etaSeconds: 0,
    message: 'Export complete!',
    engine: 'ffmpeg',
  });

  return new Blob([copy.buffer], { type: 'video/mp4' });
}
