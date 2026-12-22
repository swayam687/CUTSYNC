import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Scissors, Trash2, X, Loader2, Music2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { decodeAudioFile, removeAudioRangeToWavFile } from '@/engine/audioSlicer';
import { formatTime } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';

interface CutRangeModalProps {
  open: boolean;
  onClose: () => void;
}

export function CutRangeModal({ open, onClose }: CutRangeModalProps) {
  const {
    slots,
    selectedSlotId,
    currentTime,
    beats,
    metadata,
    referenceFile,
    customAudioFile,
    deleteRange,
    setIsPlaying,
  } = useProjectStore();

  const totalDuration =
    slots.length > 0 ? slots[slots.length - 1].endTime : metadata?.duration ?? 0;

  const selectedSlot = slots.find((s) => s.id === selectedSlotId) ?? null;
  const hasAudioSource = Boolean(customAudioFile || (metadata?.hasAudio && referenceFile));

  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(1);
  const [cutAudio, setCutAudio] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);

  // Pre-fill range from selected slot (or playhead → next beat) whenever opened
  useEffect(() => {
    if (!open) return;
    if (selectedSlot) {
      setStartSec(Number(selectedSlot.startTime.toFixed(2)));
      setEndSec(Number(selectedSlot.endTime.toFixed(2)));
    } else {
      const s = Math.max(0, Math.min(totalDuration - 0.5, currentTime));
      const nextBeat = beats.beats.find((b) => b > s + 0.25);
      const e = Math.min(totalDuration, nextBeat ?? s + 1.5);
      setStartSec(Number(s.toFixed(2)));
      setEndSec(Number(e.toFixed(2)));
    }
    setCutAudio(hasAudioSource);
  }, [open, selectedSlot, currentTime, totalDuration, beats.beats, hasAudioSource]);

  if (!open) return null;

  const validStart = Math.max(0, Math.min(totalDuration, Math.min(startSec, endSec)));
  const validEnd = Math.max(0, Math.min(totalDuration, Math.max(startSec, endSec)));
  const removedLen = Number((validEnd - validStart).toFixed(2));
  const newLen = Math.max(0, Number((totalDuration - removedLen).toFixed(2)));
  const canDelete = removedLen >= 0.15 && newLen >= 0.25;

  const snapToNearestBeat = (target: 'start' | 'end') => {
    if (!beats.beats.length) {
      toast.message('No beat markers available.');
      return;
    }
    const refVal = target === 'start' ? startSec : endSec;
    const nearest = beats.beats.reduce((best, b) =>
      Math.abs(b - refVal) < Math.abs(best - refVal) ? b : best
    );
    if (target === 'start') {
      setStartSec(Number(nearest.toFixed(2)));
    } else {
      setEndSec(Number(nearest.toFixed(2)));
    }
  };

  const handleConfirmDelete = async () => {
    if (!canDelete) return;
    setIsPlaying(false);
    setIsProcessing(true);

    try {
      let nextAudioFile: File | undefined;
      let nextAudioUrl: string | undefined;

      if (cutAudio && hasAudioSource) {
        const srcFile = customAudioFile ?? referenceFile;
        if (srcFile) {
          const decoded = await decodeAudioFile(srcFile);
          nextAudioFile = removeAudioRangeToWavFile(
            decoded,
            validStart,
            validEnd,
            `edited-audio-${Date.now()}.wav`
          );
          nextAudioUrl = URL.createObjectURL(nextAudioFile);
        }
      }

      const ok = deleteRange(validStart, validEnd, {
        cutAudio,
        nextAudioFile,
        nextAudioUrl,
      });

      if (!ok) {
        if (nextAudioUrl) URL.revokeObjectURL(nextAudioUrl);
        toast.error(
          cutAudio
            ? 'Could not delete this range. Leave at least 0.25s in the timeline.'
            : 'To keep audio intact, select a full slot/cut range to merge out.'
        );
        return;
      }

      toast.success(
        cutAudio
          ? `Deleted ${removedLen.toFixed(2)}s (audio cut included)`
          : `Removed ${removedLen.toFixed(2)}s slot (audio kept intact)`
      );
      onClose();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to splice audio for the deleted range.'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111114] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/15 text-red-400">
              <Scissors className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">Delete Part / Beat Range</h3>
              <p className="text-[11px] text-[#A1A1AA]">
                Remove a section from Start to End (with optional audio cut)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close delete range dialog"
            className="rounded-lg p-1 text-[#A1A1AA] hover:bg-white/5 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Range Inputs */}
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="space-y-1.5 rounded-xl border border-white/10 bg-[#09090B] p-3">
            <label className="text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA]">
              Start (sec)
            </label>
            <input
              type="number"
              step="0.05"
              min="0"
              max={totalDuration}
              value={startSec}
              onChange={(e) => setStartSec(parseFloat(e.target.value) || 0)}
              className="w-full bg-transparent font-mono text-base font-semibold tabular-nums text-white focus:outline-none"
            />
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setStartSec(Number(currentTime.toFixed(2)))}
                className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-[#A1A1AA] hover:text-white"
              >
                Playhead
              </button>
              <button
                type="button"
                onClick={() => snapToNearestBeat('start')}
                className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-[#C4B5FD] hover:border-[#7C3AED]/60"
              >
                Snap Beat
              </button>
            </div>
          </div>

          <div className="space-y-1.5 rounded-xl border border-white/10 bg-[#09090B] p-3">
            <label className="text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA]">
              End (sec)
            </label>
            <input
              type="number"
              step="0.05"
              min="0"
              max={totalDuration}
              value={endSec}
              onChange={(e) => setEndSec(parseFloat(e.target.value) || 0)}
              className="w-full bg-transparent font-mono text-base font-semibold tabular-nums text-white focus:outline-none"
            />
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setEndSec(Number(currentTime.toFixed(2)))}
                className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-[#A1A1AA] hover:text-white"
              >
                Playhead
              </button>
              <button
                type="button"
                onClick={() => snapToNearestBeat('end')}
                className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-[#C4B5FD] hover:border-[#7C3AED]/60"
              >
                Snap Beat
              </button>
            </div>
          </div>
        </div>

        {/* Selected slot shortcut */}
        {selectedSlot && (
          <button
            type="button"
            onClick={() => {
              setStartSec(Number(selectedSlot.startTime.toFixed(2)));
              setEndSec(Number(selectedSlot.endTime.toFixed(2)));
            }}
            className="mt-2.5 w-full rounded-lg border border-white/10 bg-[#18181B] px-3 py-1.5 text-left text-[11px] text-[#C4B5FD] hover:border-[#7C3AED]/50"
          >
            Use Selected Slot #{selectedSlot.index + 1} ({formatTime(selectedSlot.startTime)} →{' '}
            {formatTime(selectedSlot.endTime)})
          </button>
        )}

        {/* Audio Cut Toggle */}
        <label className="mt-3.5 flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/10 bg-[#09090B] p-3">
          <input
            type="checkbox"
            checked={cutAudio}
            disabled={!hasAudioSource}
            onChange={(e) => setCutAudio(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-white/20 accent-[#7C3AED]"
          />
          <div className="min-w-0 flex-1 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-white">
              <Music2 className="h-3.5 w-3.5 text-[#A78BFA]" />
              Also cut audio for this part
            </div>
            <p className="mt-0.5 text-[10px] text-[#A1A1AA]">
              {hasAudioSource
                ? 'Splices out the audio cleanly and shifts later beats, slots & captions left.'
                : 'No audio track loaded — only timeline slots will be adjusted.'}
            </p>
          </div>
        </label>

        {/* Live Summary */}
        <div className="mt-3 flex items-center justify-between rounded-lg bg-[#18181B] px-3 py-2 font-mono text-[11px] tabular-nums">
          <span className="text-red-300">
            Delete: {removedLen.toFixed(2)}s ({formatTime(validStart)} → {formatTime(validEnd)})
          </span>
          {cutAudio && <span className="text-[#A1A1AA]">New: {newLen.toFixed(2)}s</span>}
        </div>

        {/* Actions */}
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={onClose} disabled={isProcessing}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canDelete || isProcessing}
            onClick={() => void handleConfirmDelete()}
            className="bg-red-600 text-white hover:bg-red-500"
          >
            {isProcessing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            {isProcessing ? 'Cutting…' : cutAudio ? 'Delete Part & Audio' : 'Delete Slot Only'}
          </Button>
        </div>
      </div>
    </div>
  );
}
