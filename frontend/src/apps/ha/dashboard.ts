import type { HaEntity } from '../../api/types';

/**
 * Splits the exposed entities into the sections of the Māja design
 * (canvas concepts A = phone, C = wall): lights, blinds, heating, gates, waste, weather, phones.
 */
export interface Dashboard {
  weather?: HaEntity;
  /** phone batteries (sensor, device_class battery) */
  batteries: HaEntity[];
  /** waste collection calendars, next pick-up first */
  waste: HaEntity[];
  lights: HaEntity[];
  /** top-level blind rows; groups may hold nested children */
  covers: CoverRow[];
  climate: HaEntity[];
  /** gates, garage, doors, gate scripts (secure devices) */
  gates: HaEntity[];
  /** anything else (sensors, …) */
  other: HaEntity[];
}

export interface CoverRow {
  e: HaEntity;
  /** blinds shown inside this group's sheet instead of the main list */
  children: HaEntity[];
}

const LIGHT_DOMAINS = new Set(['light', 'switch', 'input_boolean', 'fan']);
const byName = (a: HaEntity, b: HaEntity) => a.name.localeCompare(b.name, 'lv');
const firstWord = (s: string) => s.trim().split(/\s+/)[0]?.toLocaleLowerCase('lv') ?? '';

export const isCoverGroup = (e: HaEntity) => e.domain === 'cover' && Array.isArray(e.attributes.entity_id);

/**
 * A blind is nested under a group when it is a member of that group AND shares the group's first word
 * ("Ēdamzona kreisā" under "Ēdamzona visas"), so "Lielās uz ielu" stays visible next to "Abas lielās".
 */
export function coverTree(covers: HaEntity[]): CoverRow[] {
  const groups = covers.filter(isCoverGroup);
  const parentOf = new Map<string, string>();
  for (const c of covers) {
    const parent = groups.find(
      (g) => g.entityId !== c.entityId && (g.attributes.entity_id ?? []).includes(c.entityId) && firstWord(g.name) === firstWord(c.name),
    );
    if (parent) parentOf.set(c.entityId, parent.entityId);
  }
  // groups first ("Visas 1. stāvs" on top), then single blinds
  const top = covers
    .filter((c) => !parentOf.has(c.entityId))
    .sort((a, b) => (Number(isCoverGroup(b)) - Number(isCoverGroup(a))) || (b.attributes.entity_id?.length ?? 0) - (a.attributes.entity_id?.length ?? 0) || byName(a, b));
  // A group that owns at least one blind lists ALL its hidden member blinds, also those owned by a
  // sub-group ("Ēdamzona visas" shows kreisā + labā from "Ēdamzona sāni" and vidus: 3, not 1).
  // Groups that own none ("Visas 1. stāvs", "Abas lielās") stay plain group rows.
  const owns = new Set(parentOf.values());
  return top.map((e) => ({
    e,
    children: owns.has(e.entityId)
      ? covers.filter((c) => !isCoverGroup(c) && parentOf.has(c.entityId) && (e.attributes.entity_id ?? []).includes(c.entityId)).sort(byName)
      : [],
  }));
}

/** Waste calendars with no pick-up within this many days are hidden (e.g. bio paused for winter). */
export const WASTE_HORIZON_DAYS = 30;

export function dashboard(entities: HaEntity[], now: Date = new Date()): Dashboard {
  const d: Dashboard = { batteries: [], waste: [], lights: [], covers: [], climate: [], gates: [], other: [] };
  const covers: HaEntity[] = [];
  for (const e of entities) {
    if (e.secure) d.gates.push(e);
    else if (e.domain === 'weather') d.weather ??= e;
    else if (e.domain === 'calendar') {
      const n = daysUntil(parseHaTime(e.attributes.start_time), now);
      if (n !== undefined && n <= WASTE_HORIZON_DAYS) d.waste.push(e);
    }
    else if (e.domain === 'sensor' && e.attributes.device_class === 'battery') d.batteries.push(e);
    else if (LIGHT_DOMAINS.has(e.domain)) d.lights.push(e);
    else if (e.domain === 'cover') covers.push(e);
    else if (e.domain === 'climate') d.climate.push(e);
    else d.other.push(e);
  }
  d.lights.sort(byName);
  d.climate.sort(byName);
  // design: Garāžas, Pagalma, then the village barrier (wide, at the bottom)
  d.gates.sort((a, b) => Number(gateIcon(a) === 'barrier') - Number(gateIcon(b) === 'barrier') || byName(a, b));
  d.batteries.sort(byName);
  d.other.sort(byName);
  d.waste.sort((a, b) => (a.attributes.start_time ?? '9999').localeCompare(b.attributes.start_time ?? '9999'));
  d.covers = coverTree(covers);
  return d;
}

// ---- texts ---------------------------------------------------------------------------------

const WEEKDAY_AT = ['svētdien', 'pirmdien', 'otrdien', 'trešdien', 'ceturtdien', 'piektdien', 'sestdien'];
const MONTH_SHORT = ['janv', 'febr', 'marts', 'apr', 'maijs', 'jūn', 'jūl', 'aug', 'sept', 'okt', 'nov', 'dec'];

