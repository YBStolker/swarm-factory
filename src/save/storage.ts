import { validateSave, type SaveGame } from "./schema";

const DB_NAME = "swarm-factory";
const STORE = "saves";
const KEY = "autosave";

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

/** Writes the autosave slot; storage failures are reported to the caller. */
export async function writeAutosave(save: SaveGame): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(save, KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Save failed"));
  });
  db.close();
}

/** Reads and validates the autosave slot, returning null when absent or bad. */
export async function readAutosave(): Promise<SaveGame | null> {
  const db = await openDatabase();
  const value = await new Promise<unknown>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readonly");
    const request = transaction.objectStore(STORE).get(KEY);
    request.onsuccess = () => resolve(request.result as unknown);
    request.onerror = () => reject(request.error ?? new Error("Load failed"));
  });
  db.close();
  return validateSave(value) ? value : null;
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
