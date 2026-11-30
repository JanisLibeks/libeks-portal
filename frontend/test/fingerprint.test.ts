import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(async ({ optionsJSON }: { optionsJSON: { challenge: string } }) => ({ id: 'cred', challenge: optionsJSON.challenge })),
  startRegistration: vi.fn(async ({ optionsJSON }: { optionsJSON: { challenge: string } }) => ({ id: 'new', challenge: optionsJSON.challenge })),
}));

import { deviceNameFromUA, fingerprintFor, isFingerprintCancel, registerThisPhone } from '../src/auth/fingerprint';
import { actionErrorMessage, classifyActionError } from '../src/apps/ha/controls';
import { ApiError } from '../src/api/client';
import { errorText } from '../src/pages/account/FingerprintSection';
import { t } from '../src/i18n/lv';

type Call = { url: string; body: unknown };

function stubFetch(responses: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(responses[url] ?? {}), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('fingerprint step-up client', () => {
  it('asks options for exactly this action and returns the signed response', async () => {
    const calls = stubFetch({ '/api/webauthn/stepup/options': { options: { challenge: 'abc' } } });
    const res = await fingerprintFor({ entityId: 'cover.garazas', action: 'open' });
    expect(calls[0]).toEqual({ url: '/api/webauthn/stepup/options', body: { entityId: 'cover.garazas', action: 'open' } });
    expect(res).toEqual({ id: 'cred', challenge: 'abc' });
  });

  it('includes value when the action has one', async () => {
    const calls = stubFetch({ '/api/webauthn/stepup/options': { options: { challenge: 'x' } } });
    await fingerprintFor({ entityId: 'cover.garazas', action: 'set_position', value: 40 });
    expect(calls[0]!.body).toEqual({ entityId: 'cover.garazas', action: 'set_position', value: 40 });
  });

  it('registers this phone: code → options → authenticator → verify', async () => {
    const calls = stubFetch({
      '/api/webauthn/register/options': { options: { challenge: 'reg' } },
      '/api/webauthn/register/verify': { credentials: [{ id: 'new', deviceName: 'Pixel', createdAt: 'x', lastUsedAt: null }] },
    });
    const list = await registerThisPhone(' 123456 ', 'Pixel');
    expect(calls.map((c) => c.url)).toEqual(['/api/webauthn/register/options', '/api/webauthn/register/verify']);
    expect(calls[0]!.body).toEqual({ code: '123456' });
    expect(calls[1]!.body).toEqual({ response: { id: 'new', challenge: 'reg' }, deviceName: 'Pixel' });
    expect(list[0]!.deviceName).toBe('Pixel');
  });

  it('recognises a cancelled prompt', () => {
    expect(isFingerprintCancel(Object.assign(new Error('x'), { name: 'NotAllowedError' }))).toBe(true);
    expect(isFingerprintCancel({ code: 'ERROR_CEREMONY_ABORTED' })).toBe(true);
    expect(isFingerprintCancel(new Error('boom'))).toBe(false);
  });

  it('derives a readable device name', () => {
    expect(deviceNameFromUA('Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36')).toBe('Pixel 9 Pro');
    expect(deviceNameFromUA('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36')).toBe('Android tālrunis');
    expect(deviceNameFromUA('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iPhone');
    expect(deviceNameFromUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Windows')).toBe('Windows dators');
    expect(deviceNameFromUA('')).toBe('Tālrunis');
  });
});

describe('action error handling with step-up', () => {
  it('classifies 409s by code', () => {
    expect(classifyActionError(409, 'confirmation_required', false)).toEqual({ kind: 'confirm' });
    expect(classifyActionError(409, 'stepup_enrollment_required', true)).toEqual({ kind: 'enroll' });
    expect(classifyActionError(409, 'stepup_required', false)).toEqual({ kind: 'stepup-retry' });
    expect(classifyActionError(409, 'stepup_required', true)).toEqual({ kind: 'toast', status: 409, code: 'stepup_failed' });
    expect(classifyActionError(401, 'unauthorized', false)).toEqual({ kind: 'silent' });
    expect(classifyActionError(403, 'stepup_failed', true)).toEqual({ kind: 'toast', status: 403, code: 'stepup_failed' });
  });

  it('maps step-up codes to messages', () => {
    expect(actionErrorMessage(403, 'stepup_failed')).toBe(t.ha.actionErrors.stepUpFailed);
    expect(actionErrorMessage(403, 'forbidden')).toBe(t.ha.actionErrors.forbidden);
    expect(actionErrorMessage(502)).toBe(t.ha.actionErrors.homeOffline);
  });

  it('maps enrolment errors to Latvian text', () => {
    expect(errorText(new ApiError(403, 'invalid_code'))).toBe(t.account.fingerprint.errors.invalid_code);
    expect(errorText(new ApiError(500, 'weird'))).toBe(t.account.fingerprint.errors.generic);
    expect(errorText(Object.assign(new Error(), { name: 'NotAllowedError' }))).toBe(t.ha.actionErrors.stepUpCancelled);
  });
});
