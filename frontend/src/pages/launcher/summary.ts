import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import { useHaEntities } from '../../api/queries';
import type { HaEntity, Me } from '../../api/types';
import type { CarSummary } from '../../apps/car/api';
import { pcTone, STATUS_KEY, type FotoStatus, type PcTone } from '../../apps/foto/api';
import { daysUntil, dashboard, insideAverage, parseHaTime, WEATHER_TEXT } from '../../apps/ha/dashboard';

/**
 * Live one-liners for the launcher (HUD "orb"): each app's data comes from the API that app already
 * uses, and only for apps the user has. Nothing is fetched while remote access is off and the
 * device is away from home (every call would be 503 anyway).
 */

/** Libeks Budget /api/status, only the fields the launcher shows. Money is in CENTS (the budget web API). */
interface BudgetStatus {
  period: { days: number; elapsed: number };
  left: { today: number; week: number; todayInWeek?: number };
  flexMode?: string;
}

interface PendingApprovals {
  approvals: unknown[];
}

export interface LauncherSummary {
  /** remote access off and this device is not at home */
  blocked: boolean;
  ha?: {
    offline: boolean;
    lightsOn: number;
    lights: number;
    heating: number;
    zones: number;
    inside?: number;
    outside?: number;
    weather?: string;
    /** average open position of the blinds (0–100) */
    blinds?: number;
    /** next waste pick-up today / tomorrow */
    waste?: { name: string; today: boolean };
  };
  /** leftToday in euros */
  budget?: { leftToday: number; periodPct: number };
  car?: { name: string; faults: number; lastScanAt: number | null };
  /** Libeks Foto: PC on/off (admins) */
  foto?: { tone: PcTone; offlineSince: string | null; lastUploadAt: string | null };
  approvals: number;
}

const has = (me: Me, id: string) => me.apps.some((a) => a.id === id);

export function useLauncherSummary(me: Me, now: Date): LauncherSummary {
  const blocked = me.remote !== undefined && !me.remote.enabled && !me.remote.atHome;
  const ha = useHaEntities(false, !blocked && has(me, 'ha'));
  const budget = useQuery({
    queryKey: ['launcher', 'budget'],
    enabled: !blocked && has(me, 'budget'),
    queryFn: ({ signal }) => apiGet<BudgetStatus>('/budget/api/status', signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const car = useQuery({
    queryKey: ['car', 'summary'],
    enabled: !blocked && has(me, 'car'),
    queryFn: ({ signal }) => apiGet<{ cars: CarSummary[]; devices: number }>('/api/apps/car/summary', signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const foto = useQuery({
    queryKey: STATUS_KEY,
    enabled: !blocked && has(me, 'foto'),
    queryFn: ({ signal }) => apiGet<FotoStatus>('/api/apps/foto/status', signal),
    staleTime: 20_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const approvals = useQuery({
    queryKey: ['launcher', 'approvals'],
    enabled: !blocked && me.isAdmin,
    queryFn: ({ signal }) => apiGet<PendingApprovals>('/api/admin/approvals?status=pending', signal),
    refetchInterval: 30_000,
    retry: false,
  });

  const out: LauncherSummary = { blocked, approvals: approvals.data?.approvals.length ?? 0 };

  // nothing until the first answer (no '0 lights' flash)
  if (has(me, 'ha') && !blocked && (ha.data || ha.isError)) {
    const entities = ha.data?.entities ?? [];
    const d = dashboard(entities, now);
    const covers = d.covers.map((r) => r.e.attributes.current_position).filter((p): p is number => typeof p === 'number');
    const outside = (d.weather?.attributes as { temperature?: number } | undefined)?.temperature;
    const waste = d.waste.find((e) => (daysUntil(parseHaTime(e.attributes.start_time), now) ?? 9) <= 1);
    out.ha = {
      offline: ha.isError && !ha.data,
      lightsOn: d.lights.filter((l) => l.state === 'on').length,
      lights: d.lights.length,
      heating: d.climate.filter((z: HaEntity) => z.attributes.hvac_action === 'heating').length,
      zones: d.climate.length,
      inside: insideAverage(d.climate),
      outside,
      weather: d.weather ? (WEATHER_TEXT[d.weather.state] ?? d.weather.state) : undefined,
      blinds: covers.length ? Math.round(covers.reduce((a, b) => a + b, 0) / covers.length) : undefined,
      waste: waste && { name: waste.name, today: (daysUntil(parseHaTime(waste.attributes.start_time), now) ?? 1) <= 0 },
    };
  }

  if (budget.data) {
    const p = budget.data.period;
    const weekly = budget.data.flexMode === 'weekly';
    out.budget = {
      leftToday: (weekly ? (budget.data.left.todayInWeek ?? budget.data.left.week) : budget.data.left.today) / 100,
      periodPct: p.days > 0 ? Math.round((Math.min(p.elapsed, p.days) / p.days) * 100) : 0,
    };
  }

  const firstCar = car.data?.cars[0];
  if (firstCar) {
    out.car = {
      name: [firstCar.chassis, firstCar.model].filter(Boolean).join(' ') || firstCar.carId,
      faults: firstCar.openFaults.length,
      lastScanAt: firstCar.lastScan?.at ?? null,
    };
  }

  if (foto.data) {
    out.foto = { tone: pcTone(foto.data), offlineSince: foto.data.pc.offlineSince, lastUploadAt: foto.data.known?.lastUpload?.at ?? null };
  }

  return out;
}

/** Whole euros like the budget app ("25 €"), but cents below 10 € so a small amount doesn't read as 0 or 1 €. */
export const eur = (v: number) => {
  const a = Math.abs(v);
  const digits = a < 10 && a !== Math.round(a) ? 2 : 0;
  return new Intl.NumberFormat('lv-LV', { style: 'currency', currency: 'EUR', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(a);
};
