import { useState, useMemo } from 'react';
import { Group, Panel, Separator, type Layout } from 'react-resizable-panels';
import { SlidersHorizontal, Layers, Library, Scissors, Trash2, Type } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LivePreview } from '@/components/LivePreview';
import { Timeline } from '@/components/Timeline';
import { SlotInspector } from '@/components/SlotInspector';
import { CaptionsPanel } from '@/components/CaptionsPanel';
import { MediaLibraryPanel } from '@/components/MediaLibraryPanel';
import { MobileSlotList } from '@/components/MobileSlotList';
import { cn, formatTime } from '@/lib/utils';
import { useProjectStore } from '@/store/useProjectStore';
import type { CutSensitivity } from '@/types/project';

const VERT_STORAGE_KEY = 'cutsync_layout_vertical_v1';
const HORZ_STORAGE_KEY = 'cutsync_layout_horizontal_v1';

function readStoredLayout(key: string): Layout | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return undefined;
    return JSON.parse(raw) as Layout;
  } catch {
    return undefined;
  }
}

function writeStoredLayout(key: string, layout: Layout): void {
  try {
    localStorage.setItem(key, JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors
  }
}

interface StudioWorkspaceProps {
  onSensitivityChange: (level: CutSensitivity) => void;
  onAddCutAtPlayhead: () => void;
  isRebuildingCuts: boolean;
}

export function StudioWorkspace({
  onSensitivityChange,
  onAddCutAtPlayhead,
  isRebuildingCuts,
}: StudioWorkspaceProps) {
  const {
    sensitivity,
    slots,
    captions,
    beats,
    currentTime,
    selectedSlotId,
    mergeSlotWithPrevious,
    addCaption,
    selectCaption,
    setIsPlaying,
  } = useProjectStore();
  const [showMobileTimeline, setShowMobileTimeline] = useState(false);
  const [mobileTab, setMobileTab] = useState<'slots' | 'text' | 'library'>('slots');
  const [desktopRightTab, setDesktopRightTab] = useState<'slot' | 'text'>('slot');

  const handleToolbarAddText = () => {
    setIsPlaying(false);
    const selSlot = slots.find((s) => s.id === selectedSlotId);
    const start = selSlot ? selSlot.startTime : currentTime;
    const end = selSlot ? selSlot.endTime : currentTime + 2.5;
    const id = addCaption({
      text: 'your caption here',
      startTime: start,
      endTime: end,
      fontPreset: 'handwritten',
      bgStyle: 'shadow',
      rotation: -2,
      animation: 'word-reveal',
    });
    selectCaption(id);
    setDesktopRightTab('text');
    setMobileTab('text');
  };

  const initialVertLayout = useMemo(() => readStoredLayout(VERT_STORAGE_KEY), []);
  const initialHorzLayout = useMemo(() => readStoredLayout(HORZ_STORAGE_KEY), []);

  const replacedCount = slots.filter((s) => s.sourceType !== 'original').length;
  const activeSlot = slots.find((s) => currentTime > s.startTime && currentTime < s.endTime);
  const canSplitAtPlayhead =
    Boolean(activeSlot) &&
    currentTime - (activeSlot?.startTime ?? 0) >= 0.2 &&
    (activeSlot?.endTime ?? 0) - currentTime >= 0.2;
  const selectedIndex = slots.findIndex((s) => s.id === selectedSlotId);
  const canMergeSelected = selectedIndex > 0;

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-2.5 p-2.5 sm:p-3.5">
      {/* Compact Studio Sub-bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-panel px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="neutral" className="tabular-nums">
            {slots.length} slots
          </Badge>
          <Badge variant={replacedCount > 0 ? 'default' : 'neutral'} className="tabular-nums">
            {replacedCount} replaced
          </Badge>
          {beats.bpm > 0 && (
            <Badge variant="success" className="tabular-nums">
              {beats.bpm} BPM
            </Badge>
          )}

          <span className="hidden h-4 w-px bg-white/10 sm:inline-block" />

          <Button
            size="sm"
            variant="secondary"
            disabled={!canSplitAtPlayhead}
            onClick={onAddCutAtPlayhead}
            title={
              canSplitAtPlayhead
                ? `Split clip and add a new slot at ${formatTime(currentTime)} (S)`
                : 'Move playhead at least 0.2s away from existing cuts to split'
            }
            className="h-7 px-2.5 text-[11px]"
          >
            <Scissors className="h-3 w-3 text-[#C4B5FD]" />
            <span>Add Cut</span>
            <span className="hidden font-mono text-[10px] tabular-nums text-text-muted sm:inline">
              @ {formatTime(currentTime)}
            </span>
            <span className="kbd-cap hidden lg:inline-flex">S</span>
          </Button>

          <Button
            size="sm"
            variant="secondary"
            onClick={handleToolbarAddText}
            title="Add caption matched to selected slot or playhead"
            className="h-7 px-2.5 text-[11px]"
          >
            <Type className="h-3 w-3 text-[#C4B5FD]" />
            <span>Add Text</span>
          </Button>

          {canMergeSelected && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                if (selectedSlotId) mergeSlotWithPrevious(selectedSlotId);
              }}
              title={`Merge Slot #${selectedIndex + 1} back into Slot #${selectedIndex}`}
              className="h-7 px-2 text-[11px] text-text-secondary hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" />
              <span className="hidden sm:inline">Merge Cut</span>
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden items-center gap-1 text-[11px] text-text-muted sm:inline-flex">
            <SlidersHorizontal className="h-3 w-3" />
            Sensitivity:
          </span>
          <div className="flex overflow-hidden rounded-lg border border-white/10">
            {(['low', 'medium', 'high'] as CutSensitivity[]).map((lvl) => (
              <button
                key={lvl}
                type="button"
                disabled={isRebuildingCuts}
                onClick={() => onSensitivityChange(lvl)}
                className={cn(
                  'px-2.5 py-1 text-[11px] font-medium capitalize transition-colors disabled:opacity-50',
                  sensitivity === lvl
                    ? 'bg-accent text-white'
                    : 'bg-[#09090B] text-text-secondary hover:text-text-primary'
                )}
              >
                {lvl}
              </button>
            ))}
          </div>
          {isRebuildingCuts && (
            <span className="text-[11px] text-[#C4B5FD]">Updating…</span>
          )}
        </div>
      </div>

      {/* DESKTOP RESIZABLE STUDIO LAYOUT (lg+) */}
      <div className="hidden min-h-0 flex-1 lg:flex">
        <Group
          orientation="vertical"
          id="cutsync-desktop-vertical"
          defaultLayout={initialVertLayout}
          onLayoutChanged={(layout) => writeStoredLayout(VERT_STORAGE_KEY, layout)}
          className="min-h-0 flex-1"
        >
          {/* Top row: Media Library | Live Preview | Slot Inspector */}
          <Panel id="top-row" defaultSize="64%" minSize="35%" maxSize="80%">
            <Group
              orientation="horizontal"
              id="cutsync-desktop-horizontal"
              defaultLayout={initialHorzLayout}
              onLayoutChanged={(layout) => writeStoredLayout(HORZ_STORAGE_KEY, layout)}
              className="h-full min-h-0"
            >
              <Panel
                id="media-library"
                defaultSize="24%"
                minSize="16%"
                maxSize="38%"
                className="flex min-h-0 flex-col pr-1"
              >
                <MediaLibraryPanel />
              </Panel>

              <Separator className="mx-0.5 w-1 cursor-col-resize rounded-full bg-white/5 transition-colors hover:bg-[#7C3AED] data-[separator=active]:bg-[#7C3AED]" />

              <Panel
                id="live-preview"
                defaultSize="52%"
                minSize="30%"
                className="flex min-h-0 flex-col px-1"
              >
                <LivePreview />
              </Panel>

              <Separator className="mx-0.5 w-1 cursor-col-resize rounded-full bg-white/5 transition-colors hover:bg-[#7C3AED] data-[separator=active]:bg-[#7C3AED]" />

              <Panel
                id="slot-inspector"
                defaultSize="24%"
                minSize="16%"
                maxSize="38%"
                className="flex min-h-0 flex-col gap-2 overflow-y-auto pl-1"
              >
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/10 bg-panel p-0.5">
                  <button
                    type="button"
                    onClick={() => setDesktopRightTab('slot')}
                    className={cn(
                      'flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-medium transition-colors',
                      desktopRightTab === 'slot'
                        ? 'bg-accent text-white'
                        : 'text-text-secondary hover:text-text-primary'
                    )}
                  >
                    <Layers className="h-3 w-3" />
                    Slot
                  </button>
                  <button
                    type="button"
                    onClick={() => setDesktopRightTab('text')}
                    className={cn(
                      'flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-medium transition-colors',
                      desktopRightTab === 'text'
                        ? 'bg-accent text-white'
                        : 'text-text-secondary hover:text-text-primary'
                    )}
                  >
                    <Type className="h-3 w-3" />
                    Text {captions.length > 0 ? `(${captions.length})` : ''}
                  </button>
                </div>

                {desktopRightTab === 'slot' ? <SlotInspector /> : <CaptionsPanel />}
              </Panel>
            </Group>
          </Panel>

          <Separator className="my-1 h-1 cursor-row-resize rounded-full bg-white/5 transition-colors hover:bg-[#7C3AED] data-[separator=active]:bg-[#7C3AED]" />

          {/* Bottom row: Interactive Timeline */}
          <Panel
            id="timeline-panel"
            defaultSize="36%"
            minSize="20%"
            maxSize="60%"
            className="flex min-h-0 flex-col overflow-y-auto"
          >
            <Timeline onCaptionSelect={() => setDesktopRightTab('text')} />
          </Panel>
        </Group>
      </div>

      {/* MOBILE / TABLET LAYOUT (< lg) */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:hidden">
        {/* Pinned Top Preview */}
        <div className="h-[320px] w-full shrink-0 sm:h-[380px]">
          <LivePreview />
        </div>

        {/* Mobile Tab Switch + Optional Timeline Toggle */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-panel p-0.5">
            <button
              type="button"
              onClick={() => setMobileTab('slots')}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                mobileTab === 'slots'
                  ? 'bg-accent text-white'
                  : 'text-text-secondary'
              )}
            >
              <Layers className="h-3.5 w-3.5" />
              Slots
            </button>
            <button
              type="button"
              onClick={() => setMobileTab('text')}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                mobileTab === 'text'
                  ? 'bg-accent text-white'
                  : 'text-text-secondary'
              )}
            >
              <Type className="h-3.5 w-3.5" />
              Text
            </button>
            <button
              type="button"
              onClick={() => setMobileTab('library')}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                mobileTab === 'library'
                  ? 'bg-accent text-white'
                  : 'text-text-secondary'
              )}
            >
              <Library className="h-3.5 w-3.5" />
              Library
            </button>
          </div>

          <Button
            variant={showMobileTimeline ? 'default' : 'secondary'}
            size="sm"
            className="h-8 text-xs"
            onClick={() => setShowMobileTimeline((v) => !v)}
          >
            {showMobileTimeline ? 'Hide Timeline' : 'Timeline'}
          </Button>
        </div>

        {showMobileTimeline && <Timeline onCaptionSelect={() => setMobileTab('text')} />}

        <div className="min-h-0 flex-1 overflow-y-auto pb-4">
          {mobileTab === 'slots' ? (
            <MobileSlotList onOpenTextTab={() => setMobileTab('text')} />
          ) : mobileTab === 'text' ? (
            <CaptionsPanel />
          ) : (
            <MediaLibraryPanel />
          )}
        </div>
      </div>
    </main>
  );
}
