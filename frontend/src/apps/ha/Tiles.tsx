import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import type { HaAction, HaEntity } from '../../api/types';
import { Icon } from '../../components/Icon';
import { t } from '../../i18n/lv';
import { useTheme } from '../../theme/theme';
import { hasMoreControls } from './controls';
import {
  batteryName,
  batteryTone,
  degrees,
  gateIcon,
  isCoverGroup,
  lightIcon,
  parseHaTime,
  WEATHER_TEXT,
  wasteColor,
  wasteShort,
  weatherIcon,
  weekdayShort,
  whenText,
  daysUntil,
  type CoverRow,
} from './dashboard';
import { formatTemp, groupOf } from './format';

export function stateLabel(e: HaEntity): string {
  if (groupOf(e.domain) === 'sensor' && e.attributes.unit_of_measurement) {
    return `${e.state} ${e.attributes.unit_of_measurement}`;
  }
  return t.ha.states[e.state] ?? e.state;
}

export const unavailable = (e: HaEntity) => e.state === 'unavailable' || e.state === 'unknown';

function Spinner({ className = 'size-4' }: { className?: string }) {
  return <span className={`${className} animate-spin rounded-full border-2 border-current border-t-transparent`} aria-hidden />;
}

/** Ticks every 15 s (clock, "rīt"/"šodien"). */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Section: plain on the phone, a card on the wall display (design concept C). */
export function Section({
  title,
  aside,
  children,
  className = '',
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`flex flex-col gap-2.5 wall:rounded-panel wall:border wall:border-line wall:bg-surface wall:p-4 ${className}`}>
      <h2 className="flex items-baseline justify-between gap-3 px-0.5 text-xs font-semibold tracking-wider text-muted uppercase hud:hud-label">
        <span>{title}</span>
        {aside && <span className="truncate font-medium tracking-normal normal-case hud:font-sans hud:text-xs">{aside}</span>}
      </h2>
      {children}
    </section>
  );
}

// ---- header: clock, weather ---------------------------------------------------------------

