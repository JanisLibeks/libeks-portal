import { describe, expect, it } from 'vitest';
import type { HaEntity } from '../src/api/types';
import { LAST_VOICE_KEY, readLastVoice, saveLastVoice } from '../src/apps/ha/voice/lastCommand';
import { parseBest } from '../src/apps/ha/voice/parse';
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
