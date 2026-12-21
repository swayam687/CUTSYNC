import type { BeatAnalysis } from '@/types/project';

// Pure deterministic Radix-2 Cooley-Tukey FFT (no external libraries, zero ML)
function fft(real: Float32Array, imag: Float32Array): void {
  const n = real.length;
  if (n <= 1) return;

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
      const ti = imag[i];
      imag[i] = imag[j];
      imag[j] = ti;
    }
  }

  // Butterfly passes
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepR = Math.cos(angle);
    const wStepI = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k++) {
        const ur = real[i + k];
        const ui = imag[i + k];
        const vr = real[i + k + half] * wr - imag[i + k + half] * wi;
        const vi = real[i + k + half] * wi + imag[i + k + half] * wr;

        real[i + k] = ur + vr;
        imag[i + k] = ui + vi;
        real[i + k + half] = ur - vr;
        imag[i + k + half] = ui - vi;

        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

export function emptyBeatAnalysis(): BeatAnalysis {
  return {
    bpm: 0,
    beats: [],
    confidence: 0,
    energyEnvelope: [],
    source: 'none',
  };
}

export async function analyzeAudioBeats(
  file: File,
  source: 'reference' | 'custom'
): Promise<BeatAnalysis> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return emptyBeatAnalysis();

  let audioCtx: AudioContext | null = null;
  let audioBuffer: AudioBuffer;

  try {
    const raw = await file.arrayBuffer();
    audioCtx = new AudioCtx();
    audioBuffer = await audioCtx.decodeAudioData(raw.slice(0));
  } catch {
    return emptyBeatAnalysis();
  } finally {
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
    }
  }

  const sampleRate = audioBuffer.sampleRate;
  const duration = audioBuffer.duration;
  const numChannels = audioBuffer.numberOfChannels;
  const totalSamples = audioBuffer.length;

  if (totalSamples < 1024 || duration < 0.25) {
    return emptyBeatAnalysis();
  }

  // Mix down to mono
  const mono = new Float32Array(totalSamples);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < totalSamples; i++) {
      mono[i] += data[i] / numChannels;
    }
  }

  // Compute RMS + spectral flux on overlapping Hann-windowed frames
  const frameSize = 1024;
  const hopSize = 512;
  const frameCount = Math.max(0, Math.floor((totalSamples - frameSize) / hopSize));
  if (frameCount < 4) return emptyBeatAnalysis();

  const hann = new Float32Array(frameSize);
  for (let i = 0; i < frameSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameSize - 1)));
  }

  const real = new Float32Array(frameSize);
  const imag = new Float32Array(frameSize);
  const halfBins = frameSize >> 1;
  const prevMag = new Float32Array(halfBins);

  const spectralFlux = new Float32Array(frameCount);
  const rmsValues = new Float32Array(frameCount);
  const hopSec = hopSize / sampleRate;

  let maxRms = 0;

  for (let f = 0; f < frameCount; f++) {
    const offset = f * hopSize;
    let sumSq = 0;

    for (let i = 0; i < frameSize; i++) {
      const s = mono[offset + i];
      sumSq += s * s;
      real[i] = s * hann[i];
      imag[i] = 0;
    }

    const rms = Math.sqrt(sumSq / frameSize);
    rmsValues[f] = rms;
    if (rms > maxRms) maxRms = rms;

    fft(real, imag);

    let flux = 0;
    for (let b = 1; b < halfBins; b++) {
      const mag = Math.sqrt(real[b] * real[b] + imag[b] * imag[b]);
      const diff = mag - prevMag[b];
      if (diff > 0) flux += diff;
      prevMag[b] = mag;
    }
    spectralFlux[f] = flux;
  }

  // Downsample energy envelope for timeline waveform visualization (~240 bars max)
  const targetBars = Math.min(240, frameCount);
  const blockSize = Math.max(1, Math.floor(frameCount / targetBars));
  const energyEnvelope: number[] = [];
  for (let b = 0; b < targetBars; b++) {
    let peak = 0;
    const start = b * blockSize;
    const end = Math.min(frameCount, start + blockSize);
    for (let i = start; i < end; i++) {
      if (rmsValues[i] > peak) peak = rmsValues[i];
    }
    energyEnvelope.push(maxRms > 0 ? Number((peak / maxRms).toFixed(3)) : 0);
  }

  // Combine normalized spectral flux & RMS onset delta
  const maxFlux = Math.max(...spectralFlux, 1e-6);
  const onsetCurve = new Float32Array(frameCount);
  for (let f = 1; f < frameCount; f++) {
    const normFlux = spectralFlux[f] / maxFlux;
    const normRmsDelta = Math.max(0, (rmsValues[f] - rmsValues[f - 1]) / (maxRms || 1));
    onsetCurve[f] = normFlux * 0.72 + normRmsDelta * 0.28;
  }

  // Adaptive local threshold peak-picking
  const windowFrames = Math.max(6, Math.round(0.38 / hopSec));
  const minPeakGapFrames = Math.max(4, Math.round(0.24 / hopSec)); // up to ~250 BPM max
  const beats: number[] = [];
  let lastBeatFrame = -minPeakGapFrames;

  for (let f = 1; f < frameCount - 1; f++) {
    const val = onsetCurve[f];
    if (val < 0.14) continue;
    if (val < onsetCurve[f - 1] || val < onsetCurve[f + 1]) continue;
    if (f - lastBeatFrame < minPeakGapFrames) continue;

    const wStart = Math.max(0, f - windowFrames);
    const wEnd = Math.min(frameCount, f + windowFrames + 1);
    let sum = 0;
    for (let k = wStart; k < wEnd; k++) sum += onsetCurve[k];
    const localMean = sum / (wEnd - wStart);

    if (val > localMean * 1.48 + 0.05) {
      beats.push(Number((f * hopSec).toFixed(3)));
      lastBeatFrame = f;
    }
  }

  // Estimate BPM via inter-onset-interval (IOI) histogram clustering (60–180 BPM)
  const histogram = new Array<number>(121).fill(0); // index 0 = 60 BPM, index 120 = 180 BPM
  for (let i = 0; i < beats.length; i++) {
    for (let j = i + 1; j < Math.min(beats.length, i + 6); j++) {
      const interval = beats[j] - beats[i];
      if (interval < 0.25 || interval > 1.5) continue;
      let bpm = 60 / interval;
      while (bpm < 60) bpm *= 2;
      while (bpm > 180) bpm /= 2;
      const bin = Math.round(bpm) - 60;
      if (bin >= 0 && bin <= 120) {
        histogram[bin] += 1;
        if (bin > 0) histogram[bin - 1] += 0.35;
        if (bin < 120) histogram[bin + 1] += 0.35;
      }
    }
  }

  let bestBin = 60; // default 120 fallback index
  let bestWeight = 0;
  let totalWeight = 0;
  for (let i = 0; i < histogram.length; i++) {
    totalWeight += histogram[i];
    if (histogram[i] > bestWeight) {
      bestWeight = histogram[i];
      bestBin = i;
    }
  }

  const estimatedBpm = beats.length >= 3 && bestWeight > 0 ? bestBin + 60 : 0;
  const confidence = totalWeight > 0 ? Math.min(1, bestWeight / (totalWeight * 0.22)) : 0;

  return {
    bpm: estimatedBpm,
    beats,
    confidence: Number(confidence.toFixed(2)),
    energyEnvelope,
    source,
    audioName: file.name,
  };
}
