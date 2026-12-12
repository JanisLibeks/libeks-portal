import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { t } from '../../i18n/lv';
import { Icon } from '../Icon';

/**
 * Drawing parts for the HUD ("JARVIS") pages: segmented rings, tick rings, arcs and a countdown ring.
 * Angles are in degrees, 0 = top, clockwise. Colours are fixed hex values (the HUD palette), as on
 * the launcher dial, so every page reads the same.
 */
export const HUD = { cyan: '#39d0ff', violet: '#8b9dff', amber: '#ffb347', green: '#46f0b0', red: '#ff5a5f', muted: '#7f9db0' } as const;

/** rgb(... / a) from a #rrggbb colour */
export const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`;
};

const pt = (cx: number, cy: number, r: number, a: number): [number, number] => [
  cx + r * Math.sin((a * Math.PI) / 180),
  cy - r * Math.cos((a * Math.PI) / 180),
];

/** SVG path of a clockwise arc from a0 to a1 (degrees, 0 = top). */
export function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const span = Math.min(Math.max(a1 - a0, 0), 359.99);
  const [x0, y0] = pt(cx, cy, r, a0);
  const [x1, y1] = pt(cx, cy, r, a0 + span);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${span > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** n equal segments around a circle; color(i) per segment. */
export function Segments({ c, r, n, gap = 3, width, color, start = 0, span = 360 }: { c: number; r: number; n: number; gap?: number; width: number; color: (i: number) => string; start?: number; span?: number }) {
  if (n <= 0) return null;
  const step = span / n;
  const g = Math.min(gap, step * 0.6);
  return (
    <g fill="none">
      {Array.from({ length: n }, (_, i) => (
        <path key={i} d={arcPath(c, c, r, start + step * i + g / 2, start + step * (i + 1) - g / 2)} stroke={color(i)} strokeWidth={width} />
      ))}
    </g>
  );
}

/** Thin tick marks (every 5th longer). */
export function Ticks({ c, r, n, len = 3, color }: { c: number; r: number; n: number; len?: number; color: string }) {
  return (
    <g stroke={color} strokeWidth="1">
      {Array.from({ length: n }, (_, i) => {
        const a = (360 / n) * i;
        const [x0, y0] = pt(c, c, r, a);
        const [x1, y1] = pt(c, c, r - (i % 5 === 0 ? len * 2 : len), a);
        return <line key={i} x1={x0.toFixed(2)} y1={y0.toFixed(2)} x2={x1.toFixed(2)} y2={y1.toFixed(2)} />;
      })}
    </g>
  );
}

/** Track + glowing arc for a fraction 0..1 (from `start`, over `span` degrees). */
export function Arc({ c, r, frac, color, width, start = 0, span = 360, track = true }: { c: number; r: number; frac: number; color: string; width: number; start?: number; span?: number; track?: boolean }) {
  const f = Math.min(Math.max(frac, 0), 1);
  return (
    <g fill="none" strokeLinecap="round">
      {track && <path d={arcPath(c, c, r, start, start + span)} stroke={rgba(color, 0.14)} strokeWidth={width} />}
      {f > 0 && <path d={arcPath(c, c, r, start, start + span * f)} stroke={color} strokeWidth={width} style={{ filter: `drop-shadow(0 0 6px ${rgba(color, 0.85)})`, transition: 'd 600ms ease' }} />}
    </g>
  );
}

/** Round gauge with a centred label: countdowns (guest time left, approval timer), counters. */
export function RingGauge({ size, frac, color, children, segments, label }: { size: number; frac: number; color: string; children: ReactNode; segments?: number; label?: string }) {
  const c = size / 2;
  const r = c - 7;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label}>
      <svg viewBox={`0 0 ${size} ${size}`} className="absolute inset-0 size-full" aria-hidden>
        {segments ? (
          <Segments c={c} r={r} n={segments} gap={360 / segments / 3} width={size > 140 ? 10 : 6} color={(i) => (i < Math.round(segments * frac) ? color : rgba(color, 0.15))} />
        ) : (
          <Arc c={c} r={r} frac={frac} color={color} width={size > 140 ? 7 : 5} />
        )}
        <g className="hud-spin-r">
          <Ticks c={c} r={r - (size > 140 ? 16 : 10)} n={60} len={2} color={rgba(color, 0.35)} />
        </g>
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  );
}

/** HUD page title row: back button, optional ring, title and a mono subline, actions on the right. */
export function HudPageHead({ title, sub, back = '/', backLabel = t.back, ring, actions }: { title: string; sub?: ReactNode; back?: string; backLabel?: string; ring?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 sm:gap-4">
      <Link to={back} aria-label={backLabel} className="tap grid size-11 shrink-0 place-items-center rounded-full border border-line text-accent">
        <Icon name="back" className="size-5" />
      </Link>
      {ring}
      <div className="min-w-0 flex-1">
        <h1 className="text-[28px] leading-tight font-light sm:text-[30px]">{title}</h1>
        {sub && <div className="hud-label mt-1 text-[10px] text-muted">{sub}</div>}
      </div>
      {actions && <div className="flex w-full flex-wrap gap-2 sm:w-auto">{actions}</div>}
    </div>
  );
}

/** Glass panel used on the HUD pages. */
export const hudPanel = 'rounded-[20px] border border-line bg-surface shadow-[inset_0_0_40px_rgb(57_208_255/0.04)]';
/** Pill button (outline) / primary pill. */
export const hudPill = 'tap inline-flex h-11 items-center justify-center gap-2 rounded-full border border-line px-4 text-sm text-text active:border-accent disabled:opacity-50';
export const hudPillSolid =
  'tap inline-flex h-11 items-center justify-center gap-2 rounded-full border border-accent/60 bg-accent-soft px-4 text-sm text-text shadow-[0_0_18px_rgb(57_208_255/0.2)] active:bg-accent/25 disabled:opacity-50';

/** Small outlined status chip in the given colour. */
export function Chip({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 font-mono text-[10px] tracking-[0.12em] uppercase" style={{ color, borderColor: rgba(color, 0.6) }}>
      {children}
    </span>
  );
}
