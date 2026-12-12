import { type CSSProperties, type ReactNode, useEffect } from 'react';
import type { HaAction, HaEntity } from '../../api/types';
import { Icon } from '../../components/Icon';
import { t } from '../../i18n/lv';
import { hasMoreControls } from './controls';
import { type CoverRow, daysUntil, degrees, insideAverage, isCoverGroup, lightIcon, parseHaTime, WEATHER_TEXT, wasteColor, whenText } from './dashboard';
import { formatTemp } from './format';
import type { Parts } from './HaPage';
import { BatteryChip, Forecast, GateButton, stateLabel, unavailable } from './Tiles';

const isHeating = (z: HaEntity) => z.attributes.hvac_action === 'heating';

/** HUD section title: small mono label (+ optional right-hand text). */
function Label({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <h2 className="hud-label flex items-baseline justify-between gap-3 text-[11px] text-muted">
      <span>{children}</span>
      {aside && <span className="truncate font-sans text-xs tracking-normal normal-case">{aside}</span>}
    </h2>
  );
}

const time = (d: Date) => d.toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' });

/** The most recently changed controllable device (bottom status bar). */
export function lastChange(entities: HaEntity[]): HaEntity | undefined {
  return entities
    .filter((e) => e.controls.length > 0 || e.secure)
    .reduce<HaEntity | undefined>((best, e) => (!best || e.lastChanged > best.lastChanged ? e : best), undefined);
}

/**
 * Centre ring: outer arc = share of lights on, inner amber arc = share of heating zones that are
 * heating (design "Gala-Siena", rings as in "Gala-Parskats"). The wall shows the inside temperature
 * in the middle; the phone puts the voice button there.
 */
function Ring({ p, className, legend, segments }: { p: Parts; className?: string; legend?: boolean; segments?: boolean }) {
  const { d } = p;
  const inside = insideAverage(d.climate);
  const outside = (d.weather?.attributes as { temperature?: number } | undefined)?.temperature;
  return (
    <HudRing d={d} className={className} legend={legend} segments={segments}>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
        <span className="hud-label text-muted">{t.ha.hud.inside}</span>
        <span className="hud-glow text-[54px] leading-none font-extralight text-[#eafaff] tabular-nums">{degrees(inside)}</span>
        {outside !== undefined && (
          <span className="text-[13px] text-[#9fc4d6]">
            {t.ha.hud.outside} {degrees(outside)}
          </span>
        )}
      </div>
    </HudRing>
  );
}

