import { createId, clamp } from '@/lib/utils';
import type { MediaAsset, TimelineSlot } from '@/types/project';

export type BeatPacing = 'chill' | 'balanced' | 'hype';

/**
 * Finds the loudest sustained energy spike (beat drop) using a 2-second rolling RMS window.
 * Returns the timestamp in seconds where the drop hits.
 */
export function findBeatDropTime(energyEnvelope: number[], duration: number): number {
  if (!energyEnvelope.length || duration <= 4) return 0;

  const totalBars = energyEnvelope.length;
  const barsPerSec = totalBars / duration;
  const windowBars = Math.max(2, Math.round(barsPerSec * 2.0));

  let bestJump = -1;
  let bestIdx = Math.floor(totalBars * 0.25);

  for (let i = windowBars; i < totalBars - windowBars; i++) {
    let prevSum = 0;
    let nextSum = 0;
    for (let k = 0; k < windowBars; k++) {
      prevSum += energyEnvelope[i - windowBars + k];
      nextSum += energyEnvelope[i + k];
    }
    const prevAvg = prevSum / windowBars;
    const nextAvg = nextSum / windowBars;
    // Reward big positive jump into sustained high energy
    const score = (nextAvg - prevAvg) * 0.65 + nextAvg * 0.35;
    if (score > bestJump) {
      bestJump = score;
      bestIdx = i;
    }
  }

  return Number(((bestIdx / totalBars) * duration).toFixed(2));
}

/**
 * Decodes an audio File into a Web Audio AudioBuffer.
 */
export async function decodeAudioFile(file: File): Promise<AudioBuffer> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const raw = await file.arrayBuffer();
    return await ctx.decodeAudioData(raw.slice(0));
  } finally {
    void ctx.close().catch(() => {});
  }
}

/**
 * Encodes a list of Float32Array channel slices into a 16-bit PCM WAV File.
 */
function encodeChannelsToWavFile(
  channels: Float32Array[],
  sampleRate: number,
  frameCount: number,
  fileName: string
): File {
  const numChannels = channels.length;
  const bytesPerSample = 2; // 16-bit PCM
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const s = clamp(channels[ch][i], -1, 1);
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }

  return new File([arrayBuffer], fileName, { type: 'audio/wav' });
}

/**
 * Slices [startSec, endSec] from an AudioBuffer into a downloadable/playable PCM WAV File
 * entirely in the browser with zero external libraries.
 */
export function sliceAudioBufferToWavFile(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  fileName = 'trimmed-song.wav'
): File {
  const sampleRate = buffer.sampleRate;
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const startSample = clamp(Math.floor(startSec * sampleRate), 0, buffer.length - 1);
  const endSample = clamp(Math.ceil(endSec * sampleRate), startSample + 1, buffer.length);
  const frameCount = endSample - startSample;

  const sliced: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    sliced.push(buffer.getChannelData(ch).subarray(startSample, endSample));
  }

  return encodeChannelsToWavFile(sliced, sampleRate, frameCount, fileName);
}

/**
 * Removes [removeStartSec, removeEndSec] from an AudioBuffer by splicing
 * [0, removeStart) directly into [removeEnd, end) and encoding to PCM WAV.
 */
export function removeAudioRangeToWavFile(
  buffer: AudioBuffer,
  removeStartSec: number,
  removeEndSec: number,
  fileName = 'edited-audio.wav'
): File {
  const sampleRate = buffer.sampleRate;
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const startSample = clamp(Math.floor(removeStartSec * sampleRate), 0, buffer.length);
  const endSample = clamp(Math.ceil(removeEndSec * sampleRate), startSample, buffer.length);
  const firstLen = startSample;
  const secondLen = Math.max(0, buffer.length - endSample);
  const totalLen = Math.max(1, firstLen + secondLen);

  const spliced: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const out = new Float32Array(totalLen);
    if (firstLen > 0) {
      out.set(src.subarray(0, firstLen), 0);
    }
    if (secondLen > 0) {
      out.set(src.subarray(endSample, buffer.length), firstLen);
    }
    spliced.push(out);
  }

  return encodeChannelsToWavFile(spliced, sampleRate, totalLen, fileName);
}

/**
 * Generates beat-synced cut boundaries (relative to 0.00s of the trimmed clip)
 * based on pacing vibe ('chill' | 'balanced' | 'hype').
 */
