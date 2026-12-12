import { useHaEntities } from '../../api/queries';
import { Chip, HUD, hudPanel, rgba, RingGauge } from '../../components/hud/rings';
import { ta } from '../../i18n/lv-admin';
import { useAudit, type Guest } from './api';
import { formatLv } from './guestForm';

/** HUD parts of the admin page: guest cards with a time-left ring, the compact audit feed. */

/** "2:47" (h:mm) under a day, "3 d" from two days, "12 min" under an hour. */
export function timeLeftLabel(ms: number): string {
  if (ms <= 0) return '0';
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
  return `${Math.floor(min / 1440)} d`;
}

const STATUS_COLOR: Record<Guest['status'], string> = { active: HUD.green, scheduled: HUD.violet, expired: HUD.muted, revoked: HUD.muted };

export function GuestCardHud({ guest, now, onRevoke }: { guest: Guest; now: number; onRevoke: () => void }) {
  const ents = useHaEntities();
  const names = new Map((ents.data?.entities ?? []).map((e) => [e.entityId, e]));
  const from = Date.parse(guest.validFrom);
  const until = Date.parse(guest.validUntil);
  const active = guest.status === 'active';
  const color = STATUS_COLOR[guest.status];
  const frac = active ? (until - now) / Math.max(1, until - from) : 0;
  return (
    <article className={`${hudPanel} flex items-center gap-4 p-4 sm:gap-5 sm:p-5`} style={{ borderColor: rgba(color, active ? 0.45 : 0.3) }}>
      <RingGauge size={active ? 124 : 84} frac={frac} color={color} label={`${guest.name}: ${ta.admin.guests.until} ${formatLv(guest.validUntil)}`}>
        <span>
          <span className={`block font-light tabular-nums ${active ? 'text-[26px]' : 'text-sm'}`}>
            {active ? timeLeftLabel(until - now) : new Date(guest.status === 'scheduled' ? from : until).toLocaleDateString('lv-LV', { day: 'numeric', month: 'numeric' })}
          </span>
          {active && <span className="hud-label block text-[8px] text-muted">{ta.admin.guests.leftLabel}</span>}
        </span>
      </RingGauge>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xl font-light">{guest.name}</span>
          <Chip color={color}>{ta.admin.guests.status[guest.status]}</Chip>
        </div>
        <p className="truncate font-mono text-[11px] text-muted">
          {guest.status === 'scheduled' ? `${formatLv(guest.validFrom)} → ` : `${ta.admin.guests.until} `}
          {formatLv(guest.validUntil)}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {guest.entities.map((id) => {
            const e = names.get(id);
            const secure = e?.requiresStepUp;
            const c = secure ? HUD.amber : HUD.cyan;
            return (
              <span key={id} className="inline-flex h-7 items-center rounded-full border px-2.5 text-xs" style={{ color: c, borderColor: rgba(c, 0.5) }}>
                {e?.name ?? id}
              </span>
            );
          })}
        </div>
        {guest.needsApprovalSecure && (
          <p className="flex items-center gap-2 text-[13px] text-muted">
            <span className="size-1.5 rounded-full bg-warn" aria-hidden />
            {ta.admin.guests.needsApproval}
          </p>
        )}
        {(guest.status === 'active' || guest.status === 'scheduled') && (
          <button type="button" onClick={onRevoke} className="tap mt-1 h-10 self-start rounded-full border border-danger/50 px-4 text-sm text-danger">
            {ta.admin.guests.revoke}
          </button>
        )}
      </div>
    </article>
  );
}

const resultColor = (r: string) => (r.startsWith('ok') ? HUD.green : /denied|deny|forbidden|remote_disabled/.test(r) ? HUD.red : HUD.amber);
const clock = (ts: string) => new Date(ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`).toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' });

/** Last audit entries as a terminal-like feed (right column on wide screens). */
export function AuditFeed({ limit = 8 }: { limit?: number }) {
  const q = useAudit();
  const entries = q.data?.entries.slice(0, limit) ?? [];
  return (
    <section className={`${hudPanel} px-4 py-3`} aria-labelledby="audit-feed">
      <h2 id="audit-feed" className="hud-label mb-1 text-[10px] text-accent">
        {ta.admin.tabs.audit}
      </h2>
      {entries.length === 0 && <p className="py-2 text-sm text-muted">{q.isPending ? ta.admin.loading : ta.admin.empty}</p>}
      <ul>
        {entries.map((e) => (
          <li key={e.id} className="flex items-center gap-2.5 border-t border-line/40 py-2 font-mono text-[11px] first:border-t-0">
            <span className="text-muted">{clock(e.ts)}</span>
            <span className="w-16 truncate text-text">{e.email.split('@')[0]}</span>
            <span className="min-w-0 flex-1 truncate font-sans text-[13px]">
              {e.target ?? e.app} · {e.action}
            </span>
            <span className="text-[10px] tracking-[0.08em] uppercase" style={{ color: resultColor(e.result) }}>
              {e.result.split(' ')[0]}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
