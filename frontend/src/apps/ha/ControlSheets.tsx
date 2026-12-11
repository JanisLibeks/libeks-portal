import { useEffect, useRef, useState } from 'react';
import type { HaAction, HaActionRequest, HaEntity } from '../../api/types';
import { Icon } from '../../components/Icon';
import { t } from '../../i18n/lv';
import { brightnessToPct, clampPct, clampTemp, stepTemp, TEMP_MAX, TEMP_MIN } from './controls';
import { formatTemp } from './format';

type Send = (req: Omit<HaActionRequest, 'entityId'>) => void;

/** Slider that shows its value while dragging and sends only when released. */
function CommitSlider({
  label,
  value,
  min,
  max,
  onCommit,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (v: number) => void;
  disabled?: boolean;
}) {
  const [local, setLocal] = useState(value);
  const dragging = useRef(false);

  // Follow Home Assistant's value unless the user is dragging
  useEffect(() => {
    if (!dragging.current) setLocal(value);
  }, [value]);

  const commit = () => {
    if (!dragging.current) return;
    dragging.current = false;
    if (local !== value) onCommit(local);
  };

  return (
    <label className="block">
      <span className="mb-2 flex items-baseline justify-between text-sm">
        <span className="text-muted">{label}</span>
        <span className="text-base font-semibold tabular-nums">{local} %</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={local}
        disabled={disabled}
        onPointerDown={() => (dragging.current = true)}
        onKeyDown={() => (dragging.current = true)}
        onChange={(ev) => {
          dragging.current = true;
          setLocal(clampPct(Number(ev.target.value), min));
        }}
        onPointerUp={commit}
        onTouchEnd={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="h-11 w-full cursor-pointer accent-accent"
      />
    </label>
  );
}

const BIG_BUTTON =
  'tap flex h-16 flex-col items-center justify-center gap-1 rounded-2xl border border-line bg-surface-2 text-sm font-medium active:border-accent disabled:opacity-50';

export function LightControls({ e, send, busy }: { e: HaEntity; send: Send; busy: boolean }) {
  const on = e.state === 'on';
  return (
    <div className="space-y-5">
      <button
        type="button"
        disabled={busy}
        onClick={() => send({ action: on ? 'turn_off' : 'turn_on' })}
        className={`tap flex h-16 w-full items-center justify-center gap-2 rounded-2xl text-base font-semibold disabled:opacity-60 ${
          on ? 'bg-accent text-bg' : 'border border-line bg-surface-2'
        }`}
      >
        <Icon name="power" className="size-5" />
        {on ? t.ha.off : t.ha.on}
      </button>
      {e.controls.includes('set_brightness') && (
        <CommitSlider
          label={t.ha.brightness}
          value={on ? brightnessToPct(e.attributes.brightness) : 0}
          min={1}
          max={100}
          disabled={busy}
          onCommit={(v) => send({ action: 'set_brightness', value: v })}
        />
      )}
    </div>
  );
}

export function CoverControls({ e, send, busy }: { e: HaEntity; send: Send; busy: boolean }) {
  const has = (a: HaAction) => e.controls.includes(a);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-2.5">
        {has('open') && (
          <button type="button" disabled={busy} className={BIG_BUTTON} onClick={() => send({ action: 'open' })}>
            <Icon name="up" className="size-5" />
            {t.ha.open}
          </button>
        )}
        {has('stop') && (
          <button type="button" disabled={busy} className={BIG_BUTTON} onClick={() => send({ action: 'stop' })}>
            <Icon name="stop" className="size-5" />
            {t.ha.stop}
          </button>
        )}
        {has('close') && (
          <button type="button" disabled={busy} className={BIG_BUTTON} onClick={() => send({ action: 'close' })}>
            <Icon name="down" className="size-5" />
            {t.ha.shut}
          </button>
        )}
      </div>
      {has('set_position') && typeof e.attributes.current_position === 'number' && (
        <CommitSlider
          label={t.ha.position}
          value={e.attributes.current_position}
          min={0}
          max={100}
          disabled={busy}
          onCommit={(v) => send({ action: 'set_position', value: v })}
        />
      )}
    </div>
  );
}

const TEMP_DEBOUNCE_MS = 600;

// ---- round thermostat (HUD wall) ---------------------------------------------------------

const DIAL_START = 135; // degrees, 0 = 3 o'clock, clockwise; the gap is at the bottom
const DIAL_SWEEP = 270;
const dialAngle = (temp: number) => DIAL_START + ((Math.min(TEMP_MAX, Math.max(TEMP_MIN, temp)) - TEMP_MIN) / (TEMP_MAX - TEMP_MIN)) * DIAL_SWEEP;
const polar = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return { x: 150 + r * Math.cos(a), y: 150 + r * Math.sin(a) };
};
function arcPath(r: number, from: number, to: number): string {
  const a = polar(r, from);
  const b = polar(r, to);
  return `M ${a.x} ${a.y} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${b.x} ${b.y}`;
}

/**
 * Round thermostat: the arc runs from TEMP_MIN to TEMP_MAX, filled up to the target (red while
 * heating), a dot marks the current temperature; − / + are round buttons in the dial's gap.
 */
