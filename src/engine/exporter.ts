import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import type { ExportOptions, TimelineSlot, VideoMetadata } from '@/types/project';

export interface ExportProgress {
  phase: 'preparing' | 'encoding' | 'muxing' | 'done';
  percent: number;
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

function getOutputDimensions(
  metadata: VideoMetadata,
  options: ExportOptions
): { width: number; height: number } {
  if (options.aspect === '9:16') {
    return { width: 1080, height: 1920 };
  }
  // Ensure even dimensions for H.264 yuv420p encoding
  const maxDim = 1920;
  let w = metadata.width || 1080;
  let h = metadata.height || 1920;
  if (w > maxDim || h > maxDim) {
    const scale = maxDim / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  w = Math.max(2, w - (w % 2));
  h = Math.max(2, h - (h % 2));
  return { width: w, height: h };
}

export function drawSlotFrameToCanvas(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  slot: Pick<TimelineSlot, 'cropMode' | 'panX' | 'panY' | 'zoom'>
): void {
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

  const drawX = centerX + slot.panX * maxOffsetX;
  const drawY = centerY + slot.panY * maxOffsetY;

  ctx.drawImage(source, drawX, drawY, drawW, drawH);
}

async function seekVideoExact(video: HTMLVideoElement, time: number): Promise<void> {
  const clamped = Math.max(0, Math.min(Math.max(0, video.duration - 0.002), time));
  if (Math.abs(video.currentTime - clamped) < 0.004 && video.readyState >= 2) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }, 2000);
    const onSeeked = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = clamped;
  });
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load replacement photo for export.'));
  });
  return img;
}

async function loadVideo(url: string): Promise<HTMLVideoElement> {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('Video load timeout during export.')), 15000);
    v.onloadeddata = () => {
      window.clearTimeout(timer);
      resolve();
    };
    v.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('Failed to load video for export.'));
    };
  });
  return v;
}

async function selectH264Codec(
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  const candidates = [
    'avc1.64002a', // High Profile L4.2 (1080p60)
    'avc1.640028', // High Profile L4.0 (1080p30)
    'avc1.4d0028', // Main Profile L4.0
    'avc1.42001f', // Baseline Profile L3.1
  ];

  for (const codec of candidates) {
    try {
      const cfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'quality',
        hardwareAcceleration: 'prefer-hardware',
      };
      const support = await VideoEncoder.isConfigSupported(cfg);
      if (support.supported) {
        return support.config ?? cfg;
      }
    } catch {
      // Try next codec profile
    }
  }
  return null;
}

