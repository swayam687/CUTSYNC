/// <reference lib="webworker" />

interface FrameDiffRequest {
  type: 'diff';
  prevHist: Float32Array;
  currHist: Float32Array;
  prevLum: number;
  currLum: number;
}

interface ComputeFrameRequest {
  type: 'frame';
  seq: number;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

interface ResetRequest {
  type: 'reset';
}

type WorkerRequest = FrameDiffRequest | ComputeFrameRequest | ResetRequest;

// 16 bins per channel (R, G, B) = 48 total histogram bins
const BINS_PER_CHANNEL = 16;
const HIST_LEN = BINS_PER_CHANNEL * 3;

let lastHist: Float32Array | null = null;
let lastLum: number | null = null;

function computeHistogramAndLuminance(
  rgba: Uint8ClampedArray,
  pixelCount: number
): { hist: Float32Array; lum: number } {
  const hist = new Float32Array(HIST_LEN);
  let lumSum = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];

    // Quantize 0..255 into 16 bins
    hist[r >> 4] += 1;
    hist[BINS_PER_CHANNEL + (g >> 4)] += 1;
    hist[BINS_PER_CHANNEL * 2 + (b >> 4)] += 1;

    // Rec. 709 relative luminance normalized 0..1
    lumSum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  // Normalize histogram so bin sums per channel equal 1
  const inv = pixelCount > 0 ? 1 / pixelCount : 0;
  for (let i = 0; i < HIST_LEN; i++) {
    hist[i] *= inv;
  }

  return { hist, lum: pixelCount > 0 ? lumSum / pixelCount : 0 };
}

function chiSquareDistance(h1: Float32Array, h2: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < h1.length; i++) {
    const a = h1[i];
    const b = h2[i];
    const denom = a + b;
    if (denom > 1e-6) {
      const diff = a - b;
      sum += (diff * diff) / denom;
    }
  }
  // Divide by 3 channels so typical range is ~0..2
  return sum / 3;
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;

  if (msg.type === 'reset') {
    lastHist = null;
    lastLum = null;
    self.postMessage({ type: 'reset-ok' });
    return;
  }

  if (msg.type === 'diff') {
    const chiSquare = chiSquareDistance(msg.prevHist, msg.currHist);
    const lumDelta = Math.abs(msg.currLum - msg.prevLum);
    self.postMessage({ type: 'diff-result', chiSquare, lumDelta });
    return;
  }

  if (msg.type === 'frame') {
    const pixelCount = msg.width * msg.height;
    const { hist, lum } = computeHistogramAndLuminance(msg.rgba, pixelCount);

    let chiSquare = 0;
    let lumDelta = 0;
    if (lastHist !== null && lastLum !== null) {
      chiSquare = chiSquareDistance(lastHist, hist);
      lumDelta = Math.abs(lum - lastLum);
    }

    lastHist = hist;
    lastLum = lum;

    self.postMessage({
      type: 'frame-result',
      seq: msg.seq,
      chiSquare,
      lumDelta,
    });
  }
};
