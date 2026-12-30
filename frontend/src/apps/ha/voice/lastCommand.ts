export interface LastVoice {
  text: string;
  result: string;
  ok: boolean;
  at: string;
}

export const LAST_VOICE_KEY = 'libeks:voice-last';
export const LAST_VOICE_MAX_AGE_MS = 12 * 3_600_000;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function saveLastVoice(storage: StorageLike | undefined, v: LastVoice): void {
  try {
    storage?.setItem(LAST_VOICE_KEY, JSON.stringify(v));
  } catch {}
}

export function readLastVoice(storage: StorageLike | undefined, now: Date): LastVoice | null {
  try {
    const raw = storage?.getItem(LAST_VOICE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<LastVoice>;
    if (typeof v.text !== 'string' || typeof v.result !== 'string' || typeof v.at !== 'string') return null;
    const age = now.getTime() - new Date(v.at).getTime();
    if (!Number.isFinite(age) || age < 0 || age > LAST_VOICE_MAX_AGE_MS) return null;
    return { text: v.text, result: v.result, ok: v.ok === true, at: v.at };
  } catch {
    return null;
  }
}

export const localStore = (): Storage | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};
