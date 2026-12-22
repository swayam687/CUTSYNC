import { createId } from '@/lib/utils';
import type { CaptionItem } from '@/types/project';

export interface CaptionBlueprint {
  id: string;
  name: string;
  createdAt: number;
  captions: Array<Omit<CaptionItem, 'id'>>;
}

const BLUEPRINTS_KEY = 'cutsync_caption_blueprints_v1';

export function listCaptionBlueprints(): CaptionBlueprint[] {
  try {
    const raw = localStorage.getItem(BLUEPRINTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCaptionBlueprint(
  name: string,
  captions: CaptionItem[]
): CaptionBlueprint[] {
  const trimmed = name.trim() || `Blueprint ${new Date().toLocaleDateString()}`;
  const entry: CaptionBlueprint = {
    id: createId('bp'),
    name: trimmed,
    createdAt: Date.now(),
    captions: captions.map(({ id: _id, ...rest }) => rest),
  };
  const next = [entry, ...listCaptionBlueprints()].slice(0, 20);
  try {
    localStorage.setItem(BLUEPRINTS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function deleteCaptionBlueprint(id: string): CaptionBlueprint[] {
  const next = listCaptionBlueprints().filter((b) => b.id !== id);
  try {
    localStorage.setItem(BLUEPRINTS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function instantiateBlueprint(bp: CaptionBlueprint): CaptionItem[] {
  return bp.captions.map((c) => ({
    ...c,
    id: createId('cap'),
  }));
}
