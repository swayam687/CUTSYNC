import { useEffect, useState } from 'react';
import { Drawer } from 'vaul';
import { toast } from 'sonner';
import {
  Plus,
  Trash2,
  Type,
  X,
  Eye,
  EyeOff,
  Bookmark,
  AlignLeft,
  Wand2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CAPTION_FONT_LIST, CAPTION_FONT_PRESETS } from '@/engine/captionRenderer';
import {
  deleteCaptionBlueprint,
  instantiateBlueprint,
  listCaptionBlueprints,
  saveCaptionBlueprint,
  type CaptionBlueprint,
} from '@/lib/captionBlueprints';
import { cn, createId, formatTime } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { CaptionAnimation, CaptionBgStyle, CaptionItem } from '@/types/project';

const COLOR_SWATCHES = ['#FFFFFF', '#FEF08A', '#C4B5FD', '#86EFAC', '#FDA4AF', '#09090B'];

interface StylePreset {
  id: string;
  label: string;
  patch: Partial<Omit<CaptionItem, 'id' | 'text' | 'startTime' | 'endTime'>>;
}

const STYLE_PRESETS: StylePreset[] = [
  {
    id: 'midnight-lyric',
    label: 'Midnight Lyric',
    patch: {
      fontPreset: 'handwritten',
      color: '#FFFFFF',
      bgStyle: 'shadow',
      fontSize: 125,
      rotation: -2,
      animation: 'word-reveal',
    },
  },
  {
    id: 'bold-hook',
    label: 'Bold Hook',
    patch: {
      fontPreset: 'bold',
      color: '#FEF08A',
      bgStyle: 'shadow',
      fontSize: 118,
      rotation: 0,
      animation: 'pop',
    },
  },
  {
    id: 'minimal-serif',
    label: 'Minimal Serif',
    patch: {
      fontPreset: 'serif',
      color: '#FFFFFF',
      bgStyle: 'shadow',
      fontSize: 108,
      rotation: 0,
      animation: 'none',
    },
  },
  {
    id: 'vhs-mono',
    label: 'VHS Timestamp',
    patch: {
      fontPreset: 'mono',
      color: '#86EFAC',
      bgStyle: 'pill',
      fontSize: 84,
      rotation: 0,
      animation: 'none',
    },
  },
];

