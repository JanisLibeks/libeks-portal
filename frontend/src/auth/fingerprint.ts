import { startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { apiGet, apiPost } from '../api/client';
import type { FingerprintDevice, HaActionRequest } from '../api/types';

export function isFingerprintCancel(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  const code = (err as { code?: unknown } | null)?.code;
  return name === 'NotAllowedError' || name === 'AbortError' || code === 'ERROR_CEREMONY_ABORTED';
}

export async function fingerprintFor(
  req: Pick<HaActionRequest, 'entityId' | 'action' | 'value'> | { entityId: string; action: 'create_guest' },
): Promise<unknown> {
  const body: Record<string, unknown> = { entityId: req.entityId, action: req.action };
  if ('value' in req && req.value !== undefined) body.value = req.value;
  const { options } = await apiPost<{ options: PublicKeyCredentialRequestOptionsJSON }>('/api/webauthn/stepup/options', body);
  return startAuthentication({ optionsJSON: options });
}

export const cancelFingerprint = () => WebAuthnAbortService.cancelCeremony();

export const listFingerprintDevices = (signal?: AbortSignal) =>
  apiGet<{ credentials: FingerprintDevice[] }>('/api/webauthn/credentials', signal).then((r) => r.credentials);

export const removeFingerprintDevice = (id: string) =>
  apiPost<{ credentials: FingerprintDevice[] }>(`/api/webauthn/credentials/${encodeURIComponent(id)}/delete`, {}).then(
    (r) => r.credentials,
  );

export const startEnrollment = () => apiPost<{ ok: true }>('/api/webauthn/enroll/start', {});

export async function registerThisPhone(code: string, deviceName: string): Promise<FingerprintDevice[]> {
  const { options } = await apiPost<{ options: PublicKeyCredentialCreationOptionsJSON }>('/api/webauthn/register/options', {
    code: code.trim(),
  });
  const response = await startRegistration({ optionsJSON: options });
  const res = await apiPost<{ credentials: FingerprintDevice[] }>('/api/webauthn/register/verify', { response, deviceName });
  return res.credentials;
}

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

export const fingerprintSupported = () =>
  typeof window !== 'undefined' && window.isSecureContext && typeof window.PublicKeyCredential === 'function';
