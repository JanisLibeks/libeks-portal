import { useState, type ReactNode } from 'react';
import type { HaEntity } from '../../api/types';
import { BottomSheet } from '../../components/BottomSheet';
import { Icon } from '../../components/Icon';
import { useHold } from '../../components/useHold';
import { t } from '../../i18n/lv';
import { hasMoreControls } from './controls';
import { lightIcon } from './dashboard';
import type { Parts } from './HaPage';
import { HudRing } from './WallHud';
import { LightTile, stateLabel, unavailable } from './Tiles';

/**
 * Phone HUD: the orb (lights + heating rings, RUNĀ in the middle) with the lights as bands on both
 * sides. Each band runs off the screen edge; its inner edge follows the orb (a circular mask), so the
 * bands near the top and bottom wrap around it. Up to 8 bands (4 a side); with more lights the last
 * band opens all of them.
 */

const ORB = 236; // HudRing size on the phone
const BAND_H = 54;
const BAND_GAP = 5;
/** how far a band reaches in under the orb before the mask cuts it */
const UNDER = 50;
/** mask radius: the orb's outer dashed ring (144/300 of 236 ≈ 113) plus a gap */
const CUT = 125;
const PER_SIDE = 4;

const LONG_PRESS_MS = 450;

function Band({ e, p, side, top, extra }: { e?: HaEntity; p: Parts; side: 'left' | 'right'; top: number; extra?: { count: number; onOpen: () => void } }) {
  const left = side === 'left';
  const on = e?.state === 'on';
  const off = e ? unavailable(e) : false;
  const busy = e ? p.isBusy(e.entityId) : false;
  const more = e !== undefined && !off && hasMoreControls(e);
  const can = e !== undefined && !off && e.controls.length > 0;
  const pct = e && on && typeof e.attributes.brightness === 'number' ? Math.round((e.attributes.brightness / 255) * 100) : undefined;
  const hold = useHold({
    ms: LONG_PRESS_MS,
    enabled: more,
    onHold: () => e && p.more(e),
    onTap: () => (extra ? extra.onOpen() : e && can ? p.toggle(e) : undefined),
  });

  // the orb's centre in this band's own coordinates
  const cx = left ? `calc(100% + ${ORB / 2 - UNDER}px)` : `${UNDER - ORB / 2}px`;
  const cy = `${ORB / 2 - top}px`;
  const mask = `radial-gradient(circle at ${cx} ${cy}, transparent ${CUT}px, #000 ${CUT + 1}px)`;
  const lit = on && !extra;

  const label = extra ? t.ha.lightsMore(extra.count) : `${e!.name}: ${stateLabel(e!)}${more ? ` · ${t.ha.holdForBrightness}` : ''}`;
  // short on purpose: the middle bands are only ~75 px wide before the orb (the icon glow shows on/off)
  const sub: ReactNode = extra ? `+${extra.count}` : busy ? '…' : pct !== undefined ? `${pct}%` : on ? t.ha.onShort : '';

  return (
    <button
      type="button"
      disabled={!extra && !can}
      aria-label={label}
      aria-pressed={extra ? undefined : on}
      aria-busy={busy}
      {...hold.handlers}
      className={`absolute flex touch-pan-y [-webkit-touch-callout:none] flex-col justify-center gap-px select-none disabled:opacity-50 ${left ? 'left-0 items-start pl-3.5 text-left' : 'right-0 items-end pr-3.5 text-right'} ${
        lit ? 'text-text' : 'text-[#9fb5c3]'
      }`}
      style={{
        top,
        height: BAND_H,
        width: `calc(50% - ${ORB / 2 - UNDER}px)`,
        background: lit
          ? `linear-gradient(${left ? 90 : 270}deg, rgb(57 208 255 / 0.30), rgb(57 208 255 / 0.12))`
          : hold.holding
            ? 'rgb(57 208 255 / 0.16)'
            : 'rgb(14 32 48 / 0.85)',
        boxShadow: lit ? 'inset 0 0 18px rgb(57 208 255 / 0.25)' : undefined,
        WebkitMask: mask,
        mask,
      }}
    >
      <span className={`flex items-center gap-1.5 ${left ? '' : 'flex-row-reverse'}`}>
        <Icon name={extra ? 'plus' : lightIcon(e!.name)} className={`size-5 ${lit ? 'text-accent drop-shadow-[0_0_6px_rgb(57_208_255/0.8)]' : ''}`} />
        <span className={`font-mono text-[9px] tracking-[0.1em] uppercase ${lit ? 'text-accent' : 'text-muted'}`}>{sub}</span>
      </span>
      <span className="max-w-[58px] truncate text-[11px] leading-tight">{extra ? t.ha.lights : e!.name}</span>
    </button>
  );
}

/** Vertical positions of `n` bands centred on the orb. */
const tops = (n: number) => {
  const total = n * BAND_H + Math.max(0, n - 1) * BAND_GAP;
  const first = (ORB - total) / 2;
  return Array.from({ length: n }, (_, i) => first + i * (BAND_H + BAND_GAP));
};

export function PhoneOrb({ p, children }: { p: Parts; children: ReactNode }) {
  const [allOpen, setAllOpen] = useState(false);
  const lights = p.d.lights;
  const overflow = lights.length > PER_SIDE * 2;
  const shown = overflow ? lights.slice(0, PER_SIDE * 2 - 1) : lights;
  const slots = shown.length + (overflow ? 1 : 0);
  const nLeft = Math.ceil(slots / 2);
  const leftTops = tops(nLeft);
  const rightTops = tops(slots - nLeft);
  const extra = { count: lights.length - shown.length, onOpen: () => setAllOpen(true) };

  return (
    <div className="relative -mx-4 sm:-mx-6" style={{ height: ORB + 20 }}>
      {shown.map((e, i) =>
        i < nLeft ? (
          <Band key={e.entityId} e={e} p={p} side="left" top={leftTops[i]!} />
        ) : (
          <Band key={e.entityId} e={e} p={p} side="right" top={rightTops[i - nLeft]!} />
        ),
      )}
      {overflow && <Band p={p} side="right" top={rightTops.at(-1)!} extra={extra} />}
      <div className="absolute top-0 left-1/2 -translate-x-1/2">
        <HudRing d={p.d}>{children}</HudRing>
      </div>
      {overflow && (
        <BottomSheet open={allOpen} onClose={() => setAllOpen(false)} title={t.ha.lights}>
          <div className="grid grid-cols-2 gap-2.5">
            {lights.map((e) => (
              <LightTile key={e.entityId} e={e} busy={p.isBusy(e.entityId)} onTap={() => p.toggle(e)} onMore={() => p.more(e)} />
            ))}
          </div>
        </BottomSheet>
      )}
    </div>
  );
}