/** HA calendar start_time "2026-12-01 00:00:00" (local time) → Date, or undefined. */
export function parseHaTime(s: string | undefined): Date | undefined {
  if (!s) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s);
  if (!m) return undefined;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Days from today to the date (0 = today), or undefined. */
export function daysUntil(when: Date | undefined, now: Date): number | undefined {
  if (!when) return undefined;
  return Math.round((dayStart(when) - dayStart(now)) / 86_400_000);
}

/** "šodien", "rīt", "ceturtdien" (within a week), else "9. dec". */
export function whenText(when: Date | undefined, now: Date): string {
  const n = daysUntil(when, now);
  if (when === undefined || n === undefined) return '—';
  if (n <= 0) return 'šodien';
  if (n === 1) return 'rīt';
  if (n < 7) return WEEKDAY_AT[when.getDay()]!;
  return `${when.getDate()}. ${MONTH_SHORT[when.getMonth()]}`;
}

/** Colour dot of a waste calendar, from its name. */
export function wasteColor(name: string): string {
  const n = name.toLocaleLowerCase('lv');
  if (n.includes('bio')) return '#f9a825';
  if (n.includes('sadz')) return '#4cc38a';
  if (n.includes('mix') || n.includes('iepak')) return '#a1887f';
  return '#5b9cff';
}

/** "Bio atkritumi" → "Bio" for chips; full name stays in the list. */
export const wasteShort = (name: string) => name.replace(/\s*atkritumi\s*/i, '').trim() || name;

/** "SM-S938B Battery level" → "SM-S938B"; renamed sensors ("Jānis") stay as they are. */
export const batteryName = (name: string) => name.replace(/\s*(battery( level)?|akumulator\w*( līmenis)?)\s*$/i, '').trim() || name;

export function batteryTone(pct: number): 'danger' | 'warn' | 'ok' {
  if (pct < 30) return 'danger';
  if (pct < 60) return 'warn';
  return 'ok';
}

export const WEATHER_TEXT: Record<string, string> = {
  'clear-night': 'Skaidrs',
  cloudy: 'Mākoņains',
  exceptional: 'Ārkārtēji laikapstākļi',
  fog: 'Migla',
  hail: 'Krusa',
  lightning: 'Zibens',
  'lightning-rainy': 'Pērkona negaiss',
  partlycloudy: 'Daļēji mākoņains',
  pouring: 'Lietusgāze',
  rainy: 'Lietus',
  snowy: 'Sniegs',
  'snowy-rainy': 'Slapjš sniegs',
  sunny: 'Saulains',
  windy: 'Vējains',
  'windy-variant': 'Vējains',
};

export type WeatherIcon = 'sun' | 'moon' | 'cloud' | 'rain' | 'snow' | 'storm' | 'fog';

export function weatherIcon(condition: string | undefined): WeatherIcon {
  switch (condition) {
    case 'sunny':
      return 'sun';
    case 'clear-night':
      return 'moon';
    case 'rainy':
    case 'pouring':
      return 'rain';
    case 'snowy':
    case 'snowy-rainy':
    case 'hail':
      return 'snow';
    case 'lightning':
    case 'lightning-rainy':
      return 'storm';
    case 'fog':
      return 'fog';
    default:
      return 'cloud';
  }
}

/** −4,2° (Latvian decimal comma, real minus sign). */
export function degrees(v: number | undefined, digits = 1): string {
  if (typeof v !== 'number') return '—';
  const s = Math.abs(v).toLocaleString('lv-LV', { maximumFractionDigits: digits });
  return `${v < 0 && s !== '0' ? '−' : ''}${s}°`;
}

const WEEKDAY_SHORT = ['Sv', 'Pr', 'Ot', 'Tr', 'Ce', 'Pk', 'Se'];
export const weekdayShort = (d: Date) => WEEKDAY_SHORT[d.getDay()]!;

/** Which icon a light tile gets, from its name. */
export function lightIcon(name: string): 'facade' | 'outdoor' | 'lamp' | 'outlet' | 'light' {
  const n = name.toLocaleLowerCase('lv');
  if (n.includes('fasād')) return 'facade';
  if (n.includes('stāvviet') || n.includes('ārā') || n.includes('pagalm')) return 'outdoor';
  if (n.includes('lamp')) return 'lamp';
  if (n.includes('rozet') || n.includes('outlet')) return 'outlet';
  return 'light';
}

/** Which icon a gate gets, from its name/domain. */
export function gateIcon(e: HaEntity): 'garage' | 'barrier' | 'gate' {
  const n = e.name.toLocaleLowerCase('lv');
  if (n.includes('garāž') || n.includes('garaz')) return 'garage';
  if (n.includes('ciemat') || e.domain === 'script' || e.domain === 'button') return 'barrier';
  return 'gate';
}

/** Average current temperature of the heating zones, or undefined. */
export function insideAverage(zones: HaEntity[]): number | undefined {
  const temps = zones.map((z) => z.attributes.current_temperature).filter((v): v is number => typeof v === 'number');
  return temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : undefined;
}
