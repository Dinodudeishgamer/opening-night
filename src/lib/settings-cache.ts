// The club settings, kept on the phone: payment links and the rewards QR.
//
// The rewards QR is wanted at the concession stand, where the signal is
// worst. So every successful load is saved, and when a load fails the last
// saved copy is used instead. Signing out forgets it.
//
// Pure apart from the storage it is handed, so it is unit-tested directly.
import type { AppSettings } from './types.ts';

export const SETTINGS_KEY = 'opening-night:settings:v1';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export async function readSavedSettings(store: KeyValueStore): Promise<AppSettings | null> {
  try {
    const raw = await store.getItem(SETTINGS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' ? (parsed as AppSettings) : null;
  } catch {
    return null;
  }
}

/**
 * Loads fresh settings, saving them on success. When loading fails, the saved
 * copy is returned instead; with nothing saved, the failure is passed on.
 */
export async function settingsWithFallback(store: KeyValueStore, load: () => Promise<AppSettings | null>): Promise<AppSettings | null> {
  let fresh: AppSettings | null;
  try {
    fresh = await load();
  } catch (error) {
    const saved = await readSavedSettings(store);
    if (saved) return saved;
    throw error;
  }
  try {
    if (fresh) await store.setItem(SETTINGS_KEY, JSON.stringify(fresh));
    else await store.removeItem(SETTINGS_KEY);
  } catch {
    // A full or broken store only costs the offline copy.
  }
  return fresh;
}

export async function forgetSettings(store: KeyValueStore): Promise<void> {
  try {
    await store.removeItem(SETTINGS_KEY);
  } catch {
    // Nothing to do.
  }
}
