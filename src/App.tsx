import { useEffect, useState, useCallback, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Toaster, toast } from 'sonner';
import { TopBar } from '@/components/TopBar';
import { UploadScreen } from '@/components/UploadScreen';
import { AnalyzingScreen } from '@/components/AnalyzingScreen';
import { StudioWorkspace } from '@/components/StudioWorkspace';
import { ExportModal } from '@/components/ExportModal';
import {
  analyzeVideoCuts,
  captureFrameThumbnail,
  detectCutTimestampsFromCache,
  generateSlotThumbnails,
  refineCutTimestamps,
} from '@/engine/cutDetector';
import { analyzeAudioBeats, emptyBeatAnalysis } from '@/engine/beatDetector';
import { restoreLatestProjectFromIndexedDB } from '@/engine/projectStorage';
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
    setPhase,
    setAnalysisProgress,
    setAnalysisError,
    setSensitivity,
    setCutCache,
    setBeats,
    setSlots,
    isPlaying,
    setIsPlaying,
    splitSlotAtTime,
    selectSlot,
    setCurrentTime,
    undo,
    redo,
    saveToIndexedDB,
    hydrateRestoredProject,
  } = useProjectStore();

  const [exportOpen, setExportOpen] = useState(false);
  const [isRebuildingCuts, setIsRebuildingCuts] = useState(false);
  const [isRestoring, setIsRestoring] = useState(true);
  const autoSaveTimerRef = useRef<number | null>(null);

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
  }, [phase, isPlaying, setIsPlaying, setCurrentTime, selectSlot, handleAddCutAtPlayhead, undo, redo]);

  // Full deterministic analysis pipeline
  const runAnalysis = useCallback(async () => {
    if (!referenceFile || !referenceUrl || !metadata) return;

    setAnalysisError(null);
    setPhase('analyzing');
    setAnalysisProgress(2, 'Starting deterministic signal analysis…');

    try {
      const beatPromise = metadata.hasAudio
        ? analyzeAudioBeats(referenceFile, 'reference')
        : Promise.resolve(emptyBeatAnalysis());

      const cache = await analyzeVideoCuts(
        referenceUrl,
        metadata.duration,
        (pct, status) => setAnalysisProgress(pct, status)
      );
      setCutCache(cache);

      setAnalysisProgress(74, 'Detecting beats & BPM via FFT spectral flux…');
      const beatResult = await beatPromise;
      setBeats(beatResult);

      const coarseCuts = detectCutTimestampsFromCache(cache, sensitivity);
      setAnalysisProgress(78, 'Refining cuts to frame accuracy…');
      const cuts = await refineCutTimestamps(referenceUrl, coarseCuts, metadata.duration);
      const generatedSlots = await generateSlotThumbnails(
        referenceUrl,
        cuts,
        metadata.duration,
        metadata.width,
        metadata.height,
        beatResult.beats,
        (pct, status) => setAnalysisProgress(pct, status)
      );

      setSlots(generatedSlots, true);
      setAnalysisProgress(100, 'Done!');
      setPhase('studio');

      const bpmText = beatResult.bpm > 0 ? ` • ${beatResult.bpm} BPM` : '';
      toast.success(`Detected ${generatedSlots.length} slots (${cuts.length} cuts)${bpmText}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to analyse video.';
      setAnalysisError(msg);
      toast.error(msg);
      setPhase('upload');
    }
  }, [
    referenceFile,
    referenceUrl,
    metadata,
    sensitivity,
    setAnalysisError,
    setAnalysisProgress,
    setBeats,
    setCutCache,
    setPhase,
    setSlots,
  ]);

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

  return (
    <div className="flex min-h-full flex-col bg-bg text-text-primary lg:h-screen lg:overflow-hidden">
      <TopBar onOpenExport={() => setExportOpen(true)} />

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
              <UploadScreen onStartAnalysis={() => void runAnalysis()} />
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

      <ExportModal open={exportOpen} onClose={() => setExportOpen(false)} />
      <Toaster theme="dark" position="bottom-right" richColors />
    </div>
  );
}
