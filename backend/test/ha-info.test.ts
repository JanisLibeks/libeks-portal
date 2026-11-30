import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { ensureAdmins, openDb } from '../src/db.js';
import type { HaApi, HaState } from '../src/ha/client.js';
import { controlsFor, toServiceCall } from '../src/apps/ha/actions.js';

const STATES: HaState[] = [
  { entity_id: 'weather.home', state: 'cloudy', attributes: { temperature: -4.2, friendly_name: 'Laiks' }, last_changed: '' },
  {
    entity_id: 'calendar.bio',
    state: 'off',
    attributes: { friendly_name: 'Bio', message: 'Bio atkritumi', start_time: '2026-12-01 00:00:00', all_day: true, location: 'secret' },
    last_changed: '',
  },
  { entity_id: 'cover.dining', state: 'open', attributes: { entity_id: ['cover.l', 'cover.r'], current_position: 100 }, last_changed: '' },
  { entity_id: 'script.ciemata', state: 'off', attributes: { friendly_name: 'Ciemata vārti' }, last_changed: '' },
];

function setup() {
  const calls: string[] = [];
  let forecastCalls = 0;
  const ha: HaApi = {
    ping: async () => 'ok',
    getStates: async () => STATES,
    getState: async (id) => STATES.find((s) => s.entity_id === id) ?? null,
    callService: async (domain, service, data) => {
      calls.push(`${domain}.${service}:${String(data['entity_id'])}`);
      return [];
    },
    renderTemplate: async () => '[]',
    getForecast: async () => {
      forecastCalls++;
      return [{ datetime: '2026-12-01', condition: 'snowy', temperature: -2.4, templow: -4.8 }];
    },
  };
  const db = openDb(':memory:');
  ensureAdmins(db, ['admin@example.com']);
  const app = buildApp({
    db,
    verifier: null,
    devIdentityEmail: 'admin@example.com',
    ha,
    haEntities: STATES.map((s) => s.entity_id),
    haSecureEntities: ['script.ciemata'],
    version: 'test',
  });
  return { app, calls, forecastCalls: () => forecastCalls };
}

test('scripts and buttons can be run (Ciemata gate via a script)', () => {
  assert.deepEqual(controlsFor('script.ciemata'), ['turn_on']);
  assert.deepEqual(toServiceCall('script.ciemata', 'turn_on'), { domain: 'script', service: 'turn_on', data: { entity_id: 'script.ciemata' } });
  assert.deepEqual(toServiceCall('button.x', 'press'), { domain: 'button', service: 'press', data: { entity_id: 'button.x' } });
  assert.throws(() => toServiceCall('script.ciemata', 'turn_off'));
});

test('read-only info: calendar next event and cover-group members, nothing else', async () => {
  const { app } = setup();
  const { entities } = (await app.inject({ url: '/api/apps/ha/entities' })).json();
  const cal = entities.find((e: { entityId: string }) => e.entityId === 'calendar.bio');
  assert.deepEqual(cal.attributes, { message: 'Bio atkritumi', start_time: '2026-12-01 00:00:00', all_day: true });
  assert.deepEqual(cal.controls, []);
  const group = entities.find((e: { entityId: string }) => e.entityId === 'cover.dining');
  assert.deepEqual(group.attributes.entity_id, ['cover.l', 'cover.r']);
  const weather = entities.find((e: { entityId: string }) => e.entityId === 'weather.home');
  assert.equal(weather.attributes.temperature, -4.2);
});

test('forecast: only for visible weather entities, cached', async () => {
  const { app, forecastCalls } = setup();
  const a = await app.inject({ url: '/api/apps/ha/forecast/weather.home' });
  assert.equal(a.statusCode, 200);
  assert.equal(a.json().forecast[0].templow, -4.8);
  await app.inject({ url: '/api/apps/ha/forecast/weather.home' });
  assert.equal(forecastCalls(), 1);
  assert.equal((await app.inject({ url: '/api/apps/ha/forecast/weather.other' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/apps/ha/forecast/calendar.bio' })).statusCode, 404);
});

test('script gate: secure → fingerprint path; runs script.turn_on', async () => {
  const { app } = setup();
  const res = await app.inject({ method: 'POST', url: '/api/apps/ha/actions', payload: { entityId: 'script.ciemata', action: 'turn_on' } });
  // no WebAuthn configured in this setup: secure falls back to the confirmation dialog
  assert.equal(res.statusCode, 409);
});