export function Clock({ now }: { now: Date }) {
  return (
    <div>
      <p className="text-[44px] leading-none font-bold tracking-tight tabular-nums wall:text-[84px]">
        {now.toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' })}
      </p>
      <p className="mt-1.5 text-sm text-muted first-letter:uppercase wall:mt-2.5 wall:text-lg">
        {now.toLocaleDateString('lv-LV', { weekday: 'long', day: 'numeric', month: 'long' })}
      </p>
    </div>
  );
}

export function WeatherNow({ e }: { e: HaEntity }) {
  const temp = (e.attributes as { temperature?: number }).temperature;
  return (
    <div className="flex items-center gap-2 text-right wall:gap-3 wall:text-left">
      <Icon name={weatherIcon(e.state)} className="size-7 text-muted wall:size-11" strokeWidth={1.6} />
      <div>
        <p className="text-xl font-semibold tabular-nums wall:text-3xl wall:font-bold">{degrees(temp)}</p>
        <p className="text-xs text-muted wall:text-[13px]">{WEATHER_TEXT[e.state] ?? e.state}</p>
      </div>
    </div>
  );
}

interface ForecastDay {
  datetime: string;
  condition?: string;
  temperature?: number;
  templow?: number;
}

/** 5-day forecast (wall display only; fetched every 30 min). */
export function Forecast({ entityId }: { entityId: string }) {
  const q = useQuery({
    queryKey: ['ha', 'forecast', entityId],
    queryFn: ({ signal }) => apiGet<{ forecast: ForecastDay[] }>(`/api/apps/ha/forecast/${encodeURIComponent(entityId)}`, signal),
    staleTime: 30 * 60_000,
    refetchInterval: 30 * 60_000,
  });
  const days = (q.data?.forecast ?? []).slice(0, 5);
  if (days.length === 0) return null;
  return (
    <div className="grid grid-cols-5 gap-1 text-center">
      {days.map((d) => (
        <div key={d.datetime} className="flex flex-col gap-1 rounded-xl bg-surface-2 py-2">
          <span className="text-xs text-muted">{weekdayShort(new Date(d.datetime))}</span>
          <span className="text-[15px] font-semibold tabular-nums">{degrees(d.temperature)}</span>
          <span className="text-xs text-muted tabular-nums">{degrees(d.templow)}</span>
        </div>
      ))}
    </div>
  );
}

const TONE: Record<string, string> = { danger: 'bg-danger', warn: 'bg-warn', ok: 'bg-ok' };

export function BatteryChip({ e }: { e: HaEntity }) {
  const pct = Number(e.state);
  const ok = Number.isFinite(pct);
  return (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[13px] hud:rounded-none wall:h-auto wall:border-0 wall:bg-transparent wall:px-0 wall:text-sm">
      <span className={`size-2 rounded-full ${ok ? TONE[batteryTone(pct)] : 'bg-muted'}`} aria-hidden />
      {batteryName(e.name)} · {ok ? `${pct} %` : stateLabel(e)}
    </span>
  );
}

export function WasteChip({ e, now }: { e: HaEntity; now: Date }) {
  const when = parseHaTime(e.attributes.start_time);
  const n = daysUntil(when, now);
  if (n === undefined || n > 1) return null;
  return (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[13px] hud:rounded-none">
      <span className="size-2 rounded-full" style={{ background: wasteColor(e.name) }} aria-hidden />
      {n <= 0 ? 'Šodien' : 'Rīt'}: {wasteShort(e.name).toLocaleLowerCase('lv')}
    </span>
  );
}

export function WasteList({ items, now }: { items: HaEntity[]; now: Date }) {
  return (
    <ul className="flex flex-col gap-2 wall:gap-2.5">
      {items.map((e) => (
        <li
          key={e.entityId}
          className="flex min-h-[52px] items-center gap-2.5 rounded-2xl border border-line bg-surface px-3.5 wall:min-h-0 wall:border-0 wall:bg-transparent wall:px-0.5"
        >
          <span className="size-3 shrink-0 rounded-full" style={{ background: wasteColor(e.name) }} aria-hidden />
          <span className="flex-1 truncate text-[15px]">{e.name}</span>
          <span className="text-sm text-muted">{whenText(parseHaTime(e.attributes.start_time), now)}</span>
        </li>
      ))}
    </ul>
  );
}

// ---- lights -------------------------------------------------------------------------------

/** Light tile; amber when on (design). Tap toggles; "⋯" opens brightness. */
export function LightTile({ e, busy, onTap, onMore }: { e: HaEntity; busy: boolean; onTap: () => void; onMore: () => void }) {
  const on = e.state === 'on';
  const off = unavailable(e);
  const can = !off && e.controls.length > 0;
  const more = !off && hasMoreControls(e);
  const pct = on && typeof e.attributes.brightness === 'number' ? Math.round((e.attributes.brightness / 255) * 100) : undefined;
  return (
    <div
      className={`relative flex min-h-24 flex-col justify-between gap-2.5 rounded-2xl border p-3.5 transition-colors wall:min-h-16 wall:flex-row wall:items-center wall:justify-start wall:gap-3 wall:p-3 hud:min-h-16 hud:justify-center hud:px-3 hud:py-2.5 ${
        on
          ? 'border-[#6b5320] bg-[#2a2213] hud:border-accent/60 hud:bg-accent/12 hud:shadow-[inset_0_0_18px_rgb(57_208_255/0.12)]'
          : 'border-line bg-surface wall:bg-surface-2 hud:border-[rgb(127_157_176/0.25)]'
      } ${off ? 'opacity-50' : ''} ${can ? 'tap' : ''}`}
      aria-busy={busy}
    >
      {can && (
        <button
          type="button"
          onClick={onTap}
          aria-label={`${e.name}: ${stateLabel(e)}`}
          aria-pressed={on}
          className="absolute inset-0 rounded-2xl outline-offset-2"
        />
      )}
      <span
        className={`pointer-events-none relative grid size-9 shrink-0 place-items-center rounded-xl ${busy ? '' : 'hud:hidden'} ${on ? 'bg-warn text-[#1a1306] hud:bg-transparent hud:text-accent hud:[filter:drop-shadow(0_0_6px_rgb(57_208_255/0.8))]' : 'bg-surface-2 text-muted wall:bg-surface hud:bg-transparent'}`}
      >
        {busy ? <Spinner /> : <Icon name={lightIcon(e.name)} className="size-5" />}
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
      <span className="pointer-events-none relative min-w-0">
        <span className="line-clamp-2 block text-[15px] leading-tight font-semibold [overflow-wrap:anywhere] hud:pr-6 hud:font-normal hud:[overflow-wrap:normal] hud:wall:text-base">{e.name}</span>
        <span className={`block truncate text-[13px] hud:mt-0.5 hud:font-mono hud:text-[10px] hud:tracking-[0.12em] hud:uppercase ${on ? 'text-[#f5c56a] hud:text-accent' : 'text-muted'}`}>
          {stateLabel(e)}
          {pct !== undefined && ` · ${pct} %`}
        </span>
      </span>
    </div>
  );
}

// ---- blinds -------------------------------------------------------------------------------

const ROUND_BTN =
  'tap grid size-11 shrink-0 place-items-center rounded-xl bg-surface-2 text-text active:bg-line disabled:opacity-40 wall:size-12 wall:rounded-btn wall:bg-surface-2';

/** One blind row: name + state, (wall: position bar), ▲ ■ ▼. Tapping the name opens the sheet. */
export function CoverRowView({
  row,
  busy,
  onAction,
  onOpen,
}: {
  row: CoverRow;
  busy: boolean;
  onAction: (e: HaEntity, action: HaAction) => void;
  onOpen: (row: CoverRow) => void;
}) {
  const { e, children } = row;
  const off = unavailable(e);
  const pos = e.attributes.current_position;
  const has = (a: HaAction) => !off && e.controls.includes(a);
  const sub = children.length > 0
    ? `${t.ha.blindsGroup(children.length)} ›`
    : [isCoverGroup(e) ? t.ha.group : undefined, stateLabel(e), typeof pos === 'number' && !isCoverGroup(e) ? `${pos} %` : undefined]
        .filter(Boolean)
        .join(' · ');
  return (
    <div className="flex min-h-16 items-center gap-2 rounded-2xl border border-line bg-surface py-2 pr-2 pl-3.5 wall:min-h-14 wall:border-0 wall:bg-transparent wall:p-0">
      <button type="button" onClick={() => onOpen(row)} className="tap min-w-0 flex-1 py-1 text-left">
        <span className="block truncate text-[15px] font-semibold">{e.name}</span>
        <span className="block truncate text-[13px] text-muted">{busy ? '…' : sub}</span>
      </button>
      {typeof pos === 'number' && (
        <span className="hidden h-1.5 w-28 shrink-0 overflow-hidden rounded-full bg-surface-2 wall:block" aria-hidden>
          <span className="block h-full rounded-full bg-accent" style={{ width: `${pos}%` }} />
        </span>
      )}
      <button type="button" aria-label={`${t.ha.open}: ${e.name}`} disabled={!has('open') || busy} onClick={() => onAction(e, 'open')} className={ROUND_BTN}>
        <Icon name="up" className="size-5" strokeWidth={2} />
      </button>
      <button type="button" aria-label={`${t.ha.stop}: ${e.name}`} disabled={!has('stop') || busy} onClick={() => onAction(e, 'stop')} className={ROUND_BTN}>
        <Icon name="stop" className="size-[18px]" strokeWidth={2} />
      </button>
      <button type="button" aria-label={`${t.ha.shut}: ${e.name}`} disabled={!has('close') || busy} onClick={() => onAction(e, 'close')} className={ROUND_BTN}>
        <Icon name="down" className="size-5" strokeWidth={2} />
      </button>
    </div>
  );
}

// ---- heating ------------------------------------------------------------------------------

const isHeating = (z: HaEntity) => z.attributes.hvac_action === 'heating';

export function heatAside(zones: HaEntity[]): string | undefined {
  const temps = zones.map((z) => z.attributes.current_temperature).filter((v): v is number => typeof v === 'number');
  const heating = zones.filter(isHeating).length;
  const avg = temps.length ? `vid. ${degrees(temps.reduce((a, b) => a + b, 0) / temps.length)}` : undefined;
  return [heating > 0 ? t.ha.heat.heating(heating) : undefined, avg].filter(Boolean).join(' · ') || undefined;
}

/** Phone: one card for all zones (opens the zone list). */
export function HeatCard({ zones, onOpen }: { zones: HaEntity[]; onOpen: () => void }) {
  const heating = zones.some(isHeating);
  const aside = heatAside(zones);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`tap flex min-h-[76px] w-full items-center gap-3 rounded-2xl border px-3.5 py-3 text-left ${
        heating ? 'border-[#7a3a1c] bg-surface shadow-[0_0_18px_2px_rgba(255,90,0,0.35)]' : 'border-line bg-surface'
      }`}
    >
      <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${heating ? 'bg-[#ff7a3d] text-[#1a0c04]' : 'bg-surface-2 text-muted'}`}>
        <Icon name="flame" className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">
          {t.ha.heat.title} · {t.ha.heat.zones(zones.length)}
        </span>
        {aside && <span className={`block truncate text-[13px] ${heating ? 'text-[#ff9a66]' : 'text-muted'}`}>{aside}</span>}
      </span>
      <Icon name="chevron" className="size-5 shrink-0 text-muted" />
    </button>
  );
}

/** Wall: every zone visible (2 columns); tap opens that zone's controls. Also used in the phone sheet. */
export function HeatGrid({ zones, onPick, columns = 2 }: { zones: HaEntity[]; onPick: (e: HaEntity) => void; columns?: 1 | 2 | 3 }) {
  return (
    <div className={`grid gap-2 ${columns === 3 ? 'grid-cols-3' : columns === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
      {zones.map((z) => (
        <button
          key={z.entityId}
          type="button"
          onClick={() => onPick(z)}
          disabled={unavailable(z)}
          className={`tap flex min-h-[52px] items-center gap-2 rounded-btn border bg-surface-2 px-3 py-1.5 text-left disabled:opacity-50 hud:min-h-11 hud:py-1 ${
            isHeating(z) ? 'border-[#7a3a1c] shadow-[0_0_14px_1px_rgba(255,90,0,0.3)]' : 'border-line'
          }`}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs text-muted">{z.name}</span>
            <span className="text-[17px] font-bold tabular-nums">{degrees(z.attributes.current_temperature)}</span>{' '}
            {typeof z.attributes.temperature === 'number' && (
              <span className="text-xs text-muted tabular-nums">→ {formatTemp(z.attributes.temperature)?.replace(' °C', '°')}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

// ---- gates --------------------------------------------------------------------------------

const HOLD_MS = 900;

/**
 * Gate button. Phone: round icon, tap (fingerprint). Wall: big button; where the backend wants a
 * confirmation (wall display, guests), HOLD for ~1 s instead of a dialog — the hold is the confirmation.
 */
export function GateButton({
  e,
  busy,
  onRun,
  onHint,
  wide = false,
  round = false,
}: {
  e: HaEntity;
  busy: boolean;
  /** confirmed = the user held the button */
  onRun: (confirmed: boolean) => void;
  onHint: () => void;
  wide?: boolean;
  /** HUD wall ("orb"): pill button with the icon in a circle */
  round?: boolean;
}) {
  const off = unavailable(e) || e.controls.length === 0;
  const hold = e.requiresConfirm && !e.requiresStepUp;
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const fired = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  const start = () => {
    if (!hold || off || busy) return;
    fired.current = false;
    setHolding(true);
    timer.current = setTimeout(() => {
      fired.current = true;
      setHolding(false);
      onRun(true);
    }, HOLD_MS);
  };
  const end = () => {
    if (!hold) return;
    clearTimeout(timer.current);
    if (holding && !fired.current) onHint();
    setHolding(false);
  };
  /** finger moved away / the page started scrolling (touch-pan-y): drop the hold quietly, no hint */
  const abort = () => {
    clearTimeout(timer.current);
    setHolding(false);
  };
  const hud = useTheme() === 'hud';
  const sub = e.domain === 'cover' ? stateLabel(e) : hold ? t.ha.gateHold : e.requiresStepUp ? t.ha.withFingerprint : t.ha.gateHint;

  return (
    <button
      type="button"
      disabled={off}
      aria-busy={busy}
      aria-label={`${e.name}: ${sub}`}
      onPointerDown={start}
      onPointerUp={end}
      onPointerLeave={abort}
      onPointerCancel={abort}
      onContextMenu={(ev) => hold && ev.preventDefault()}
      onClick={(ev) => {
        // hold buttons act on the hold; a keyboard "click" (detail 0) goes through the dialog
        if (!hold || ev.detail === 0) onRun(false);
      }}
      className={
        hud
          ? `tap relative flex min-h-[52px] touch-pan-y [-webkit-touch-callout:none] items-center gap-3 overflow-hidden border border-warn/50 bg-warn/6 px-3.5 text-left select-none disabled:opacity-50 wall:min-h-16 wall:px-4 ${wide ? 'col-span-full' : ''} ${round ? 'rounded-full wall:pl-2' : ''}`
          : `tap relative flex touch-pan-y [-webkit-touch-callout:none] flex-col items-center justify-center gap-2.5 overflow-hidden rounded-tile border border-line bg-surface px-2 py-4 select-none disabled:opacity-50 wall:h-24 wall:flex-col wall:gap-2 wall:bg-surface-2 wall:py-0 ${
              wide ? 'col-span-full' : ''
            }`
      }
    >
      {hold && (
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 bg-accent/25"
          style={{ width: holding ? '100%' : '0%', transition: holding ? `width ${HOLD_MS}ms linear` : 'width 150ms' }}
        />
      )}
      {hud ? (
        <>
          <span
            className={`relative grid shrink-0 place-items-center text-warn ${round ? 'size-12 rounded-full border border-warn/50 bg-warn/10 shadow-[0_0_12px_rgb(255_179_71/0.25)]' : 'size-[22px]'}`}
          >
            {busy ? <Spinner className="size-5" /> : <Icon name={gateIcon(e)} className="size-[22px]" strokeWidth={1.6} />}
          </span>
          <span className="relative min-w-0 flex-1 text-[15px] wall:text-[17px]">
            <span className="block truncate">{e.name}</span>
            <span className="block truncate font-mono text-[10px] tracking-[0.12em] text-muted uppercase">{e.domain === 'cover' ? stateLabel(e) : hold ? t.ha.gateHold : t.ha.gateHint}</span>
          </span>
          {e.requiresStepUp && (
            <span className="relative flex shrink-0 items-center gap-1.5 font-mono text-[10px] tracking-[0.12em] text-warn uppercase">
              <Icon name="fingerprint" className="size-[18px]" strokeWidth={1.6} />
              {t.ha.fingerprintTag}
            </span>
          )}
        </>
      ) : (
        <>
          <span className="relative grid size-16 place-items-center rounded-full bg-surface-2 shadow-[inset_0_0_0_3px_var(--color-line)] wall:size-auto wall:bg-transparent wall:shadow-none">
            {busy ? <Spinner className="size-6" /> : <Icon name={gateIcon(e)} className="size-[30px] wall:size-[34px]" strokeWidth={1.6} />}
          </span>
          <span className="relative text-sm font-semibold wall:text-[15px]">{e.name}</span>
          <span className="relative -mt-1.5 text-xs text-muted wall:hidden">{sub}</span>
        </>
      )}
    </button>
  );
}

/** Rows inside a blind group's sheet. */
export function CoverChildren({
  rows,
  busyIds,
  onAction,
  onOpen,
}: {
  rows: HaEntity[];
  busyIds: (id: string) => boolean;
  onAction: (e: HaEntity, action: HaAction) => void;
  onOpen: (row: CoverRow) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {rows.map((c) => (
        <CoverRowView key={c.entityId} row={{ e: c, children: [] }} busy={busyIds(c.entityId)} onAction={onAction} onOpen={onOpen} />
      ))}
    </div>
  );
}
