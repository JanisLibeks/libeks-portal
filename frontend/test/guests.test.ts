import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuest } from '../src/pages/admin/api';
import { formatLv, fromLocalInput, guestGroups, pastGuests, presetUntil, secondsLeft, shareText, toggleAll, toLocalInput } from '../src/pages/admin/guestForm';
import type { HaEntity } from '../src/api/types';
import { approvalActionText } from '../src/pages/admin/actionText';
import { approvalMessage } from '../src/apps/ha/approvals';
import { isPending } from '../src/api/types';

describe('duration presets', () => {
  const now = new Date(2026, 11, 1, 14, 30); // local 1 Dec 14:30
  it('1 h / 1 day / 3 days', () => {
    expect(presetUntil('h1', now).getTime() - now.getTime()).toBe(3600_000);
    expect(presetUntil('d1', now).getTime() - now.getTime()).toBe(24 * 3600_000);
    expect(presetUntil('d3', now).getTime() - now.getTime()).toBe(72 * 3600_000);
  });
  it('tonight = today 23:00, or tomorrow 23:00 when less than an hour is left', () => {
    const tonight = presetUntil('tonight', now);
    expect([tonight.getDate(), tonight.getHours(), tonight.getMinutes()]).toEqual([1, 23, 0]);
    const late = presetUntil('tonight', new Date(2026, 11, 1, 22, 30));
    expect([late.getDate(), late.getHours()]).toEqual([2, 23]);
  });
});

describe('datetime-local round trip', () => {
  it('formats and parses local minutes', () => {
    const d = new Date(2026, 11, 5, 8, 7);
    expect(toLocalInput(d)).toBe('2026-12-05T08:07');
    expect(fromLocalInput('2026-12-05T08:07')?.getTime()).toBe(d.getTime());
    expect(fromLocalInput('garbage')).toBeNull();
  });
});

describe('share text', () => {
  it('contains name, portal link, email and the end time', () => {
    const text = shareText('Pēteris', 'peteris@example.com', '2026-12-01T21:00:00Z', 'Europe/Riga');
    expect(text).toContain('Sveiks, Pēteri!');
    expect(text).toContain('https://libeks.eu');
    expect(text).toContain('(peteris@example.com)');
    expect(text).toContain(formatLv('2026-12-01T21:00:00Z', 'Europe/Riga'));
    expect(text).toMatch(/23[:.]00/); // 21:00Z = 23:00 in Riga (winter)
  });
});

describe('approvals', () => {
  it('secondsLeft never goes negative', () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    expect(secondsLeft('2026-12-01T10:02:00Z', now)).toBe(120);
    expect(secondsLeft('2026-12-01T09:00:00Z', now)).toBe(0);
  });
  it('action text in Latvian', () => {
    expect(approvalActionText('turn_on', null)).toBe('ieslēgt');
    expect(approvalActionText('open', null)).toBe('atvērt');
    expect(approvalActionText('set_position', 40)).toBe('iestatīt pozīciju 40 %');
    expect(approvalActionText('weird', null)).toBe('weird');
  });
  it('status messages for the guest', () => {
    expect(approvalMessage('pending')).toBe('Gaida apstiprinājumu…');
    expect(approvalMessage('denied')).toMatch(/noraidīja/);
    expect(approvalMessage('expired')).toMatch(/laiks/);
  });
  it('isPending distinguishes 202 from 200 action results', () => {
    expect(isPending({ approvalId: 'x', status: 'pending', expiresAt: '' })).toBe(true);
    expect(
      isPending({
        entity: {
          entityId: 'a.b',
          domain: 'a',
          name: 'b',
          state: 'on',
          attributes: {},
          lastChanged: '',
          controls: [],
          requiresConfirm: false,
          requiresStepUp: false,
        },
      }),
    ).toBe(false);
  });
});

