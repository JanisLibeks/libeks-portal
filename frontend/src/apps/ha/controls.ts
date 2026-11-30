import type { HaActionRequest, HaEntity } from '../../api/types';
import { t } from '../../i18n/lv';

export const TEMP_MIN = 5;
export const TEMP_MAX = 30;
export const TEMP_STEP = 0.5;

export const clampTemp = (v: number) => Math.min(TEMP_MAX, Math.max(TEMP_MIN, Math.round(v / TEMP_STEP) * TEMP_STEP));
export const stepTemp = (v: number, dir: 1 | -1) => clampTemp(v + dir * TEMP_STEP);
export const clampPct = (v: number, min = 0) => Math.min(100, Math.max(min, Math.round(v)));

/** HA brightness 0–255 ↔ percent */
export const pctToBrightness = (pct: number) => Math.round((clampPct(pct, 1) / 100) * 255);
export const brightnessToPct = (b: number | undefined) => (typeof b === 'number' ? clampPct((b / 255) * 100, 1) : 100);

export type SheetKind = 'light' | 'cover' | 'climate';

/** Which bottom sheet (if any) shows the full controls of an entity. */
export function sheetKind(e: HaEntity): SheetKind | null {
  if (e.controls.length === 0) return null;
  if (e.domain === 'cover') return 'cover';
  if (e.domain === 'climate') return 'climate';
  if (e.domain === 'light' && e.controls.includes('set_brightness')) return 'light';
  return null;
}

export type TapBehavior = 'toggle' | 'sheet' | 'none';

/** What tapping the tile does: toggle on/off directly, open the sheet, or nothing (read-only). */
export function tapBehavior(e: HaEntity): TapBehavior {
  if (e.controls.includes('toggle')) return 'toggle';
  if (sheetKind(e)) return 'sheet';
  return 'none';
}

/** Toggle tiles that also have more controls get a separate "⋯" button. */
export const hasMoreControls = (e: HaEntity) => tapBehavior(e) === 'toggle' && sheetKind(e) !== null;

/** Best guess of the entity right after an action, shown until Home Assistant confirms. */
export function optimisticEntity(e: HaEntity, req: HaActionRequest): HaEntity {
  const attributes = { ...e.attributes };
  let state = e.state;
  switch (req.action) {
    case 'toggle':
      state = e.state === 'on' ? 'off' : 'on';
      break;
    case 'turn_on':
      state = 'on';
      break;
    case 'turn_off':
      state = 'off';
      break;
    case 'set_brightness':
      if (typeof req.value === 'number') {
        state = 'on';
        attributes.brightness = pctToBrightness(req.value);
      }
      break;
    case 'open':
      state = 'opening';
      break;
    case 'close':
      state = 'closing';
      break;
    case 'set_position':
      if (typeof req.value === 'number') attributes.current_position = clampPct(req.value);
      break;
    case 'set_temperature':
      if (typeof req.value === 'number') attributes.temperature = clampTemp(req.value);
      break;
    case 'stop':
      break;
  }
  return { ...e, state, attributes };
}

export type ActionFailure =
  | { kind: 'confirm' }
  | { kind: 'stepup-retry' }
  | { kind: 'enroll' }
  | { kind: 'silent' }
  | { kind: 'toast'; status?: number; code?: string };

/** How the UI reacts to a failed action. */
export function classifyActionError(status: number | undefined, code: string | undefined, stepUpAlreadyTried: boolean): ActionFailure {
  if (status === 401) return { kind: 'silent' }; // page reloads for a new login
  if (status === 409 && code === 'stepup_enrollment_required') return { kind: 'enroll' };
  if (status === 409 && code === 'stepup_required') return stepUpAlreadyTried ? { kind: 'toast', status, code: 'stepup_failed' } : { kind: 'stepup-retry' };
  if (status === 409) return { kind: 'confirm' };
  return { kind: 'toast', status, code };
}

/** Replace one entity in a list (by id). */
export const replaceEntity = (list: HaEntity[], next: HaEntity) =>
  list.map((x) => (x.entityId === next.entityId ? next : x));

/** Human description of an action for the confirmation dialog, e.g. "atvērt" / "iestatīt 40 %". */
export function actionLabel(e: HaEntity, req: HaActionRequest): string {
  const a = t.ha.actions;
  switch (req.action) {
    case 'toggle':
      return e.state === 'on' ? a.turn_off : a.turn_on;
    case 'set_brightness':
      return a.set_brightness(req.value ?? 0);
    case 'set_position':
      return a.set_position(req.value ?? 0);
    case 'set_temperature':
      return a.set_temperature((req.value ?? 0).toLocaleString('lv-LV', { maximumFractionDigits: 1 }));
    default:
      return a[req.action];
  }
}

/** Toast text for a failed action (by HTTP status and, where it matters, the error code). */
export function actionErrorMessage(status: number | undefined, code?: string): string {
  if (code === 'stepup_failed') return t.ha.actionErrors.stepUpFailed;
  if (code === 'stepup_enrollment_required') return t.ha.actionErrors.stepUpEnroll;
  switch (status) {
    case 400:
      return t.ha.actionErrors.invalid;
    case 403:
      return t.ha.actionErrors.forbidden;
    case 429:
      return t.ha.actionErrors.rateLimited;
    case 502:
      return t.ha.actionErrors.homeOffline;
    case 503:
      return t.ha.actionErrors.remoteDisabled;
    default:
      return t.ha.actionErrors.generic;
  }
}
