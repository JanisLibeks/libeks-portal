import { describe, expect, it } from 'vitest';
import { DEVICE_NAME, nf, pcTone, when, type FotoStatus } from '../src/apps/foto/api';
import { t } from '../src/i18n/lv';

const status = (immich: boolean, online: boolean | null): Pick<FotoStatus, 'configured' | 'pc'> => ({
  configured: { immich, apiKey: true, devices: true, groupSync: true, wake: false },
  pc: { online, checkedAt: null, lastSeenAt: null, offlineSince: null },
});

describe('Foto', () => {
  it('PC state: not set up / on / off / unknown', () => {
    expect(pcTone(undefined)).toBe('unknown');
    expect(pcTone(status(false, true))).toBe('unset');
    expect(pcTone(status(true, true))).toBe('on');
    expect(pcTone(status(true, false))).toBe('off');
    expect(pcTone(status(true, null))).toBe('unknown');
  });

  it('relative times in Latvian', () => {
    const now = new Date(2026, 11, 27, 12, 0, 0);
    expect(when(null, now)).toBe('—');
    expect(when(new Date(2026, 11, 27, 11, 59, 30).toISOString(), now)).toBe('tikko');
    expect(when(new Date(2026, 11, 27, 11, 55).toISOString(), now)).toBe('pirms 5 min');
    expect(when(new Date(2026, 11, 27, 8, 5).toISOString(), now)).toBe('šodien 08:05');
    expect(when(new Date(2026, 11, 26, 21, 5).toISOString(), now)).toBe('vakar 21:05');
    expect(when(new Date(2026, 11, 24, 21, 5).toISOString(), now)).toBe('24.12. 21:05');
    expect(when(new Date(2025, 0, 2, 9, 0).toISOString(), now)).toBe('02.01.2025.');
    expect(when(new Date(2027, 11, 27, 0, 0).toISOString(), now)).toBe('27.12.2027.');
  });

  it('device names: same rule as the backend', () => {
    for (const ok of ['Jāņa telefons', 'Pixel 9', "Anna's"]) expect(DEVICE_NAME.test(ok)).toBe(true);
    for (const bad of ['', '<script>', 'a/b', 'x'.repeat(41)]) expect(DEVICE_NAME.test(bad)).toBe(false);
  });

  it('strings for the tile and the wizard', () => {
    expect(t.launcher.fotoOff('vakar 21:05')).toBe('PC izslēgts kopš vakar 21:05');
    expect(t.foto.wizard.steps.length).toBeGreaterThanOrEqual(4);
    expect(t.foto.errors.cloudflare_forbidden).toMatch(/Service Tokens/);
    expect(nf(1234)).toMatch(/1\s?234/);
    expect(nf(null)).toBe('—');
  });
});
