import { describe, expect, it } from 'vitest';
import type { HaEntity } from '../src/api/types';
import {
  actionFor,
  doneText,
  findNumber,
  fold,
  groupLabel,
  intentText,
  parseCommand,
  stem,
  voiceExamples,
  words,
  type VoiceParse,
} from '../src/apps/ha/voice/parse';

const CONTROLS: Record<string, HaEntity['controls']> = {
  light: ['turn_on', 'turn_off', 'toggle', 'set_brightness'],
  switch: ['turn_on', 'turn_off', 'toggle'],
  cover: ['open', 'close', 'stop', 'set_position'],
  climate: ['set_temperature'],
  script: ['turn_on'],
  sensor: [],
};

function ent(entityId: string, name: string, extra: Partial<HaEntity> = {}): HaEntity {
  const domain = entityId.split('.')[0]!;
  return {
    entityId,
    domain,
    name,
    state: 'off',
    attributes: {},
    lastChanged: '',
    controls: CONTROLS[domain] ?? [],
    requiresConfirm: false,
    requiresStepUp: false,
    ...extra,
  };
}

const secure = { secure: true, requiresStepUp: true };
const ENTITIES: HaEntity[] = [
  ent('switch.edamzona', 'Ēdamzona', { area: 'Ēdamzona' }),
  ent('light.edamzona_led', 'Ēdamzonas LED', { area: 'Ēdamzona' }),
  ent('switch.virtuve', 'Virtuve', { area: 'Virtuve' }),
  ent('light.virtuves_lampa', 'Virtuves lampa', { area: 'Virtuve' }),
  ent('light.viesistaba', 'Griesti', { area: 'Viesistaba', aliases: ['Lustra'] }),
  ent('light.stavlampa', 'Stāvlampa', { area: 'Viesistaba' }),
  ent('switch.terase', 'Terase'),
  ent('light.lampa_gulamistaba', 'Lampa', { area: 'Guļamistaba' }),
  ent('light.lampa_bernistaba', 'Lampa', { area: 'Bērnistaba' }),
  ent('cover.edamzona_visas', 'Ēdamzona visas', { area: 'Ēdamzona' }),
  ent('cover.lielas', 'Lielās uz ielu'),
  ent('cover.garazas', 'Garāžas vārti', secure),
  ent('cover.pagalma', 'Pagalma vārti', secure),
  ent('script.ciemata_varti', 'Ciemata vārti', secure),
  ent('climate.virtuve', 'Virtuve', { area: 'Virtuve' }),
  ent('climate.gulamistaba', 'Guļamistaba', { area: 'Guļamistaba' }),
  ent('sensor.temp', 'Āra temperatūra'),
];

const ids = (r: VoiceParse) =>
  r.kind === 'ok' ? r.targets.map((t) => t.entity.entityId) : r.kind === 'ambiguous' ? r.choices.map((t) => t.entity.entityId) : [];
const parse = (s: string) => parseCommand(s, ENTITIES);

describe('normalising', () => {
  it('folds case and diacritics', () => {
    expect(fold('Ēdamzonas ŽALŪZIJAS')).toBe('edamzonas zaluzijas');
  });
  it('splits words, keeps decimals, drops punctuation and degree signs', () => {
    expect(words('Uzstādi 21,5° virtuvē!')).toEqual(['uzstadi', '21.5', 'virtuve']);
    expect(words('Visas 1. stāvs')).toEqual(['visas', '1', 'stavs']);
  });
  it('stems common Latvian endings to one form', () => {
    for (const w of ['varti', 'vartus', 'vartiem', 'vartu']) expect(stem(w)).toBe('vart');
    for (const w of ['gaisma', 'gaismas', 'gaismu', 'gaismai', 'gaismam']) expect(stem(w)).toBe('gaism');
    for (const w of ['virtuve', 'virtuves', 'virtuvi']) expect(stem(w)).toBe('virtuv');
    expect(stem('uz')).toBe('uz');
    expect(stem('21')).toBe('21');
  });
  it('reads numbers as digits or words', () => {
    expect(findNumber(['uz', '22', 'gradiem'])?.value).toBe(22);
    expect(findNumber(['21.5'])?.value).toBe(21.5);
    expect(findNumber(['divdesmit', 'viens'])?.value).toBe(21);
    expect(findNumber(['divdesmit', 'divi', 'un', 'pus'])?.value).toBe(22.5);
    expect(findNumber(['septinpadsmit'])?.value).toBe(17);
    expect(findNumber(['virtuve'])).toBeNull();
  });
});