describe('createGuest: fingerprint for guests with gates', () => {
  const guest = { email: ' Guest@Example.com ', name: 'Pēteris', entities: ['cover.vartI'], validUntil: '2026-12-02T10:00:00Z', needsApprovalSecure: true };
  const bodies: Record<string, unknown>[] = [];
  const replyWith = (answers: Response[]) => {
    bodies.length = 0;
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return answers.shift()!;
    });
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  afterEach(() => vi.unstubAllGlobals());

  it('no fingerprint needed: one request', async () => {
    replyWith([json(201, { guest: { id: 1 } })]);
    const sign = vi.fn();
    expect(await createGuest(guest, sign)).toEqual({ guest: { id: 1 } });
    expect(sign).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(1);
  });

  it('stepup_required: signs for the guest email and sends again with stepUp', async () => {
    replyWith([json(409, { error: 'stepup_required' }), json(201, { guest: { id: 2 } })]);
    const sign = vi.fn(async () => ({ id: 'cred', response: 'signed' }));
    expect(await createGuest(guest, sign)).toEqual({ guest: { id: 2 } });
    expect(sign).toHaveBeenCalledWith({ entityId: 'guest:guest@example.com', action: 'create_guest' });
    expect(bodies[1]!['stepUp']).toEqual({ id: 'cred', response: 'signed' });
  });

  it('other errors (e.g. no registered phone) are not retried', async () => {
    replyWith([json(409, { error: 'stepup_enrollment_required' })]);
    const sign = vi.fn();
    await expect(createGuest(guest, sign)).rejects.toMatchObject({ code: 'stepup_enrollment_required' });
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('guest form device groups', () => {
  const ent = (entityId: string, name: string, secure = false): HaEntity => ({
    entityId,
    domain: entityId.split('.')[0]!,
    name,
    state: 'off',
    attributes: {},
    lastChanged: '',
    controls: [],
    requiresConfirm: false,
    requiresStepUp: secure,
    secure,
  });
  it('puts gates (secure switches) in their own first group, not under lights', () => {
    const groups = guestGroups([
      ent('light.a', 'Virtuve'),
      ent('switch.pagalma_varti', 'Pagalma vārti Home', true),
      ent('switch.garazas_varti', 'Garāžas vārti Home', true),
      ent('cover.x', 'Uz ielu'),
    ]);
    expect(groups.map(([g]) => g)).toEqual(['gates', 'light', 'cover']);
    expect(groups[0]![1].map((e) => e.name)).toEqual(['Garāžas vārti Home', 'Pagalma vārti Home']);
    expect(groups[1]![1].map((e) => e.entityId)).toEqual(['light.a']);
  });
  it('whole-category tick selects all, then clears all; other selections stay', () => {
    const one = toggleAll(new Set(['x', 'a']), ['a', 'b']);
    expect([...one].sort()).toEqual(['a', 'b', 'x']);
    expect([...toggleAll(one, ['a', 'b'])]).toEqual(['x']);
  });
});

describe('past guests for quick picks', () => {
  const g = (email: string, name: string, createdAt: string, entities: string[] = []) => ({ email, name, createdAt, entities });
  it('one entry per email (case-insensitive), latest grant wins, newest first', () => {
    const list = pastGuests([
      g('a@x.lv', 'Anna', '2026-12-01T10:00:00Z', ['switch.a']),
      g('b@x.lv', 'Bērziņš', '2026-12-05T10:00:00Z'),
      g('A@x.lv', 'Anna K', '2026-12-10T10:00:00Z', ['switch.b']),
    ]);
    expect(list).toEqual([
      { email: 'A@x.lv', name: 'Anna K', entities: ['switch.b'] },
      { email: 'b@x.lv', name: 'Bērziņš', entities: [] },
    ]);
  });
  it('caps the list', () => {
    const many = Array.from({ length: 12 }, (_, i) => g(`g${i}@x.lv`, `G${i}`, `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`));
    expect(pastGuests(many, 3).map((p) => p.name)).toEqual(['G11', 'G10', 'G9']);
  });
});
