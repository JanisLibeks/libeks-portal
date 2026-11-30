import { useEffect, useState } from 'react';
import type { HaEntity } from '../../api/types';
import { Icon } from '../../components/Icon';
import { t } from '../../i18n/lv';
import { hasMoreControls, tapBehavior } from './controls';
import { formatTemp, groupOf, heatSummary, isActive, tileDetail } from './format';

export function stateLabel(e: HaEntity): string {
  if (groupOf(e.domain) === 'sensor' && e.attributes.unit_of_measurement) {
    return `${e.state} ${e.attributes.unit_of_measurement}`;
  }
  return t.ha.states[e.state] ?? e.state;
}

const unavailable = (e: HaEntity) => e.state === 'unavailable' || e.state === 'unknown';

function Spinner() {
  return <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />;
}

/** Compact tile (2 per row on phones). Tap toggles or opens the control sheet; read-only tiles don't react. */
export function EntityTile({
  e,
  label,
  busy,
  onTap,
  onMore,
}: {
  e: HaEntity;
  /** shown name (e.g. without the room prefix) */
  label: string;
  busy: boolean;
  onTap: () => void;
  onMore: () => void;
}) {
  const active = isActive(e);
  const off = unavailable(e);
  const detail = tileDetail(e);
  const behavior = off ? 'none' : tapBehavior(e);
  const more = !off && hasMoreControls(e);

  return (
    <div
      className={`relative flex min-h-24 flex-col justify-between gap-2 rounded-card border p-3 transition-colors wall:min-h-[5.25rem] wall:p-2.5 ${
        active ? 'border-accent/40 bg-accent-soft' : 'border-line bg-surface'
      } ${off ? 'opacity-50' : ''} ${behavior !== 'none' ? 'tap' : ''}`}
      aria-busy={busy}
    >
      {behavior !== 'none' && (
        <button
          type="button"
          onClick={onTap}
          aria-label={`${e.name}: ${stateLabel(e)}`}
          aria-pressed={behavior === 'toggle' ? e.state === 'on' : undefined}
          className="absolute inset-0 rounded-card outline-offset-2"
        />
      )}
      <span
        className={`pointer-events-none relative grid size-8 place-items-center rounded-xl ${active ? 'bg-accent text-bg' : 'bg-surface-2 text-muted'}`}
      >
        {busy ? <Spinner /> : <Icon name={groupOf(e.domain)} className="size-[18px]" />}
      </span>
      {more && (
        <button
          type="button"
          onClick={onMore}
          aria-label={`${t.ha.moreControls}: ${e.name}`}
          className="absolute top-1 right-1 z-10 grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2"
        >
          <Icon name="more" className="size-5" strokeWidth={3} />
        </button>
      )}
      <div className="pointer-events-none relative min-w-0">
        <p className="line-clamp-2 text-[15px] leading-snug font-medium wall:text-sm">{label}</p>
        <p className={`truncate text-[13px] tabular-nums ${active ? 'text-accent' : 'text-muted'}`}>
          {stateLabel(e)}
          {detail && <span className="text-muted"> · {detail}</span>}
        </p>
      </div>
    </div>
  );
}

/** Gate / garage / door: a larger tile with a gate icon; a lock marks the fingerprint. */
export function GateTile({ e, busy, onTap }: { e: HaEntity; busy: boolean; onTap: () => void }) {
  const off = unavailable(e);
  const canTap = !off && tapBehavior(e) !== 'none';
  // Gate relays are pulses: their on/off state means nothing, so show what tapping does instead
  const sub = off ? stateLabel(e) : e.domain === 'cover' ? stateLabel(e) : t.ha.gateHint;
  const open = e.domain === 'cover' && ['open', 'opening'].includes(e.state);

  return (
    <button
      type="button"
      disabled={!canTap}
      onClick={onTap}
      aria-busy={busy}
      className={`tap flex min-h-16 w-full items-center gap-3 rounded-card border px-3.5 py-3 text-left disabled:opacity-50 ${
        open ? 'border-warn/50 bg-warn/10' : 'border-line bg-surface'
      }`}
    >
      <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${open ? 'bg-warn text-bg' : 'bg-surface-2 text-accent'}`}>
        {busy ? <Spinner /> : <Icon name="gate" className="size-5" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{e.name}</span>
        <span className={`block truncate text-[13px] ${open ? 'text-warn' : 'text-muted'}`}>{sub}</span>
      </span>
      {e.requiresStepUp && (
        <>
          <Icon name="lock" className="size-4 shrink-0 text-muted" />
          <span className="sr-only">{t.ha.withFingerprint}</span>
        </>
      )}
    </button>
  );
}

/** One card for all heating zones (up to ~10); tapping opens the zone list. */
export function HeatCard({ zones, onOpen }: { zones: HaEntity[]; onOpen: () => void }) {
  const { range, heating } = heatSummary(zones);
  const parts = [t.ha.heat.zones(zones.length), range, heating > 0 ? t.ha.heat.heating(heating) : undefined].filter(Boolean);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${t.ha.heat.title}: ${parts.join(', ')}`}
      className={`tap flex min-h-16 w-full items-center gap-3 rounded-card border px-3.5 py-3 text-left ${
        heating > 0 ? 'border-warn/40 bg-warn/10' : 'border-line bg-surface'
      }`}
    >
      <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${heating > 0 ? 'bg-warn text-bg' : 'bg-surface-2 text-muted'}`}>
        <Icon name="flame" className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{t.ha.heat.title}</span>
        <span className="block truncate text-[13px] text-muted tabular-nums">{parts.join(' · ')}</span>
      </span>
      <Icon name="chevron" className="size-5 shrink-0 text-muted" />
    </button>
  );
}

/** Zone list inside the heating sheet; a row opens that zone's controls. */
export function HeatList({ zones, onPick }: { zones: HaEntity[]; onPick: (e: HaEntity) => void }) {
  return (
    <ul className="-mx-1 divide-y divide-line">
      {zones.map((z) => {
        const heating = z.attributes.hvac_action === 'heating';
        const cur = formatTemp(z.attributes.current_temperature);
        const target = formatTemp(z.attributes.temperature);
        return (
          <li key={z.entityId}>
            <button
              type="button"
              onClick={() => onPick(z)}
              disabled={unavailable(z)}
              className="tap flex min-h-14 w-full items-center gap-3 rounded-xl px-1 text-left disabled:opacity-50"
            >
              <Icon name="flame" className={`size-5 shrink-0 ${heating ? 'text-warn' : 'text-muted'}`} />
              <span className="min-w-0 flex-1 truncate font-medium">{z.name}</span>
              <span className="text-right tabular-nums">
                <span className="block text-base font-semibold">{cur ?? stateLabel(z)}</span>
                {target && <span className="block text-xs text-muted">→ {target}</span>}
              </span>
              <Icon name="chevron" className="size-4 shrink-0 text-muted" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Big clock + date, shown only on the wall display. */
export function WallClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="hidden wall:block">
      <p className="text-6xl font-semibold tracking-tight tabular-nums">
        {now.toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' })}
      </p>
      <p className="mt-1 text-muted first-letter:uppercase">
        {now.toLocaleDateString('lv-LV', { weekday: 'long', day: 'numeric', month: 'long' })}
      </p>
    </div>
  );
}