describe('intents', () => {
  it.each([
    ['Ieslēdz terasi', 'on'],
    ['ieslēgt terasi', 'on'],
    ['iedegt terasi', 'on'],
    ['Izslēdz terasi', 'off'],
    ['nodzēs terasi', 'off'],
    ['izslēgt terasi', 'off'],
    ['pārslēdz terasi', 'toggle'],
  ])('%s → %s', (text, intent) => {
    const r = parse(text);
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.intent).toBe(intent);
    expect(ids(r)).toEqual(['switch.terase']);
  });

  it('maps intents to API actions per domain', () => {
    const [terase, garage, village, blind] = ['switch.terase', 'cover.garazas', 'script.ciemata_varti', 'cover.lielas'].map(
      (id) => ENTITIES.find((e) => e.entityId === id)!,
    );
    expect(actionFor('on', terase!)).toBe('turn_on');
    expect(actionFor('open', terase!)).toBeNull();
    expect(actionFor('open', garage!)).toBe('open');
    expect(actionFor('open', village!)).toBe('turn_on');
    expect(actionFor('stop', blind!)).toBe('stop');
    expect(actionFor('set_temperature', blind!)).toBeNull();
  });

  it('no verb → no-intent', () => {
    expect(parse('virtuves gaisma').kind).toBe('no-intent');
    expect(parse('').kind).toBe('no-intent');
  });
});

describe('devices', () => {
  it('"Izslēdz ēdamzonas gaismas" → all dining-area lights, not the blinds', () => {
    const r = parse('Izslēdz ēdamzonas gaismas');
    expect(r.kind).toBe('ok');
    expect(ids(r).sort()).toEqual(['light.edamzona_led', 'switch.edamzona']);
    if (r.kind === 'ok') {
      expect(r.group).toBe(true);
      expect(r.label).toBe('Ēdamzonas gaismas');
      expect(r.targets.every((t) => t.action === 'turn_off')).toBe(true);
    }
  });

  it('"atver garāžas vārtus" → the garage gate only', () => {
    const r = parse('atver garāžas vārtus');
    expect(r.kind).toBe('ok');
    expect(ids(r)).toEqual(['cover.garazas']);
    if (r.kind === 'ok') expect(r.targets[0]!.action).toBe('open');
  });

  it('"ieslēdz gaismu virtuvē" → the kitchen light, not the kitchen lamp or heating', () => {
    const r = parse('ieslēdz gaismu virtuvē');
    expect(ids(r)).toEqual(['switch.virtuve']);
  });

  it('"ieslēdz virtuves lampu" → the lamp (more name words match)', () => {
    expect(ids(parse('ieslēdz virtuves lampu'))).toEqual(['light.virtuves_lampa']);
  });

  it('HA aliases match ("ieslēdz lustru")', () => {
    expect(ids(parse('ieslēdz lustru'))).toEqual(['light.viesistaba']);
  });

  it('"visas gaismas viesistabā" → every light in that area (by area name)', () => {
    const r = parse('Izslēdz visas gaismas viesistabā');
    expect(ids(r).sort()).toEqual(['light.stavlampa', 'light.viesistaba']);
    if (r.kind === 'ok') expect(r.label).toBe('Gaismas viesistabā');
  });

  it('"izslēdz visas gaismas" → all lights; secure devices never join a group', () => {
    const r = parse('izslēdz visas gaismas');
    expect(r.kind).toBe('ok');
    expect(ids(r)).toHaveLength(9);
    expect(ids(r)).not.toContain('cover.garazas');
  });

  it('"atver ciemata vārtus" → the village gate script (turn_on)', () => {
    const r = parse('Atver ciemata vārtus');
    expect(ids(r)).toEqual(['script.ciemata_varti']);
    if (r.kind === 'ok') expect(r.targets[0]!.action).toBe('turn_on');
  });

  it('"atver garāžu" works without the word "vārti"', () => {
    expect(ids(parse('atver garāžu'))).toEqual(['cover.garazas']);
  });

  it('blinds: close, stop and open by name', () => {
    expect(ids(parse('aizver lielās uz ielu'))).toEqual(['cover.lielas']);
    expect(ids(parse('apturi lielās'))).toEqual(['cover.lielas']);
    expect(ids(parse('pacel ēdamzonas žalūzijas'))).toEqual(['cover.edamzona_visas']);
  });

  it('same name twice → ambiguous with both choices', () => {
    const r = parse('ieslēdz lampu');
    expect(r.kind).toBe('ambiguous');
    expect(ids(r).sort()).toEqual(['light.lampa_bernistaba', 'light.lampa_gulamistaba']);
  });

  it('area tells equal names apart', () => {
    expect(ids(parse('ieslēdz lampu bērnistabā'))).toEqual(['light.lampa_bernistaba']);
  });

  it('"atver vārtus" → ambiguous between the gates (max 3)', () => {
    const r = parse('atver vārtus');
    expect(r.kind).toBe('ambiguous');
    expect(ids(r)).toHaveLength(3);
  });

  it('unknown device → no-device', () => {
    const r = parse('ieslēdz kafijas automātu');
    expect(r.kind).toBe('no-device');
    expect(parse('ieslēdz gaismu pagrabā').kind).toBe('no-device');
  });

  it('known device that cannot do it → unsupported', () => {
    const r = parse('atver āra temperatūru');
    expect(r.kind).toBe('unsupported');
    if (r.kind === 'unsupported') expect(r.entity.entityId).toBe('sensor.temp');
  });
});