export function computeBeatCutBoundaries(params: {
  beats: number[];
  energyEnvelope: number[];
  fullDuration: number;
  regionStart: number;
  regionEnd: number;
  pacing: BeatPacing;
}): number[] {
  const { beats, energyEnvelope, fullDuration, regionStart, regionEnd, pacing } = params;
  const clipDuration = Math.max(0.5, regionEnd - regionStart);

  // Filter beats inside selected region and shift to 0-based trimmed time
  const regionBeats = beats
    .filter((b) => b > regionStart + 0.25 && b < regionEnd - 0.25)
    .map((b) => Number((b - regionStart).toFixed(3)));

  // Fallback to even grid if track had too few detected beats
  if (regionBeats.length < 2) {
    const step = pacing === 'chill' ? 2.5 : pacing === 'balanced' ? 1.25 : 0.65;
    const cuts: number[] = [];
    for (let t = step; t < clipDuration - 0.25; t += step) {
      cuts.push(Number(t.toFixed(3)));
    }
    return cuts;
  }

  const getEnergyAt = (absTime: number): number => {
    if (!energyEnvelope.length || fullDuration <= 0) return 0.5;
    const idx = clamp(
      Math.floor((absTime / fullDuration) * (energyEnvelope.length - 1)),
      0,
      energyEnvelope.length - 1
    );
    return energyEnvelope[idx];
  };

  const selected: number[] = [];
  let lastBeatIndex = -1;

  for (let i = 0; i < regionBeats.length; i++) {
    const relT = regionBeats[i];
    const absT = regionStart + relT;
    const energy = getEnergyAt(absT);

    const stride =
      pacing === 'chill'
        ? 4
        : pacing === 'hype'
        ? 1
        : energy > 0.72
        ? 1 // Tighten automatically during high-energy drop sections
        : 2;

    if (lastBeatIndex === -1 || i - lastBeatIndex >= stride) {
      const prevTime = selected[selected.length - 1] ?? 0;
      if (relT - prevTime >= 0.28) {
        selected.push(relT);
        lastBeatIndex = i;
      }
    }
  }

  return selected;
}

/**
 * Creates TimelineSlot[] starting at 0.00s for the trimmed song clip and
 * auto-assigns uploaded photos/videos in order (cycling cleanly if fewer clips).
 */
export function buildBeatSyncSlots(params: {
  cutBoundaries: number[];
  clipDuration: number;
  assets: MediaAsset[];
}): TimelineSlot[] {
  const { cutBoundaries, clipDuration, assets } = params;
  const bounds = [0, ...cutBoundaries.filter((t) => t > 0.2 && t < clipDuration - 0.2), clipDuration];

  const slots: TimelineSlot[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const startTime = Number(bounds[i].toFixed(3));
    const endTime = Number(bounds[i + 1].toFixed(3));
    const duration = Math.max(0.2, Number((endTime - startTime).toFixed(3)));
    const asset = assets.length > 0 ? assets[i % assets.length] : undefined;

    if (asset && (asset.kind === 'photo' || asset.kind === 'video')) {
      const trimOffset =
        asset.kind === 'video' && asset.duration && asset.duration > duration
          ? Number(
              Math.min(asset.duration * 0.2, Math.max(0, asset.duration - duration)).toFixed(2)
            ) // 20% in to avoid shaky starts, clamped so remaining length still fills the slot
          : 0;
      slots.push({
        id: createId('slot'),
        index: i,
        startTime,
        endTime,
        duration,
        sourceType: asset.kind,
        replacementFile: asset.file,
        replacementUrl: asset.url,
        replacementName: asset.name,
        replacementDuration: asset.duration,
        thumbnailUrl: asset.thumbnailUrl || (asset.kind === 'photo' ? asset.url : ''),
        cropMode: 'fill',
        panX: 0,
        panY: 0,
        zoom: 1,
        trimOffset,
        shortClipMode: 'freeze',
        alignedToBeat: true,
      });
    } else {
      slots.push({
        id: createId('slot'),
        index: i,
        startTime,
        endTime,
        duration,
        sourceType: 'original',
        thumbnailUrl: '',
        cropMode: 'fill',
        panX: 0,
        panY: 0,
        zoom: 1,
        trimOffset: 0,
        alignedToBeat: true,
      });
    }
  }

  return slots;
}
