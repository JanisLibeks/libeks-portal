import type { HaAction, HaEntity } from '../../../api/types';

/**
 * Voice commands → actions. Deterministic (no AI): normalise the Latvian text, find the verb (intent),
 * an optional number (temperature) and score the user's own entities by name, HA aliases, area and
 * domain words ("gaismas", "vārti", "žalūzijas"). The result only says WHAT to do; execution goes
 * through the normal action API, so every security check (fingerprint, approvals, kill switch) applies.
 */

export type VoiceIntent = 'on' | 'off' | 'toggle' | 'open' | 'close' | 'stop' | 'set_temperature';

/** What kind of device a word or an entity is. */
export type DeviceClass = 'light' | 'blind' | 'gate' | 'climate' | 'fan' | 'other';

export interface VoiceTarget {
  entity: HaEntity;
  action: HaAction;
  value?: number;
}

export type VoiceParse =
  /** one or more targets (several = "all lights in the living room"; never secure devices) */
  | { kind: 'ok'; intent: VoiceIntent; value?: number; targets: VoiceTarget[]; label: string; group: boolean }
  /** several equally good matches: let the user tap one */
  | { kind: 'ambiguous'; intent: VoiceIntent; value?: number; choices: VoiceTarget[] }
  | { kind: 'no-intent' }
  | { kind: 'no-device'; intent: VoiceIntent; words: string }
  | { kind: 'no-value'; intent: VoiceIntent }
  | { kind: 'bad-value'; intent: VoiceIntent; value: number }
  /** the device was found but can't do that (e.g. "atver virtuves gaismu") */
  | { kind: 'unsupported'; intent: VoiceIntent; entity: HaEntity };

// ---- normalising ---------------------------------------------------------------------------

/** lower case, no diacritics ("Ēdamzonas" → "edamzonas") */
export const fold = (s: string) =>
  s
    .toLocaleLowerCase('lv')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '');

/** Words of a phrase (folded); "21,5" and "21.5" stay one token, "22°" → "22". */
export function words(s: string): string[] {
  return fold(s)
    .replace(/(\d)[,.](\d)/g, '$1.$2')
    .replace(/[^a-z0-9.\s]+/g, ' ')
    .replace(/\.(?!\d)|(?<!\d)\./g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Common Latvian endings (folded), longest first. */
const SUFFIXES = ['iem', 'ais', 'am', 'as', 'em', 'es', 'is', 'os', 'us', 'ai', 'ei', 's', 'a', 'u', 'i', 'e', 'o'];
const MIN_STEM = 3;

/** Crude stemming: drops one common ending so "vārtus", "vārti", "vārtiem" all become "vart". */
export function stem(word: string): string {
  if (word.length <= MIN_STEM || /^\d/.test(word)) return word;
  for (const s of SUFFIXES) {
    if (word.endsWith(s) && word.length - s.length >= MIN_STEM) return word.slice(0, -s.length);
  }
  return word;
}

/** At most one letter added, dropped or changed ("edamzon" / "edamzom"). */
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * Same stem, or one a prefix of the other (long stems, small difference: "virtuv" / "virtuvit"), or a
 * one-letter slip of speech recognition on a long stem ("edamzon" / "edamzom").
 */
export function stemsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 5 && long.length - short.length <= 2 && long.startsWith(short)) return true;
  return short.length >= 6 && oneEditApart(a, b);
}

// ---- vocabulary ------------------------------------------------------------------------------

/** Verb prefixes (folded) → intent. "ieslēdz/ieslēgt/iedegt", "izslēdz/nodzēs", … */
const INTENT_PREFIXES: [string, VoiceIntent][] = [
  ['parsledz', 'toggle'],
  ['parsleg', 'toggle'],
  ['iesledz', 'on'],
  ['iesleg', 'on'],
  ['iededz', 'on'],
  ['iedeg', 'on'],
  ['izsledz', 'off'],
  ['izsleg', 'off'],
  ['nodzes', 'off'],
  ['izdzes', 'off'],
  ['atver', 'open'],
  ['pacel', 'open'],
  ['aizver', 'close'],
  ['nolaid', 'close'],
  ['nolaist', 'close'],
  ['aptur', 'stop'],
  ['apstadin', 'stop'],
  ['stop', 'stop'],
  ['uzstad', 'set_temperature'],
  ['iestat', 'set_temperature'],
  ['noregul', 'set_temperature'],
];