export function CaptionsPanel() {
  const {
    metadata,
    slots,
    beats,
    captions,
    selectedCaptionId,
    currentTime,
    setCaptions,
    addCaption,
    updateCaption,
    applyStyleToAllCaptions,
    deleteCaption,
    selectCaption,
    setCurrentTime,
    setIsPlaying,
  } = useProjectStore();

  const duration = Math.max(0.5, metadata?.duration ?? 10);
  const active = captions.find((c) => c.id === selectedCaptionId) ?? null;
  const [isMobile, setIsMobile] = useState(
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Paste Script → Auto-Sync
  const [showScriptSync, setShowScriptSync] = useState(false);
  const [scriptText, setScriptText] = useState('');

  // Saved Blueprints
  const [showBlueprints, setShowBlueprints] = useState(false);
  const [blueprintName, setBlueprintName] = useState('');
  const [blueprints, setBlueprints] = useState<CaptionBlueprint[]>(() =>
    listCaptionBlueprints()
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const handleAdd = () => {
    setIsPlaying(false);
    const id = addCaption({
      text: 'your caption here',
      startTime: currentTime,
      endTime: Math.min(duration, currentTime + 2.5),
      fontPreset: 'handwritten',
      bgStyle: 'shadow',
      rotation: -2,
      animation: 'word-reveal',
    });
    selectCaption(id);
    if (isMobile) setDrawerOpen(true);
    toast.success('Caption added at playhead');
  };

  const handleSyncScript = (target: 'cuts' | 'beats') => {
    const lines = scriptText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      toast.warning('Paste at least one line of text first');
      return;
    }

    const baseStyle = active ?? {
      fontPreset: 'handwritten' as const,
      color: '#FFFFFF',
      bgStyle: 'shadow' as const,
      fontSize: 125,
      x: 0.5,
      y: 0.5,
      rotation: -2,
      animation: 'word-reveal' as const,
      onlyOnReplaced: false,
    };

    const synced: CaptionItem[] = [];
    if (target === 'cuts' && slots.length > 0) {
      for (let i = 0; i < lines.length; i++) {
        const slot = slots[Math.min(i, slots.length - 1)];
        const start = i < slots.length ? slot.startTime : Math.min(duration - 0.5, (i * duration) / lines.length);
        const end = i < slots.length ? slot.endTime : Math.min(duration, start + 1.5);
        synced.push({
          id: createId('cap'),
          text: lines[i],
          startTime: Number(start.toFixed(2)),
          endTime: Number(Math.max(start + 0.3, end).toFixed(2)),
          fontPreset: baseStyle.fontPreset,
          color: baseStyle.color,
          bgStyle: baseStyle.bgStyle,
          fontSize: baseStyle.fontSize,
          x: baseStyle.x,
          y: baseStyle.y,
          rotation: baseStyle.rotation,
          animation: baseStyle.animation,
          visible: true,
          onlyOnReplaced: baseStyle.onlyOnReplaced,
        });
      }
    } else if (target === 'beats' && beats.beats.length > 1) {
      const pts = beats.beats;
      const step = Math.max(1, Math.floor(pts.length / lines.length));
      for (let i = 0; i < lines.length; i++) {
        const sIdx = Math.min(i * step, pts.length - 1);
        const eIdx = Math.min((i + 1) * step, pts.length - 1);
        const start = pts[sIdx];
        const end = eIdx > sIdx ? pts[eIdx] : Math.min(duration, start + 1.6);
        synced.push({
          id: createId('cap'),
          text: lines[i],
          startTime: Number(start.toFixed(2)),
          endTime: Number(Math.max(start + 0.3, end).toFixed(2)),
          fontPreset: baseStyle.fontPreset,
          color: baseStyle.color,
          bgStyle: baseStyle.bgStyle,
          fontSize: baseStyle.fontSize,
          x: baseStyle.x,
          y: baseStyle.y,
          rotation: baseStyle.rotation,
          animation: baseStyle.animation,
          visible: true,
          onlyOnReplaced: baseStyle.onlyOnReplaced,
        });
      }
    } else {
      const seg = duration / lines.length;
      for (let i = 0; i < lines.length; i++) {
        const start = i * seg;
        const end = Math.min(duration, start + seg);
        synced.push({
          id: createId('cap'),
          text: lines[i],
          startTime: Number(start.toFixed(2)),
          endTime: Number(Math.max(start + 0.3, end).toFixed(2)),
          fontPreset: baseStyle.fontPreset,
          color: baseStyle.color,
          bgStyle: baseStyle.bgStyle,
          fontSize: baseStyle.fontSize,
          x: baseStyle.x,
          y: baseStyle.y,
          rotation: baseStyle.rotation,
          animation: baseStyle.animation,
          visible: true,
          onlyOnReplaced: baseStyle.onlyOnReplaced,
        });
      }
    }

    setCaptions(synced);
    setShowScriptSync(false);
    setScriptText('');
    toast.success(`Synced ${synced.length} lines to ${target}`);
  };

  const handleSaveBlueprint = () => {
    if (captions.length === 0) {
      toast.warning('Add captions first before saving a blueprint');
      return;
    }
    const next = saveCaptionBlueprint(blueprintName, captions);
    setBlueprints(next);
    setBlueprintName('');
    toast.success('Caption blueprint saved');
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-panel p-3.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Type className="h-3.5 w-3.5 text-[#8B5CF6]" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-text-secondary">
            Reel Captions
          </h3>
          <Badge variant="neutral" className="tabular-nums">
            {captions.length}
          </Badge>
        </div>
        <Button size="sm" variant="secondary" className="h-7 px-2.5 text-[11px]" onClick={handleAdd}>
          <Plus className="h-3 w-3" />
          Add Caption
        </Button>
      </div>

      {/* Collapsible: Paste Script → Auto-Sync to Cuts / Beats */}
      <div className="rounded-lg border border-white/10 bg-[#09090B]">
        <button
          type="button"
          onClick={() => setShowScriptSync((v) => !v)}
          className="flex w-full items-center justify-between px-2.5 py-2 text-[11px] font-medium text-text-secondary hover:text-text-primary"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlignLeft className="h-3.5 w-3.5 text-[#8B5CF6]" />
            Paste Script → Sync to Cuts/Beats
          </span>
          {showScriptSync ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showScriptSync && (
          <div className="space-y-2 border-t border-white/10 p-2.5">
            <textarea
              rows={3}
              value={scriptText}
              onChange={(e) => setScriptText(e.target.value)}
              placeholder={'Line 1: Wait for it...\nLine 2: Midnight lights\nLine 3: Core memory'}
              className="w-full resize-none rounded-md border border-white/10 bg-panel px-2.5 py-1.5 text-[11px] text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <Button size="sm" className="h-7 text-[11px]" onClick={() => handleSyncScript('cuts')}>
                Sync to Cuts
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="h-7 text-[11px]"
                onClick={() => handleSyncScript('beats')}
              >
                Sync to Beats
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible: Caption Blueprints */}
      <div className="rounded-lg border border-white/10 bg-[#09090B]">
        <button
          type="button"
          onClick={() => setShowBlueprints((v) => !v)}
          className="flex w-full items-center justify-between px-2.5 py-2 text-[11px] font-medium text-text-secondary hover:text-text-primary"
        >
          <span className="inline-flex items-center gap-1.5">
            <Bookmark className="h-3.5 w-3.5 text-[#8B5CF6]" />
            Saved Blueprints ({blueprints.length})
          </span>
          {showBlueprints ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showBlueprints && (
          <div className="space-y-2 border-t border-white/10 p-2.5">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={blueprintName}
                onChange={(e) => setBlueprintName(e.target.value)}
                placeholder="Blueprint name…"
                className="min-w-0 flex-1 rounded-md border border-white/10 bg-panel px-2 py-1 text-[11px] text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
              />
              <Button size="sm" className="h-7 shrink-0 px-2.5 text-[11px]" onClick={handleSaveBlueprint}>
                Save
              </Button>
            </div>

            {blueprints.length === 0 ? (
              <p className="text-[10px] text-text-muted">No saved blueprints yet.</p>
            ) : (
              <div className="max-h-28 space-y-1 overflow-y-auto">
                {blueprints.map((bp) => (
                  <div
                    key={bp.id}
                    className="flex items-center justify-between gap-1.5 rounded border border-white/10 bg-panel px-2 py-1 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setCaptions(instantiateBlueprint(bp));
                        toast.success(`Loaded "${bp.name}"`);
                      }}
                      className="min-w-0 flex-1 truncate text-left text-text-primary hover:text-[#C4B5FD]"
                    >
                      {bp.name}{' '}
                      <span className="font-mono text-[9px] text-text-muted">
                        ({bp.captions.length})
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBlueprints(deleteCaptionBlueprint(bp.id))}
                      className="rounded p-0.5 text-text-muted hover:text-red-300"
                      title="Delete blueprint"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Caption List */}
      {captions.length === 0 ? (
        <div className="rounded-lg border border-dashed border-white/10 px-3 py-4 text-center text-[11px] text-text-muted">
          <p>No captions yet.</p>
          <p className="mt-0.5 text-[10px]">
            Use <strong>Paste Script</strong> above or tap <strong>Add Caption</strong>.
          </p>
        </div>
      ) : (
        <div className="max-h-32 space-y-1.5 overflow-y-auto pr-0.5">
          {captions.map((cap) => {
            const preset = CAPTION_FONT_PRESETS[cap.fontPreset];
            const isSelected = cap.id === selectedCaptionId;
            return (
              <div
                key={cap.id}
                onClick={() => {
                  selectCaption(cap.id);
                  setIsPlaying(false);
                  setCurrentTime(cap.startTime + 0.05);
                  if (isMobile) setDrawerOpen(true);
                }}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors',
                  isSelected
                    ? 'border-accent bg-accent-soft/50'
                    : 'border-white/10 bg-[#09090B] hover:border-white/20'
                )}
              >
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      'truncate text-xs font-medium',
                      cap.visible === false ? 'text-text-muted line-through' : 'text-text-primary'
                    )}
                  >
                    {cap.text || '(empty)'}
                  </p>
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums text-text-muted">
                    {formatTime(cap.startTime)} → {formatTime(cap.endTime)} · {preset.label}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      updateCaption(cap.id, { visible: cap.visible === false }, true);
                    }}
                    className="rounded p-1 text-text-muted hover:bg-panel-hover hover:text-text-primary"
                    title={cap.visible === false ? 'Show caption' : 'Hide caption'}
                  >
                    {cap.visible === false ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteCaption(cap.id);
                      toast.message('Caption removed');
                    }}
                    className="rounded p-1 text-text-muted hover:bg-panel-hover hover:text-red-300"
                    title="Delete caption"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Desktop inline editor vs Mobile Vaul swipe-to-dismiss drawer */}
      {!isMobile && active && (
        <CaptionEditor
          caption={active}
          totalCaptions={captions.length}
          duration={duration}
          currentTime={currentTime}
          onUpdate={(patch, pushHistory) => updateCaption(active.id, patch, pushHistory)}
          onApplyToAll={() => {
            applyStyleToAllCaptions(active.id);
            toast.success('Applied style to all captions');
          }}
          onDelete={() => {
            deleteCaption(active.id);
            toast.message('Caption removed');
          }}
        />
      )}

      {isMobile && (
        <Drawer.Root open={drawerOpen && Boolean(active)} onOpenChange={(open) => setDrawerOpen(open)}>
          <Drawer.Portal>
            <Drawer.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
            <Drawer.Content className="fixed inset-x-0 bottom-0 z-50 flex max-h-[86vh] flex-col rounded-t-2xl border-t border-white/10 bg-[#111114] text-text-primary outline-none">
              <div className="mx-auto mt-3 h-1 w-10 shrink-0 rounded-full bg-white/20" />
              {active && (
                <div className="overflow-y-auto px-5 pb-6 pt-3">
                  <div className="mb-3 flex items-center justify-between">
                    <Drawer.Title className="text-sm font-semibold">Edit Caption</Drawer.Title>
                    <button
                      type="button"
                      onClick={() => setDrawerOpen(false)}
                      className="rounded-lg p-1.5 text-text-muted hover:bg-panel-hover hover:text-text-primary"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <CaptionEditor
                    caption={active}
                    totalCaptions={captions.length}
                    duration={duration}
                    currentTime={currentTime}
                    compactMobile
                    onUpdate={(patch, pushHistory) => updateCaption(active.id, patch, pushHistory)}
                    onApplyToAll={() => {
                      applyStyleToAllCaptions(active.id);
                      toast.success('Applied style to all captions');
                    }}
                    onDelete={() => {
                      deleteCaption(active.id);
                      setDrawerOpen(false);
                      toast.message('Caption removed');
                    }}
                  />
                </div>
              )}
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>
      )}
    </div>
  );
}

function CaptionEditor({
  caption,
  totalCaptions,
  duration,
  currentTime,
  compactMobile = false,
  onUpdate,
  onApplyToAll,
  onDelete,
}: {
  caption: CaptionItem;
  totalCaptions: number;
  duration: number;
  currentTime: number;
  compactMobile?: boolean;
  onUpdate: (patch: Partial<Omit<CaptionItem, 'id'>>, pushHistory?: boolean) => void;
  onApplyToAll: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={cn('space-y-3', !compactMobile && 'border-t border-white/10 pt-3')}>
      {/* 1-Tap Style Presets */}
      <div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-text-secondary">Quick Looks</span>
          {totalCaptions > 1 && (
            <button
              type="button"
              onClick={onApplyToAll}
              className="inline-flex items-center gap-1 rounded bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-[#C4B5FD] hover:bg-accent/30"
            >
              <Wand2 className="h-2.5 w-2.5" />
              Apply to All
            </button>
          )}
        </div>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          {STYLE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onUpdate(p.patch, true)}
              className="rounded-md border border-white/10 bg-[#09090B] px-2 py-1.5 text-[10px] font-medium text-text-primary transition-colors hover:border-accent/60 hover:bg-accent-soft/40"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Text input */}
      <div>
        <label className="text-[11px] font-medium text-text-secondary">Text</label>
        <textarea
          rows={2}
          value={caption.text}
          onChange={(e) => onUpdate({ text: e.target.value })}
          placeholder="Type caption text…"
          className="mt-1 w-full resize-none rounded-lg border border-white/10 bg-[#09090B] px-2.5 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-accent focus:outline-none"
        />
      </div>

      {/* Font Presets */}
      <div>
        <label className="text-[11px] font-medium text-text-secondary">Font Style</label>
        {compactMobile ? (
          <div className="mt-1.5 flex gap-2 overflow-x-auto pb-1">
            {CAPTION_FONT_LIST.map((preset) => {
              const selected = caption.fontPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onUpdate({ fontPreset: preset.id }, true)}
                  className={cn(
                    'shrink-0 rounded-full border px-3.5 py-1.5 text-sm transition-colors',
                    selected
                      ? 'border-accent bg-accent text-white'
                      : 'border-white/10 bg-[#09090B] text-text-primary'
                  )}
                  style={{
                    fontFamily: `"${preset.family}", sans-serif`,
                    fontWeight: preset.weight,
                    fontStyle: preset.style,
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="mt-1.5 grid grid-cols-1 gap-1.5">
            {CAPTION_FONT_LIST.map((preset) => {
              const selected = caption.fontPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onUpdate({ fontPreset: preset.id }, true)}
                  className={cn(
                    'flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left transition-colors',
                    selected
                      ? 'border-accent bg-accent-soft text-white'
                      : 'border-white/10 bg-[#09090B] text-text-secondary hover:border-white/20 hover:text-text-primary'
                  )}
                >
                  <span className="text-[11px] font-medium">{preset.label}</span>
                  <span
                    style={{
                      fontFamily: `"${preset.family}", sans-serif`,
                      fontWeight: preset.weight,
                      fontStyle: preset.style,
                    }}
                    className="text-sm text-text-primary"
                  >
                    {preset.sample}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Only on Replaced Slots toggle */}
      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/10 bg-[#09090B] px-2.5 py-2 text-[11px]">
        <span className="text-text-secondary">Hide on kept original slots</span>
        <input
          type="checkbox"
          checked={Boolean(caption.onlyOnReplaced)}
          onChange={(e) => onUpdate({ onlyOnReplaced: e.target.checked }, true)}
          className="h-3.5 w-3.5 accent-[#7C3AED]"
        />
      </label>

      {/* Quick Alignment */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-text-secondary">Align</span>
        <div className="flex overflow-hidden rounded-md border border-white/10">
          {(
            [
              { label: 'Top', y: 0.2 },
              { label: 'Center', y: 0.5 },
              { label: 'Bottom', y: 0.8 },
            ] as const
          ).map((pos) => (
            <button
              key={pos.label}
              type="button"
              onClick={() => onUpdate({ x: 0.5, y: pos.y }, true)}
              className={cn(
                'px-2.5 py-1 text-[10px] font-medium transition-colors',
                Math.abs(caption.y - pos.y) < 0.04
                  ? 'bg-accent text-white'
                  : 'bg-[#09090B] text-text-secondary hover:text-text-primary'
              )}
            >
              {pos.label}
            </button>
          ))}
        </div>
      </div>

      {/* Timing */}
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-text-secondary">Start</span>
            <button
              type="button"
              onClick={() => onUpdate({ startTime: currentTime }, true)}
              className="font-mono text-[#C4B5FD] hover:underline"
            >
              Set Now
            </button>
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(0.2, duration - 0.2)}
            step={0.05}
            value={caption.startTime}
            onChange={(e) => onUpdate({ startTime: parseFloat(e.target.value) })}
            className="cutsync-slider w-full"
          />
          <span className="block font-mono text-[10px] tabular-nums text-text-muted">
            {formatTime(caption.startTime)}
          </span>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-text-secondary">End</span>
            <button
              type="button"
              onClick={() => onUpdate({ endTime: Math.max(caption.startTime + 0.2, currentTime) }, true)}
              className="font-mono text-[#C4B5FD] hover:underline"
            >
              Set Now
            </button>
          </div>
          <input
            type="range"
            min={Math.min(duration, caption.startTime + 0.2)}
            max={duration}
            step={0.05}
            value={caption.endTime}
            onChange={(e) => onUpdate({ endTime: parseFloat(e.target.value) })}
            className="cutsync-slider w-full"
          />
          <span className="block font-mono text-[10px] tabular-nums text-text-muted">
            {formatTime(caption.endTime)}
          </span>
        </div>
      </div>

      {/* Color Swatches */}
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-text-secondary">Color</span>
        <div className="flex items-center gap-1.5">
          {COLOR_SWATCHES.map((hex) => (
            <button
              key={hex}
              type="button"
              onClick={() => onUpdate({ color: hex }, true)}
              style={{ backgroundColor: hex }}
              className={cn(
                'h-5 w-5 rounded-full border transition-transform',
                caption.color.toUpperCase() === hex.toUpperCase()
                  ? 'scale-110 border-accent ring-2 ring-accent/50'
                  : 'border-white/25'
              )}
              title={hex}
            />
          ))}
          <input
            type="color"
            value={caption.color}
            onChange={(e) => onUpdate({ color: e.target.value })}
            className="h-5 w-5 cursor-pointer rounded border border-white/20 bg-transparent p-0"
            title="Custom color"
          />
        </div>
      </div>

      {/* Background Style */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-text-secondary">Backdrop</span>
        <div className="flex overflow-hidden rounded-md border border-white/10">
          {(['none', 'shadow', 'pill'] as CaptionBgStyle[]).map((bg) => (
            <button
              key={bg}
              type="button"
              onClick={() => onUpdate({ bgStyle: bg }, true)}
              className={cn(
                'px-2.5 py-1 text-[10px] font-medium capitalize transition-colors',
                caption.bgStyle === bg
                  ? 'bg-accent text-white'
                  : 'bg-[#09090B] text-text-secondary hover:text-text-primary'
              )}
            >
              {bg}
            </button>
          ))}
        </div>
      </div>

      {/* Animation */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-text-secondary">Animation</span>
        <div className="flex overflow-hidden rounded-md border border-white/10">
          {(
            [
              { id: 'none', label: 'None' },
              { id: 'word-reveal', label: 'Reveal' },
              { id: 'pop', label: 'Pop' },
            ] as Array<{ id: CaptionAnimation; label: string }>
          ).map((anim) => (
            <button
              key={anim.id}
              type="button"
              onClick={() => onUpdate({ animation: anim.id }, true)}
              className={cn(
                'px-2.5 py-1 text-[10px] font-medium transition-colors',
                caption.animation === anim.id
                  ? 'bg-accent text-white'
                  : 'bg-[#09090B] text-text-secondary hover:text-text-primary'
              )}
            >
              {anim.label}
            </button>
          ))}
        </div>
      </div>

      {/* Size / Position / Rotation */}
      <div className="space-y-2.5 pt-1">
        <CaptionSlider
          label="Size"
          value={caption.fontSize}
          min={48}
          max={240}
          step={4}
          display={`${Math.round(caption.fontSize)}px`}
          onChange={(v) => onUpdate({ fontSize: v })}
        />
        <CaptionSlider
          label="Position X"
          value={caption.x}
          min={0.1}
          max={0.9}
          step={0.01}
          display={`${Math.round(caption.x * 100)}%`}
          onChange={(v) => onUpdate({ x: v })}
        />
        <CaptionSlider
          label="Position Y"
          value={caption.y}
          min={0.1}
          max={0.9}
          step={0.01}
          display={`${Math.round(caption.y * 100)}%`}
          onChange={(v) => onUpdate({ y: v })}
        />
        <CaptionSlider
          label="Tilt"
          value={caption.rotation}
          min={-15}
          max={15}
          step={1}
          display={`${caption.rotation}°`}
          onChange={(v) => onUpdate({ rotation: v })}
        />
      </div>

      {compactMobile && (
        <Button variant="destructive" size="sm" className="mt-2 w-full" onClick={onDelete}>
          <Trash2 className="h-3.5 w-3.5" />
          Delete Caption
        </Button>
      )}
    </div>
  );
}

function CaptionSlider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (val: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-text-secondary">{label}</span>
        <span className="font-mono tabular-nums text-text-primary">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="cutsync-slider w-full"
      />
    </div>
  );
}
