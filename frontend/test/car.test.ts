import { describe, expect, it } from 'vitest';
import { carName, faultTone, km, mileageTone, OPEN_ON_PHONE_URL, when } from '../src/apps/car/view';

describe('Auto tile helpers', () => {
  it('names a car from what the phone sent', () => {
    expect(carName({ carId: 'e38', chassis: 'E38', model: '740i', year: 1999 })).toBe('E38 · 740i · 1999');
    expect(carName({ carId: 'e91' })).toBe('E91');
  });

  it('formats km and missing values', () => {
    expect(km(null)).toBe('—');
    expect(km(225912.4)).toMatch(/^225\s?912 km$/);
  });

  it('maps the phone verdicts and fault counts to tones', () => {
    expect(mileageTone('consistent')).toBe('ok');
    expect(mileageTone('suspicious')).toBe('warn');
    expect(mileageTone('not-enough-data')).toBe('muted');
    expect(faultTone({ lastScan: null })).toBe('muted');
    expect(faultTone({ lastScan: { recordId: 'x', at: 1, modulesAnswered: 1, modulesTotal: 1, faultCount: 2, activeCount: 0 } })).toBe('warn');
    expect(faultTone({ lastScan: { recordId: 'x', at: 1, modulesAnswered: 1, modulesTotal: 1, faultCount: 2, activeCount: 1 } })).toBe('bad');
  });

  it('relative dates', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(when(now - 3 * 86_400_000, now)).toMatch(/^pirms 3 d\./);
    expect(when(null, now)).toBe('—');
  });

  it('opens the Libeks Car app by package', () => {
    expect(OPEN_ON_PHONE_URL).toContain('package=eu.libeks.car');
    expect(OPEN_ON_PHONE_URL.startsWith('intent:')).toBe(true);
  });
});
