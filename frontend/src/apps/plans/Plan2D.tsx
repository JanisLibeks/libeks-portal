import { useEffect, useMemo, useState } from 'react';
import { t } from '../../i18n/lv';
import { centroid, flippedRect, hingeAtB, houseBounds, m2, openingSpans, sortedAxes, wallFrame, wallOutline, wallPoint } from './geometry';
import type { House, Level, Pt, Wall } from './schema';
import type { Selection } from './selection';
import { usePanZoom } from './usePanZoom';

const pts = (p: Pt[]) => p.map(([x, y]) => `${x},${y}`).join(' ');
const C = {
  wallExt: 'var(--color-text)',
  wallInt: 'var(--color-muted)',
  room: 'var(--color-accent-soft)',
  outdoor: 'rgb(127 157 176 / 0.10)',
  line: 'var(--color-line)',
  muted: 'var(--color-muted)',
  accent: 'var(--color-accent)',
  bg: 'var(--color-bg)',
  warn: 'var(--color-warn)',
  ok: 'var(--color-ok)',
};

/** Parse data-sel="kind:id" from the tapped element or its ancestors. */
function selFrom(el: Element): Selection | null {
  const s = el.closest('[data-sel]')?.getAttribute('data-sel');
  if (!s) return null;
  const i = s.indexOf(':');
  return { kind: s.slice(0, i) as Selection['kind'], id: s.slice(i + 1) };
}

/**
 * 2D plan of one level (or the site), drawn in millimetres inside a pan/zoom transform.
 * Every tappable shape carries data-sel; the tap handler turns it into a Selection.
 */
