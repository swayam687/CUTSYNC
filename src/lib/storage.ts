import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SavedProjectRecord } from '@/types/project';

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
}

const DB_NAME = 'cutsync-local-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<CutSyncDB>> | null = null;

function getDb(): Promise<IDBPDatabase<CutSyncDB>> {
  if (!dbPromise) {
    dbPromise = openDB<CutSyncDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        const projectStore = db.createObjectStore('projects', { keyPath: 'id' });
        projectStore.createIndex('by-updated', 'updatedAt');
        db.createObjectStore('blobs', { keyPath: 'key' });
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
