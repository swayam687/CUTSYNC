<div align="center">

# CUTSYNC

**Every edit has a rhythm. Find it. Replace it. Make it yours.**

A local-first, browser-based video template & beat-sync editor for Instagram Reels, YouTube Shorts, and TikTok — built to run smoothly on both laptops and phones.

[![React](https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Vite](https://img.shields.io/badge/Vite-6.1-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev)
[![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![PWA Ready](https://img.shields.io/badge/PWA-Installable-7C3AED?style=flat-square)](https://cutsync-psi.vercel.app)
[![License](https://img.shields.io/badge/License-MIT-A1A1AA?style=flat-square)](#roadmap--license)
[![Status](https://img.shields.io/badge/Status-Live-22C55E?style=flat-square)](https://cutsync-psi.vercel.app)

**[Launch Live App](https://cutsync-psi.vercel.app)** · **[Report a Bug](https://github.com/swayam687/CUTSYNC/issues)**

<br />

![CUTSYNC App Demo](./assets/demo.gif)

</div>

---

## The Problem

Short-form creators, editors, and everyday phone users love recreating trending edits — but doing it manually is slow and frustrating:

- **Manual cut hunting:** Scrubbing frame-by-frame to mark every scene change by hand.
- **Tedious beat matching:** Trying to line up photos and video clips to music drops by ear.
- **Blurry re-uploads:** Losing crispness after exporting at the wrong resolution, aspect ratio, or bitrate.
- **Heavy, locked-in tools:** Most template apps require desktop software, add watermarks, charge per-credit fees, or upload all of your personal raw clips to remote servers just to render a 15-second reel.

---

## Why This Solution? (Design Philosophy)

CUTSYNC is designed around a simple principle: **let the browser do the heavy lifting, and keep the workflow laser-focused.**

| Decision | Why It Matters |
| :--- | :--- |
| **Local-First Processing** | Video analysis, beat detection, live preview, local saves, and MP4 encoding all run directly in the browser. Your unreplaced personal media stays private on your device. |
| **Deterministic Rhythm Detection** | Scene cuts and music beats are detected locally using fast, predictable signal processing — zero AI API cost, zero waiting in cloud render queues, and instant offline usability. |
| **Hardware-Accelerated Browser Export** | Uses **WebCodecs + `mp4-muxer`** (with an automatic `FFmpeg.wasm` fallback) to produce sharp, watermark-free MP4s with high-bitrate H.264 video and AAC audio. |
| **Direct-to-CDN Media Sync** | When users opt in to share a template in **Explore**, the browser requests a short-lived signature and uploads directly to Cloudinary — keeping the API backend lightweight, fast, and free of large video proxy bottlenecks. |
| **Phone + Laptop First** | Adaptive interface: a resizable multi-track studio on desktop and native swipe-up slot cards/drawers on mobile, installable as an offline-capable **PWA**. |

---

## Key Features

- **Recreate Any Reel (`Copy a Reel`):** Upload a reference video (MP4, MOV, or WebM) or import a supported link to automatically detect visual cuts, music beats, and BPM — then swap any shot with your own photo or clip without disturbing the rest of the edit.
- **Build Straight from a Song (`Create from Song`):** Load a local `.mp3`/`.wav`/`.m4a` file or paste a supported song link, scrub the waveform with `15s` / `30s` / `Custom` windows, snap to the **Beat Drop**, pick a pacing vibe (*Chill*, *Balanced*, or *Fast Hype*), and bulk-drop photos/videos to auto-generate a beat-synced timeline.
- **Non-Destructive Slot Editing:** Every segment becomes an independent slot with **Keep Original**, **Fit / Fill**, **Zoom**, **Pan X/Y**, **Trim Offset**, short-clip handling (*Freeze* or *Loop*), manual cut splitting/merging, and **Delete Part / Beat Range** with optional audio ripple-cutting.
- **Reel-Ready Captions & Styling:** Five built-in Google Font presets (*Handwritten Marker*, *Bold Reel*, *Clean Modern*, *Cinematic Serif*, *Typewriter*), drag-to-position on the preview canvas, timeline resize handles, **Apply Style to All**, script auto-sync, reusable **Caption Blueprints**, and subtle per-slot transitions & filters.
- **Optional Hybrid Text Detection:** Automatically pre-fill on-screen captions using **Local Offline OCR** (`tesseract.js`) or optional **Vision AI** with your own browser-stored key (never sent to any admin dashboard).
- **Smooth Live Preview & Crisp Export:** Real-time canvas preview synchronized to audio with **zero echo**, safe-zone overlay guides, and export tiers ranging from **Mobile Fast (720p)** and **Instagram Best (1080p)** up to **Studio Master (Near-Lossless)**.
- **Real-Time Progress Tracking:** Displays actual elapsed `MM:SS` timers during both video analysis and MP4 export, alongside frame-measured time-remaining estimates.
- **Opt-In Community Explore:** Export with consent to publish **Before & After** showcases and anonymized template blueprints across all devices — with 1-tap remixing and an automatic background retry queue.
- **Local Persistence & Offline PWA:** Auto-saves projects and media blobs in **IndexedDB** with Undo/Redo, plus an installable Progressive Web App shell that boots cleanly offline.

---

## Visual Showcase

> Drop real screenshots and a short demo GIF into `./assets/` using the filenames listed below to bring this section to life.

| Desktop Studio Workspace | Mobile Slot-Card Editor |
| :---: | :---: |
| ![Desktop Studio Workspace](./assets/desktop-studio.png) | ![Mobile Slot-Card Editor](./assets/mobile-editor.png) |

| Create from Song (Waveform Scrubber) | Explore Community (Before & After) |
| :---: | :---: |
| ![Create from Song Waveform Scrubber](./assets/song-mode.png) | ![Explore Community Templates](./assets/explore-tab.png) |

---

## High-Level Architecture

```mermaid
flowchart LR
    subgraph Client["User Browser (React + Vite PWA)"]
        UI["Adaptive Studio UI\n(Desktop + Mobile)"]
        Engine["Local Processing Engine\n(Web Worker · Web Audio · WebCodecs)"]
        IDB[("IndexedDB\n(Projects & Offline Media)")]
        UI <--> Engine
        UI <--> IDB
    end

    subgraph API["Backend API (FastAPI on Render)"]
        Routes["Link Fetcher · Upload Signing\nTemplate Metadata · Admin API"]
    end

    subgraph Cloud["Cloud Persistence"]
        CDN[("Cloudinary\n(Video CDN)")]
        DB[("Neon PostgreSQL\n(Template Blueprints)")]
    end

    UI -- "Metadata & Signed URL Requests" --> Routes
    UI -- "Direct Signed Video Upload\n(Opt-In Explore)" --> CDN
    CDN -- "Streamed Playback URLs" --> UI
    Routes <--> DB
    Routes -- "Asset Cleanup (Admin)" --> CDN
```

---

## Tech Stack

| Category | Technologies |
| :--- | :--- |
| **Frontend** | React 18, TypeScript 5.7, Vite 6, Tailwind CSS, Zustand, Lucide React |
| **UI / UX & Audio** | `motion`, `vaul`, `react-resizable-panels`, `sonner`, `wavesurfer.js` |
| **Media Processing** | WebCodecs API, `mp4-muxer`, `@ffmpeg/ffmpeg` (fallback), Web Audio API, Web Workers |
| **Optional Text OCR** | `tesseract.js` (offline browser OCR), `@google/genai` (optional user-supplied key) |
| **Backend** | Python 3.12, FastAPI, Uvicorn, `httpx`, `yt-dlp`, `slowapi`, `python-multipart` |
| **Database & Media** | IndexedDB (`idb`), Neon PostgreSQL (`asyncpg`), Cloudinary |
| **Hosting & Delivery** | Vercel (Frontend + PWA), Render + Docker (Backend API) |

---

## Getting Started (Quickstart)

### Prerequisites
- **Node.js** `18+` and **npm**
- **Python** `3.12+` *(optional — required only for link fetching, Explore Cloud sync, and the Admin panel)*
- **FFmpeg** *(optional locally — included in `backend/Dockerfile` for media merging)*

### 1. Clone the Repository
```bash
git clone https://github.com/swayam687/CUTSYNC.git
cd CUTSYNC
```

### 2. Run the Frontend
```bash
npm install
npm run dev
```
Open **`http://localhost:5173`** in your browser. Core editing, beat-sync mode, live preview, local saves, and MP4 export all work right away without needing a backend.

### 3. Run the Backend *(Optional)*
```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```
Health check: `GET http://localhost:8000/api/health`

### 4. Environment Variables (`.env.example`)
Create a `.env` file locally (never commit it) using safe placeholders:

```env
# Frontend (Vercel / Vite)
VITE_API_URL=http://localhost:8000
VITE_GEMINI_API_KEY=YOUR_OPTIONAL_GEMINI_API_KEY_HERE

# Backend (Render / FastAPI)
DATABASE_URL=YOUR_NEON_POSTGRES_CONNECTION_STRING_HERE
CLOUDINARY_CLOUD_NAME=YOUR_CLOUDINARY_CLOUD_NAME_HERE
CLOUDINARY_API_KEY=YOUR_CLOUDINARY_API_KEY_HERE
CLOUDINARY_API_SECRET=YOUR_CLOUDINARY_API_SECRET_HERE
ADMIN_SECRET=YOUR_STRONG_ADMIN_PASSCODE_HERE
FRONTEND_URL=http://localhost:5173
```

---

## Project Structure

```text
CUTSYNC/
├── backend/              # FastAPI service, Dockerfile, and Python dependencies
├── public/               # PWA manifest, service worker, and app icons
├── src/
│   ├── components/       # Studio UI, Timeline, Explore, Admin, and Song Mode views
│   ├── engine/           # Browser media engine (cut/beat analysis, preview, MP4 export)
│   ├── lib/              # Persistence helpers, cloud sync client, and utilities
│   ├── store/            # Zustand state store with Undo/Redo history
│   ├── types/            # Shared TypeScript interfaces
│   ├── utils/            # Lightweight client utilities (e.g., network check)
│   ├── App.tsx           # Root application router and lifecycle shell
│   └── main.tsx          # Entry point and production PWA service worker registration
├── index.html            # Font loading and PWA/mobile metadata
├── render.yaml           # Render deployment configuration for the Docker backend
├── vercel.json           # Vercel deployment configuration for the frontend
└── package.json          # Frontend dependencies and build scripts
```

---

## Roadmap & License

### Upcoming Improvements
- **Live Cloud Upload Progress Bar:** Byte-level MB/% transfer readout during Explore publishing.
- **Speed Ramps & Curves:** Per-slot playback speed controls aligned to beat drops.
- **One-Tap Beat Align:** Snap manually adjusted cuts onto the nearest detected beat marker.
- **Multi-Track Audio Mixing:** Blend original clip audio with custom song tracks.
- **Explore Search & Filters:** Filter community templates by BPM, duration, aspect ratio, and tags.

### License & Acknowledgments
Released under the **MIT License** *(add a `LICENSE` file if you wish to distribute formally)*.

Built with open-source tooling including React, Vite, FastAPI, WebCodecs, `mp4-muxer`, FFmpeg.wasm, WaveSurfer.js, and Tesseract.js.

> **Browser tip:** If you use an aggressive built-in Ad/Tracker Blocker with *Same Origin Blocking* enabled, allow `cutsync-psi.vercel.app` so direct uploads to Cloudinary and API sync aren't interrupted.