function intentOf(word: string): VoiceIntent | null {
  for (const [p, intent] of INTENT_PREFIXES) if (word.startsWith(p)) return intent;
  return null;
}

/** "all": visas gaismas, visus vārtus, visām žalūzijām … */
const ALL_WORDS = new Set(['visas', 'visus', 'visu', 'visam', 'visiem', 'visa', 'visi', 'viss', 'visur']);

/** Filler words that never name a device. */
const STOP_WORDS = new Set([
  'uz', 'un', 'ar', 'pa', 'par', 'lai', 'man', 'mums', 'ludzu', 'tagad', 'uzreiz', 'ir', 'iekš', 'ieks', 'no', 'lidz',
  'the', 'majas', 'maja', 'maju', 'maja', 'telpa', 'telpas', 'telpu', 'ludzu', 'grad', 'gradi', 'gradus', 'gradiem',
  'grads', 'gradu', 'temperaturu', 'celsija', 'c', 'pus', 'puse', 'komats',
  ...ALL_WORDS,
]);

/** Domain words (stems) → device class. */
const CLASS_STEMS: [string, DeviceClass][] = [
  ['gaism', 'light'],
  ['lamp', 'light'],
  ['apgaismojum', 'light'],
  ['lustr', 'light'],
  ['spuldz', 'light'],
  ['vart', 'gate'],
  ['barjer', 'gate'],
  ['slagbaum', 'gate'],
  ['zaluzij', 'blind'],
  ['aizkar', 'blind'],
  ['rull', 'blind'],
  ['rul', 'blind'],
  ['markiz', 'blind'],
  ['siltum', 'climate'],
  ['apkur', 'climate'],
  ['temperatur', 'climate'],
  ['radiator', 'climate'],
  ['ventilator', 'fan'],
];

const classOfWord = (st: string): DeviceClass | null => CLASS_STEMS.find(([s]) => s === st)?.[1] ?? null;

/** Plural device words ("gaismas", "žalūzijas", "lampas") mean "all of them there". */
const isPluralWord = (raw: string) => /(as|us|i|es)$/.test(raw);

const NUMBER_WORDS: Record<string, number> = {
  nulle: 0, viens: 1, viena: 1, vienu: 1, divi: 2, divas: 2, tris: 3, cetri: 4, cetras: 4, pieci: 5, piecas: 5,
  sesi: 6, sesas: 6, septini: 7, septinas: 7, astoni: 8, astonas: 8, devini: 9, devinas: 9, desmit: 10,
  vienpadsmit: 11, divpadsmit: 12, trispadsmit: 13, cetrpadsmit: 14, piecpadsmit: 15, sespadsmit: 16,
  septinpadsmit: 17, astonpadsmit: 18, devinpadsmit: 19, divdesmit: 20, trisdesmit: 30,
};

/** First number in the words: digits ("21", "21.5") or words ("divdesmit viens un pus" = 21.5). */
export function findNumber(ws: string[]): { value: number; used: Set<number> } | null {
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!;
    if (/^\d+(\.\d+)?$/.test(w)) {
      const used = new Set([i]);
      let value = Number(w);
      if (ws[i + 1] === 'un' && /^pus/.test(ws[i + 2] ?? '')) {
        value += 0.5;
        used.add(i + 1).add(i + 2);
      }
      return { value, used };
    }
    const n = NUMBER_WORDS[w];
    if (n === undefined) continue;
    const used = new Set([i]);
    let value = n;
    const next = NUMBER_WORDS[ws[i + 1] ?? ''];
    if ((n === 20 || n === 30) && next !== undefined && next >= 1 && next <= 9) {
      value += next;
      used.add(i + 1);
    }
    const j = Math.max(...used) + 1;
    if (ws[j] === 'un' && /^pus/.test(ws[j + 1] ?? '')) {
      value += 0.5;
      used.add(j).add(j + 1);
    }
    return { value, used };
  }
  return null;
}

