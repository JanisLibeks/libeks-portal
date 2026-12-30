import type { HaApi } from '../../ha/client.js';
import type { NotifyFrom, NotifyOn } from '../../settings.js';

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

export const actionLabel = (action: string, value?: number): string => ACTION_LABELS[action]?.(value) ?? action;

export function formatActionMessage(who: string, entityName: string, action: string, value?: number): string {
  return `${who}: ${entityName} — ${actionLabel(action, value)}`;
}

export function notifyTarget(service: string): { domain: string; service: string } {
  const s = service.trim();
  if (!s) return { domain: 'persistent_notification', service: 'create' };
  const dot = s.indexOf('.');
  return dot > 0 ? { domain: s.slice(0, dot), service: s.slice(dot + 1) } : { domain: 'notify', service: s };
}

export type ActorKind = 'admin' | 'user' | 'guest' | 'kiosk';

export interface ActionNotice {
  who: string;
  entityName: string;
  action: string;
  value?: number;
  secure: boolean;
  by?: ActorKind;
}

export function fromAllowed(from: NotifyFrom, by: ActorKind = 'guest'): boolean {
  if (from === 'everyone') return true;
  if (from === 'others') return by !== 'admin';
  return by === 'guest';
}

export interface Notifier {
  actionDone(input: ActionNotice): void;
  notice?(message: string): void;
  send?(input: { message: string; url?: string }): void;
}

export class HaNotifier implements Notifier {
  constructor(
    private readonly ha: Pick<HaApi, 'callService'>,
    private readonly service: string,
    private readonly on: NotifyOn,
    private readonly log: { warn(obj: object, msg: string): void },
    private readonly from: NotifyFrom = 'everyone',
  ) {}

  actionDone(input: ActionNotice): void {
    if (this.on === 'none' || (this.on === 'secure' && !input.secure)) return;
    if (!fromAllowed(this.from, input.by)) return;
    const message = formatActionMessage(input.who, input.entityName, input.action, input.value);
    this.send({ message });
  }

  notice(message: string): void {
    if (this.on === 'none') return;
    this.send({ message });
  }

  send(input: { message: string; url?: string }): void {
    const target = notifyTarget(this.service);
    void this.ha.callService(target.domain, target.service, notifyPayload(target.domain, input)).catch((err: Error) => {
      this.log.warn({ reason: err.message, service: `${target.domain}.${target.service}` }, 'notification failed');
    });
  }
}

export function notifyPayload(domain: string, input: { message: string; url?: string }): Record<string, unknown> {
  if (domain === 'persistent_notification' || !input.url) {
    return { title: NOTIFY_TITLE, message: input.url ? `${input.message}\n${input.url}` : input.message };
  }
  return { title: NOTIFY_TITLE, message: input.message, data: { url: input.url, clickAction: input.url } };
}

export const SILENT: Notifier = { actionDone: () => {} };