function ThermostatDial({
  target,
  current,
  heating,
  canSet,
  busy,
  onStep,
}: {
  target: number;
  current: number | undefined;
  heating: boolean;
  canSet: boolean;
  busy: boolean;
  onStep: (dir: 1 | -1) => void;
}) {
  const end = DIAL_START + DIAL_SWEEP;
  const tgt = dialAngle(target);
  const knob = polar(118, tgt);
  const cur = current === undefined ? undefined : polar(118, dialAngle(current));
  const fill = heating ? '#ff5a3c' : '#39d0ff';
  const ticks = Array.from({ length: TEMP_MAX - TEMP_MIN + 1 }, (_, i) => TEMP_MIN + i);
  const btn =
    'tap grid size-16 shrink-0 place-items-center rounded-full border border-accent/40 bg-surface-2 text-text shadow-[0_0_14px_rgb(57_208_255/0.18)] active:border-accent disabled:opacity-40';
  return (
    <div className="flex items-center justify-center gap-3 pb-1">
      <button type="button" aria-label={t.ha.cooler} disabled={busy || !canSet} onClick={() => onStep(-1)} className={btn}>
        <Icon name="minus" className="size-6" />
      </button>
    <div className="relative size-[260px] shrink-0">
      {heating && <div className="absolute inset-[24%] rounded-full shadow-[0_0_44px_12px_rgb(255_64_40/0.45)]" aria-hidden />}
      <svg viewBox="0 0 300 300" className="absolute inset-0 size-full" aria-hidden>
        {ticks.map((v) => {
          const major = v % 5 === 0;
          const a = polar(major ? 136 : 139, dialAngle(v));
          const b = polar(145, dialAngle(v));
          return <line key={v} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={major ? 'rgb(57 208 255 / 0.55)' : 'rgb(57 208 255 / 0.2)'} strokeWidth={major ? 2 : 1} />;
        })}
        <path d={arcPath(118, DIAL_START, end)} fill="none" stroke="rgb(57 208 255 / 0.12)" strokeWidth="14" strokeLinecap="round" />
        <path
          d={arcPath(118, DIAL_START, Math.max(DIAL_START + 0.5, tgt))}
          fill="none"
          stroke={fill}
          strokeWidth="14"
          strokeLinecap="round"
          style={{ filter: `drop-shadow(0 0 6px ${heating ? 'rgb(255 90 60 / 0.8)' : 'rgb(57 208 255 / 0.7)'})` }}
        />
        {cur && <circle cx={cur.x} cy={cur.y} r="4" fill="#eafaff" />}
        <circle cx={knob.x} cy={knob.y} r="13" fill="#04070c" stroke={fill} strokeWidth="4" />
        <circle cx="150" cy="150" r="92" fill="rgb(6 14 22 / 0.9)" stroke={heating ? 'rgb(255 90 60 / 0.7)' : 'rgb(57 208 255 / 0.25)'} strokeWidth={heating ? 2 : 1} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="hud-label text-muted">{t.ha.target}</span>
        <span className="text-[60px] leading-none font-extralight text-[#eafaff] tabular-nums">{formatTemp(target)?.replace(' °C', '°')}</span>
        {current !== undefined && (
          <span className="mt-1.5 text-sm text-[#9fc4d6] tabular-nums">
            {t.ha.current} {formatTemp(current)}
          </span>
        )}
        <span className={`mt-1 font-mono text-[11px] tracking-[0.14em] uppercase ${heating ? 'text-[#ff8a70]' : 'text-muted'}`}>
          {heating ? t.ha.states.heating : t.ha.states.idle}
        </span>
      </div>
    </div>
      <button type="button" aria-label={t.ha.warmer} disabled={busy || !canSet} onClick={() => onStep(1)} className={btn}>
        <Icon name="plus" className="size-6" />
      </button>
    </div>
  );
}

export function ClimateControls({ e, send, busy, dial = false }: { e: HaEntity; send: Send; busy: boolean; dial?: boolean }) {
  const remote = typeof e.attributes.temperature === 'number' ? clampTemp(e.attributes.temperature) : 21;
  const [target, setTarget] = useState(remote);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) setTarget(remote);
  }, [remote]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const change = (dir: 1 | -1) => {
    editing.current = true;
    const next = stepTemp(target, dir);
    setTarget(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      editing.current = false;
      if (next !== remote) send({ action: 'set_temperature', value: next });
    }, TEMP_DEBOUNCE_MS);
  };

  const current = formatTemp(e.attributes.current_temperature);
  const canSet = e.controls.includes('set_temperature');

  if (dial) {
    const now = e.attributes.current_temperature;
    return (
      <ThermostatDial
        target={target}
        current={typeof now === 'number' ? now : undefined}
        heating={e.attributes.hvac_action === 'heating'}
        canSet={canSet}
        busy={busy}
        onStep={change}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          aria-label={t.ha.cooler}
          disabled={busy || !canSet}
          onClick={() => change(-1)}
          className="tap grid size-16 place-items-center rounded-2xl border border-line bg-surface-2 active:border-accent disabled:opacity-50"
        >
          <Icon name="minus" className="size-6" />
        </button>
        <div className="text-center">
          <p className="text-sm text-muted">{t.ha.target}</p>
          <p className="text-4xl font-semibold tabular-nums">{formatTemp(target)}</p>
          {current && (
            <p className="mt-1 text-sm text-muted tabular-nums">
              {t.ha.current}: {current}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label={t.ha.warmer}
          disabled={busy || !canSet}
          onClick={() => change(1)}
          className="tap grid size-16 place-items-center rounded-2xl border border-line bg-surface-2 active:border-accent disabled:opacity-50"
        >
          <Icon name="plus" className="size-6" />
        </button>
      </div>
    </div>
  );
}
