import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../../api/client';

/** Foto: Libeks Foto (Immich on the home PC), admins only. See backend/src/apps/foto and docs/api.md. */

export interface PcState {
  online: boolean | null;
  checkedAt: string | null;
  lastSeenAt: string | null;
  offlineSince: string | null;
}

export interface FotoConfigured {
  immich: boolean;
  apiKey: boolean;
  devices: boolean;
  groupSync: boolean;
  wake: boolean;
}

export interface FotoStatus {
  configured: FotoConfigured;
  pc: PcState;
  known: {
    at: string;
    version: string | null;
    photos: number | null;
    videos: number | null;
    lastUpload: { at: string; file: string } | null;
    sessions: { deviceType: string | null; deviceOS: string | null; lastActiveAt: string }[];
  } | null;
  devices: number;
  publicUrl: string;
}

export interface FotoDevice {
  id: number;
  name: string;
  clientId: string;
  createdAt: string;
  createdBy: string;
  expiresAt: string | null;
  lastSeenRemoteAt: string | null;
}

export interface FotoDevices {
  configured: FotoConfigured;
  devices: FotoDevice[];
  sessions: { deviceType: string | null; deviceOS: string | null; lastActiveAt: string }[];
  lastUpload: { at: string; file: string } | null;
  knownAt: string | null;
}

export interface FotoSetup {
  device: { id: number; name: string; createdAt: string; expiresAt: string | null };
  setup: { serverUrl: string; localUrl: string | null; headers: { name: string; value: string }[] };
  warning?: string;
}

export interface FotoAlbums {
  online: boolean;
  at: string | null;
  albums: { id: string; name: string; count: number; url: string }[];
}

export const STATUS_KEY = ['foto', 'status'] as const;
const DEVICES_KEY = ['foto', 'devices'] as const;

export function useFotoStatus(enabled = true) {
  return useQuery({
    queryKey: STATUS_KEY,
    enabled,
    queryFn: ({ signal }) => apiGet<FotoStatus>('/api/apps/foto/status', signal),
    refetchInterval: 60_000,
    staleTime: 20_000,
  });
}

export function useFotoDevices() {
  return useQuery({ queryKey: DEVICES_KEY, queryFn: ({ signal }) => apiGet<FotoDevices>('/api/apps/foto/devices', signal) });
}

export function useFotoAlbums(enabled: boolean) {
  return useQuery({ queryKey: ['foto', 'albums'], enabled, queryFn: ({ signal }) => apiGet<FotoAlbums>('/api/apps/foto/albums', signal) });
}

export function useFotoMutations() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: DEVICES_KEY });
    void qc.invalidateQueries({ queryKey: STATUS_KEY });
  };
  const add = useMutation({ mutationFn: (name: string) => apiPost<FotoSetup>('/api/apps/foto/devices', { name }), onSettled: refresh });
  const revoke = useMutation({ mutationFn: (id: number) => apiPost<{ ok: true }>(`/api/apps/foto/devices/${id}/delete`, {}), onSettled: refresh });
  const wake = useMutation({ mutationFn: () => apiPost<{ ok: true }>('/api/apps/foto/wake', {}) });
  return { add, revoke, wake };
}

// ---------- pure helpers (tested) ----------

/** Same rule as the backend (DEVICE_NAME). */
export const DEVICE_NAME = /^[\p{L}\p{N} ._'-]{1,40}$/u;

const pad = (n: number) => String(n).padStart(2, '0');

/** "pirms 5 min", "pirms 3 h", "vakar 21:05", "24.12. 21:05", "24.12.2025." */
export function when(iso: string | null | undefined, now: Date): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const ms = now.getTime() - d.getTime();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (ms < 60_000 && ms > -60_000) return 'tikko';
  if (ms > 0 && ms < 3_600_000) return `pirms ${Math.round(ms / 60_000)} min`;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= startToday && ms > 0) return `šodien ${hm}`;
  if (d.getTime() >= startToday - 86_400_000 && ms > 0) return `vakar ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}. ${hm}`;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}.`;
}

export type PcTone = 'on' | 'off' | 'unset' | 'unknown';

/** What the tile / page shows first. */
export function pcTone(s: Pick<FotoStatus, 'configured' | 'pc'> | undefined): PcTone {
  if (!s) return 'unknown';
  if (!s.configured.immich) return 'unset';
  if (s.pc.online === true) return 'on';
  if (s.pc.online === false) return 'off';
  return 'unknown';
}

export const nf = (n: number | null | undefined) => (typeof n === 'number' ? new Intl.NumberFormat('lv-LV').format(n) : '—');
