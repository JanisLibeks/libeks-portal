import type { HaEntity } from '../../api/types';

export const GROUP_ORDER = ['light', 'cover', 'climate', 'sensor', 'other'] as const;
export type Group = (typeof GROUP_ORDER)[number];

export function groupOf(domain: string): Group {
  if (domain === 'light' || domain === 'switch') return 'light';
  if (domain === 'cover') return 'cover';
  if (domain === 'climate') return 'climate';
  if (domain === 'sensor' || domain === 'binary_sensor') return 'sensor';
  return 'other';
}

export function groupEntities(entities: HaEntity[]): [Group, HaEntity[]][] {
  const map = new Map<Group, HaEntity[]>();
  for (const e of entities) {
    const g = groupOf(e.domain);
    map.set(g, [...(map.get(g) ?? []), e]);
  }
  return GROUP_ORDER.filter((g) => map.has(g)).map((g) => [
    g,
    map.get(g)!.slice().sort((a, b) => a.name.localeCompare(b.name, 'lv')),
  ]);
}

//** HA brightness 0–255 → 0–100 % */
export const brightnessPct = (b: number) => Math.round((b / 255) * 100);

export function formatTemp(v: number | undefined): string | undefined {
  return typeof v === 'number' ? `${v.toLocaleString('lv-LV', { maximumFractionDigits: 1 })} °C` : undefined;
}

/**
 * One short secondary line for a compact phone tile, e.g. "75 %", "40 %", "21,5 °C → 22 °C".
 * Returns undefined when the state label alone says enough.
 */
export function tileDetail(e: HaEntity): string | undefined {
  const a = e.attributes;
  if (e.domain === 'light' && e.state === 'on' && typeof a.brightness === 'number') return `${brightnessPct(a.brightness)} %`;
  if (e.domain === 'cover' && typeof a.current_position === 'number') return `${a.current_position} %`;
  if (e.domain === 'climate') {
    const cur = formatTemp(a.current_temperature);
    const target = formatTemp(a.temperature);
    if (cur && target) return `${cur} → ${target}`;
    return cur ?? target;
  }
  return undefined;
}

export function isActive(e: HaEntity): boolean {
  return ['on', 'open', 'opening', 'heat', 'heating', 'cool'].includes(e.state);
}
