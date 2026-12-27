import { describe, expect, it } from 'vitest';
import { carName, faultTone, km, mileageTone, OPEN_ON_PHONE_URL, when } from '../src/apps/car/view';
import type { BookEntry, FeedItem } from '../src/apps/car/api';
import { feedSubject, filterBook, groupFeed, kmPlot, versionAtLeast } from '../src/apps/car/bookView';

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

const entry = (id: string, x: Partial<BookEntry> = {}): BookEntry => ({
  id,
  date: 1,
  km: null,
  category: 'maintenance',
  title: id,
  parts: [],
  partsCost: 0,
  total: 0,
  fixesFaults: [],
  auto: null,
  attachments: [],
  ...x,
});

const item = (id: string, kind: string, at: number, title = 'Coding · Light module'): FeedItem => ({ id, kind, from: 'record', at, title, summary: '' });

describe('Servisa grāmata helpers', () => {
  it('knows which phone versions sync the book', () => {
    expect(versionAtLeast('0.25.0', '0.28.0')).toBe(false);
    expect(versionAtLeast('0.28.0', '0.28.0')).toBe(true);
    expect(versionAtLeast('0.30.1', '0.28.0')).toBe(true);
    expect(versionAtLeast('1.0', '0.28.0')).toBe(true);
    expect(versionAtLeast('unknown', '0.28.0')).toBe(false);
    expect(versionAtLeast(undefined, '0.28.0')).toBe(false);
  });

  it('filters by category, automatic entries and search words (part numbers too)', () => {
    const list = [
      entry('oil', { title: 'Oil + filter', parts: [{ name: 'Filter', number: '11427953129', qty: 1 }] }),
      entry('pads', { category: 'repair', title: 'Brake pads', notes: 'front axle' }),
      entry('scan', { category: 'diagnostics', title: 'Scan', auto: { kind: 'scan', details: [], changes: [] } }),
    ];
    expect(filterBook(list, { category: null, query: '', auto: true }).map((e) => e.id)).toEqual(['oil', 'pads', 'scan']);
    expect(filterBook(list, { category: null, query: '', auto: false }).map((e) => e.id)).toEqual(['oil', 'pads']);
    expect(filterBook(list, { category: 'repair', query: '', auto: true }).map((e) => e.id)).toEqual(['pads']);
    expect(filterBook(list, { category: null, query: '7953129', auto: true }).map((e) => e.id)).toEqual(['oil']);
    expect(filterBook(list, { category: null, query: 'BRAKE axle', auto: true }).map((e) => e.id)).toEqual(['pads']);
  });

  it('folds a burst of coding backups into one feed row', () => {
    const min = 60_000;
    const rows = groupFeed([
      item('b1', 'coding-backup', 100 * min),
      item('b2', 'coding-backup', 99 * min, 'Coding · Airbag'),
      item('b3', 'coding-backup', 98 * min),
      item('s', 'scan', 97 * min, 'Scan'),
      item('b4', 'coding-backup', 50 * min),
      item('b5', 'coding-backup', 10 * min),
    ]);
    expect(rows.map((r) => (r.type === 'item' ? r.item.id : r.items.map((x) => x.id).join('+')))).toEqual(['b1+b2+b3', 's', 'b4', 'b5']);
    expect(feedSubject(item('x', 'coding-backup', 1, 'Coding · Airbag'))).toBe('Airbag');
    expect(feedSubject(item('x', 'scan', 1, 'Scan'))).toBe('');
    expect(feedSubject({ from: 'book', title: 'Service indicator reset' })).toBe('Service indicator reset');
    expect(feedSubject({ from: 'book', title: 'Coding · Light module' })).toBe('Light module');
    expect(feedSubject({ from: 'record', title: 'Scanner check' })).toBe('Scanner check');
  });

  it('plots the km line oldest left, highest km at the top', () => {
    expect(kmPlot([{ date: 1, km: 1, source: 'book', title: '' }], 100, 50)).toBeNull();
    const p = kmPlot(
      [
        { date: 0, km: 200_000, source: 'book', title: '' },
        { date: 10, km: 210_000, source: 'mileage', title: '' },
      ],
      100,
      50,
    )!;
    expect(p.points.map((x) => [x.x, x.y])).toEqual([
      [0, 50],
      [100, 0],
    ]);
    expect(p.path).toBe('M0.0 50.0 L100.0 0.0');
  });
});
