# CUTSYNC

**Every edit has a rhythm. Find it. Replace it. Make it yours.**

CUTSYNC is a browser-based, **zero-AI** reference video template editor. Upload any short-form edit or reel, automatically detect its exact cuts and beats locally in your browser, swap individual shots with your own photos or videos (or keep the original clip), preview continuously with synced audio, and export an Instagram-ready MP4.

---

## The Problem It Solves

Recreating the pacing of a great Reel, TikTok, or montage usually forces creators to do tedious manual work:

1. Scrub frame-by-frame in an editor to find every cut timestamp.
2. Drop markers on every music beat by ear.
3. Manually trim and align every replacement photo/video to fit each exact duration.
4. Re-export and hope the bitrate/aspect ratio doesn't turn blurry after upload.

On top of that, most modern template tools either lock you into closed apps, watermark exports, upload your personal footage to cloud servers, or charge credits for "AI" features that a simple deterministic algorithm handles faster and more reliably.

---

## Why This Approach

CUTSYNC solves the entire workflow with **deterministic signal processing directly inside the browser**:

- **Cut Detection (`src/engine/cutDetector.ts` + `cutDetector.worker.ts`)**
  - Downscales sampled frames to `160×90` inside a Web Worker so mobile RAM stays low.
  - Computes **Chi-Square RGB histogram difference** + **mean luminance delta** between consecutive frames.
  - Applies **MAD-based adaptive thresholding** with a minimum shot guard (`0.2s–0.45s`) so camera flashes and strobes don't trigger false cuts.
  - Runs a **frame-accurate refinement pass** (`1/30s` steps inside `±0.14s`) around every candidate cut so old footage doesn't bleed across boundaries.
  - Caches raw signal curves so changing sensitivity (**Low / Medium / High**) re-thresholds cuts without re-decoding the whole video.
- **Beat & BPM Detection (`src/engine/beatDetector.ts`)**
  - Decodes audio locally using the **Web Audio API**.
  - Runs a pure TypeScript **Radix-2 Cooley-Tukey FFT** to compute **RMS energy** and **spectral flux**, detects onset peaks with local adaptive thresholding, and estimates **BPM** via inter-onset-interval (IOI) histogram clustering.
  - Visualizes the real audio waveform using **WaveSurfer.js** with beat markers overlaid directly on the timeline.
- **Continuous Live Preview (`src/engine/previewRenderer.ts`)**
  - Uses an HTML5 `<canvas>` synced to the master audio/video clock via `requestAnimationFrame`.
  - Pre-buffers the next replacement video slot ahead of the cut and retains the last valid frame during seeks to prevent black frames.
- **Instagram-Ready MP4 Export (`src/engine/exportEngine.ts`)**
  - Renders frame-by-frame onto an **`OffscreenCanvas`** (with `imageSmoothingQuality = 'high'`) matching the exact preview framing, pan, zoom, and trim offset.
  - Encodes **H.264 + AAC** using **WebCodecs API + `mp4-muxer`** (hardware-accelerated first, software fallback) with cut-aligned keyframes and configurable bitrate (`6–16 Mbps`, default `10 Mbps` at `1080×1920 30fps`).
  - Includes a full slot-aware **`FFmpeg.wasm`** fallback for browsers without WebCodecs.
- **Local Persistence (`src/engine/projectStorage.ts`)**
  - Auto-saves project state, slot metadata, thumbnails, and uploaded media blobs to **IndexedDB** so refreshing the browser restores your work intact.

---

## Other Ways to Solve This (and Why I Chose This Way)

