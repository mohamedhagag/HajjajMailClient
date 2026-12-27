import type { Draft } from "./data";

export type SavedDraft = { id: string; data: Draft; date: string };

const legacyKey = "hajjaj.drafts";
let database: Promise<IDBDatabase> | undefined;

// Drafts can hold 15 MiB of attachments, which is more than localStorage accepts.
function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("hajjaj-mail", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("drafts", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    database = undefined;
    throw error;
  });
  return database;
}

/** Combines both lists, keeping the most recent copy of each draft. */
export function mergeDrafts(saved: SavedDraft[], other: SavedDraft[]) {
  const drafts = new Map(saved.map((draft) => [draft.id, draft]));
  for (const draft of other) {
    const known = drafts.get(draft.id);
    if (!known || known.date < draft.date) drafts.set(draft.id, draft);
  }
  return [...drafts.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** What has to be written so that storage matches the current drafts. */
export function draftChanges(stored: Map<string, SavedDraft>, drafts: SavedDraft[]) {
  const current = new Set(drafts.map((draft) => draft.id));
  return {
    changed: drafts.filter((draft) => stored.get(draft.id) !== draft),
    removed: [...stored.keys()].filter((id) => !current.has(id)),
  };
}

let stored = new Map<string, SavedDraft>();
let writes = Promise.resolve();

export function legacyDrafts(): SavedDraft[] {
  try {
    const drafts = JSON.parse(localStorage.getItem(legacyKey) ?? "[]");
    return Array.isArray(drafts) ? drafts : [];
  } catch {
    return [];
  }
}

export async function loadDrafts(): Promise<SavedDraft[]> {
  const db = await open();
  const drafts = await new Promise<SavedDraft[]>((resolve, reject) => {
    const request = db.transaction("drafts").objectStore("drafts").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  stored = new Map(drafts.map((draft) => [draft.id, draft]));
  return drafts;
}

export function saveDrafts(drafts: SavedDraft[]) {
  const write = writes.then(async () => {
    const { changed, removed } = draftChanges(stored, drafts);
    if (changed.length || removed.length) {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction("drafts", "readwrite", { durability: "strict" });
        const store = transaction.objectStore("drafts");
        for (const draft of changed) store.put(draft);
        for (const id of removed) store.delete(id);
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      stored = new Map(drafts.map((draft) => [draft.id, draft]));
    }
    // Older versions kept drafts here. Remove them once they are stored safely.
    localStorage.removeItem(legacyKey);
  });
  writes = write.catch(() => {});
  return write;
}
