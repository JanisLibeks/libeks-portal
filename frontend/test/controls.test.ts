import { describe, expect, it } from 'vitest';
import type { HaEntity } from '../src/api/types';
import {
  actionErrorMessage,
  actionLabel,
  brightnessToPct,
  clampTemp,
  hasMoreControls,
  optimisticEntity,
  pctToBrightness,
  replaceEntity,
  sheetKind,
  stepTemp,
  tapBehavior,
} from '../src/apps/ha/controls';

const ent = (entityId: string, over: Partial<HaEntity> = {}): HaEntity => ({
  entityId,
  domain: entityId.split('.')[0]!,
  name: 'X',
  state: 'off',
  attributes: {},
  lastChanged: '',
  controls: [],
  requiresConfirm: false,
  requiresStepUp: false,
  ...over,
});

describe('temperature helpers', () => {
  it('clamps to 5–30 and rounds to 0.5', () => {
    expect(clampTemp(21.26)).toBe(21.5);
    expect(clampTemp(21.24)).toBe(21);
    expect(clampTemp(2)).toBe(5);
    expect(clampTemp(40)).toBe(30);
  });
  it('steps by 0.5 within limits', () => {
    expect(stepTemp(21, 1)).toBe(21.5);
    expect(stepTemp(21, -1)).toBe(20.5);
    expect(stepTemp(30, 1)).toBe(30);
    expect(stepTemp(5, -1)).toBe(5);
  });
});

describe('brightness helpers', () => {
  it('converts between percent and 0–255', () => {
    expect(pctToBrightness(100)).toBe(255);
    expect(pctToBrightness(0)).toBe(3); // minimum 1 %
    expect(brightnessToPct(128)).toBe(50);
    expect(brightnessToPct(undefined)).toBe(100);
  });
});

describe('tile behavior', () => {
  const sw = ent('switch.kitchen', { controls: ['turn_on', 'turn_off', 'toggle'] });
  const dimmable = ent('light.virtuve', { controls: ['turn_on', 'turn_off', 'toggle', 'set_brightness'] });
  const cover = ent('cover.uz_ielu', { controls: ['open', 'close', 'stop', 'set_position'] });
  const climate = ent('climate.maja', { controls: ['set_temperature'] });
  const readOnly = ent('light.virtuve');
  const sensor = ent('sensor.temp');

  it('toggles switches and lights on tap', () => {
    expect(tapBehavior(sw)).toBe('toggle');
    expect(tapBehavior(dimmable)).toBe('toggle');
  });
  it('opens a sheet for covers and climate', () => {
    expect(tapBehavior(cover)).toBe('sheet');
    expect(sheetKind(cover)).toBe('cover');
    expect(tapBehavior(climate)).toBe('sheet');
    expect(sheetKind(climate)).toBe('climate');
  });
  it('shows the "more" button only for toggles with extra controls', () => {
    expect(hasMoreControls(dimmable)).toBe(true);
    expect(sheetKind(dimmable)).toBe('light');
    expect(hasMoreControls(sw)).toBe(false);
    expect(hasMoreControls(cover)).toBe(false);
  });
  it('is read-only without controls (viewer, sensors)', () => {
    expect(tapBehavior(readOnly)).toBe('none');
    expect(sheetKind(readOnly)).toBeNull();
    expect(tapBehavior(sensor)).toBe('none');
  });
});

describe('optimisticEntity', () => {
  it('flips toggles and sets on/off', () => {
    const e = ent('switch.a', { state: 'off' });
    expect(optimisticEntity(e, { entityId: e.entityId, action: 'toggle' }).state).toBe('on');
    expect(optimisticEntity({ ...e, state: 'on' }, { entityId: e.entityId, action: 'toggle' }).state).toBe('off');
    expect(optimisticEntity(e, { entityId: e.entityId, action: 'turn_on' }).state).toBe('on');
  });
  it('sets brightness and turns the light on', () => {
    const r = optimisticEntity(ent('light.a'), { entityId: 'light.a', action: 'set_brightness', value: 50 });
    expect(r.state).toBe('on');
    expect(r.attributes.brightness).toBe(128);
  });
  it('updates cover position / state and climate target', () => {
    const c = ent('cover.a', { state: 'closed', attributes: { current_position: 0 } });
    expect(optimisticEntity(c, { entityId: 'cover.a', action: 'set_position', value: 40 }).attributes.current_position).toBe(40);
    expect(optimisticEntity(c, { entityId: 'cover.a', action: 'open' }).state).toBe('opening');
    expect(optimisticEntity(c, { entityId: 'cover.a', action: 'stop' }).state).toBe('closed');
    const t = optimisticEntity(ent('climate.a', { attributes: { temperature: 21 } }), {
      entityId: 'climate.a',
      action: 'set_temperature',
      value: 22.5,
    });
    expect(t.attributes.temperature).toBe(22.5);
  });
  it('does not mutate the original entity', () => {
    const e = ent('light.a', { attributes: { brightness: 10 } });
    optimisticEntity(e, { entityId: 'light.a', action: 'set_brightness', value: 100 });
    expect(e.attributes.brightness).toBe(10);
    expect(e.state).toBe('off');
  });
  it('replaceEntity swaps by id', () => {
    const a = ent('switch.a');
    const b = ent('switch.b');
    const b2 = { ...b, state: 'on' };
    expect(replaceEntity([a, b], b2)).toEqual([a, b2]);
  });
});

describe('labels', () => {
  it('describes actions in Latvian for the confirm dialog', () => {
    const gate = ent('cover.vartii', { state: 'closed' });
    expect(actionLabel(gate, { entityId: gate.entityId, action: 'open' })).toBe('atvērt');
    expect(actionLabel(ent('switch.a', { state: 'on' }), { entityId: 'switch.a', action: 'toggle' })).toBe('izslēgt');
    expect(actionLabel(gate, { entityId: gate.entityId, action: 'set_position', value: 40 })).toBe('iestatīt pozīciju 40 %');
    expect(actionLabel(ent('climate.a'), { entityId: 'climate.a', action: 'set_temperature', value: 21.5 })).toBe(
      'iestatīt 21,5 °C',
    );
  });
  it('maps API status codes to toast messages', () => {
    expect(actionErrorMessage(403)).toBe('Nav atļauts');
    expect(actionErrorMessage(429)).toBe('Pārāk daudz darbību, mēģini pēc brīža');
    expect(actionErrorMessage(502)).toBe('Māja nav sasniedzama');
    expect(actionErrorMessage(400)).toBe('Nederīga darbība');
    expect(actionErrorMessage(503)).toBe('Attālinātā vadība ir izslēgta');
    expect(actionErrorMessage(undefined)).toBe('Darbība neizdevās');
  });
});