export function HudRing({
  d,
  children,
  className = 'mx-auto size-[236px]',
  legend = true,
  segments = false,
}: {
  d: Parts['d'];
  children: ReactNode;
  className?: string;
  legend?: boolean;
  /** draw one heating arc per zone instead of the single "share heating" arc */
  segments?: boolean;
}) {
  const lightsOn = d.lights.filter((l) => l.state === 'on').length;
  const heating = d.climate.filter(isHeating).length;
  /** Heating anywhere: the core glows red (static glow, no animation: cheap on the wall Pi). */
  const hot = heating > 0;
  const C1 = 2 * Math.PI * 128;
  const C2 = 2 * Math.PI * 110;
  const f1 = d.lights.length ? lightsOn / d.lights.length : 0;
  const f2 = d.climate.length ? heating / d.climate.length : 0;
  return (
    <div className={`relative mb-3 shrink-0 ${className}`}>
      {hot && (
        <div
          className="absolute inset-[17%] rounded-full shadow-[0_0_38px_10px_rgb(255_64_40/0.5),inset_0_0_30px_4px_rgb(255_64_40/0.35)]"
          aria-hidden
        />
      )}
      <svg viewBox="0 0 300 300" className="absolute inset-0 size-full" aria-hidden>
        <g className="hud-spin">
          <circle cx="150" cy="150" r="144" fill="none" stroke="rgb(57 208 255 / 0.35)" strokeWidth="1" strokeDasharray="2 7" />
        </g>
        <g className="hud-spin-r">
          <circle cx="150" cy="150" r="137" fill="none" stroke="rgb(57 208 255 / 0.16)" strokeWidth="4" strokeDasharray="30 12 5 12" />
        </g>
        <circle cx="150" cy="150" r="128" fill="none" stroke="rgb(57 208 255 / 0.10)" strokeWidth="10" />
        <circle
          cx="150"
          cy="150"
          r="128"
          fill="none"
          stroke="#39d0ff"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${Math.max(0.001, f1 * C1)} ${C1}`}
          transform="rotate(-90 150 150)"
          style={{ filter: 'drop-shadow(0 0 6px rgb(57 208 255 / 0.8))', transition: 'stroke-dasharray 600ms ease' }}
        />
        {segments ? (
          // Dial: one arc per heating zone (red = heating now), same order as the labels around it.
          d.climate.map((z, i) => {
            const n = d.climate.length;
            const gap = n > 1 ? 10 : 0;
            const len = C2 / n - gap;
            return (
              <circle
                key={z.entityId}
                cx="150"
                cy="150"
                r="110"
                fill="none"
                stroke={isHeating(z) ? '#ff5a3c' : 'rgb(255 179 71 / 0.22)'}
                strokeWidth={isHeating(z) ? 6 : 4}
                strokeDasharray={`${len} ${C2 - len}`}
                strokeDashoffset={-(i * C2) / n - gap / 2}
                transform="rotate(-90 150 150)"
                style={isHeating(z) ? { filter: 'drop-shadow(0 0 5px rgb(255 90 60 / 0.9))' } : undefined}
              />
            );
          })
        ) : (
          <>
            <circle cx="150" cy="150" r="110" fill="none" stroke="rgb(255 179 71 / 0.12)" strokeWidth="3" />
            <circle
              cx="150"
              cy="150"
              r="110"
              fill="none"
              stroke="#ffb347"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={`${Math.max(0.001, f2 * C2)} ${C2}`}
              transform="rotate(-90 150 150)"
              style={{ transition: 'stroke-dasharray 600ms ease' }}
            />
          </>
        )}
        <circle cx="150" cy="150" r="96" fill="rgb(6 14 22 / 0.88)" stroke={hot ? 'rgb(255 90 60 / 0.75)' : 'rgb(57 208 255 / 0.25)'} strokeWidth={hot ? 2 : 1} />
      </svg>
      {children}
      <div className={`absolute inset-x-0 -bottom-4 flex justify-center gap-4 font-mono text-[10px] tracking-wider text-muted uppercase ${legend ? '' : 'hidden'}`}>
        <span className="flex items-center gap-1.5">
          <span className="h-[3px] w-3.5 bg-accent" />
          {t.ha.hud.lights(lightsOn, d.lights.length)}
        </span>
        {d.climate.length > 0 && (
          <span className="flex items-center gap-1.5">
            <span className="h-[3px] w-3.5 bg-warn" />
            {t.ha.hud.heating(heating, d.climate.length)}
          </span>
        )}
      </div>
    </div>
  );
}

const CARD_BTN =
  'tap grid size-11 shrink-0 place-items-center rounded-full border border-accent/25 bg-surface-2 text-text active:border-accent active:bg-line disabled:opacity-40';

/** Compact blind card for a 2-column grid: name + state, ▲ ■ ▼. Tapping the name opens the sheet. */
function BlindCard({ row, p, stacked = false }: { row: CoverRow; p: Parts; stacked?: boolean }) {
  const { e, children } = row;
  const busy = p.isBusy(e.entityId);
  const has = (a: HaAction) => !unavailable(e) && e.controls.includes(a);
  const sub = children.length > 0 ? `${t.ha.blindsGroup(children.length)} ›` : isCoverGroup(e) ? `${t.ha.group} · ${stateLabel(e)}` : stateLabel(e);
  const btn = (a: HaAction, icon: 'up' | 'stop' | 'down', label: string) => (
    <button type="button" aria-label={`${label}: ${e.name}`} disabled={!has(a) || busy} onClick={() => p.coverAction(e, a)} className={CARD_BTN}>
      <Icon name={icon} className="size-[18px]" strokeWidth={2} />
    </button>
  );
  if (stacked) {
    // phone: two cards side by side are too narrow for name + three buttons in one row
    return (
      <div className="flex flex-col gap-2 rounded-[24px] border border-accent/20 bg-surface p-2.5">
        <button type="button" onClick={() => p.openCover(row)} className="tap min-h-11 min-w-0 px-1.5 text-left">
          <span className="block truncate text-[14px] leading-tight font-semibold">{e.name}</span>
          <span className="block truncate text-[12px] text-muted">{busy ? '…' : sub}</span>
        </button>
        <div className="flex justify-between">
          {btn('open', 'up', t.ha.open)}
          {btn('stop', 'stop', t.ha.stop)}
          {btn('close', 'down', t.ha.shut)}
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1 rounded-full border border-accent/15 bg-surface py-1 pr-1 pl-4">
      <button type="button" onClick={() => p.openCover(row)} className="tap min-w-0 flex-1 text-left">
        <span className="line-clamp-2 block text-[14px] leading-tight font-semibold">{e.name}</span>
        <span className="block truncate text-[12px] text-muted">{busy ? '…' : sub}</span>
      </button>
      {btn('open', 'up', t.ha.open)}
      {btn('stop', 'stop', t.ha.stop)}
      {btn('close', 'down', t.ha.shut)}
    </div>
  );
}

export function BlindsGrid({ p, stacked = false }: { p: Parts; stacked?: boolean }) {
  if (p.d.covers.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <Label>{t.ha.blinds}</Label>
      <div className="grid grid-cols-2 gap-2">
        {p.d.covers.map((row) => (
          <BlindCard key={row.e.entityId} row={row} p={p} stacked={stacked} />
        ))}
      </div>
    </section>
  );
}

/** One heating zone as a chip (name, now → target); red edge while heating. */
function ZoneChip({ z, p, align = 'left', compact = false }: { z: HaEntity; p: Parts; align?: 'left' | 'right' | 'center'; compact?: boolean }) {
  const hot = isHeating(z);
  const target = typeof z.attributes.temperature === 'number' ? formatTemp(z.attributes.temperature)?.replace(' °C', '°') : undefined;
  if (compact) {
    // Many zones (up to 10): name above, current temperature below; the sheet has the rest.
    return (
      <button
        type="button"
        onClick={() => p.pickZone(z)}
        disabled={unavailable(z)}
        className={`tap flex min-h-11 w-full flex-col justify-center rounded-full border bg-surface-2 px-3.5 py-0.5 disabled:opacity-50 ${align === 'right' ? 'items-end text-right' : 'items-start text-left'} ${
          hot ? 'border-[#ff5a3c]/70 shadow-[0_0_12px_1px_rgb(255_64_40/0.35)]' : 'border-line'
        }`}
      >
        <span className={`max-w-full truncate text-[11px] leading-tight ${hot ? 'text-[#ff9a80]' : 'text-muted'}`}>{z.name}</span>
        <span className="text-[15px] leading-tight font-bold tabular-nums">{degrees(z.attributes.current_temperature)}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => p.pickZone(z)}
      disabled={unavailable(z)}
      className={`tap flex min-h-11 flex-col justify-center rounded-full border bg-surface-2 px-4 py-1 disabled:opacity-50 ${
        align === 'right' ? 'items-end text-right' : align === 'center' ? 'items-center text-center' : 'items-start text-left'
      } ${hot ? 'border-[#ff5a3c]/70 shadow-[0_0_14px_1px_rgb(255_64_40/0.35)]' : 'border-line'}`}
    >
      <span className={`max-w-full truncate text-xs ${hot ? 'text-[#ff9a80]' : 'text-muted'}`}>{z.name}</span>
      <span className="whitespace-nowrap">
        <span className="text-[17px] font-bold tabular-nums">{degrees(z.attributes.current_temperature)}</span>
        {target && <span className="text-xs text-muted tabular-nums"> → {target}</span>}
      </span>
    </button>
  );
}

/** Light as a pill with a round icon that glows when on; tap toggles, ⋯ opens brightness. */
function WallLight({ e, p }: { e: HaEntity; p: Parts }) {
  const on = e.state === 'on';
  const off = unavailable(e);
  const busy = p.isBusy(e.entityId);
  const can = !off && e.controls.length > 0;
  const more = !off && hasMoreControls(e);
  const pct = on && typeof e.attributes.brightness === 'number' ? Math.round((e.attributes.brightness / 255) * 100) : undefined;
  return (
    <div
      className={`relative flex min-h-16 items-center gap-2.5 rounded-full border py-2 pr-2.5 pl-2 ${
        on ? 'border-accent/60 bg-accent/12 shadow-[inset_0_0_18px_rgb(57_208_255/0.12)]' : 'border-[rgb(127_157_176/0.25)] bg-surface-2'
      } ${off ? 'opacity-50' : ''}`}
      aria-busy={busy}
    >
      {can && (
        <button
          type="button"
          onClick={() => p.toggle(e)}
          aria-label={`${e.name}: ${stateLabel(e)}`}
          aria-pressed={on}
          className="tap absolute inset-0 rounded-full outline-offset-2"
        />
      )}
      {more ? (
        // Dimmable: the round icon carries a brightness arc and opens the brightness popup.
        <button
          type="button"
          onClick={() => p.more(e)}
          aria-label={`${t.ha.moreControls}: ${e.name}`}
          className={`tap relative z-10 grid size-11 shrink-0 place-items-center rounded-full ${on ? 'bg-accent/20 text-accent shadow-[0_0_14px_rgb(57_208_255/0.55)]' : 'bg-surface text-muted'}`}
        >
          <svg viewBox="0 0 44 44" className="absolute inset-0 size-full -rotate-90" aria-hidden>
            <circle cx="22" cy="22" r="20" fill="none" stroke="rgb(57 208 255 / 0.25)" strokeWidth="2.5" />
            {pct !== undefined && (
              <circle cx="22" cy="22" r="20" fill="none" stroke="#39d0ff" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${(pct / 100) * 125.66} 125.66`} />
            )}
          </svg>
          <Icon name={lightIcon(e.name)} className="size-5" />
        </button>
      ) : (
        <span
          className={`pointer-events-none relative grid size-10 shrink-0 place-items-center rounded-full border ${
            on ? 'border-accent/70 bg-accent/20 text-accent shadow-[0_0_14px_rgb(57_208_255/0.55)]' : 'border-line bg-surface text-muted'
          }`}
        >
          <Icon name={lightIcon(e.name)} className="size-5" />
        </span>
      )}
      <span className="pointer-events-none relative min-w-0 flex-1">
        <span className="line-clamp-2 block text-[14px] leading-tight">{e.name}</span>
        <span className={`block truncate font-mono text-[10px] tracking-[0.12em] uppercase ${on ? 'text-accent' : 'text-muted'}`}>
          {busy ? '…' : pct !== undefined ? `${pct} %` : stateLabel(e)}
        </span>
      </span>
    </div>
  );
}

