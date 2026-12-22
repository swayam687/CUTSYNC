import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ScanLine, Music2, Clock } from 'lucide-react';
import { useProjectStore } from '@/store/useProjectStore';

export function AnalyzingScreen() {
  const { metadata, analysisProgress, analysisStatus } = useProjectStore();
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const startMs = performance.now();
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((performance.now() - startMs) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const elapsedLabel = `${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, '0')}`;

  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-4 py-12">
      <div className="w-full rounded-2xl border border-white/10 bg-panel p-6 shadow-xl sm:p-8">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-[#C4B5FD]">
            <ScanLine className="h-5 w-5 animate-pulse" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-text-primary">
              Analysing Reference Video
            </h2>
            <p className="truncate text-xs text-text-secondary">{metadata?.name}</p>
          </div>
        </div>

        <div className="h-2 w-full overflow-hidden rounded-full bg-[#27272A]">
          <motion.div
            className="h-full rounded-full bg-gradient-to-r from-[#7C3AED] to-[#8B5CF6]"
            initial={{ width: 0 }}
            animate={{ width: `${Math.max(0, Math.min(100, analysisProgress))}%` }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
          />
        </div>

        <div className="mt-3 flex items-center justify-between text-xs">
          <span className="truncate text-text-secondary">
            {analysisStatus || 'Initializing Web Worker…'}
          </span>
          <div className="ml-3 flex shrink-0 items-center gap-2 font-mono tabular-nums">
            <span className="inline-flex items-center gap-1 text-text-muted" title="Actual elapsed time">
              <Clock className="h-3 w-3" />
              {elapsedLabel}
            </span>
            <span className="font-semibold text-[#C4B5FD]">
              {Math.round(analysisProgress)}%
            </span>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2.5 text-[11px] text-text-muted">
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#09090B] px-3 py-2">
            <ScanLine className="h-3.5 w-3.5 text-[#8B5CF6]" />
            <span>Frame-Accurate Cuts</span>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#09090B] px-3 py-2">
            <Music2 className="h-3.5 w-3.5 text-[#8B5CF6]" />
            <span>FFT Spectral Flux</span>
          </div>
        </div>
      </div>
    </main>
  );
}
