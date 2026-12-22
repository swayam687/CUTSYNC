import { useEffect, useRef, useState } from 'react';
import { X, Compass, Trash2, Sparkles, Play, Pause, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  deleteExploreTemplate,
  listExploreTemplates,
  type ExploreTemplateRecord,
} from '@/lib/exploreStore';
import { formatDurationShort } from '@/lib/utils';

interface ExploreModalProps {
  open: boolean;
  onClose: () => void;
  onUseTemplate: (template: ExploreTemplateRecord) => void;
}

export function ExploreModal({ open, onClose, onUseTemplate }: ExploreModalProps) {
  const [templates, setTemplates] = useState<ExploreTemplateRecord[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    listExploreTemplates()
      .then((list) => setTemplates(list))
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const handleDelete = async (id: string) => {
    await deleteExploreTemplate(id);
    setTemplates((prev) => prev.filter((t) => t.id !== id));
    toast.message('Removed template from Explore');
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
                Side-by-side Before &amp; After edits stored locally in IndexedDB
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
              {templates.map((tpl) => (
                <ExploreTemplateCard
                  key={tpl.id}
                  template={tpl}
                  onUse={() => {
                    onUseTemplate(tpl);
                    onClose();
                    toast.success(`Loaded "${tpl.title}" — ready to swap media!`);
                  }}
                  onDelete={() => void handleDelete(tpl.id)}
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
  template,
  onUse,
  onDelete,
}: {
  template: ExploreTemplateRecord;
  onUse: () => void;
  onDelete: () => void;
}) {
  const beforeRef = useRef<HTMLVideoElement>(null);
  const afterRef = useRef<HTMLVideoElement>(null);
  const [beforeUrl, setBeforeUrl] = useState('');
  const [afterUrl, setAfterUrl] = useState('');
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    const bUrl = URL.createObjectURL(template.beforeBlob);
    const aUrl = URL.createObjectURL(template.afterBlob);
    setBeforeUrl(bUrl);
    setAfterUrl(aUrl);
    return () => {
      URL.revokeObjectURL(bUrl);
      URL.revokeObjectURL(aUrl);
    };
  }, [template.beforeBlob, template.afterBlob]);

  // Keep Before & After videos synchronized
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

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#09090B]">
      {/* Side-by-Side Before (left) & After (right) synced video preview */}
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

      {/* Info + Use Template button */}
      <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-text-primary">
                {template.title}
              </h3>
              <p className="text-[11px] text-text-muted">by {template.creator}</p>
            </div>
            <button
              type="button"
              onClick={onDelete}
              className="rounded p-1 text-text-muted hover:bg-panel-hover hover:text-red-300"
              title="Remove template"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <Badge variant="neutral" className="tabular-nums">
              {formatDurationShort(template.duration)}
            </Badge>
            <Badge variant="neutral" className="tabular-nums">
              {template.slotCount} slots
            </Badge>
            {template.bpm > 0 && (
              <Badge variant="default" className="tabular-nums">
                {template.bpm} BPM
              </Badge>
            )}
            {template.captionCount > 0 && (
              <Badge variant="success" className="tabular-nums">
                {template.captionCount} captions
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
