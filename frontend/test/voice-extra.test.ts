import { describe, expect, it } from 'vitest';
import type { HaEntity } from '../src/api/types';
import { LAST_VOICE_KEY, readLastVoice, saveLastVoice } from '../src/apps/ha/voice/lastCommand';
import { parseBest, parseCommand } from '../src/apps/ha/voice/parse';
import { readResults, speechErrorCode } from '../src/apps/ha/voice/speech';

const light = (entityId: string, name: string): HaEntity => ({
  entityId,
  domain: 'switch',
  name,
  state: 'off',
  attributes: {},
  lastChanged: '',
  controls: ['turn_on', 'turn_off', 'toggle'],
  requiresConfirm: false,
  requiresStepUp: false,
});

describe('speech results', () => {
  it('prefers the alternative that parses to an action', () => {
    const list = [light('switch.terase', 'Terase')];
    const r = parseBest(['ieslēdz terases', 'ieslēdz tērpu', 'ieslēdz terasi'], list);
    expect(r.result.kind).toBe('ok');
    expect(r.text).toBe('ieslēdz terases');
    const none = parseBest(['labdien', 'ieslēdz kafiju'], list);
    expect(none.result.kind).toBe('no-device');
    expect(none.text).toBe('ieslēdz kafiju');
    expect(parseBest([], list).result.kind).toBe('no-intent');
  });

  it('reads interim and final alternatives from a recognition event', () => {
    const alt = (t: string) => ({ transcript: t });
    const interim = readResults({ resultIndex: 0, results: { length: 1, 0: { isFinal: false, length: 1, 0: alt('atver gar') } } });
    expect(interim).toEqual({ interim: 'atver gar', finals: [] });
    const final = readResults({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, length: 2, 0: alt(' atver garāžu '), 1: alt('atver garāžas') } } });
    expect(final.finals).toEqual(['atver garāžu', 'atver garāžas']);
  });

  it('maps recognition errors', () => {
    expect(speechErrorCode('aborted')).toBeNull();
    expect(speechErrorCode('service-not-allowed')).toBe('not-allowed');
    expect(speechErrorCode('no-speech')).toBe('no-speech');
    expect(speechErrorCode('weird')).toBe('generic');
  });
});

describe('last voice command', () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  const now = new Date('2026-12-06T21:45:00Z');

  it('saves and reads back recent commands only', () => {
    const s = store();
    saveLastVoice(s, { text: 'Izslēdz ēdamzonas gaismas', result: 'Ēdamzonas gaismas — izslēgtas', ok: true, at: '2026-12-06T21:41:00Z' });
    expect(readLastVoice(s, now)).toMatchObject({ ok: true, result: 'Ēdamzonas gaismas — izslēgtas' });
    expect(readLastVoice(s, new Date('2026-12-07T12:00:00Z'))).toBeNull();
  });

  it('ignores junk and blocked storage', () => {
    const s = store();
    s.m.set(LAST_VOICE_KEY, '{not json');
    expect(readLastVoice(s, now)).toBeNull();
    s.m.set(LAST_VOICE_KEY, JSON.stringify({ text: 1 }));
    expect(readLastVoice(s, now)).toBeNull();
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(() => saveLastVoice(broken, { text: 'a', result: 'b', ok: true, at: now.toISOString() })).not.toThrow();
    expect(readLastVoice(broken, now)).toBeNull();
  });
});

describe('speech recognition slips (compound names)', () => {
  const base = { requiresConfirm: false, requiresStepUp: false, attributes: {}, lastChanged: '', state: 'off' };
  const light = (id: string, name: string, area?: string) =>
    ({ ...base, entityId: id, domain: 'light', name, area, controls: ['turn_on', 'turn_off', 'toggle'] }) as HaEntity;
  const cover = (id: string, name: string, area?: string) =>
    ({ ...base, entityId: id, domain: 'cover', name, area, controls: ['open', 'close', 'stop'] }) as HaEntity;
  const ents = [
    light('light.edamzona', 'Ēdamzona', 'Ēdamzona'),
    light('light.virtuve', 'Virtuve', 'Virtuve'),
    light('light.fasade', 'Fasādes gaisma'),
    cover('cover.edamzona_visas', 'Ēdamzona visas', 'Ēdamzona'),
    cover('cover.edamzona_sani', 'Ēdamzona sāni', 'Ēdamzona'),
  ];
  const id = (text: string) => {
    const r = parseCommand(text, ents);
    return r.kind === 'ok' ? r.targets.map((x) => `${x.entity.entityId}:${x.action}`).join(',') : r.kind;
  };
  it.each([
    'ieslēdz ēdamzonas gaismu',
    'Ieslēdz Ēdam zonas gaismu',
    'ieslēdz ēdam zona',
    'ieslēdz gaismu ēdamzonā',
    'ieslēdz edamzonas gaismas',
    'ieslēdz ēdamzonu',
    'ieslēdz ēdamzomas gaismu',
  ])('%s → the Ēdamzona light', (text) => {
    expect(id(text)).toBe('light.edamzona:turn_on');
  });
  it('still keeps other lights apart', () => {
    expect(id('izslēdz virtuves gaismu')).toBe('light.virtuve:turn_off');
    expect(id('ieslēdz fasādes gaismu')).toBe('light.fasade:turn_on');
  });
  it('blinds in the same area are not confused with the light', () => {
    expect(id('aizver ēdam zonas sānus')).toBe('cover.edamzona_sani:close');
  });
});
