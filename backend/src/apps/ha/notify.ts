import type { HaApi } from '../../ha/client.js';
import type { NotifyOn } from '../../settings.js';

const ACTION_LABELS: Record<string, (v?: number) => string> = {
  turn_on: () => 'ieslēgt',
  turn_off: () => 'izslēgt',
  toggle: () => 'pārslēgt',
  set_brightness: (v) => `spilgtums ${v ?? '?'} %`,
  open: () => 'atvērt',
  close: () => 'aizvērt',
  stop: () => 'apturēt',
  set_position: (v) => `pozīcija ${v ?? '?'} %`,
  set_temperature: (v) => `temperatūra ${v === undefined ? '?' : String(v).replace('.', ',')} °C`,
};

export const NOTIFY_TITLE = 'Libeks portāls';

/** "ieslēgt", "pozīcija 40 %" … */
export const actionLabel = (action: string, value?: number): string => ACTION_LABELS[action]?.(value) ?? action;

/** "Jānis: Virtuve — ieslēgt" */
export function formatActionMessage(who: string, entityName: string, action: string, value?: number): string {
  return `${who}: ${entityName} — ${actionLabel(action, value)}`;
}

/** Splits 'notify.mobile_app_x' into a service call; '' → persistent notification. */
export function notifyTarget(service: string): { domain: string; service: string } {
  const s = service.trim();
  if (!s) return { domain: 'persistent_notification', service: 'create' };
  const dot = s.indexOf('.');
  return dot > 0 ? { domain: s.slice(0, dot), service: s.slice(dot + 1) } : { domain: 'notify', service: s };
}

export interface Notifier {
  /** Fire-and-forget: never throws, never blocks the action. */
  actionDone(input: { who: string; entityName: string; action: string; value?: number; secure: boolean }): void;
  /**
   * Free-form notification (guest created/revoked, approval requests). Sent regardless of
   * `notify_on` — approval requests must reach the admin. `url` makes the phone notification
   * open that page when tapped (HA companion app `clickAction` / `url`).
   */
  send?(input: { message: string; url?: string }): void;
}

export class HaNotifier implements Notifier {
  constructor(
    private readonly ha: Pick<HaApi, 'callService'>,
    private readonly service: string,
    private readonly on: NotifyOn,
    private readonly log: { warn(obj: object, msg: string): void },
  ) {}

  actionDone(input: { who: string; entityName: string; action: string; value?: number; secure: boolean }): void {
    if (this.on === 'none' || (this.on === 'secure' && !input.secure)) return;
    const target = notifyTarget(this.service);
    const message = formatActionMessage(input.who, input.entityName, input.action, input.value);
    void this.ha.callService(target.domain, target.service, { title: NOTIFY_TITLE, message }).catch((err: Error) => {
      this.log.warn({ reason: err.message, service: `${target.domain}.${target.service}` }, 'notification failed');
    });
  }

  send(input: { message: string; url?: string }): void {
    const target = notifyTarget(this.service);
    void this.ha.callService(target.domain, target.service, notifyPayload(target.domain, input)).catch((err: Error) => {
      this.log.warn({ reason: err.message, service: `${target.domain}.${target.service}` }, 'notification failed');
    });
  }
}

/** Service data for a free-form notification; the link goes into `data` for the companion app. */
export function notifyPayload(domain: string, input: { message: string; url?: string }): Record<string, unknown> {
  if (domain === 'persistent_notification' || !input.url) {
    return { title: NOTIFY_TITLE, message: input.url ? `${input.message}\n${input.url}` : input.message };
  }
  return { title: NOTIFY_TITLE, message: input.message, data: { url: input.url, clickAction: input.url } };
}

export const SILENT: Notifier = { actionDone: () => {} };
