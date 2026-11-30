import { describe, expect, it } from 'vitest';
import { brightnessPct, groupEntities, groupOf, tileDetail } from '../src/apps/ha/format';
import type { HaEntity } from '../src/api/types';

const e = (entityId: string, name: string): HaEntity => ({
  entityId,
  domain: entityId.split('.')[0]!,
  name,
  state: 'on',
  attributes: {},
  lastChanged: '',
  controls: [],
  requiresConfirm: false,
  requiresStepUp: false,
});

describe('ha format', () => {
  it('maps domains to groups', () => {
    expect(groupOf('light')).toBe('light');
    expect(groupOf('switch')).toBe('light');
    expect(groupOf('cover')).toBe('cover');
    expect(groupOf('binary_sensor')).toBe('sensor');
    expect(groupOf('lock')).toBe('other');
  });

  it('groups in fixed order and sorts by name', () => {
    const groups = groupEntities([e('sensor.t', 'Temp'), e('light.b', 'Virtuve'), e('light.a', 'Ēdamzona'), e('cover.x', 'Uz ielu')]);
    expect(groups.map(([g]) => g)).toEqual(['light', 'cover', 'sensor']);
    expect(groups[0]![1].map((x) => x.name)).toEqual(['Ēdamzona', 'Virtuve']);
  });

  it('converts brightness to percent', () => {
    expect(brightnessPct(255)).toBe(100);
    expect(brightnessPct(128)).toBe(50);
  });

  it('builds a short tile detail line', () => {
    const with_ = (id: string, state: string, attributes: HaEntity['attributes']): HaEntity => ({ ...e(id, 'x'), state, attributes });
    expect(tileDetail(with_('light.a', 'on', { brightness: 191 }))).toBe('75 %');
    expect(tileDetail(with_('light.a', 'off', { brightness: 191 }))).toBeUndefined();
    expect(tileDetail(with_('cover.a', 'open', { current_position: 40 }))).toBe('40 %');
    expect(tileDetail(with_('climate.a', 'heat', { current_temperature: 21.5, temperature: 22 }))).toBe('21,5 °C → 22 °C');
    expect(tileDetail(with_('climate.a', 'heat', { current_temperature: 21.5 }))).toBe('21,5 °C');
    expect(tileDetail(with_('sensor.a', '5', {}))).toBeUndefined();
  });
});