export function Plan2D({
  house,
  levelId,
  showDims,
  showLabels,
  sel,
  onSelect,
  fitKey,
  highlight = [],
  onArrange,
}: {
  house: House;
  /** a level id, or 'site' */
  levelId: string;
  showDims: boolean;
  showLabels: boolean;
  sel: Selection | null;
  onSelect: (s: Selection | null) => void;
  /** change to re-fit the view */
  fitKey: number;
  /** element ids (or their spec / build-up ids) to highlight, e.g. an idea's targets */
  highlight?: string[];
  /** arrange mode: furniture can be dragged; called with the move in mm when a drag ends */
  onArrange?: (id: string, dx: number, dy: number) => void;
}) {
  const level = house.levels.find((l) => l.id === levelId);
  const isSite = levelId === 'site';
  const pz = usePanZoom({ onTap: (el) => onSelect(selFrom(el)) });
  const { view, size, fit } = pz;
  const [drag, setDrag] = useState<{ id: string; sx: number; sy: number; dx: number; dy: number } | null>(null);
  const movable = (f: { category?: string }) => !!onArrange && !!f.category && f.category !== 'built-in';

  const b = useMemo(() => houseBounds(house, isSite ? undefined : level), [house, level, isSite]);
  useEffect(() => {
    const pad = showDims && !isSite ? 2500 : 600;
    // plan +y is drawn up: dimension chains sit above (max y) and left (min x)
    fit(...flippedRect(b.minX - pad, b.minY - 600, b.maxX + 600, b.maxY + pad));
  }, [b, fit, fitKey, showDims, isSite]);

  const px = (n: number) => n / view.s; // n screen pixels in mm
  const hl = useMemo(() => new Set(highlight), [highlight]);
  // selected, or highlighted by its own id or a referenced spec / build-up id (alt)
  const isSel = (kind: Selection['kind'], id: string, ...alt: string[]) => (sel?.kind === kind && sel.id === id) || hl.has(id) || alt.some((a) => hl.has(a));
  const selStroke = (kind: Selection['kind'], id: string, ...alt: string[]) => (isSel(kind, id, ...alt) ? { stroke: C.accent, strokeWidth: px(3) } : {});

  // The site view shows the ground floor walls for context
  const ctxLevel = isSite ? [...house.levels].sort((a, b2) => a.z - b2.z)[0] : level;

  return (
    <div
      ref={pz.ref}
      {...pz.handlers}
      className="relative h-full w-full touch-none select-none overflow-hidden"
      role="application"
      aria-label={t.plans.tapHint}
    >
      <svg width={size.w} height={size.h} className="absolute inset-0">
        <g transform={`translate(${view.x} ${view.y}) scale(${view.s} ${-view.s})`}>
          {isSite && <Site house={house} px={px} isSel={isSel} selStroke={selStroke} />}
          {!isSite && level && (
            <>
              {level.rooms.map((r) => (
                <polygon key={r.id} data-sel={`room:${r.id}`} points={pts(r.polygon)} fill={isSel('room', r.id) ? 'rgb(57 208 255 / 0.28)' : r.outdoor ? C.outdoor : C.room} />
              ))}
              {level.stairs?.map((s) => (
                <g key={s.id} data-sel={`stair:${s.id}`}>
                  <polygon points={pts(s.polygon)} fill="rgb(255 179 71 / 0.12)" stroke={C.warn} strokeWidth={px(1)} {...selStroke('stair', s.id)} />
                  {s.treads?.length
                    ? s.treads.map((tr, i) => <polygon key={i} points={pts(tr)} fill="none" stroke={C.warn} strokeWidth={px(0.7)} />)
                    : <StairLines poly={s.polygon} steps={s.steps} w={px(0.7)} />}
                </g>
              ))}
              {level.fixtures?.map((f) => (
                <polygon
                  key={f.id}
                  data-sel={`fixture:${f.id}`}
                  points={pts(f.polygon)}
                  transform={drag?.id === f.id ? `translate(${drag.dx} ${drag.dy})` : undefined}
                  style={movable(f) ? { cursor: 'grab' } : undefined}
                  {...(movable(f) && {
                    onPointerDown: (e: React.PointerEvent) => {
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDrag({ id: f.id, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 });
                    },
                    onPointerMove: (e: React.PointerEvent) => {
                      if (drag?.id !== f.id) return;
                      e.stopPropagation();
                      // screen px → plan mm (plan +y is drawn up), snapped to 10 mm
                      const snap = (v: number) => Math.round(v / 10) * 10;
                      setDrag({ ...drag, dx: snap((e.clientX - drag.sx) / view.s), dy: snap(-(e.clientY - drag.sy) / view.s) });
                    },
                    onPointerUp: (e: React.PointerEvent) => {
                      if (drag?.id !== f.id) return;
                      e.stopPropagation();
                      const moved = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6;
                      setDrag(null);
                      if (moved) onArrange!(f.id, drag.dx, drag.dy);
                      onSelect({ kind: 'fixture', id: f.id });
                    },
                    onPointerCancel: () => setDrag(null),
                  })} fill={f.color ?? 'rgb(139 157 255)'} fillOpacity={f.category === 'built-in' || !f.category ? 0.35 : 0.5} stroke={f.category && f.category !== 'built-in' ? '#c9b48f' : '#8b9dff'} strokeWidth={px(1)} {...selStroke('fixture', f.id)} />
              ))}
            </>
          )}
          {ctxLevel && <Walls house={house} level={ctxLevel} faded={isSite} px={px} isSel={isSel} selStroke={selStroke} />}
          {isSite &&
            house.roofs.map((r) => (
              <polygon key={r.id} data-sel={`roof:${r.id}`} points={pts(r.footprint)} fill="rgb(255 255 255 / 0.001)" stroke={C.muted} strokeDasharray={`${px(6)} ${px(4)}`} strokeWidth={px(1.2)} {...selStroke('roof', r.id)} />
            ))}
          {showDims && !isSite && <Dims house={house} px={px} b={b} />}
          {showLabels &&
            !isSite &&
            level?.rooms.map((r) => {
              const [cx, cy] = centroid(r.polygon);
              // shrink the name to fit the room (down to 9 px); hide it until zoomed in if it still does not fit
              const xs = r.polygon.map((q) => q[0]);
              const ys = r.polygon.map((q) => q[1]);
              const rw = Math.max(...xs) - Math.min(...xs);
              const rh = Math.max(...ys) - Math.min(...ys);
              const fitW = (0.92 * rw) / (0.56 * Math.max(3, r.name.length));
              const fs = Math.min(px(12), fitW);
              if (fs < px(9) || rh < fs * 1.4) return null;
              const showArea = rh > fs * 3;
              return (
                <g key={r.id} pointerEvents="none" textAnchor="middle" fill="var(--color-text)">
                  <UText x={cx} y={cy} dy={-fs * 0.2} fontSize={fs}>
                    {r.name}
                  </UText>
                  {showArea && (
                    <UText x={cx} y={cy} dy={fs * 1.1} fontSize={fs * 0.85} fill={C.muted} fontFamily="ui-monospace, monospace">
                      {m2(r.area)} m²
                    </UText>
                  )}
                </g>
              );
            })}
        </g>
      </svg>
      <Compass northDeg={house.meta.northDeg} />
    </div>
  );
}

