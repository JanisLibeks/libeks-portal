import { useSyncExternalStore } from 'react';

/**
 * Visual themes. "klasisks" = the original dark look, "hud" = cyan sci-fi HUD (Exo 2 + JetBrains Mono,
 * grid background, scan line). The choice is per device (localStorage); the wall display defaults to HUD.
 * Colours/fonts/radii come from CSS variables in index.css (`:root[data-theme='hud']`), so most
 * components restyle without code; components use the `hud:` variant for the rest.
 */
export const THEMES = ['klasisks', 'hud'] as const;
export type Theme = (typeof THEMES)[number];

export const DEFAULT_THEME: Theme = 'klasisks';
/** The wall display (kiosk) starts in HUD; open it once with `?theme=klasisks` to change that. */
export const KIOSK_DEFAULT_THEME: Theme = 'hud';
export const THEME_KEY = 'libeks:theme';
/** remembered once the device turned out to be the wall display (so the next load starts in HUD at once) */
export const KIOSK_KEY = 'libeks:kiosk';

/** browser-chrome colour (meta theme-color) per theme */
export const THEME_COLOR: Record<Theme, string> = { klasisks: '#0f1115', hud: '#04070c' };

export const isTheme = (v: unknown): v is Theme => typeof v === 'string' && (THEMES as readonly string[]).includes(v);

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** The saved choice, or null (nothing saved, storage blocked, junk value). */
export function readStoredTheme(storage: StorageLike | undefined): Theme | null {
  try {
    const v = storage?.getItem(THEME_KEY);
    return isTheme(v) ? v : null;
  } catch {
    return null;
  }
}

/** Saves the choice; returns false when storage is unavailable (private mode …). */
export function storeTheme(storage: StorageLike | undefined, theme: Theme): boolean {
  try {
    if (!storage) return false;
    storage.setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

/** `?theme=hud` / `?theme=klasisks` in the URL (e.g. the wall display's start URL), else null. */
export function themeFromQuery(search: string): Theme | null {
  try {
    const v = new URLSearchParams(search).get('theme');
    return isTheme(v) ? v : null;
  } catch {
    return null;
  }
}

/** URL parameter > saved choice > default (HUD on the wall display, classic elsewhere). */
export function resolveTheme(opts: { query?: Theme | null; stored?: Theme | null; kiosk?: boolean }): Theme {
  return opts.query ?? opts.stored ?? (opts.kiosk ? KIOSK_DEFAULT_THEME : DEFAULT_THEME);
}

export const otherTheme = (t: Theme): Theme => (t === 'hud' ? 'klasisks' : 'hud');

/** Sets `data-theme` on <html> and the browser-chrome colour. */
export function applyTheme(doc: Document, theme: Theme): void {
  doc.documentElement.dataset['theme'] = theme;
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}

// ---- tiny store (React components re-render when the theme changes) ----------------------------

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

/** Called once before React renders: applies the URL / saved theme (no flash of the wrong theme). */
export function initTheme(): void {
  if (typeof window === 'undefined') return;
  const query = themeFromQuery(window.location.search);
  if (query) storeTheme(storage(), query);
  const stored = readStoredTheme(storage());
  explicit = stored !== null;
  let kiosk = false;
  try {
    kiosk = storage()?.getItem(KIOSK_KEY) === '1';
  } catch {
    // ignore
  }
  set(resolveTheme({ query, stored, kiosk }));
}

/** Once we know the device is the wall display: use HUD unless something was chosen explicitly. */
export function applyKioskDefault(): void {
  try {
    storage()?.setItem(KIOSK_KEY, '1');
  } catch {
    // ignore
  }
  if (!explicit && current !== KIOSK_DEFAULT_THEME) set(KIOSK_DEFAULT_THEME);
}

/** The user's choice (account page, quick toggle): applied at once and saved on this device. */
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
