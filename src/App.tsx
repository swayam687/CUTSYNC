import { useEffect, useState, useCallback, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Toaster, toast } from 'sonner';
import { TopBar } from '@/components/TopBar';
import { UploadScreen } from '@/components/UploadScreen';
import { AnalyzingScreen } from '@/components/AnalyzingScreen';
import { StudioWorkspace } from '@/components/StudioWorkspace';
import { ExportModal } from '@/components/ExportModal';
import { ExploreModal } from '@/components/ExploreModal';
import { AdminPanel } from '@/components/AdminPanel';
import {
  analyzeVideoCuts,
  captureFrameThumbnail,
  detectCutTimestampsFromCache,
  generateSlotThumbnails,
  refineCutTimestamps,
} from '@/engine/cutDetector';
import { analyzeAudioBeats, emptyBeatAnalysis } from '@/engine/beatDetector';
import { detectVideoTextOverlays, type TextDetectionMode } from '@/engine/textDetector';
import { restoreLatestProjectFromIndexedDB } from '@/engine/projectStorage';
import { autoSyncPendingLocalTemplates } from '@/lib/exploreStore';
import { useProjectStore } from '@/store/useProjectStore';
import type { CutSensitivity } from '@/types/project';

export default function App() {
  const {
    phase,
    projectName,
    referenceFile,
    referenceUrl,
    customAudioFile,
    metadata,
    sensitivity,
    cutCache,
    beats,
    slots,
    captions,
    setPhase,
    setAnalysisProgress,
    setAnalysisError,
    setSensitivity,
    setCutCache,
    setBeats,
    setSlots,
    setCaptions,
    isPlaying,
    setIsPlaying,
    splitSlotAtTime,
    selectSlot,
    setCurrentTime,
    undo,
    redo,
    saveToIndexedDB,
    hydrateRestoredProject,
    loadTemplateFromExplore,
  } = useProjectStore();

  const [exportOpen, setExportOpen] = useState(false);
  const [exploreOpen, setExploreOpen] = useState(false);
  const [isRebuildingCuts, setIsRebuildingCuts] = useState(false);
  const [isRestoring, setIsRestoring] = useState(true);
  const [isAdminRoute, setIsAdminRoute] = useState(
    () => typeof window !== 'undefined' && window.location.hash === '#admin'
  );
  const autoSaveTimerRef = useRef<number | null>(null);

  // Listen for /#admin hash navigation
  useEffect(() => {
    const onHashChange = () => setIsAdminRoute(window.location.hash === '#admin');
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Auto-sync any Local-only Explore templates on load & when network reconnects
  useEffect(() => {
    const runSync = () => {
      void autoSyncPendingLocalTemplates().then(({ syncedCount, failedCount, lastError }) => {
        if (syncedCount > 0) {
          toast.success(
            `Synced ${syncedCount} pending template${syncedCount === 1 ? '' : 's'} to Explore Cloud!`
          );
        } else if (failedCount > 0 && lastError) {
          toast.error(`Cloud sync failed: ${lastError}`);
        }
      });
    };
    runSync();
    window.addEventListener('online', runSync);
    return () => window.removeEventListener('online', runSync);
  }, []);

  // Restore latest saved project from IndexedDB on refresh
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const restored = await restoreLatestProjectFromIndexedDB();
        if (active && restored) {
          hydrateRestoredProject(restored);
          toast.message(`Restored "${restored.projectName}" (${restored.slots.length} slots)`);
        }
      } finally {
        if (active) setIsRestoring(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [hydrateRestoredProject]);

  // Debounced auto-save on edits inside Studio
  useEffect(() => {
    if (isRestoring || phase !== 'studio' || !referenceFile || !metadata || slots.length === 0) {
      return;
    }

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }

    autoSaveTimerRef.current = window.setTimeout(() => {
      void saveToIndexedDB();
    }, 900);

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [
    isRestoring,
    phase,
    projectName,
    sensitivity,
    slots,
    captions,
    customAudioFile,
    beats,
    referenceFile,
    metadata,
    saveToIndexedDB,
  ]);

  // Manual cut / split at playhead
  const handleAddCutAtPlayhead = useCallback(async () => {
    const state = useProjectStore.getState();
    const t = state.currentTime;
    const active = state.slots.find((s) => t > s.startTime && t < s.endTime);
    if (!active) return;
    if (t - active.startTime < 0.2 || active.endTime - t < 0.2) return;

    let thumbUrl = '';
    if (state.referenceUrl && state.metadata) {
      thumbUrl = await captureFrameThumbnail(
        state.referenceUrl,
        t + 0.05,
        state.metadata.width,
        state.metadata.height
      );
    }

    const newId = splitSlotAtTime(t, thumbUrl || undefined);
    if (newId) {
      toast.success(`Added cut at ${t.toFixed(2)}s`);
    }
  }, [splitSlotAtTime]);

  // Global keyboard shortcuts (Space, ←/→, S, Ctrl+Z/Y)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isAdminRoute) return;
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (isInput || phase !== 'studio') return;

      const state = useProjectStore.getState();

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying(!isPlaying);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        const prev = [...state.slots]
          .reverse()
          .find((s) => s.startTime < state.currentTime - 0.15);
        const targetSlot = prev ?? state.slots[0];
        if (targetSlot) {
          setCurrentTime(targetSlot.startTime);
          selectSlot(targetSlot.id);
        }
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        const next = state.slots.find((s) => s.startTime > state.currentTime + 0.08);
        const targetSlot = next ?? state.slots[state.slots.length - 1];
        if (targetSlot) {
          setCurrentTime(targetSlot.startTime);
          selectSlot(targetSlot.id);
        }
      } else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void handleAddCutAtPlayhead();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        redo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAdminRoute, phase, isPlaying, setIsPlaying, setCurrentTime, selectSlot, handleAddCutAtPlayhead, undo, redo]);

  // Full deterministic analysis pipeline + hybrid text detection
  const runAnalysis = useCallback(
    async (opts?: { textMode: TextDetectionMode; geminiApiKey: string }) => {
      const st = useProjectStore.getState();
      const activeRefFile = st.referenceFile;
      const activeRefUrl = st.referenceUrl;
      const activeMeta = st.metadata;
      if (!activeRefFile || !activeRefUrl || !activeMeta) return;

      const textMode = opts?.textMode ?? 'off';
      const geminiApiKey = opts?.geminiApiKey ?? '';

      setAnalysisError(null);
      setPhase('analyzing');
      setAnalysisProgress(2, 'Starting deterministic signal analysis…');

      try {
        const beatPromise = activeMeta.hasAudio
          ? analyzeAudioBeats(activeRefFile, 'reference')
          : Promise.resolve(emptyBeatAnalysis());

        const cache = await analyzeVideoCuts(
          activeRefUrl,
          activeMeta.duration,
          (pct, status) => setAnalysisProgress(pct, status)
        );
        setCutCache(cache);

        setAnalysisProgress(74, 'Detecting beats & BPM via FFT spectral flux…');
        const beatResult = await beatPromise;
        setBeats(beatResult);

        const coarseCuts = detectCutTimestampsFromCache(cache, sensitivity);
        setAnalysisProgress(78, 'Refining cuts to frame accuracy…');
        const cuts = await refineCutTimestamps(activeRefUrl, coarseCuts, activeMeta.duration);
        const generatedSlots = await generateSlotThumbnails(
          activeRefUrl,
          cuts,
          activeMeta.duration,
          activeMeta.width,
          activeMeta.height,
          beatResult.beats,
          (pct, status) => setAnalysisProgress(pct, status)
        );

        setSlots(generatedSlots, true);

        let detectedCaptions: Awaited<ReturnType<typeof detectVideoTextOverlays>> = [];
        try {
          detectedCaptions = await detectVideoTextOverlays({
            mode: textMode,
            geminiApiKey,
            referenceFile: activeRefFile,
            videoUrl: activeRefUrl,
            duration: activeMeta.duration,
            width: activeMeta.width,
            height: activeMeta.height,
            slots: generatedSlots,
            beats: beatResult.beats,
            onProgress: (pct, status) => setAnalysisProgress(pct, status),
          });
        } catch (ocrErr) {
          const msg =
            ocrErr instanceof Error ? ocrErr.message : 'Text detection skipped.';
          toast.warning(`Text detection skipped: ${msg}`);
        }
        setCaptions(detectedCaptions);

        setAnalysisProgress(100, 'Done!');
        setPhase('studio');

        const bpmText = beatResult.bpm > 0 ? ` • ${beatResult.bpm} BPM` : '';
        const textText =
          detectedCaptions.length > 0
            ? ` • ${detectedCaptions.length} text ${detectedCaptions.length === 1 ? 'overlay' : 'overlays'}`
            : '';
        toast.success(`Detected ${cuts.length} cuts${bpmText}${textText}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to analyse video.';
        setAnalysisError(msg);
        toast.error(msg);
        setPhase('upload');
      }
    },
    [
      sensitivity,
      setAnalysisError,
      setAnalysisProgress,
      setBeats,
      setCutCache,
      setPhase,
      setSlots,
      setCaptions,
    ]
  );

  // Instant re-thresholding when changing sensitivity in Studio
  const handleSensitivityChange = useCallback(
    async (nextLevel: CutSensitivity) => {
      if (nextLevel === sensitivity) return;
      setSensitivity(nextLevel);
      if (!cutCache || !referenceUrl || !metadata) return;

      setIsRebuildingCuts(true);
      try {
        const coarseCuts = detectCutTimestampsFromCache(cutCache, nextLevel);
        const cuts = await refineCutTimestamps(referenceUrl, coarseCuts, metadata.duration);
        const rebuilt = await generateSlotThumbnails(
          referenceUrl,
          cuts,
          metadata.duration,
          metadata.width,
          metadata.height,
          beats.beats
        );
        setSlots(rebuilt, true);
        toast.success(`Sensitivity set to ${nextLevel} (${rebuilt.length} slots)`);
      } finally {
        setIsRebuildingCuts(false);
      }
    },
    [sensitivity, cutCache, referenceUrl, metadata, beats.beats, setSensitivity, setSlots]
  );

  if (isAdminRoute) {
    return (
      <>
        <AdminPanel
          onBack={() => {
            window.location.hash = '';
            setIsAdminRoute(false);
          }}
        />
        <Toaster theme="dark" position="bottom-right" richColors />
      </>
    );
  }

  return (
    <div
      className={`flex min-h-full flex-col bg-bg text-text-primary ${
        phase === 'studio' ? 'lg:h-screen lg:overflow-hidden' : 'min-h-screen overflow-y-auto'
      }`}
    >
      <TopBar
        onOpenExport={() => setExportOpen(true)}
        onOpenExplore={() => setExploreOpen(true)}
      />

      {isRestoring ? (
        <main className="flex flex-1 items-center justify-center p-6 text-sm text-text-secondary">
          Loading local workspace…
        </main>
      ) : (
        <AnimatePresence mode="wait">
          {phase === 'upload' && (
            <motion.div
              key="phase-upload"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              className="flex flex-1 flex-col"
            >
              <UploadScreen onStartAnalysis={(opts) => void runAnalysis(opts)} />
            </motion.div>
          )}

          {phase === 'analyzing' && (
            <motion.div
              key="phase-analyzing"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              className="flex flex-1 flex-col"
            >
              <AnalyzingScreen />
            </motion.div>
          )}

          {phase === 'studio' && (
            <motion.div
              key="phase-studio"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="flex min-h-0 flex-1 flex-col"
            >
              <StudioWorkspace
                onSensitivityChange={(lvl) => void handleSensitivityChange(lvl)}
                onAddCutAtPlayhead={() => void handleAddCutAtPlayhead()}
                isRebuildingCuts={isRebuildingCuts}
              />
            </motion.div>
          )}
        </AnimatePresence>
      )}

      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        onOpenExplore={() => setExploreOpen(true)}
      />
      <ExploreModal
        open={exploreOpen}
        onClose={() => setExploreOpen(false)}
        onUseTemplate={(tpl) => loadTemplateFromExplore(tpl)}
      />
      <Toaster theme="dark" position="bottom-right" richColors />
    </div>
  );
}
