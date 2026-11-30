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

/** "Jānis: Virtuve — ieslēgt" */
export function formatActionMessage(who: string, entityName: string, action: string, value?: number): string {
  const label = ACTION_LABELS[action]?.(value) ?? action;
  return `${who}: ${entityName} — ${label}`;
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
  /** Security-relevant notice (e.g. a new phone was registered); sent unless notify_on is 'none'. */
  notice?(message: string): void;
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
    const message = formatActionMessage(input.who, input.entityName, input.action, input.value);
    this.send(message);
  }

  notice(message: string): void {
    if (this.on === 'none') return;
    this.send(message);
  }

  private send(message: string): void {
    const target = notifyTarget(this.service);
    void this.ha.callService(target.domain, target.service, { title: NOTIFY_TITLE, message }).catch((err: Error) => {
      this.log.warn({ reason: err.message, service: `${target.domain}.${target.service}` }, 'notification failed');
    });
  }
}

export const SILENT: Notifier = { actionDone: () => {} };
