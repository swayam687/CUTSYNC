import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  BeatAnalysis,
  CaptionItem,
  SavedProjectRecord,
  TimelineSlot,
} from '@/types/project';

export interface ExploreTemplateRecord {
  id: string;
  title: string;
  creator: string;
  createdAt: number;
  duration: number;
  bpm: number;
  slotCount: number;
  captionCount: number;
  aspect: string;
  beforeBlob: Blob;
  afterBlob: Blob;
  blueprint: {
    slots: Array<
      Pick<
        TimelineSlot,
        | 'index'
        | 'startTime'
        | 'endTime'
        | 'duration'
        | 'cropMode'
        | 'panX'
        | 'panY'
        | 'zoom'
        | 'alignedToBeat'
      >
    >;
    beats: BeatAnalysis;
    captions: Array<Omit<CaptionItem, 'id'>>;
  };
}

interface CutSyncDB extends DBSchema {
  projects: {
    key: string;
    value: SavedProjectRecord;
    indexes: { 'by-updated': number };
  };
  blobs: {
    key: string;
    value: {
      key: string;
      blob: Blob;
      name: string;
      type: string;
      updatedAt: number;
    };
  };
  explore_templates: {
    key: string;
    value: ExploreTemplateRecord;
    indexes: { 'by-created': number };
  };
}

const DB_NAME = 'cutsync-local-db';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<CutSyncDB>> | null = null;

function getDb(): Promise<IDBPDatabase<CutSyncDB>> {
  if (!dbPromise) {
    dbPromise = openDB<CutSyncDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('projects')) {
          const projectStore = db.createObjectStore('projects', { keyPath: 'id' });
          projectStore.createIndex('by-updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('explore_templates')) {
          const exploreStore = db.createObjectStore('explore_templates', { keyPath: 'id' });
          exploreStore.createIndex('by-created', 'createdAt');
        }
      },
    });
  }
  return dbPromise;
}

export async function saveProjectRecord(record: SavedProjectRecord): Promise<void> {
  const db = await getDb();
  await db.put('projects', record);
}

export async function loadProjectRecord(id: string): Promise<SavedProjectRecord | undefined> {
  const db = await getDb();
  return db.get('projects', id);
}

export async function listProjectRecords(): Promise<SavedProjectRecord[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex('projects', 'by-updated');
  return all.reverse();
}

export async function deleteProjectRecord(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('projects', id);
}

export async function saveMediaBlob(key: string, file: Blob, name: string): Promise<void> {
  const db = await getDb();
  await db.put('blobs', {
    key,
    blob: file,
    name,
    type: file.type,
    updatedAt: Date.now(),
  });
}

export async function loadMediaBlob(key: string): Promise<File | null> {
  const db = await getDb();
  const entry = await db.get('blobs', key);
  if (!entry) return null;
  return new File([entry.blob], entry.name, { type: entry.type || entry.blob.type });
}

export async function saveExploreTemplate(record: ExploreTemplateRecord): Promise<void> {
  const db = await getDb();
  await db.put('explore_templates', record);
}

export async function listExploreTemplates(): Promise<ExploreTemplateRecord[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex('explore_templates', 'by-created');
  return all.reverse();
}

export async function deleteExploreTemplate(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('explore_templates', id);
}