/**
 * Dial: the heating ring is split into one arc per zone (red while heating); each zone's label sits
 * next to its arc. Blinds as a 2-column grid.
 */
function CentreDial({ p }: { p: Parts }) {
  const { d } = p;
  const n = d.climate.length;
  const R = 168; // label distance from the centre, px
  if (n > 4) {
    // Many zones (up to ~10): compact labels in two columns beside the ring, in arc order:
    // arcs run clockwise from the top, so the right column goes top→bottom, the left bottom→top.
    const k = Math.ceil(n / 2);
    const right = d.climate.slice(0, k);
    const left = d.climate.slice(k).reverse();
    return (
      <>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 pt-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            {left.map((z) => (
              <ZoneChip key={z.entityId} z={z} p={p} align="right" compact />
            ))}
          </div>
          <Ring p={p} className="size-[236px] !mb-0" legend={false} segments />
          <div className="flex min-w-0 flex-col gap-1.5">
            {right.map((z) => (
              <ZoneChip key={z.entityId} z={z} p={p} compact />
            ))}
          </div>
        </div>
        <BlindsGrid p={p} />
      </>
    );
  }
  return (
    <>
      <div className="relative mx-auto h-[392px] w-full max-w-[560px] shrink-0 overflow-hidden">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
          <Ring p={p} className="size-[280px] !mb-0" legend={false} segments />
        </div>
        {d.climate.map((z, i) => {
          const deg = -90 + ((i + 0.5) * 360) / n;
          const rad = (deg * Math.PI) / 180;
          const x = Math.cos(rad) * R;
          const y = Math.sin(rad) * R;
          // Labels beside the ring hug the column edge; labels above/below are centred on their arc.
          const side = Math.abs(x) < 40 ? 'center' : x > 0 ? 'right' : 'left';
          const pos: CSSProperties =
            side === 'center'
              ? { left: `calc(50% + ${x}px)`, transform: 'translate(-50%, -50%)' }
              : side === 'right'
                ? { right: 0, transform: 'translateY(-50%)' }
                : { left: 0, transform: 'translateY(-50%)' };
          return (
            <div key={z.entityId} className="absolute w-[128px]" style={{ ...pos, top: `calc(50% + ${y}px)` }}>
              <ZoneChip z={z} p={p} align={side === 'center' ? 'center' : side === 'right' ? 'left' : 'right'} />
            </div>
          );
        })}
      </div>
      <BlindsGrid p={p} />
    </>
  );
}

