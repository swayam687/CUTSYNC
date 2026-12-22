import { useEffect, useRef, useState } from 'react';
import { X, Compass, Trash2, Sparkles, Play, Pause, Wand2, Cloud, HardDrive } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  deleteExploreTemplate,
  incrementRemoteTemplateUse,
  listAllExploreTemplates,
  type ExploreTemplateRecord,
  type UnifiedExploreTemplate,
} from '@/lib/exploreStore';
import { formatDurationShort } from '@/lib/utils';

interface ExploreModalProps {
  open: boolean;
  onClose: () => void;
  onUseTemplate: (template: ExploreTemplateRecord) => void;
}

export function ExploreModal({ open, onClose, onUseTemplate }: ExploreModalProps) {
  const [templates, setTemplates] = useState<UnifiedExploreTemplate[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    listAllExploreTemplates()
      .then((list) => setTemplates(list))
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const handleDeleteLocal = async (id: string) => {
    await deleteExploreTemplate(id);
    setTemplates((prev) => prev.filter((t) => !(t.kind === 'local' && t.local.id === id)));
    toast.message('Removed local template from Explore');
  };

  const handleUseItem = async (item: UnifiedExploreTemplate) => {
    if (item.kind === 'local') {
      onUseTemplate(item.local);
      onClose();
      toast.success(`Loaded "${item.local.title}" — ready to swap media!`);
      return;
    }

    try {
      const resp = await fetch(item.remote.before_video_url);
      if (!resp.ok) throw new Error('Could not load template video');
      const beforeBlob = await resp.blob();
      void incrementRemoteTemplateUse(item.remote.id);

      const slots = item.parsedBlueprint.slots;
      const inferredDuration =
        slots.length > 0 ? slots[slots.length - 1].endTime : 10;

      const record: ExploreTemplateRecord = {
        id: `remote_${item.remote.id}`,
        title: item.remote.title,
        creator: item.remote.creator_name || 'Creator',
        createdAt: item.remote.created_at ? Date.parse(item.remote.created_at) : Date.now(),
        duration: inferredDuration,
        bpm: item.parsedBlueprint.beats.bpm,
        slotCount: slots.length,
        captionCount: item.parsedBlueprint.captions.length,
        aspect: item.remote.tags || '9:16',
        beforeBlob,
        afterBlob: beforeBlob,
        blueprint: item.parsedBlueprint,
      };
      onUseTemplate(record);
      onClose();
      toast.success(`Loaded "${record.title}" — ready to swap media!`);
    } catch {
      toast.error('Could not download template video from cloud.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl border border-white/10 bg-[#111114] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-[#C4B5FD]">
              <Compass className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-text-primary">Explore Templates</h2>
              <p className="text-[11px] text-text-secondary">
                Side-by-side Before &amp; After edits (Neon Cloud + Local IndexedDB)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-text-muted hover:bg-panel-hover hover:text-text-primary"
            aria-label="Close explore"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="py-12 text-center text-xs text-text-secondary">
              Loading published templates…
            </div>
          ) : templates.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/10 py-14 text-center">
              <Sparkles className="mb-2 h-6 w-6 text-[#8B5CF6]" />
              <p className="text-sm font-medium text-text-primary">No published templates yet</p>
              <p className="mt-1 max-w-xs text-xs text-text-muted">
                Export an edit with the consent checkbox ticked to publish its Before &amp; After showcase here automatically.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {templates.map((item) => (
                <ExploreTemplateCard
                  key={item.key}
                  item={item}
                  onUse={() => void handleUseItem(item)}
                  onDelete={
                    item.kind === 'local'
                      ? () => void handleDeleteLocal(item.local.id)
                      : undefined
                  }
                />
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end border-t border-white/10 px-5 py-3">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

function ExploreTemplateCard({
  item,
  onUse,
  onDelete,
}: {
  item: UnifiedExploreTemplate;
  onUse: () => void;
  onDelete?: () => void;
}) {
  const beforeRef = useRef<HTMLVideoElement>(null);
  const afterRef = useRef<HTMLVideoElement>(null);
  const [beforeUrl, setBeforeUrl] = useState('');
  const [afterUrl, setAfterUrl] = useState('');
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    if (item.kind === 'remote') {
      setBeforeUrl(item.remote.before_video_url);
      setAfterUrl(item.remote.after_video_url || item.remote.before_video_url);
      return;
    }
    const bUrl = URL.createObjectURL(item.local.beforeBlob);
    const aUrl = URL.createObjectURL(item.local.afterBlob);
    setBeforeUrl(bUrl);
    setAfterUrl(aUrl);
    return () => {
      URL.revokeObjectURL(bUrl);
      URL.revokeObjectURL(aUrl);
    };
  }, [item]);

  const togglePlay = () => {
    const b = beforeRef.current;
    const a = afterRef.current;
    if (!b || !a) return;
    if (playing) {
      b.pause();
      a.pause();
      setPlaying(false);
    } else {
      a.currentTime = b.currentTime;
      void b.play().catch(() => {});
      void a.play().catch(() => {});
      setPlaying(true);
    }
  };

  const title = item.kind === 'local' ? item.local.title : item.remote.title;
  const creator = item.kind === 'local' ? item.local.creator : item.remote.creator_name || 'Creator';
  const slots = item.kind === 'local' ? item.local.blueprint.slots : item.parsedBlueprint.slots;
  const bpm = item.kind === 'local' ? item.local.bpm : item.parsedBlueprint.beats.bpm;
  const captionCount =
    item.kind === 'local' ? item.local.captionCount : item.parsedBlueprint.captions.length;
  const duration =
    item.kind === 'local'
      ? item.local.duration
      : slots.length > 0
      ? slots[slots.length - 1].endTime
      : 0;

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#09090B]">
      <div
        onClick={togglePlay}
        className="relative grid cursor-pointer grid-cols-2 gap-px bg-white/10"
      >
        <div className="relative aspect-[9/14] bg-black">
          {beforeUrl && (
            <video
              ref={beforeRef}
              src={beforeUrl}
              autoPlay
              muted
              loop
              playsInline
              onTimeUpdate={(e) => {
                const a = afterRef.current;
                if (a && Math.abs(a.currentTime - e.currentTarget.currentTime) > 0.25) {
                  a.currentTime = e.currentTarget.currentTime;
                }
              }}
              className="h-full w-full object-cover"
            />
          )}
          <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-text-secondary">
            Before
          </span>
        </div>

        <div className="relative aspect-[9/14] bg-black">
          {afterUrl && (
            <video
              ref={afterRef}
              src={afterUrl}
              autoPlay
              muted
              loop
              playsInline
              className="h-full w-full object-cover"
            />
          )}
          <span className="absolute right-2 top-2 rounded bg-accent/90 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-white">
            After
          </span>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          className="absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white backdrop-blur hover:bg-accent"
          title={playing ? 'Pause both' : 'Play both in sync'}
        >
          {playing ? <Pause className="h-3 w-3" /> : <Play className="ml-0.5 h-3 w-3" />}
        </button>
      </div>

      <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-text-primary">{title}</h3>
              <p className="text-[11px] text-text-muted">by {creator}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Badge variant={item.kind === 'remote' ? 'default' : 'neutral'} className="px-1.5 py-0.5 text-[9px]">
                {item.kind === 'remote' ? (
                  <>
                    <Cloud className="h-2.5 w-2.5" /> Cloud
                  </>
                ) : (
                  <>
                    <HardDrive className="h-2.5 w-2.5" /> Local
                  </>
                )}
              </Badge>
              {onDelete && (
                <button
                  type="button"
                  onClick={onDelete}
                  className="rounded p-1 text-text-muted hover:bg-panel-hover hover:text-red-300"
                  title="Remove local template"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {duration > 0 && (
              <Badge variant="neutral" className="tabular-nums">
                {formatDurationShort(duration)}
              </Badge>
            )}
            <Badge variant="neutral" className="tabular-nums">
              {slots.length} slots
            </Badge>
            {bpm > 0 && (
              <Badge variant="default" className="tabular-nums">
                {bpm} BPM
              </Badge>
            )}
            {captionCount > 0 && (
              <Badge variant="success" className="tabular-nums">
                {captionCount} captions
              </Badge>
            )}
          </div>
        </div>

        <Button size="sm" onClick={onUse} className="w-full font-semibold">
          <Wand2 className="h-3.5 w-3.5" />
          Use Template
        </Button>
      </div>
    </div>
  );
}
