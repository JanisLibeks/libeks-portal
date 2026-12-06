import { describe, expect, it } from 'vitest';
import {
  applyTheme,
  isTheme,
  otherTheme,
  readStoredTheme,
  resolveTheme,
  storeTheme,
  THEME_KEY,
  themeFromQuery,
} from '../src/theme/theme';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const broken = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
};

describe('theme helpers', () => {
  it('knows the two themes', () => {
    expect(isTheme('hud')).toBe(true);
    expect(isTheme('klasisks')).toBe(true);
    expect(isTheme('dark')).toBe(false);
    expect(otherTheme('hud')).toBe('klasisks');
    expect(otherTheme('klasisks')).toBe('hud');
  });

  it('stores and reads the choice; junk and blocked storage are ignored', () => {
    const s = memory();
    expect(readStoredTheme(s)).toBeNull();
    expect(storeTheme(s, 'hud')).toBe(true);
    expect(s.m.get(THEME_KEY)).toBe('hud');
    expect(readStoredTheme(s)).toBe('hud');
    s.m.set(THEME_KEY, 'neon');
    expect(readStoredTheme(s)).toBeNull();
    expect(readStoredTheme(broken)).toBeNull();
    expect(storeTheme(broken, 'hud')).toBe(false);
    expect(readStoredTheme(undefined)).toBeNull();
    expect(storeTheme(undefined, 'hud')).toBe(false);
  });

  it('reads ?theme= from the URL', () => {
    expect(themeFromQuery('?theme=hud')).toBe('hud');
    expect(themeFromQuery('?a=1&theme=klasisks')).toBe('klasisks');
    expect(themeFromQuery('?theme=x')).toBeNull();
    expect(themeFromQuery('')).toBeNull();
  });

  it('URL > saved choice > default (HUD on the wall display, classic elsewhere)', () => {
    expect(resolveTheme({})).toBe('klasisks');
    expect(resolveTheme({ kiosk: true })).toBe('hud');
    expect(resolveTheme({ stored: 'klasisks', kiosk: true })).toBe('klasisks');
    expect(resolveTheme({ stored: 'hud' })).toBe('hud');
    expect(resolveTheme({ query: 'klasisks', stored: 'hud', kiosk: true })).toBe('klasisks');
  });

  it('applies data-theme and the browser colour', () => {
    const attrs: Record<string, string> = {};
    const meta = { setAttribute: (k: string, v: string) => void (attrs[k] = v) };
    const doc = { documentElement: { dataset: {} as Record<string, string> }, querySelector: () => meta } as unknown as Document;
    applyTheme(doc, 'hud');
    expect((doc.documentElement.dataset as Record<string, string>)['theme']).toBe('hud');
    expect(attrs['content']).toBe('#04070c');
    applyTheme(doc, 'klasisks');
    expect(attrs['content']).toBe('#0f1115');
  });
});
