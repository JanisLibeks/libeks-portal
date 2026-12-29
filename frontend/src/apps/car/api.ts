import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost } from '../../api/client';
import { fingerprintFor } from '../../auth/fingerprint';

/** Libeks Car history synced from the phone (read-only here). See backend/src/apps/car. */

export interface CarFault {
  moduleId: string;
  code: string;
  title: string;
  original?: string;
  types?: string[];
  status: string;
  count: number;
}

export interface CarScan {
  recordId: string;
  at: number;
  modulesAnswered: number;
  modulesTotal: number;
  faultCount: number;
  activeCount: number;
}

export interface CarMileage {
  recordId: string;
  at: number;
  verdict: string;
  clusterKm: number | null;
  highestKm: number | null;
  reasons: string[];
}

export interface CarSummary {
  carId: string;
  chassis?: string;
  model?: string;
  year?: number;
  appVersion?: string;
  records: number;
  lastSyncAt: number | null;
  lastScan: CarScan | null;
  mileage: CarMileage | null;
  openFaults: CarFault[];
  /** Service book entries synced from the phone (0.28.0+). */
  bookEntries?: number;
}

export interface CarDevice {
  id: number;
  name: string;
  createdBy: string;
  createdAt: string;
  lastSeenAt: string | null;
}

const SUMMARY_KEY = ['car', 'summary'] as const;
const DEVICES_KEY = ['car', 'devices'] as const;

export const useCarSummary = () =>
  useQuery({ queryKey: SUMMARY_KEY, queryFn: ({ signal }) => apiGet<{ cars: CarSummary[]; devices: number }>('/api/apps/car/summary', signal) });

export const useCarDevices = () =>
  useQuery({ queryKey: DEVICES_KEY, queryFn: ({ signal }) => apiGet<{ devices: CarDevice[] }>('/api/apps/car/devices', signal) });

export function useCarDeviceMutations() {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['car'] });
  return {
    add: useMutation({
      mutationFn: (name: string) => apiPost<{ device: CarDevice; token: string }>('/api/apps/car/devices', { name }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: number) => apiPost<{ devices: CarDevice[] }>(`/api/apps/car/devices/${id}/delete`, {}),
      onSuccess: refresh,
    }),
  };
}

// ---- gates from Android Auto (backend/src/apps/car/gates.ts)

export type GateRule = 'near-home' | 'fingerprint';
export interface GateGrant {
  entityId: string;
  rule: GateRule;
}
export interface GateDevice {
  id: number;
  name: string;
  status: 'none' | 'pending' | 'approved';
  fingerprint: string | null;
  registeredAt: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  grants: GateGrant[];
}

/** Approves exactly the keys whose code is shown; the server asks for the admin's fingerprint. */
export async function approveGates(d: Pick<GateDevice, 'id' | 'fingerprint'>, grants: GateGrant[], sign: typeof fingerprintFor = fingerprintFor): Promise<{ grants: GateGrant[] }> {
  const url = `/api/apps/car/devices/${d.id}/gates`;
  const body = { fingerprint: d.fingerprint, grants };
  try {
    return await apiPost<{ grants: GateGrant[] }>(url, body);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 409 && err.code === 'stepup_required')) throw err;
  }
  const stepUp = await sign({ entityId: `cardevice:${d.id}`, action: 'grant_car_gates' });
  return apiPost<{ grants: GateGrant[] }>(url, { ...body, stepUp });
}

export const useCarGates = () =>
  useQuery({ queryKey: ['car', 'gates'], queryFn: ({ signal }) => apiGet<{ devices: GateDevice[]; candidates: string[] }>('/api/apps/car/gates', signal), retry: false });

export function useCarGateMutations() {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['car', 'gates'] });
  return {
    approve: useMutation({ mutationFn: (b: { device: GateDevice; grants: GateGrant[] }) => approveGates(b.device, b.grants), onSettled: refresh }),
    revoke: useMutation({ mutationFn: (id: number) => apiPost<{ ok: true }>(`/api/apps/car/devices/${id}/gates/delete`, {}), onSettled: refresh }),
  };
}

// ---- history feed (records + the service book's automatic service / coding entries)

export interface FeedItem {
  id: string;
  kind: string;
  from: 'record' | 'book';
  at: number;
  title: string;
  summary: string;
  note?: string;
  ok?: boolean;
  details?: string[];
}

export const useCarFeed = (carId: string, kind: string | null, limit: number) =>
  useQuery({
    queryKey: ['car', 'feed', carId, kind, limit],
    queryFn: ({ signal }) =>
      apiGet<{ items: FeedItem[]; more: boolean }>(`/api/apps/car/cars/${encodeURIComponent(carId)}/feed?limit=${limit}${kind ? `&kind=${encodeURIComponent(kind)}` : ''}`, signal),
    placeholderData: (prev) => prev,
  });

// ---- service book (synced from the phone, read-only)

export interface BookPart {
  name: string;
  number?: string;
  brand?: string;
  qty: number;
  price?: number;
  shop?: string;
}

export interface BookEntry {
  id: string;
  date: number;
  km: number | null;
  category: string;
  title: string;
  notes?: string;
  doneBy?: string;
  shop?: string;
  parts: BookPart[];
  labour?: number;
  partsCost: number;
  total: number;
  fixesFaults: { title: string; moduleId: string }[];
  auto: { kind: string; ok?: boolean; details: string[]; changes: { moduleId: string; keyword: string; from: string; to: string }[] } | null;
  attachments: { id: string; kind: 'photo' | 'receipt'; caption?: string; w?: number; h?: number; preview: boolean }[];
  appVersion?: string;
}

export interface BookCosts {
  currency: 'EUR';
  allTime: number;
  thisYear: number;
  perYear: { year: number; total: number }[];
  perCategory: { category: string; total: number }[];
  entriesWithCost: number;
  lastKm: number | null;
  parts: number;
  labour: number;
  other: number;
}

export interface KmPoint {
  date: number;
  km: number;
  source: 'book' | 'mileage';
  title: string;
}

export interface BookPage {
  entries: BookEntry[];
  costs: BookCosts;
  km: KmPoint[];
}

export const useCarBook = (carId: string) =>
  useQuery({ queryKey: ['car', 'book', carId], queryFn: ({ signal }) => apiGet<BookPage>(`/api/apps/car/cars/${encodeURIComponent(carId)}/book`, signal) });

/** Small preview image of a photo / receipt (the full-size file stays on the phone). */
export const bookPreviewUrl = (carId: string, entryId: string, attachmentId: string) =>
  `/api/apps/car/cars/${encodeURIComponent(carId)}/book/${encodeURIComponent(entryId)}/attachments/${encodeURIComponent(attachmentId)}`;