/**
 * Text that stays upright inside the y-flipped plan group. (x, y) = plan mm; dy = offset in screen
 * direction (down positive, in the same units as fontSize); rotate = degrees, screen sense.
 */
function UText({ x, y, dy = 0, rotate, children, ...rest }: { x: number; y: number; dy?: number; rotate?: number; children: React.ReactNode } & Omit<React.SVGProps<SVGTextElement>, 'x' | 'y' | 'dy' | 'rotate'>) {
  return (
    <text transform={`translate(${x} ${y}) scale(1 -1)${rotate ? ` rotate(${rotate})` : ''}`} x={0} y={dy} {...rest}>
      {children}
    </text>
  );
}

type Helpers = { px: (n: number) => number; isSel: (k: Selection['kind'], id: string, ...alt: string[]) => boolean; selStroke: (k: Selection['kind'], id: string, ...alt: string[]) => object };

function Walls({ house, level, faded, px, selStroke }: { house: House; level: Level; faded: boolean } & Helpers) {
  return (
    <g opacity={faded ? 0.55 : 1}>
      {level.walls.map((w) => (
        <polygon
          key={w.id}
          data-sel={faded ? undefined : `wall:${w.id}`}
          points={pts(wallOutline(w))}
          fill={w.exterior ? C.wallExt : C.wallInt}
          {...selStroke('wall', w.id, w.buildup)}
        />
      ))}
      {!faded && level.walls.map((w) => <WallOpenings key={w.id} house={house} level={level} wall={w} px={px} selStroke={selStroke} />)}
    </g>
  );
}

function WallOpenings({ house, level, wall, px, selStroke }: { house: House; level: Level; wall: Wall; px: Helpers['px']; selStroke: Helpers['selStroke'] }) {
  const f = wallFrame(wall);
  const t2 = wall.thickness / 2;
  return (
    <>
      {openingSpans(wall, level.openings, house.specs).map(({ opening: o, spec, u0, u1 }) => {
        const gap = [wallPoint(wall, u0, -t2 - 1), wallPoint(wall, u1, -t2 - 1), wallPoint(wall, u1, t2 + 1), wallPoint(wall, u0, t2 + 1)];
        const isDoor = spec.kind === 'door' || spec.kind === 'garage-door';
        let symbol: React.ReactNode;
        if (isDoor && o.swing && o.swing !== 'slide' && spec.kind === 'door') {
          const atB = hingeAtB(o, spec);
          const hingeU = atB ? u1 : u0;
          const freeU = atB ? u0 : u1;
          const side = o.swing.startsWith('in') ? 1 : -1;
          const hinge = wallPoint(wall, hingeU, side * t2);
          const free = wallPoint(wall, freeU, side * t2);
          const leaf: Pt = [hinge[0] + f.normal[0] * side * spec.width, hinge[1] + f.normal[1] * side * spec.width];
          const cross = (free[0] - hinge[0]) * (leaf[1] - hinge[1]) - (free[1] - hinge[1]) * (leaf[0] - hinge[0]);
          symbol = (
            <>
              <line x1={hinge[0]} y1={hinge[1]} x2={leaf[0]} y2={leaf[1]} stroke={C.accent} strokeWidth={px(1.5)} />
              <path d={`M${free[0]},${free[1]} A${spec.width},${spec.width} 0 0 ${cross > 0 ? 1 : 0} ${leaf[0]},${leaf[1]}`} fill="none" stroke={C.accent} strokeWidth={px(0.8)} strokeDasharray={`${px(3)} ${px(2)}`} />
            </>
          );
        } else if (isDoor) {
          const a = wallPoint(wall, u0, 0);
          const b = wallPoint(wall, u1, 0);
          symbol = <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={C.warn} strokeWidth={px(2)} strokeDasharray={`${px(6)} ${px(3)}`} />;
        } else {
          const lines = [-t2 / 3, t2 / 3].map((v) => [wallPoint(wall, u0, v), wallPoint(wall, u1, v)] as const);
          symbol = lines.map(([a, b], i) => <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={C.accent} strokeWidth={px(1.2)} />);
        }
        return (
          <g key={o.id} data-sel={`opening:${o.id}`}>
            <polygon points={pts(gap)} fill={C.bg} stroke={C.accent} strokeWidth={px(0.8)} {...selStroke('opening', o.id, o.spec)} />
            {symbol}
          </g>
        );
      })}
    </>
  );
}

