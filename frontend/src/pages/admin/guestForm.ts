import { greet } from '../../i18n/vocative';
import type { HaEntity } from '../../api/types';
import { groupEntities, type Group } from '../../apps/ha/format';

export type GuestGroup = 'gates' | Group;

export function guestGroups(entities: HaEntity[]): [GuestGroup, HaEntity[]][] {
  const gates = entities.filter((e) => e.secure).sort((a, b) => a.name.localeCompare(b.name, 'lv'));
  const rest = groupEntities(entities.filter((e) => !e.secure));
  return gates.length > 0 ? [['gates', gates], ...rest] : rest;
}

export function toggleAll(selected: ReadonlySet<string>, ids: string[]): Set<string> {
  const next = new Set(selected);
  const all = ids.every((id) => next.has(id));
  for (const id of ids) {
    if (all) next.delete(id);
    else next.add(id);
  }
  return next;
}

export type DurationPreset = 'h1' | 'tonight' | 'd1' | 'd3' | 'custom';

export const PRESETS: DurationPreset[] = ['h1', 'tonight', 'd1', 'd3', 'custom'];

const HOUR = 3600_000;

export function presetUntil(preset: Exclude<DurationPreset, 'custom'>, now: Date): Date {
  switch (preset) {
    case 'h1':
      return new Date(now.getTime() + HOUR);
    case 'd1':
      return new Date(now.getTime() + 24 * HOUR);
    case 'd3':
      return new Date(now.getTime() + 72 * HOUR);
    case 'tonight': {
      const d = new Date(now);
      d.setHours(23, 0, 0, 0);
      if (d.getTime() - now.getTime() < HOUR) d.setDate(d.getDate() + 1);
      return d;
    }
  }
}

export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fromLocalInput(v: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatLv(iso: string | Date, timeZone?: string): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleString('lv-LV', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone });
}

export const PORTAL_URL = 'https://libeks.eu';

export function shareText(name: string, email: string, validUntil: string | Date, timeZone?: string): string {
  return `${greet(name)} Atver ${PORTAL_URL} un ielogojies ar Google (${email}). Piekļuve līdz ${formatLv(validUntil, timeZone)}.`;
}

export const secondsLeft = (iso: string, now: number = Date.now()) => Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000));

export interface PastGuest {
  email: string;
  name: string;
  entities: string[];
}

export function pastGuests(guests: { email: string; name: string; entities: string[]; createdAt: string }[], max = 8): PastGuest[] {
  const seen = new Map<string, PastGuest & { at: string }>();
  for (const g of guests) {
    const key = g.email.trim().toLowerCase();
    const prev = seen.get(key);
    if (!prev || g.createdAt > prev.at) seen.set(key, { email: g.email, name: g.name, entities: g.entities, at: g.createdAt });
  }
  return [...seen.values()]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, max)
    .map(({ email, name, entities }) => ({ email, name, entities }));
}
