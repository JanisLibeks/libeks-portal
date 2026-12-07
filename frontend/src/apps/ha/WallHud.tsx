import type { ReactNode } from 'react';
import type { HaEntity } from '../../api/types';
import { t } from '../../i18n/lv';
import { degrees, insideAverage, parseHaTime, WEATHER_TEXT, wasteColor, whenText } from './dashboard';
import type { Parts } from './HaPage';
import { BatteryChip, CoverRowView, Forecast, GateButton, HeatGrid, LightTile, stateLabel } from './Tiles';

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
function Ring({ p }: { p: Parts }) {
  const { d } = p;
  const inside = insideAverage(d.climate);
  const outside = (d.weather?.attributes as { temperature?: number } | undefined)?.temperature;
  return (
    <HudRing d={d}>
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

export function HudRing({ d, children }: { d: Parts['d']; children: ReactNode }) {
  const lightsOn = d.lights.filter((l) => l.state === 'on').length;
  const heating = d.climate.filter((z) => z.attributes.hvac_action === 'heating').length;
  const C1 = 2 * Math.PI * 128;
  const C2 = 2 * Math.PI * 110;
  const f1 = d.lights.length ? lightsOn / d.lights.length : 0;
  const f2 = d.climate.length ? heating / d.climate.length : 0;
  return (
    <div className="relative mx-auto mb-3 size-[236px] shrink-0">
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
        <circle cx="150" cy="150" r="96" fill="rgb(6 14 22 / 0.88)" stroke="rgb(57 208 255 / 0.25)" strokeWidth="1" />
      </svg>
      {children}
      <div className="absolute inset-x-0 -bottom-4 flex justify-center gap-4 font-mono text-[10px] tracking-wider text-muted uppercase">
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
          <section className="flex flex-col gap-3 border border-accent/30 bg-surface p-3.5 hud-cut">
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
            {d.waste.map((e) => (
              <div key={e.entityId} className="flex items-center justify-between gap-3 border-b border-accent/15 pb-2 text-[15px]">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: wasteColor(e.name), boxShadow: `0 0 8px ${wasteColor(e.name)}` }} aria-hidden />
                  <span className="truncate">{e.name}</span>
                </span>
                <span className="shrink-0 font-mono text-xs tracking-wider text-accent uppercase">{whenText(parseHaTime(e.attributes.start_time), now)}</span>
              </div>
            ))}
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
        <Ring p={p} />
        {d.climate.length > 0 && (
          <section className="flex flex-col gap-2 pt-2">
            <Label>{t.ha.heat.title}</Label>
            <HeatGrid zones={d.climate} onPick={p.pickZone} columns={3} />
          </section>
        )}
        {d.covers.length > 0 && (
          <section className="flex flex-col gap-1">
            <Label>{t.ha.blinds}</Label>
            {d.covers.map((row) => (
              <CoverRowView key={row.e.entityId} row={row} busy={p.isBusy(row.e.entityId)} onAction={p.coverAction} onOpen={p.openCover} />
            ))}
          </section>
        )}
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
            <Label aside={t.ha.lightsOn(lightsOn)}>{t.ha.lights}</Label>
            <div className="grid grid-cols-2 gap-2.5">
              {d.lights.map((e) => (
                <LightTile key={e.entityId} e={e} busy={p.isBusy(e.entityId)} onTap={() => p.toggle(e)} onMore={() => p.more(e)} />
              ))}
            </div>
          </section>
        )}
        {d.gates.length > 0 && (
          <section className="flex flex-col gap-2.5 pt-1">
            <Label>{d.gates.some((g) => g.requiresConfirm && !g.requiresStepUp) ? t.ha.hud.gatesHold : t.ha.gates}</Label>
            {d.gates.map((e) => (
              <GateButton key={e.entityId} e={e} busy={p.isBusy(e.entityId)} onRun={(confirmed) => p.runGate(e, confirmed)} onHint={p.gateHint} />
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
          {[live ? t.ha.hud.online : t.ha.hud.polling, t.ha.hud.lights(lightsOn, d.lights.length)].join(' · ')}
        </span>
      </footer>
    </div>
  );
}