function StairLines({ poly, steps, w }: { poly: Pt[]; steps: number; w: number }) {
  if (poly.length !== 4 || steps < 2) return null;
  const [a, b, c, d] = poly as [Pt, Pt, Pt, Pt];
  // treads run across the longer pair of sides
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]) > Math.hypot(d[0] - a[0], d[1] - a[1]);
  const [p0, p1, q0, q1] = long ? [a, b, d, c] : [a, d, b, c];
  return (
    <>
      {Array.from({ length: steps - 1 }, (_, i) => {
        const k = (i + 1) / steps;
        const s: Pt = [p0[0] + (p1[0] - p0[0]) * k, p0[1] + (p1[1] - p0[1]) * k];
        const e: Pt = [q0[0] + (q1[0] - q0[0]) * k, q0[1] + (q1[1] - q0[1]) * k];
        return <line key={i} x1={s[0]} y1={s[1]} x2={e[0]} y2={e[1]} stroke={C.warn} strokeWidth={w} />;
      })}
    </>
  );
}

/** Grid axes with bubbles + dimension chains above (max plan y, drawn up) and to the left, like the drawings. */
function Dims({ house, px, b }: { house: House; px: Helpers['px']; b: { minX: number; minY: number; maxX: number; maxY: number } }) {
  const xs = sortedAxes(house.grid.x);
  const ys = sortedAxes(house.grid.y);
  const r = px(11);
  const fs = px(11);
  const top = b.maxY + 1200;
  const left = b.minX - 1200;
  const chainY = b.maxY + 500;
  const chainX = b.minX - 500;
  const dash = `${px(8)} ${px(3)} ${px(2)} ${px(3)}`;
  const sw = px(0.8);
  return (
    <g pointerEvents="none" fontFamily="ui-monospace, monospace" fill={C.muted}>
      {xs.map(([k, x]) => (
        <g key={`x${k}`}>
          <line x1={x} y1={top} x2={x} y2={b.minY - 300} stroke={C.line} strokeWidth={sw} strokeDasharray={dash} />
          <circle cx={x} cy={top + r} r={r} fill={C.bg} stroke={C.muted} strokeWidth={sw} />
          <UText x={x} y={top + r} dy={fs * 0.35} fontSize={fs} textAnchor="middle" fill="var(--color-text)">
            {k}
          </UText>
        </g>
      ))}
      {ys.map(([k, y]) => (
        <g key={`y${k}`}>
          <line x1={left} y1={y} x2={b.maxX + 300} y2={y} stroke={C.line} strokeWidth={sw} strokeDasharray={dash} />
          <circle cx={left - r} cy={y} r={r} fill={C.bg} stroke={C.muted} strokeWidth={sw} />
          <UText x={left - r} y={y} dy={fs * 0.35} fontSize={fs} textAnchor="middle" fill="var(--color-text)">
            {k}
          </UText>
        </g>
      ))}
      <Chain axes={xs} fixed={chainY} horizontal px={px} />
      <Chain axes={ys} fixed={chainX} horizontal={false} px={px} />
    </g>
  );
}

