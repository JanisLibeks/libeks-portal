import type { CarSummary } from './api';

/** Android package of the Libeks Car app: the "open on phone" link starts it (Chrome on Android). */
export const CAR_APP_PACKAGE = 'eu.libeks.car';
export const OPEN_ON_PHONE_URL = `intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=${CAR_APP_PACKAGE};end`;

export function carName(c: Pick<CarSummary, 'carId' | 'chassis' | 'model' | 'year'>): string {
  const parts = [c.chassis, c.model, c.year ? String(c.year) : undefined].filter(Boolean);
  return parts.length ? parts.join(' · ') : c.carId.toUpperCase();
}

/** "225 912 km" (Latvian grouping with a thin no-break space). */
export function km(n: number | null | undefined): string {
  if (n == null) return '—';
  return `${Math.round(n).toLocaleString('lv-LV')} km`;
}

export function when(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '—';
  const days = Math.floor((now - ms) / 86_400_000);
  const date = new Date(ms).toLocaleDateString('lv-LV', { day: 'numeric', month: 'short', year: now - ms > 300 * 86_400_000 ? 'numeric' : undefined });
  if (days <= 0) return `šodien, ${new Date(ms).toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return `vakar · ${date}`;
  return `pirms ${days} d. · ${date}`;
}

export type Tone = 'ok' | 'warn' | 'bad' | 'muted';

/** Mileage verdict from the phone's analysis (ok | suspicious | tampered | unknown …). */
export function mileageTone(verdict: string | undefined): Tone {
  if (!verdict) return 'muted';
  if (/^(ok|consistent|plausible)$/i.test(verdict)) return 'ok';
  if (/tamper|mismatch|rolled|bad/i.test(verdict)) return 'bad';
  if (/suspic|warn|check/i.test(verdict)) return 'warn';
  return 'muted';
}

export function faultTone(c: Pick<CarSummary, 'lastScan'>): Tone {
  if (!c.lastScan) return 'muted';
  if (c.lastScan.activeCount > 0) return 'bad';
  if (c.lastScan.faultCount > 0) return 'warn';
  return 'ok';
}
