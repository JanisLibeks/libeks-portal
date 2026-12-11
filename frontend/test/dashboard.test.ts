import { describe, expect, it } from 'vitest';
import type { HaEntity } from '../src/api/types';
import {
  batteryName,
  batteryTone,
  coverTree,
  dashboard,
  degrees,
  gateIcon,
  parseHaTime,
  wasteShort,
  whenText,
} from '../src/apps/ha/dashboard';

const e = (entityId: string, name: string, extra: Partial<HaEntity> = {}): HaEntity => ({
  entityId,
  domain: entityId.split('.')[0]!,
  name,
  state: 'off',
  attributes: {},
  lastChanged: '',
  controls: [],
  requiresConfirm: false,
  requiresStepUp: false,
  ...extra,
});

describe('dashboard sections (design A/C)', () => {
  it('sorts entities into lights, blinds, heating, gates, waste, weather, phones', () => {
    const d = dashboard([
      e('switch.k', 'Virtuve'),
      e('switch.pagalma', 'Pagalma vārti', { secure: true }),
      e('script.ciemata', 'Ciemata vārti', { secure: true }),
      e('climate.a', 'Guļamistaba'),
      e('weather.home', 'Laiks'),
      e('calendar.mix', 'Mix', { attributes: { start_time: '2026-12-09 00:00:00' } }),
      e('calendar.bio', 'Bio', { attributes: { start_time: '2026-12-01 00:00:00' } }),
      e('sensor.phone', 'Jānis', { state: '26', attributes: { device_class: 'battery' } }),
      e('sensor.temp', 'Āra temperatūra', { state: '-4' }),
      e('calendar.paused', 'Bio ziema', { attributes: { start_time: '2027-04-01 00:00:00' } }),
      e('calendar.empty', 'Tukšs'),
      e('cover.street', 'Lielās uz ielu'),
    ], new Date(2026, 10, 30, 10, 0));
    expect(d.lights.map((x) => x.entityId)).toEqual(['switch.k']);
    expect(d.gates.map((x) => x.entityId)).toEqual(['switch.pagalma', 'script.ciemata']);
    expect(d.climate).toHaveLength(1);
    expect(d.weather?.entityId).toBe('weather.home');
    expect(d.waste.map((x) => x.entityId)).toEqual(['calendar.bio', 'calendar.mix']);
    expect(d.batteries.map((x) => x.entityId)).toEqual(['sensor.phone']);
    expect(d.other.map((x) => x.entityId)).toEqual(['sensor.temp']);
    expect(d.covers.map((r) => r.e.entityId)).toEqual(['cover.street']);
  });

  it('nests dining blinds under their group, keeps the big ones visible next to "Abas lielās"', () => {
    const g = (id: string, name: string, members: string[]) => e(id, name, { attributes: { entity_id: members } });
    const rows = coverTree([
      g('cover.all', 'Visas 1. stāvs', ['cover.dl', 'cover.dm', 'cover.dr', 'cover.bs', 'cover.bd']),
      g('cover.dining', 'Ēdamzona visas', ['cover.dl', 'cover.dm', 'cover.dr']),
      g('cover.big', 'Abas lielās', ['cover.bs', 'cover.bd']),
      e('cover.dl', 'Ēdamzona kreisā'),
      e('cover.dm', 'Ēdamzona vidus'),
      e('cover.dr', 'Ēdamzona labā'),
      e('cover.bs', 'Lielās uz ielu'),
      e('cover.bd', 'Lielās uz terasi'),
    ]);
    expect(rows.map((r) => r.e.entityId)).toEqual(['cover.all', 'cover.dining', 'cover.big', 'cover.bs', 'cover.bd']);
    expect(rows[1]!.children.map((c) => c.entityId)).toEqual(['cover.dl', 'cover.dr', 'cover.dm']);
    expect(rows[0]!.children).toEqual([]);
  });

  it('a group lists all its blinds, also those of a sub-group (real setup with "sāni")', () => {
    const g = (id: string, name: string, members: string[]) => e(id, name, { attributes: { entity_id: members } });
    const all = ['cover.dl', 'cover.dm', 'cover.dr', 'cover.bs', 'cover.bd'];
    for (const names of [
      { sides: 'Ēdamzona sāni', dining: 'Ēdamzona visas', l: 'Ēdamzona kreisā', r: 'Ēdamzona labā', m: 'Ēdamzona vidus' },
      { sides: 'Ēdamz. sāni', dining: 'Ēdamzona', l: 'Ēdamz. kreisā', r: 'Ēdamz. labā', m: 'Ēdamzona vidus' },
    ]) {
      const rows = coverTree([
        g('cover.sides', names.sides, ['cover.dl', 'cover.dr']),
        g('cover.dining', names.dining, ['cover.dl', 'cover.dr', 'cover.dm']),
        g('cover.all', 'Visas', all),
        e('cover.dl', names.l),
        e('cover.dm', names.m),
        e('cover.dr', names.r),
        e('cover.bs', 'Uz ielu'),
        e('cover.bd', 'Uz terasi'),
      ]);
      const row = (id: string) => rows.find((r) => r.e.entityId === id)!;
      expect(rows.map((r) => r.e.entityId)).toEqual(['cover.all', 'cover.dining', 'cover.sides', 'cover.bs', 'cover.bd']);
      expect(row('cover.dining').children.map((c) => c.entityId).sort()).toEqual(['cover.dl', 'cover.dm', 'cover.dr']);
      expect(row('cover.sides').children.map((c) => c.entityId).sort()).toEqual(['cover.dl', 'cover.dr']);
      expect(row('cover.all').children).toEqual([]);
    }
  });
});

describe('texts', () => {
  const now = new Date(2026, 10, 30, 10, 0); // Monday 30 Nov 2026
  it('waste pick-up day', () => {
    expect(whenText(parseHaTime('2026-11-30 00:00:00'), now)).toBe('šodien');
    expect(whenText(parseHaTime('2026-12-01 00:00:00'), now)).toBe('rīt');
    expect(whenText(parseHaTime('2026-12-03 00:00:00'), now)).toBe('ceturtdien');
    expect(whenText(parseHaTime('2026-12-09 00:00:00'), now)).toBe('9. dec');
    expect(whenText(parseHaTime(undefined), now)).toBe('—');
    expect(wasteShort('Bio atkritumi')).toBe('Bio');
  });
  it('temperatures, batteries, gate icons', () => {
    expect(degrees(-4.2)).toBe('−4,2°');
    expect(degrees(21)).toBe('21°');
    expect(degrees(-0.04)).toBe('0°');
    expect(batteryName('SM-S938B Battery level')).toBe('SM-S938B');
    expect(batteryName('Jānis')).toBe('Jānis');
    expect(batteryTone(26)).toBe('danger');
    expect(batteryTone(79)).toBe('ok');
    expect(gateIcon(e('switch.garazas_varti', 'Garāžas vārti'))).toBe('garage');
    expect(gateIcon(e('script.open_gate', 'Ciemata vārti'))).toBe('barrier');
    expect(gateIcon(e('switch.pagalma_varti', 'Pagalma vārti'))).toBe('gate');
  });
});