// ---- entities ------------------------------------------------------------------------------------

const TOGGLE_DOMAINS = new Set(['light', 'switch', 'input_boolean', 'fan']);

export function classOf(e: HaEntity): DeviceClass {
  if (e.secure) return 'gate';
  if (e.domain === 'cover') return 'blind';
  if (e.domain === 'climate') return 'climate';
  if (e.domain === 'fan') return 'fan';
  if (TOGGLE_DOMAINS.has(e.domain)) return 'light';
  return 'other';
}

/** The single action of a gate-like device (pulse switch, script, button). */
function pulseAction(domain: string): HaAction | null {
  if (TOGGLE_DOMAINS.has(domain)) return 'toggle';
  if (domain === 'script') return 'turn_on';
  if (domain === 'button') return 'press';
  return null;
}

/** Which API action the intent means for this entity (by domain), or null if it can't. */
export function actionFor(intent: VoiceIntent, e: HaEntity): HaAction | null {
  const d = e.domain;
  switch (intent) {
    case 'on':
      if (TOGGLE_DOMAINS.has(d) || d === 'script') return 'turn_on';
      return d === 'button' ? 'press' : null;
    case 'off':
      return TOGGLE_DOMAINS.has(d) ? 'turn_off' : null;
    case 'toggle':
      return TOGGLE_DOMAINS.has(d) ? 'toggle' : null;
    case 'open':
    case 'close':
      if (d === 'cover') return intent;
      // gates driven by a pulse (switch/script/button): "atver/aizver vārtus" = the gate button
      return e.secure || d === 'script' || d === 'button' ? pulseAction(d) : null;
    case 'stop':
      return d === 'cover' ? 'stop' : null;
    case 'set_temperature':
      return d === 'climate' ? 'set_temperature' : null;
  }
}

const stemsOf = (s: string) => words(s).filter((w) => !STOP_WORDS.has(w)).map(stem);

interface Scored {
  e: HaEntity;
  score: number;
  /** how many query words matched the name/alias/area */
  hits: number;
}

const countHits = (query: string[], target: string[]) => query.filter((q) => target.some((t) => stemsMatch(q, t))).length;

function scoreEntity(e: HaEntity, query: string[], location: string[], want: DeviceClass | null): Scored {
  const name = stemsOf(e.name);
  const nameHits = countHits(query, name);
  const covered = name.length > 0 && name.every((n) => query.some((q) => stemsMatch(q, n)));
  const aliasHits = Math.max(0, ...(e.aliases ?? []).map((a) => {
    const st = stemsOf(a);
    const h = countHits(query, st);
    return h > 0 && st.every((n) => query.some((q) => stemsMatch(q, n))) ? h + 1 : h;
  }));
  const areaHits = e.area ? countHits(location, stemsOf(e.area)) : 0;
  const hits = nameHits + aliasHits + areaHits;
  const classBonus = want && classOf(e) === want ? 1 : 0;
  return { e, hits, score: 3 * nameHits + (covered ? 2 : 0) + 3 * aliasHits + 2 * areaHits + classBonus };
}

const MAX_CHOICES = 3;

