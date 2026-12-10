import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../../api/client';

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
}

export interface CarRecordRow {
  id: string;
  carId: string;
  kind: string;
  createdAt: number;
  title: string;
  summary: string;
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

export const useCarHistory = (carId: string) =>
  useQuery({
    queryKey: ['car', 'records', carId],
    queryFn: ({ signal }) => apiGet<{ records: CarRecordRow[] }>(`/api/apps/car/records?car=${encodeURIComponent(carId)}&limit=20`, signal),
  });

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