/**
 * Wall display in the HUD theme (design "Gala-Siena", 1280×800): clock/weather/waste | ring, heating,
 * blinds | lights + gates, with a status bar at the bottom. Same controls as the classic wall layout.
 */
export function WallHud({ p, notices, kiosk, live, entities }: { p: Parts; notices: ReactNode; kiosk: boolean; live: boolean; entities: HaEntity[] }) {
  const { d, now } = p;
  const col = 'flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto';
  const last = lastChange(entities);
  const lightsOn = d.lights.filter((l) => l.state === 'on').length;
  const weather = d.weather;
  const inside = insideAverage(d.climate);
  // Rounded look ("orb", index.css) for the wall and its sheets while this layout is shown.
  useEffect(() => {
    document.documentElement.classList.add('orb');
    return () => document.documentElement.classList.remove('orb');
  }, []);
  return (
    <div
      className={`grid grid-cols-[330px_minmax(0,1fr)_330px] grid-rows-[minmax(0,1fr)_auto] gap-x-6 gap-y-3 ${kiosk ? 'h-[calc(100dvh-3.5rem)]' : 'h-[calc(100dvh-6rem)]'} 2xl:grid-cols-[380px_minmax(0,1fr)_400px]`}
    >
      <div className={col}>
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-xs tracking-[0.33em] text-accent">{t.ha.hudBrand}</span>
          <span className="hud-glow text-[84px] leading-none font-extralight tabular-nums">{time(now)}</span>
          <span className="text-lg text-[#9fc4d6] first-letter:uppercase">
            {now.toLocaleDateString('lv-LV', { weekday: 'long', day: 'numeric', month: 'long' })}
          </span>
        </div>
        {weather && (
          <section className="flex flex-col gap-3 rounded-[28px] border border-accent/30 bg-surface p-4">
            <div className="flex items-center gap-4">
              <span className="text-[52px] leading-none font-extralight tabular-nums">{degrees((weather.attributes as { temperature?: number }).temperature)}</span>
              <div className="flex flex-col gap-1 text-sm text-[#9fc4d6]">
                <span className="text-text">{WEATHER_TEXT[weather.state] ?? weather.state}</span>
                {inside !== undefined && (
                  <span>
                    {t.ha.hud.insideShort} {degrees(inside)}
                  </span>
                )}
              </div>
            </div>
            <Forecast entityId={weather.entityId} />
          </section>
        )}
        {d.waste.length > 0 && (
          <section className="flex flex-col gap-2">
            <Label>{t.ha.waste}</Label>
            {d.waste.map((e) => {
              const when = parseHaTime(e.attributes.start_time);
              const color = wasteColor(e.name);
              // Pick-up today or soon ("šodien" / "rīt"): the row glows in the bin's colour.
              const days = daysUntil(when, now);
              const soon = days !== undefined && days <= 1;
              return (
                <div
                  key={e.entityId}
                  className={`flex items-center justify-between gap-3 text-[15px] ${soon ? 'rounded-full border px-3.5 py-2' : 'border-b border-accent/15 pb-2'}`}
                  style={soon ? { borderColor: color, background: `color-mix(in srgb, ${color} 22%, transparent)`, boxShadow: `0 0 22px 3px color-mix(in srgb, ${color} 60%, transparent)` } : undefined}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 8px ${color}` }} aria-hidden />
                    <span className={`truncate ${soon ? 'font-semibold' : ''}`}>{e.name}</span>
                  </span>
                  <span className={`shrink-0 font-mono text-xs tracking-wider uppercase ${soon ? 'font-bold' : 'text-accent'}`} style={soon ? { color } : undefined}>
                    {whenText(when, now)}
                  </span>
                </div>
              );
            })}
          </section>
        )}
        {d.batteries.length > 0 && (
          <section className="flex flex-col gap-2">
            <Label>{t.ha.phones}</Label>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {d.batteries.map((e) => (
                <BatteryChip key={e.entityId} e={e} />
              ))}
            </div>
          </section>
        )}
      </div>

      <div className={col}>
        {notices}
        <CentreDial p={p} />
        {d.other.length > 0 && (
          <section className="flex flex-col gap-1">
            <Label>{t.ha.other}</Label>
            {d.other.map((e) => (
              <div key={e.entityId} className="flex justify-between gap-3 border-b border-accent/15 py-1.5 text-sm">
                <span className="truncate">{e.name}</span>
                <span className="font-mono text-xs text-muted">{stateLabel(e)}</span>
              </div>
            ))}
          </section>
        )}
      </div>

      <div className={col}>
        {d.lights.length > 0 && (
          <section className="flex flex-col gap-2.5">
            <Label>
              {t.ha.lights} <span className="text-accent">{lightsOn}/{d.lights.length}</span>
            </Label>
            <div className="grid grid-cols-2 gap-2.5">
              {d.lights.map((e) => (
                <WallLight key={e.entityId} e={e} p={p} />
              ))}
            </div>
          </section>
        )}
        {d.gates.length > 0 && (
          <section className="flex flex-col gap-2.5 pt-1">
            <Label>{d.gates.some((g) => g.requiresConfirm && !g.requiresStepUp) ? t.ha.hud.gatesHold : t.ha.gates}</Label>
            {d.gates.map((e) => (
              <GateButton key={e.entityId} e={e} busy={p.isBusy(e.entityId)} onRun={(confirmed) => p.runGate(e, confirmed)} onHint={p.gateHint} round />
            ))}
          </section>
        )}
      </div>

      <footer className="col-span-3 flex items-center gap-4 border-t border-accent/30 pt-2.5 text-[15px] text-[#9fc4d6]">
        <span
          className={`size-2 shrink-0 rounded-full ${live ? 'bg-ok shadow-[0_0_8px_var(--color-ok)]' : 'bg-muted'}`}
          role="status"
          aria-label={live ? t.ha.live : t.ha.polling}
        />
        {last && (
          <span className="min-w-0 truncate">
            {t.ha.hud.lastChange}: <span className="text-text">{last.name} — {stateLabel(last).toLocaleLowerCase('lv')}</span> · {time(new Date(last.lastChanged))}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono text-xs tracking-wider text-muted uppercase">
          {live ? t.ha.hud.online : t.ha.hud.polling}
        </span>
      </footer>
    </div>
  );
}