| Approach | Pros | Drawbacks | Why CUTSYNC Didn't Use It |
| :--- | :--- | :--- | :--- |
| **AI / Vision APIs** | Can understand semantic scenes and subjects. | Slow, requires API keys/cost, non-deterministic results, and sends user videos to third-party servers. | Detecting hard cuts and audio beats is a classic signal-processing problem. You don't need an LLM or ML model to measure histogram spikes or spectral flux. |
| **Server-Side FFmpeg Backend** | Consistent encoding regardless of user hardware; can process huge files. | Requires uploading large videos, paying for compute/storage/bandwidth, and handling user privacy/retention. | Running locally removes server costs completely, keeps footage private, and lets the user start editing instantly with zero upload wait. |
| **Pure FFmpeg.wasm in Browser** | Familiar CLI tooling, works without WebCodecs. | Heavy WASM download, slower single-threaded encoding, high RAM pressure on mobile Safari/Chrome. | Used only as a **fallback**. Primary export uses native **WebCodecs + `mp4-muxer`** for faster hardware-accelerated H.264 encoding and lower memory usage. |
| **Heavy Desktop NLEs** | Maximum creative control and effects. | Slow setup for quick template swaps, steep learning curve, poor phone workflow. | CUTSYNC stays laser-focused on one job: **detect rhythm → replace slots → preview → export**. No filters, stickers, or bloated menus. |
| **CUTSYNC (Web Worker + Web Audio FFT + WebCodecs + IndexedDB)** | **Zero server cost, zero AI, 100% private, deterministic, fast on laptop & phone, auto-saves locally.** | Depends on browser codec support (handled via FFmpeg.wasm fallback). | Best balance of speed, privacy, accuracy, reliability, and mobile + desktop usability. |

---

## Key Features

- **Adaptive Desktop & Mobile UI**
  - **Desktop (`lg+`)**: Resizable studio layout (`react-resizable-panels`) with Media Library, Live Preview, Slot Inspector, and a 4-track interactive Timeline (`localStorage` persists panel sizes).
  - **Mobile (`< lg`)**: Pinned Preview on top with touch-friendly Slot Cards below. **Tap** jumps to the slot and pauses; **long-press (`450ms`)** or tap **Crop** opens a swipe-to-dismiss `Vaul` bottom drawer.
- **Per-Slot Non-Destructive Editing**
  - Every slot defaults to `original`. Replacing Slot #3 never alters other slots' timing, order, or footage.
  - **Keep Original** reverts any slot back to the reference clip in one click.
  - **Manual Cuts**: Split at playhead (**Add Cut** or press `S`) when auto-detection misses a cut, drag cut boundaries to adjust timing, or merge unwanted cuts back.
  - **Smart Clip Length Handling**:
    - *Shorter replacement video*: Shows an exact shortfall warning (e.g., `1.40s shorter`) and defaults to **Freeze Last Frame** (with an optional **Loop Clip** toggle) so old reference media never bleeds through.
    - *Longer replacement video*: Visual **Select Clip Part** slice picker lets you choose which exact window plays inside the slot.
  - **Framing Controls**: `Fill` / `Fit`, `Zoom` (`1×–3×`), `Pan X`, and `Pan Y` per slot, updated live in preview and matched identically in export.
- **Custom Audio Track Support**
  - If the reference video has no audio, beat detection skips cleanly and you can upload your own MP3/WAV track.
- **Undo / Redo & Local Auto-Save**
  - Full Undo/Redo stack (`Ctrl+Z` / `Ctrl+Y`) and debounced IndexedDB auto-save.

---

## Keyboard Shortcuts (Desktop)

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `←` / `→` | Previous / Next Cut |
| `S` | Split / Add Cut at Playhead |
| `Ctrl + Z` | Undo |
| `Ctrl + Y` / `Ctrl + Shift + Z` | Redo |

---

## Tech Stack

- **UI & State**: React 18, TypeScript, Vite, Tailwind CSS, Zustand, Lucide React
- **Studio UX**: `react-resizable-panels`, `vaul`, `motion`, `sonner`, `wavesurfer.js`
- **Signal Processing**: Web Workers, OffscreenCanvas/Canvas 2D, Web Audio API (custom Radix-2 FFT)
- **Export**: WebCodecs API + `mp4-muxer` (primary), `@ffmpeg/ffmpeg` (fallback)
- **Persistence**: IndexedDB (`idb`)

---

## Run Locally

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in Chrome or Edge.

To test on your phone over the same Wi-Fi network:

```bash
npm run dev -- --host
```

Then open the **Network** URL printed in your terminal on your phone.

### Build for Production

```bash
npm run build
npm run preview
```

> **Note**: `vite.config.ts` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` so `FFmpeg.wasm` fallback compatibility works cleanly when needed.
