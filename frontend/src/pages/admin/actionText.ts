import { t } from '../../i18n/lv';

/** "atvērt", "iestatīt pozīciju 40 %" — for approval cards. */
export function approvalActionText(action: string, value: number | null): string {
  const a = t.ha.actions;
  switch (action) {
    case 'set_brightness':
      return a.set_brightness(value ?? 0);
    case 'set_position':
      return a.set_position(value ?? 0);
    case 'set_temperature':
      return a.set_temperature((value ?? 0).toLocaleString('lv-LV', { maximumFractionDigits: 1 }));
    default: {
      const label = (a as Record<string, unknown>)[action];
      return typeof label === 'string' ? label : action;
    }
  }
}
