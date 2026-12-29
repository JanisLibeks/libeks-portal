import { afterEach, describe, expect, it, vi } from 'vitest';
import { approveGates } from '../src/apps/car/api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

describe('approving a phone for gates from Android Auto', () => {
  const grants = [{ entityId: 'cover.gate', rule: 'near-home' as const }];

  it('signs for exactly this phone and sends the shown code again', async () => {
    const sent: { url: string; body: unknown }[] = [];
    const answers = [json(409, { error: 'stepup_required' }), json(200, { grants })];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return answers.shift()!;
    });
    const sign = vi.fn(async () => 'signed');
    await approveGates({ id: 3, fingerprint: 'aaaa-bbbb' }, grants, sign);
    expect(sign).toHaveBeenCalledWith({ entityId: 'cardevice:3', action: 'grant_car_gates' });
    expect(sent).toEqual([
      { url: '/api/apps/car/devices/3/gates', body: { fingerprint: 'aaaa-bbbb', grants } },
      { url: '/api/apps/car/devices/3/gates', body: { fingerprint: 'aaaa-bbbb', grants, stepUp: 'signed' } },
    ]);
  });

  it('does not ask for a fingerprint when the keys changed meanwhile', async () => {
    vi.stubGlobal('fetch', async () => json(409, { error: 'fingerprint_mismatch' }));
    const sign = vi.fn();
    await expect(approveGates({ id: 3, fingerprint: 'old' }, grants, sign)).rejects.toMatchObject({ code: 'fingerprint_mismatch' });
    expect(sign).not.toHaveBeenCalled();
  });
});