describe('temperature', () => {
  it('"uzstādi virtuvē 22 grādus" → kitchen heating 22', () => {
    const r = parse('uzstādi virtuvē 22 grādus');
    expect(r.kind).toBe('ok');
    expect(ids(r)).toEqual(['climate.virtuve']);
    if (r.kind === 'ok') expect(r.targets[0]).toMatchObject({ action: 'set_temperature', value: 22 });
  });

  it('number words and decimals', () => {
    const r = parse('iestati guļamistabā divdesmit vienu grādu');
    expect(ids(r)).toEqual(['climate.gulamistaba']);
    if (r.kind === 'ok') expect(r.value).toBe(21);
    const d = parse('Iestati virtuvē 21,5 grādus');
    if (d.kind === 'ok') expect(d.value).toBe(21.5);
  });

  it('missing or impossible temperature', () => {
    expect(parse('uzstādi virtuvē').kind).toBe('no-value');
    expect(parse('uzstādi virtuvē 45 grādus').kind).toBe('bad-value');
  });

  it('several zones and no room → ambiguous', () => {
    expect(parse('uzstādi 20 grādus').kind).toBe('ambiguous');
  });
});

describe('texts', () => {
  it('builds labels and result words', () => {
    expect(groupLabel('izslēdz visas gaismas viesistabā.')).toBe('Gaismas viesistabā');
    expect(intentText('on')).toBe('ieslēgt');
    expect(intentText('set_temperature', 21.5)).toBe('iestatīt 21,5 °C');
    expect(doneText('off', true)).toBe('izslēgtas');
    expect(doneText('off', false)).toBe('izslēgts');
  });

  it('help examples use the user\'s own devices', () => {
    const { groups, phrases } = voiceExamples(ENTITIES);
    expect(groups.map((g) => g.verbs)).toEqual(['ieslēdz · izslēdz · pārslēdz', 'atver · aizver · apturi', 'atver · aizver', 'uzstādi … grādus']);
    expect(groups[2]!.names).toContain('Garāžas vārti');
    expect(phrases.length).toBeGreaterThan(2);
    // every generated phrase must parse to something actionable
    for (const p of phrases) expect(['ok', 'ambiguous']).toContain(parseCommand(p, ENTITIES).kind);
    expect(voiceExamples([]).groups).toEqual([]);
  });
});