function Chain({ axes, fixed, horizontal, px }: { axes: [string, number][]; fixed: number; horizontal: boolean; px: Helpers['px'] }) {
  const fs = px(10);
  const tick = px(4);
  const sw = px(0.8);
  const P = (along: number, across: number): Pt => (horizontal ? [along, across] : [across, along]);
  const out: React.ReactNode[] = [];
  for (let i = 0; i < axes.length; i++) {
    const v = axes[i]![1];
    const [x, y] = P(v, fixed);
    out.push(<line key={`t${i}`} x1={x - tick} y1={y + tick} x2={x + tick} y2={y - tick} stroke={C.muted} strokeWidth={sw} />);
    if (i === 0) continue;
    const u = axes[i - 1]![1];
    const [x1, y1] = P(u, fixed);
    out.push(<line key={`l${i}`} x1={x1} y1={y1} x2={x} y2={y} stroke={C.muted} strokeWidth={sw} />);
    // value above a horizontal chain (screen up), left of a vertical one (reads bottom to top)
    const [tx, ty] = horizontal ? P((u + v) / 2, fixed) : P((u + v) / 2, fixed - fs * 0.4);
    out.push(
      <UText key={`v${i}`} x={tx} y={ty} dy={horizontal ? -fs * 0.4 : 0} rotate={horizontal ? undefined : -90} fontSize={fs} textAnchor="middle">
        {Math.round(v - u)}
      </UText>,
    );
  }
  return <>{out}</>;
}

function Site({ house, px, selStroke }: { house: House } & Helpers) {
  const s = house.site;
  if (!s) return null;
  return (
    <>
      {s.boundary && <polygon points={pts(s.boundary)} fill="rgb(70 240 176 / 0.06)" stroke={C.ok} strokeWidth={px(1.2)} strokeDasharray={`${px(10)} ${px(5)}`} />}
      {s.paving?.map((p) => (
        <polygon key={p.id} data-sel={`paving:${p.id}`} points={pts(p.polygon)} fill="rgb(154 163 173 / 0.30)" stroke={C.muted} strokeWidth={px(0.8)} {...selStroke('paving', p.id)} />
      ))}
      {s.decks?.map((d) => (
        <g key={d.id} data-sel={`deck:${d.id}`}>
          <polygon points={pts(d.polygon)} fill="rgb(168 116 63 / 0.35)" stroke="#a8743f" strokeWidth={px(1)} {...selStroke('deck', d.id)} />
          {d.railing?.map((r, i) => <polyline key={i} points={pts(r)} fill="none" stroke="#a8743f" strokeWidth={px(3)} />)}
        </g>
      ))}
      {s.plants?.map((pl, i) =>
        pl.at.map((p, j) => <circle key={`${i}-${j}`} cx={p[0]} cy={p[1]} r={pl.kind === 'tree' ? 1500 : 600} fill="rgb(70 240 176 / 0.18)" stroke={C.ok} strokeWidth={px(0.8)} />),
      )}
      {s.fences?.map((f) => (
        <g key={f.id} data-sel={`fence:${f.id}`}>
          <polyline points={pts(f.path)} fill="none" stroke="transparent" strokeWidth={px(16)} />
          <polyline points={pts(f.path)} fill="none" stroke={C.warn} strokeWidth={px(2.5)} {...selStroke('fence', f.id)} />
          {f.gates?.map((g, i) => (
            <circle key={i} cx={g.at[0]} cy={g.at[1]} r={g.width / 2} fill="none" stroke={C.warn} strokeWidth={px(1)} strokeDasharray={`${px(4)} ${px(3)}`} />
          ))}
        </g>
      ))}
    </>
  );
}

/** North arrow in screen space (top right). */
function Compass({ northDeg }: { northDeg: number }) {
  return (
    <svg width={44} height={44} viewBox="-22 -22 44 44" className="pointer-events-none absolute top-2 right-2" aria-label={t.plans.north}>
      <circle r={20} fill="var(--color-surface)" stroke="var(--color-line)" />
      <g transform={`rotate(${northDeg})`}>
        <path d="M0,-15 L5,4 L0,1 L-5,4 Z" fill="var(--color-accent)" />
        <text y={14} fontSize={8} textAnchor="middle" fill="var(--color-muted)" transform={`rotate(${-northDeg} 0 11)`}>
          {t.plans.north}
        </text>
      </g>
    </svg>
  );
}
