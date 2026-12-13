import { validateSave, type SaveGame } from "./schema";

const DB_NAME = "swarm-factory";
const STORE = "saves";
const KEY = "autosave";

/** A local autosave plus the wall-clock time it was written. */
export interface AutosaveInfo {
  save: SaveGame;
  /** Milliseconds since the epoch, or null for saves written before metadata. */
  savedAt: number | null;
}

interface AutosaveRecord {
  save: SaveGame;
  savedAt: number;
}

/** Opens the local save database, creating the object store on first use. */
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB failed"));
  });
}

/** True when a stored value is the current autosave record shape. */
function isAutosaveRecord(value: unknown): value is AutosaveRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as { save?: unknown; savedAt?: unknown };
  return typeof record.savedAt === "number" && validateSave(record.save);
}

/** Writes the autosave slot with a fresh wall-clock timestamp. */
export async function writeAutosave(save: SaveGame): Promise<void> {
  const record: AutosaveRecord = { save, savedAt: Date.now() };
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(record, KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Save failed"));
  });
  db.close();
}

/** Reads the autosave and its metadata, accepting legacy raw saves. */
export async function readAutosaveInfo(): Promise<AutosaveInfo | null> {
  const db = await openDatabase();
  const value = await new Promise<unknown>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readonly");
    const request = transaction.objectStore(STORE).get(KEY);
    request.onsuccess = () => resolve(request.result as unknown);
    request.onerror = () => reject(request.error ?? new Error("Load failed"));
  });
  db.close();
  if (validateSave(value)) {
    return { save: value, savedAt: null };
  }
  if (isAutosaveRecord(value)) {
    return { save: value.save, savedAt: value.savedAt };
  }
  return null;
}

/** Reads only the autosave payload, returning null when absent or bad. */
export async function readAutosave(): Promise<SaveGame | null> {
  return (await readAutosaveInfo())?.save ?? null;
}

/** Deletes the autosave slot after a game over or manual reset. */
export async function clearAutosave(): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).delete(KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Clear failed"));
  });
  db.close();
}
