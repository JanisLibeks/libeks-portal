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

/**
 * Name inside its room section: "Ēdamzona kreisā" in room "Ēdamzona" → "Kreisā".
 * A name that is only the room name stays as is.
 */
export function nameInRoom(name: string, area: string | undefined): string {
  if (!area) return name;
  const prefix = `${area.toLocaleLowerCase('lv')} `;
  if (!name.toLocaleLowerCase('lv').startsWith(prefix)) return name;
  const rest = name.slice(prefix.length).trim();
  return rest ? rest.charAt(0).toLocaleUpperCase('lv') + rest.slice(1) : name;
}

export interface HomeLayout {
  /** gates, garage, doors (secure devices) */
  gates: HaEntity[];
  /** heating zones (behind one summary card) */
  climate: HaEntity[];
  /** everything else by HA area; entities without an area are grouped by type at the end */
  rooms: { key: string; title: string; entities: HaEntity[] }[];
}

const byName = (a: HaEntity, b: HaEntity) => a.name.localeCompare(b.name, 'lv');
const TYPE_RANK: Record<Group, number> = { light: 0, cover: 1, climate: 2, sensor: 3, other: 4 };

/** Splits the entity list into the sections of the Māja page. */
export function homeLayout(entities: HaEntity[]): HomeLayout {
  const gates: HaEntity[] = [];
  const climate: HaEntity[] = [];
  const areas = new Map<string, HaEntity[]>();
  const loose = new Map<Group, HaEntity[]>();
  for (const e of entities) {
    if (e.secure) gates.push(e);
    else if (e.domain === 'climate') climate.push(e);
    else if (e.area) areas.set(e.area, [...(areas.get(e.area) ?? []), e]);
    else loose.set(groupOf(e.domain), [...(loose.get(groupOf(e.domain)) ?? []), e]);
  }
  const inRoom = (a: HaEntity, b: HaEntity) => TYPE_RANK[groupOf(a.domain)] - TYPE_RANK[groupOf(b.domain)] || byName(a, b);
  const rooms = [...areas.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'lv'))
    .map(([area, list]) => ({ key: `area:${area}`, title: area, entities: list.slice().sort(inRoom) }));
  for (const g of GROUP_ORDER) {
    const list = loose.get(g);
    if (list) rooms.push({ key: `type:${g}`, title: '', entities: list.slice().sort(byName) });
  }
  return { gates: gates.sort(byName), climate: climate.sort(byName), rooms };
}

/** Summary line of the heating card: lowest–highest current temperature and how many zones heat. */
export function heatSummary(zones: HaEntity[]): { range?: string; heating: number } {
  const temps = zones.map((z) => z.attributes.current_temperature).filter((v): v is number => typeof v === 'number');
  const heating = zones.filter((z) => z.attributes.hvac_action === 'heating').length;
  if (temps.length === 0) return { heating };
  const lo = Math.min(...temps);
  const hi = Math.max(...temps);
  const fmt = (v: number) => v.toLocaleString('lv-LV', { maximumFractionDigits: 1 });
  return { range: lo === hi ? `${fmt(lo)} °C` : `${fmt(lo)}–${fmt(hi)} °C`, heating };
}

/** HA brightness 0–255 → 0–100 % */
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
