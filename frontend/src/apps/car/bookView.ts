import type { BookEntry, FeedItem } from './api';

export const BOOK_CATEGORIES = ['repair', 'maintenance', 'part', 'inspection', 'tyres', 'coding', 'diagnostics', 'other'] as const;

export const BOOK_SYNC_VERSION = '0.28.0';

export function versionAtLeast(a: string | undefined, b: string): boolean {
  if (!a || !/^\d+(\.\d+)*$/.test(a)) return false;
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

export function eur(n: number): string {
  return n.toLocaleString('lv-LV', { style: 'currency', currency: 'EUR' });
}

export function day(ms: number): string {
  return new Date(ms).toLocaleDateString('lv-LV', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function searchText(e: BookEntry): string {
  return [
    e.title,
    e.notes,
    e.shop,
    ...e.parts.flatMap((p) => [p.name, p.number, p.brand, p.shop]),
    ...(e.auto?.details ?? []),
    ...(e.auto?.changes ?? []).map((c) => `${c.moduleId} ${c.keyword}`),
    ...e.fixesFaults.map((f) => f.title),
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

export interface BookFilter {
  category: string | null;
  query: string;
  auto: boolean;
}

export function filterBook(entries: BookEntry[], f: BookFilter): BookEntry[] {
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter(
    (e) => (f.auto || !e.auto) && (!f.category || e.category === f.category) && (words.length === 0 || words.every((w) => searchText(e).includes(w))),
  );
}

export const FEED_FILTERS = ['scan', 'faults', 'mileage', 'coding', 'service', 'faults-cleared', 'live', 'note'] as const;

export function feedSubject(item: Pick<FeedItem, 'title' | 'from'>): string {
  return item.title.replace(/^(Coding|Faults|Live recording|Scan|Mileage check|Note)\s*(·\s*|$)/i, '').trim();
}

export type FeedRow = { type: 'item'; item: FeedItem } | { type: 'backups'; items: FeedItem[] };

export function groupFeed(items: FeedItem[], gapMs = 15 * 60_000): FeedRow[] {
  const out: FeedRow[] = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (item.kind === 'coding-backup' && last) {
      const prev = last.type === 'backups' ? last.items[last.items.length - 1]! : last.item;
      if (prev.kind === 'coding-backup' && prev.at - item.at < gapMs) {
        if (last.type === 'backups') last.items.push(item);
        else out[out.length - 1] = { type: 'backups', items: [last.item, item] };
        continue;
      }
    }
    out.push({ type: 'item', item });
  }
  return out;
}

export interface KmPlot {
  points: { x: number; y: number; date: number; km: number; source: 'book' | 'mileage'; title: string }[];
  path: string;
  minKm: number;
  maxKm: number;
  from: number;
  to: number;
}

export function kmPlot(points: { date: number; km: number; source: 'book' | 'mileage'; title: string }[], w: number, h: number): KmPlot | null {
  if (points.length < 2) return null;
  const from = points[0]!.date;
  const to = points[points.length - 1]!.date;
  let minKm = Math.min(...points.map((p) => p.km));
  let maxKm = Math.max(...points.map((p) => p.km));
  if (maxKm - minKm < 1000) {
    minKm -= 500;
    maxKm += 500;
  }
  const span = Math.max(1, to - from);
  const pts = points.map((p) => ({ ...p, x: ((p.date - from) / span) * w, y: h - ((p.km - minKm) / (maxKm - minKm)) * h }));
  return { points: pts, path: pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' '), minKm, maxKm, from, to };
}
