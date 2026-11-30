import { describe, expect, it } from 'vitest';
import { formatLv, fromLocalInput, presetUntil, secondsLeft, shareText, toLocalInput } from '../src/pages/admin/guestForm';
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
    expect(text).toContain('Sveiks, Pēteris!');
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