/** Parses one spoken / typed command against the entities the user can see. */
export function parseCommand(text: string, entities: HaEntity[]): VoiceParse {
  const ws = words(text);
  let intent: VoiceIntent | null = null;
  let intentAt = -1;
  for (let i = 0; i < ws.length && !intent; i++) {
    intent = intentOf(ws[i]!);
    if (intent) intentAt = i;
  }
  const num = findNumber(ws);
  // "virtuvē 22 grādi" without a verb is still a temperature command
  if (!intent && num && ws.some((w) => w.startsWith('grad'))) intent = 'set_temperature';
  if (!intent) return { kind: 'no-intent' };

  let value: number | undefined;
  if (intent === 'set_temperature') {
    if (!num) return { kind: 'no-value', intent };
    value = num.value;
    if (value < 5 || value > 30) return { kind: 'bad-value', intent, value };
  }

  const all = ws.some((w) => ALL_WORDS.has(w));
  // the number belongs to the temperature; elsewhere it may be part of a name ("Visas 1. stāvs")
  const numberAt = intent === 'set_temperature' ? num?.used : undefined;
  const rest = ws.filter((w, i) => i !== intentAt && !numberAt?.has(i) && !STOP_WORDS.has(w));
  const query = rest.map(stem);
  let want = (intent === 'set_temperature' ? 'climate' : null) as DeviceClass | null;
  let plural = false;
  const location: string[] = [];
  rest.forEach((raw, i) => {
    const c = classOfWord(query[i]!);
    if (c) {
      want ??= c;
      if (c === want && isPluralWord(raw)) plural = true;
    } else location.push(query[i]!);
  });
  // Speech recognition often splits compound names: "ēdam zonas" → also try "edamzon".
  for (let i = 0; i + 1 < rest.length; i++) {
    if (classOfWord(query[i]!) || classOfWord(query[i + 1]!)) continue;
    const joined = stem(rest[i]! + rest[i + 1]!);
    query.push(joined);
    location.push(joined);
  }

  const compatible = entities.filter((e) => actionFor(intent, e) !== null && (!want || classOf(e) === want));
  const target = (e: HaEntity): VoiceTarget => ({ entity: e, action: actionFor(intent, e)!, ...(value !== undefined ? { value } : {}) });
  const spoken = ws.filter((_, i) => i !== intentAt).join(' ');

  // "visas gaismas viesistabā", "izslēdz ēdamzonas gaismas": every matching light/blind (never gates)
  if ((all || plural) && (want === 'light' || want === 'blind' || want === 'fan')) {
    const pool = compatible.filter((e) => !e.secure);
    const group =
      location.length > 0
        ? pool.filter((e) => scoreEntity(e, location, location, null).hits > 0)
        : all
          ? pool
          : [];
    if (group.length > 1 || (group.length === 1 && location.length > 0)) {
      return { kind: 'ok', intent, value, targets: group.map(target), label: groupLabel(text), group: group.length > 1 };
    }
    if (location.length > 0 && group.length === 0) return { kind: 'no-device', intent, words: spoken };
  }

  const scored = compatible
    .map((e) => scoreEntity(e, query, location, want))
    // a match needs a name/alias/area word, or only the device word ("atver vārtus") when nothing else was said
    .filter((s) => s.hits > 0 || (want !== null && location.length === 0))
    .sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name, 'lv'));

  if (scored.length === 0 || (location.length > 0 && scored[0]!.hits === 0)) {
    // found by name, but it can't do that ("atver virtuves gaismu")
    const other = entities
      .filter((e) => actionFor(intent, e) === null)
      .map((e) => scoreEntity(e, query, location, null))
      .filter((s) => s.hits > 0)
      .sort((a, b) => b.score - a.score)[0];
    if (other) return { kind: 'unsupported', intent, entity: other.e };
    return { kind: 'no-device', intent, words: spoken };
  }

  const best = scored[0]!;
  const ties = scored.filter((s) => s.score === best.score);
  if (ties.length === 1) return { kind: 'ok', intent, value, targets: [target(best.e)], label: best.e.name, group: false };
  return { kind: 'ambiguous', intent, value, choices: ties.slice(0, MAX_CHOICES).map((s) => target(s.e)) };
}

/** "Izslēdz ēdamzonas gaismas" → "Ēdamzonas gaismas"; "visas gaismas viesistabā" → "Gaismas viesistabā". */
export function groupLabel(text: string): string {
  const kept = text
    .trim()
    .split(/\s+/)
    .filter((w) => {
      const f = fold(w).replace(/[^a-z0-9]/g, '');
      return !intentOf(f) && !ALL_WORDS.has(f) && f !== 'ludzu';
    })
    .join(' ')
    .replace(/[.!?,]+$/, '');
  return kept ? kept[0]!.toLocaleUpperCase('lv') + kept.slice(1) : text;
}

// ---- texts ---------------------------------------------------------------------------------------