export async function exportProjectMp4(params: {
  referenceFile: File;
  referenceUrl: string;
  customAudioFile: File | null;
  metadata: VideoMetadata;
  slots: TimelineSlot[];
  options: ExportOptions;
  onProgress: (p: ExportProgress) => void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const { referenceFile, referenceUrl, customAudioFile, metadata, slots, options, onProgress, signal } =
    params;

  if (!supportsWebCodecsExport()) {
    return exportWithFfmpegFallback({
      referenceFile,
      customAudioFile,
      metadata,
      slots,
      options,
      onProgress,
      signal,
    });
  }

  const { width, height } = getOutputDimensions(metadata, options);
  const fps = options.fps;
  const bitrate = Math.round(options.bitrateMbps * 1_000_000);
  const encoderConfig = await selectH264Codec(width, height, fps, bitrate);

  if (!encoderConfig) {
    return exportWithFfmpegFallback({
      referenceFile,
      customAudioFile,
      metadata,
      slots,
      options,
      onProgress,
      signal,
    });
  }

  onProgress({
    phase: 'preparing',
    percent: 4,
    message: 'Preparing audio and video sources…',
    engine: 'webcodecs',
  });

  // Prepare audio track if requested and supported by AudioEncoder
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
        audioBuffer = await ctx.decodeAudioData(raw.slice(0));
      } finally {
        void ctx.close().catch(() => {});
      }

      const audioSupport = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: audioBuffer.sampleRate,
        numberOfChannels: Math.min(2, audioBuffer.numberOfChannels),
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
            sampleRate: audioBuffer.sampleRate,
            numberOfChannels: Math.min(2, audioBuffer.numberOfChannels),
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
        console.warn('AAC audio encode error:', err);
      },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: audioBuffer.sampleRate,
      numberOfChannels: Math.min(2, audioBuffer.numberOfChannels),
      bitrate: 192_000,
    });
  }

  // Load reference video + replacement media cache
  const refVideo = await loadVideo(referenceUrl);
  const replacementVideos = new Map<string, HTMLVideoElement>();
  const replacementImages = new Map<string, HTMLImageElement>();

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not create export canvas.');

  try {
    for (const slot of slots) {
      if (slot.sourceType === 'photo' && slot.replacementUrl) {
        replacementImages.set(slot.id, await loadImage(slot.replacementUrl));
      } else if (slot.sourceType === 'video' && slot.replacementUrl) {
        replacementVideos.set(slot.id, await loadVideo(slot.replacementUrl));
      }
    }

    const totalDuration = metadata.duration;
    const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));
    const frameDurationUs = Math.round(1_000_000 / fps);

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) {
        throw new DOMException('Export cancelled', 'AbortError');
      }

      const t = Math.min(totalDuration - 0.001, frameIdx / fps);
      const slot =
        slots.find((s) => t >= s.startTime && t < s.endTime) ?? slots[slots.length - 1];

      if (slot.sourceType === 'photo' && replacementImages.has(slot.id)) {
        const img = replacementImages.get(slot.id)!;
        drawSlotFrameToCanvas(
          ctx,
          img,
          img.naturalWidth,
          img.naturalHeight,
          width,
          height,
          slot
        );
      } else if (slot.sourceType === 'video' && replacementVideos.has(slot.id)) {
        const v = replacementVideos.get(slot.id)!;
        const localOffset = Math.max(0, t - slot.startTime) + slot.trimOffset;
        const targetTime = v.duration > 0 ? localOffset % v.duration : 0;
        await seekVideoExact(v, targetTime);
        drawSlotFrameToCanvas(ctx, v, v.videoWidth, v.videoHeight, width, height, slot);
      } else {
        await seekVideoExact(refVideo, t);
        drawSlotFrameToCanvas(
          ctx,
          refVideo,
          refVideo.videoWidth,
          refVideo.videoHeight,
          width,
          height,
          slot
        );
      }

      const timestampUs = frameIdx * frameDurationUs;
      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });

      const keyFrame = frameIdx % (fps * 2) === 0;
      videoEncoder.encode(frame, { keyFrame });
      frame.close();

      // Throttle queue slightly so RAM stays low on mobile
      while (videoEncoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 8));
      }

      if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
        const pct = 10 + Math.round(((frameIdx + 1) / totalFrames) * 76);
        onProgress({
          phase: 'encoding',
          percent: pct,
          message: `Encoding frame ${frameIdx + 1} / ${totalFrames} (${fps}fps H.264)…`,
          engine: 'webcodecs',
        });
      }
    }

    // Encode audio chunks if enabled
    if (audioEncoder && audioBuffer) {
      onProgress({
        phase: 'muxing',
        percent: 88,
        message: 'Encoding AAC audio track…',
        engine: 'webcodecs',
      });

      const numChannels = Math.min(2, audioBuffer.numberOfChannels);
      const sampleRate = audioBuffer.sampleRate;
      const maxSamples = Math.min(
        audioBuffer.length,
        Math.floor(totalDuration * sampleRate)
      );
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
      percent: 95,
      message: 'Finalizing Instagram-ready MP4…',
      engine: 'webcodecs',
    });

    await videoEncoder.flush();
    videoEncoder.close();
    muxer.finalize();

    const { buffer } = target;
    onProgress({
      phase: 'done',
      percent: 100,
      message: 'Export complete!',
      engine: 'webcodecs',
    });

    return new Blob([buffer], { type: 'video/mp4' });
  } finally {
    refVideo.pause();
    refVideo.removeAttribute('src');
    refVideo.load();
    for (const v of replacementVideos.values()) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    replacementVideos.clear();
    replacementImages.clear();
  }
}

async function exportWithFfmpegFallback(params: {
  referenceFile: File;
  customAudioFile: File | null;
  metadata: VideoMetadata;
  slots: TimelineSlot[];
  options: ExportOptions;
  onProgress: (p: ExportProgress) => void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const { referenceFile, metadata, options, onProgress } = params;
  const { width, height } = getOutputDimensions(metadata, options);

  onProgress({
    phase: 'preparing',
    percent: 10,
    message: 'Loading FFmpeg.wasm fallback engine…',
    engine: 'ffmpeg',
  });

  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const { fetchFile } = await import('@ffmpeg/util');

  const ffmpeg = new FFmpeg();
  ffmpeg.on('progress', ({ progress }) => {
    const pct = 20 + Math.round(Math.max(0, Math.min(1, progress)) * 75);
    onProgress({
      phase: 'encoding',
      percent: pct,
      message: `Transcoding with FFmpeg.wasm (${pct}%)…`,
      engine: 'ffmpeg',
    });
  });

  await ffmpeg.load();
  await ffmpeg.writeFile('input.mp4', await fetchFile(referenceFile));

  const scaleFilter =
    options.aspect === '9:16'
      ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
      : `scale=${width}:${height}`;

  await ffmpeg.exec([
    '-i',
    'input.mp4',
    '-vf',
    scaleFilter,
    '-r',
    String(options.fps),
    '-c:v',
    'libx264',
    '-b:v',
    `${options.bitrateMbps}M`,
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    'output.mp4',
  ]);

  const data = await ffmpeg.readFile('output.mp4');
  const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);

  onProgress({
    phase: 'done',
    percent: 100,
    message: 'Export complete!',
    engine: 'ffmpeg',
  });

  return new Blob([copy.buffer], { type: 'video/mp4' });
}
