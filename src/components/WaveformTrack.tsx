import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';

interface WaveformTrackProps {
  audioUrl: string | null;
  hasAudio: boolean;
  duration: number;
  currentTime: number;
  energyEnvelope: number[];
  beats: number[];
}

export function WaveformTrack({
  audioUrl,
  hasAudio,
  duration,
  currentTime,
  energyEnvelope,
  beats,
}: WaveformTrackProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const [wsReady, setWsReady] = useState(false);
  const [wsFailed, setWsFailed] = useState(false);

  // Initialize WaveSurfer.js for real audio waveform rendering
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !audioUrl || !hasAudio) {
      setWsReady(false);
      return;
    }

    setWsReady(false);
    setWsFailed(false);

    let disposed = false;
    const ws = WaveSurfer.create({
      container,
      height: 40,
      waveColor: '#3F3F46',
      progressColor: '#7C3AED',
      cursorColor: 'transparent',
      cursorWidth: 0,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      normalize: true,
      interact: false,
      backend: 'WebAudio',
    });

    wsRef.current = ws;
    // Visual-only waveform — never emit audio (prevents double/echo playback)
    ws.setMuted(true);
    ws.setVolume(0);

    ws.on('ready', () => {
      if (!disposed) {
        setWsReady(true);
      }
    });

    ws.on('error', () => {
      if (!disposed) {
        setWsFailed(true);
      }
    });

    void ws.load(audioUrl).catch(() => {
      if (!disposed) setWsFailed(true);
    });

    return () => {
      disposed = true;
      wsRef.current = null;
      ws.destroy();
    };
  }, [audioUrl, hasAudio]);

  // Sync WaveSurfer visual progress to master playhead without redundant seeks
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !wsReady || duration <= 0) return;
    const progress = Math.max(0, Math.min(1, currentTime / duration));
    const target = progress * (ws.getDuration() || duration);
    if (Math.abs(ws.getCurrentTime() - target) >= 0.05) {
      ws.setTime(target);
    }
  }, [currentTime, duration, wsReady]);

  const safeDuration = Math.max(0.1, duration);
  const showFallbackBars = !hasAudio || wsFailed || !wsReady;

  return (
    <div className="relative h-10 w-full overflow-hidden">
      {/* Real WaveSurfer.js canvas */}
      <div
        ref={containerRef}
        className={`h-full w-full transition-opacity duration-200 ${
          wsReady && !wsFailed ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Fallback RMS energy envelope while WaveSurfer loads or if audio unavailable */}
      {showFallbackBars && (
        <div className="absolute inset-0 flex items-center px-0.5">
          {energyEnvelope.length > 0 ? (
            <div className="flex h-full w-full items-center justify-between gap-px">
              {energyEnvelope.map((amp, i) => {
                const barRatio = i / Math.max(1, energyEnvelope.length - 1);
                const played = barRatio <= currentTime / safeDuration;
                return (
                  <div
                    key={i}
                    className={`flex-1 rounded-full transition-colors ${
                      played ? 'bg-[#7C3AED]' : 'bg-[#3F3F46]'
                    }`}
                    style={{ height: `${Math.max(8, Math.round(amp * 84))}%` }}
                  />
                );
              })}
            </div>
          ) : (
            <span className="px-2 text-[10px] text-text-muted">
              No audio waveform — upload a custom MP3/WAV in Media Library
            </span>
          )}
        </div>
      )}

      {/* Beat marker ticks overlaid on top of the waveform */}
      <div className="pointer-events-none absolute inset-0">
        {beats.map((bt, idx) => {
          const left = Math.max(0, Math.min(100, (bt / safeDuration) * 100));
          return (
            <div
              key={`${bt}-${idx}`}
              style={{ left: `${left}%` }}
              className="absolute inset-y-0 w-px -translate-x-1/2 bg-[#8B5CF6]/55"
            />
          );
        })}
      </div>
    </div>
  );
}