/** "ieslēgt" — for "Sapratu: ieslēgt — Virtuve". */
export function intentText(intent: VoiceIntent, value?: number): string {
  switch (intent) {
    case 'on':
      return 'ieslēgt';
    case 'off':
      return 'izslēgt';
    case 'toggle':
      return 'pārslēgt';
    case 'open':
      return 'atvērt';
    case 'close':
      return 'aizvērt';
    case 'stop':
      return 'apturēt';
    case 'set_temperature':
      return `iestatīt ${(value ?? 0).toLocaleString('lv-LV', { maximumFractionDigits: 1 })} °C`;
  }
}

/** Result word: "ieslēgts" / plural "ieslēgtas". */
export function doneText(intent: VoiceIntent, plural: boolean, value?: number): string {
  const s = (one: string, many: string) => (plural ? many : one);
  switch (intent) {
    case 'on':
      return s('ieslēgts', 'ieslēgtas');
    case 'off':
      return s('izslēgts', 'izslēgtas');
    case 'toggle':
      return s('pārslēgts', 'pārslēgtas');
    case 'open':
      return s('atveras', 'atveras');
    case 'close':
      return s('aizveras', 'aizveras');
    case 'stop':
      return s('apturēts', 'apturētas');
    case 'set_temperature':
      return `${(value ?? 0).toLocaleString('lv-LV', { maximumFractionDigits: 1 })} °C`;
  }
}

/** Help list ("Ko es saprotu"): verbs + the user's own device names, per kind of device. */
export interface VoiceExample {
  verbs: string;
  names: string[];
  /** e.g. "ar pirksta nospiedumu" */
  note?: string;
}

const MAX_NAMES = 6;

export function voiceExamples(entities: HaEntity[]): { groups: VoiceExample[]; phrases: string[] } {
  const by = (c: DeviceClass) => entities.filter((e) => classOf(e) === c && actionFor(c === 'climate' ? 'set_temperature' : c === 'light' || c === 'fan' ? 'on' : 'open', e));
  const names = (list: HaEntity[]) => list.map((e) => e.name).slice(0, MAX_NAMES);
  const lights = by('light');
  const blinds = by('blind');
  const gates = by('gate');
  const climate = by('climate');
  const groups: VoiceExample[] = [];
  if (lights.length) groups.push({ verbs: 'ieslēdz · izslēdz · pārslēdz', names: names(lights) });
  if (blinds.length) groups.push({ verbs: 'atver · aizver · apturi', names: names(blinds) });
  if (gates.length) groups.push({ verbs: 'atver · aizver', names: names(gates), note: 'ar pirksta nospiedumu' });
  if (climate.length) groups.push({ verbs: 'uzstādi … grādus', names: names(climate) });

  const phrases: string[] = [];
  const areaWithLights = [...new Set(lights.map((e) => e.area).filter((a): a is string => !!a))].find(
    (a) => lights.filter((e) => e.area === a).length > 1,
  );
  if (lights[0]) phrases.push(`Ieslēdz gaismu ${lights[0].name}`);
  if (areaWithLights) phrases.push(`Izslēdz visas gaismas ${areaWithLights}`);
  else if (lights.length > 1) phrases.push('Izslēdz visas gaismas');
  if (blinds[0]) phrases.push(`Aizver žalūzijas ${blinds[0].name}`);
  if (gates[0]) phrases.push(`Atver ${gates[0].name}`);
  if (climate[0]) phrases.push(`Uzstādi ${climate[0].name} 21 grādu`);
  return { groups, phrases };
}

const RANK: Record<VoiceParse['kind'], number> = {
  ok: 0,
  ambiguous: 1,
  'no-value': 2,
  'bad-value': 2,
  unsupported: 3,
  'no-device': 4,
  'no-intent': 5,
};

/** Speech recognition gives several guesses: use the first one that makes the most sense. */
export function parseBest(alternatives: string[], entities: HaEntity[]): { text: string; result: VoiceParse } {
  let best: { text: string; result: VoiceParse } | null = null;
  for (const text of alternatives) {
    const result = parseCommand(text, entities);
    if (!best || RANK[result.kind] < RANK[best.result.kind]) best = { text, result };
    if (result.kind === 'ok') break;
  }
  return best ?? { text: '', result: { kind: 'no-intent' } };
}
