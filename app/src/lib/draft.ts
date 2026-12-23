/**
 * Crash safety: a copy of the unsaved map, kept until it is saved or discarded.
 *
 * The "unsaved changes" prompts cover closing a map or a window, but not a
 * crash, a power cut, or ⌘Q (macOS ends the app without asking the web side).
 * IndexedDB rather than localStorage, because a map can hold images.
 *
 * ponytail: one slot. Two browser tabs editing two unsaved maps share it, so
 * the last one edited is the one recovered; key it per tab if that matters.
 */

import type { FsFileHandle } from './platform.js';

export interface Draft {
  when: number;
  fileName: string;
  /** Where Save would have written it, so a recovered map still saves in place. */
  path: string | null;
  handle: FsFileHandle | null;
  /** The workbook, as the JSON string the undo history already made. */
  content: string;
  resources: Record<string, Uint8Array>;
}

const STORE = 'draft';
const KEY = 'current';

/** Best effort by design: storage that is full or blocked must not stop editing. */
async function run<T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T | undefined> {
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('vynmm-draft', 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const req = use(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

export const saveDraft = (draft: Draft) => run('readwrite', (s) => s.put(draft, KEY));
export const loadDraft = () => run<Draft | undefined>('readonly', (s) => s.get(KEY));
export const clearDraft = () => run('readwrite', (s) => s.delete(KEY));
