import { useSyncExternalStore } from 'react';

export const THEMES = ['klasisks', 'hud'] as const;
export type Theme = (typeof THEMES)[number];

export const DEFAULT_THEME: Theme = 'klasisks';
export const KIOSK_DEFAULT_THEME: Theme = 'hud';
export const THEME_KEY = 'libeks:theme';
export const KIOSK_KEY = 'libeks:kiosk';

export const THEME_COLOR: Record<Theme, string> = { klasisks: '#0f1115', hud: '#04070c' };

export const isTheme = (v: unknown): v is Theme => typeof v === 'string' && (THEMES as readonly string[]).includes(v);

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function readStoredTheme(storage: StorageLike | undefined): Theme | null {
  try {
    const v = storage?.getItem(THEME_KEY);
    return isTheme(v) ? v : null;
  } catch {
    return null;
  }
}

export function storeTheme(storage: StorageLike | undefined, theme: Theme): boolean {
  try {
    if (!storage) return false;
    storage.setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

export function themeFromQuery(search: string): Theme | null {
  try {
    const v = new URLSearchParams(search).get('theme');
    return isTheme(v) ? v : null;
  } catch {
    return null;
  }
}

export function resolveTheme(opts: { query?: Theme | null; stored?: Theme | null; kiosk?: boolean }): Theme {
  return opts.query ?? opts.stored ?? (opts.kiosk ? KIOSK_DEFAULT_THEME : DEFAULT_THEME);
}

export const otherTheme = (t: Theme): Theme => (t === 'hud' ? 'klasisks' : 'hud');

export function applyTheme(doc: Document, theme: Theme): void {
  doc.documentElement.dataset['theme'] = theme;
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}

let current: Theme = DEFAULT_THEME;
let explicit = false;
const listeners = new Set<() => void>();

const storage = (): Storage | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

function set(theme: Theme) {
  current = theme;
  if (typeof document !== 'undefined') applyTheme(document, theme);
  for (const l of listeners) l();
}

export function initTheme(): void {
  if (typeof window === 'undefined') return;
  const query = themeFromQuery(window.location.search);
  if (query) storeTheme(storage(), query);
  const stored = readStoredTheme(storage());
  explicit = stored !== null;
  let kiosk = false;
  try {
    kiosk = storage()?.getItem(KIOSK_KEY) === '1';
  } catch {}
  set(resolveTheme({ query, stored, kiosk }));
}

export function applyKioskDefault(): void {
  try {
    storage()?.setItem(KIOSK_KEY, '1');
  } catch {}
  if (!explicit && current !== KIOSK_DEFAULT_THEME) set(KIOSK_DEFAULT_THEME);
}

export function setTheme(theme: Theme): void {
  explicit = true;
  storeTheme(storage(), theme);
  set(theme);
}

export const getTheme = () => current;

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme, getTheme);
}
