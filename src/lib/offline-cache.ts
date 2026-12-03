// Saved copies of what the app last loaded, for when there is no signal: a
// theater lobby, a basement auditorium. Each successful load is saved; when a
// load fails, the saved copy is shown instead, with when it was saved, so
// nobody mistakes it for live. Signing out forgets every copy.
//
// Pure apart from the storage it is handed, so it is unit-tested directly.

export const SAVED_PREFIX = 'opening-night:saved:';

export interface SavedStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  getAllKeys(): Promise<readonly string[]>;
  multiRemove(keys: string[]): Promise<void>;
}

export interface Loaded<T> {
  value: T;
  /** When the copy shown was saved; null when it was just loaded. */
  savedAt: string | null;
}

export async function readCopy<T>(store: SavedStore, key: string): Promise<{ value: T; savedAt: string } | null> {
  try {
    const raw = await store.getItem(SAVED_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { value?: T; savedAt?: string };
    return parsed && typeof parsed.savedAt === 'string' && 'value' in parsed ? { value: parsed.value as T, savedAt: parsed.savedAt } : null;
  } catch {
    return null;
  }
}

export async function saveCopy<T>(store: SavedStore, key: string, value: T, now: Date = new Date()): Promise<void> {
  try {
    await store.setItem(SAVED_PREFIX + key, JSON.stringify({ value, savedAt: now.toISOString() }));
  } catch {
    // A full or broken store only costs the offline copy.
  }
}

/** Loads fresh and saves it; when loading fails, the saved copy instead; with none, the failure. */
export async function loadOrSaved<T>(store: SavedStore, key: string, load: () => Promise<T>, now: Date = new Date()): Promise<Loaded<T>> {
  let value: T;
  try {
    value = await load();
  } catch (error) {
    const saved = await readCopy<T>(store, key);
    if (saved) return saved;
    throw error;
  }
  await saveCopy(store, key, value, now);
  return { value, savedAt: null };
}

export async function forgetSaved(store: SavedStore): Promise<void> {
  try {
    const keys = (await store.getAllKeys()).filter((key) => key.startsWith(SAVED_PREFIX));
    if (keys.length > 0) await store.multiRemove(keys);
  } catch {
    // Nothing to do.
  }
}
