import { startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { apiGet, apiPost } from '../api/client';
import type { FingerprintDevice, HaActionRequest } from '../api/types';

/** The user dismissed the phone's fingerprint / screen-lock prompt (or it timed out). */
export function isFingerprintCancel(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  const code = (err as { code?: unknown } | null)?.code;
  return name === 'NotAllowedError' || name === 'AbortError' || code === 'ERROR_CEREMONY_ABORTED';
}

/**
 * Asks the phone for a fingerprint for exactly this action and returns the signed response.
 * The server binds the challenge to entity + action + value, valid for 60 s and single use.
 */
export async function fingerprintFor(
  req: Pick<HaActionRequest, 'entityId' | 'action' | 'value'> | { entityId: string; action: 'create_guest' | 'grant_car_gates' },
): Promise<unknown> {
  const body: Record<string, unknown> = { entityId: req.entityId, action: req.action };
  if ('value' in req && req.value !== undefined) body.value = req.value;
  const { options } = await apiPost<{ options: PublicKeyCredentialRequestOptionsJSON }>('/api/webauthn/stepup/options', body);
  return startAuthentication({ optionsJSON: options });
}

/** Closes an open fingerprint prompt (the pending `fingerprintFor` rejects with an AbortError). */
export const cancelFingerprint = () => WebAuthnAbortService.cancelCeremony();

export const listFingerprintDevices = (signal?: AbortSignal) =>
  apiGet<{ credentials: FingerprintDevice[] }>('/api/webauthn/credentials', signal).then((r) => r.credentials);

export const removeFingerprintDevice = (id: string) =>
  apiPost<{ credentials: FingerprintDevice[] }>(`/api/webauthn/credentials/${encodeURIComponent(id)}/delete`, {}).then(
    (r) => r.credentials,
  );

/** Step 1: a 6-digit code appears in Home Assistant's notifications. */
export const startEnrollment = () => apiPost<{ ok: true }>('/api/webauthn/enroll/start', {});

/** Steps 2+3: code → registration options → phone creates a key (fingerprint) → server stores it. */
export async function registerThisPhone(code: string, deviceName: string): Promise<FingerprintDevice[]> {
  const { options } = await apiPost<{ options: PublicKeyCredentialCreationOptionsJSON }>('/api/webauthn/register/options', {
    code: code.trim(),
  });
  const response = await startRegistration({ optionsJSON: options });
  const res = await apiPost<{ credentials: FingerprintDevice[] }>('/api/webauthn/register/verify', { response, deviceName });
  return res.credentials;
}

/** A readable default name for this device, e.g. "Android tālrunis", "iPhone", "Windows dators". */
export function deviceNameFromUA(ua: string, platform?: string): string {
  const p = (platform ?? '').toLowerCase();
  const s = ua.toLowerCase();
  const model = /android [\d.]+; ([^;)]+?)(?: build|\))/i.exec(ua)?.[1]?.trim();
  if (p === 'android' || s.includes('android')) return model && !/^(k|wv)$/i.test(model) ? model : 'Android tālrunis';
  if (s.includes('iphone')) return 'iPhone';
  if (s.includes('ipad')) return 'iPad';
  if (p === 'windows' || s.includes('windows')) return 'Windows dators';
  if (p === 'macos' || s.includes('mac os')) return 'Mac';
  if (p === 'linux' || s.includes('linux')) return 'Linux dators';
  return 'Tālrunis';
}

export function defaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Tālrunis';
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return deviceNameFromUA(navigator.userAgent, uaData?.platform);
}

/** WebAuthn needs a secure context and a platform authenticator API. */
export const fingerprintSupported = () =>
  typeof window !== 'undefined' && window.isSecureContext && typeof window.PublicKeyCredential === 'function';
