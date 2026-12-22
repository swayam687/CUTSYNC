import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Undo2,
  Redo2,
  Save,
  Download,
  Check,
  Scissors,
  RotateCcw,
  Compass,
  Smartphone,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useProjectStore } from '@/store/useProjectStore';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface TopBarProps {
  onOpenExport: () => void;
  onOpenExplore: () => void;
}

export function TopBar({ onOpenExport, onOpenExplore }: TopBarProps) {
  const {
    projectName,
    setProjectName,
    phase,
    historyPast,
    historyFuture,
    undo,
    redo,
    saveToIndexedDB,
    isSaving,
    lastSavedAt,
    clearProject,
    referenceFile,
    slots,
  } = useProjectStore();

  const [justSaved, setJustSaved] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      toast.success('CUTSYNC installed to your home screen!');
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstall = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };

  const canExport = phase === 'studio' && slots.length > 0 && Boolean(referenceFile);

  const handleSave = async () => {
    await saveToIndexedDB();
    setJustSaved(true);
    toast.success('Project saved locally to IndexedDB');
    window.setTimeout(() => setJustSaved(false), 1800);
  };

  return (
    <header className="sticky top-0 z-30 flex h-14 w-full shrink-0 items-center justify-between border-b border-border bg-[#0B0B0F]/95 px-3 backdrop-blur sm:px-4">
      {/* Left: Brand + Project Name */}
      <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => {
            if (phase === 'studio') {
              if (window.confirm('Start a new project? Unsaved changes will be cleared.')) {
                clearProject();
              }
            }
          }}
          className="flex shrink-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          title="CUTSYNC"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-white shadow-sm">
            <Scissors className="h-3.5 w-3.5" />
          </div>
          <span className="text-sm font-bold tracking-wider text-text-primary">
            CUTSYNC
          </span>
        </button>

        <span className="hidden h-4 w-px bg-border sm:inline-block" />

        <input
          type="text"
          value={projectName}
          onChange={(e) => setProjectName(e.target.value)}
          aria-label="Project name"
          className="min-w-0 max-w-[140px] truncate rounded-md border border-transparent bg-transparent px-2 py-1 text-xs font-medium text-text-secondary transition-colors hover:border-border hover:text-text-primary focus:border-accent focus:bg-panel focus:text-text-primary focus:outline-none sm:max-w-[220px] sm:text-sm"
        />
      </div>

      {/* Right: Studio Controls */}
      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        {phase === 'studio' && (
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={undo}
              disabled={historyPast.length === 0}
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
              className="hidden sm:inline-flex"
            >
              <Undo2 className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={redo}
              disabled={historyFuture.length === 0}
              title="Redo (Ctrl+Y)"
              aria-label="Redo"
              className="hidden sm:inline-flex"
            >
              <Redo2 className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => {
                if (window.confirm('Replace reference video and start over?')) {
                  clearProject();
                }
              }}
              title="New Reference"
              aria-label="New Reference"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSave}
              disabled={isSaving}
              className="h-8 px-2.5 sm:px-3"
              title={lastSavedAt ? `Saved locally at ${new Date(lastSavedAt).toLocaleTimeString()}` : 'Save locally to IndexedDB'}
            >
              {justSaved ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{justSaved ? 'Saved' : 'Save'}</span>
            </Button>
          </>
        )}

        {installPrompt && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleInstall()}
            className="h-8 border-[#7C3AED]/40 bg-[#7C3AED]/15 px-2.5 text-[#C4B5FD] hover:bg-[#7C3AED]/25"
            title="Install CUTSYNC as an offline app"
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Install</span>
          </Button>
        )}

        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenExplore}
          className="h-8 px-2.5 text-text-secondary hover:text-text-primary"
          title="Browse published Before & After templates"
        >
          <Compass className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Explore</span>
        </Button>

        <Button
          variant="default"
          size="sm"
          disabled={!canExport}
          onClick={onOpenExport}
          className="h-8 px-3 font-semibold"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Export</span>
        </Button>
      </div>
    </header>
  );
}
