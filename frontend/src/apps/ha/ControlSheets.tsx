import { useEffect, useRef, useState } from 'react';
import type { HaAction, HaActionRequest, HaEntity } from '../../api/types';
import { Icon } from '../../components/Icon';
import { t } from '../../i18n/lv';
import { brightnessToPct, clampPct, clampTemp, stepTemp } from './controls';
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

export function ClimateControls({ e, send, busy }: { e: HaEntity; send: Send; busy: boolean }) {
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
