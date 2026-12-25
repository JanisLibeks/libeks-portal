import { BottomSheet } from '../../components/BottomSheet';
import { t } from '../../i18n/lv';
import { describe, layerColor, type Selection } from './selection';
import type { Buildup, House } from './schema';

/** Bottom sheet with what the tapped element is and how it is built. */
export function InfoSheet({ house, sel, onClose, onShowDrawing }: { house: House; sel: Selection | null; onClose: () => void; onShowDrawing: (id: string) => void }) {
  const p = t.plans;
  const d = sel ? describe(house, sel) : null;
  return (
    <BottomSheet open={Boolean(d)} onClose={onClose} title={d?.title ?? ''}>
      {d && (
        <div className="space-y-4 pb-2">
          {d.subtitle && <p className="-mt-2 text-sm text-muted">{d.subtitle}</p>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {d.rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="text-right font-mono">{v}</dd>
              </div>
            ))}
          </dl>
          {d.sashes && <SashDiagram {...d.sashes} />}
          {d.buildups.map((b) => (
            <LayerStack key={b.id} buildup={b} />
          ))}
          {d.notes.length > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">{p.notes}</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {d.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          )}
          {d.drawing && (
            <button
              type="button"
              onClick={() => onShowDrawing(d.drawing!)}
              className="tap flex h-11 w-full items-center justify-center rounded-xl border border-line text-sm active:border-accent"
            >
              {p.showDrawing}
            </button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

/** Layers drawn as a section: bar height follows the thickness (with a minimum so films stay visible). */
export function LayerStack({ buildup }: { buildup: Buildup }) {
  const p = t.plans;
  const total = buildup.layers.reduce((s, l) => s + (l.thickness ?? 0), 0);
  return (
    <section>
      <h3 className="text-sm font-semibold">
        {p.buildup}: {buildup.name} <span className="font-mono text-muted">({buildup.id})</span>
      </h3>
      <p className="mb-2 text-xs text-muted">
        {p.buildupOrder}
        {total > 0 && ` · ${total} mm`}
      </p>
      <ol className="overflow-hidden rounded-xl border border-line">
        {buildup.layers.map((l, i) => (
          <li key={`${l.name}-${i}`} className="flex items-stretch border-b border-line last:border-b-0">
            <span
              aria-hidden
              className="w-10 shrink-0"
              style={{
                background: layerColor(l.material, l.name),
                minHeight: Math.max(10, Math.min(64, (l.thickness ?? 2) / 3)),
                backgroundImage: /insul|izol|paroc/i.test(`${l.material}${l.name}`) ? 'repeating-linear-gradient(45deg, transparent 0 4px, rgb(0 0 0 / 0.18) 4px 6px)' : undefined,
              }}
            />
            <span className="flex flex-1 items-center justify-between gap-2 px-3 py-1.5 text-sm">
              <span>
                {l.name}
                {l.note && <span className="block text-xs text-muted">{l.note}</span>}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted">{l.thickness ? `${l.thickness} mm` : ''}</span>
            </span>
          </li>
        ))}
      </ol>
      {buildup.source && (
        <p className="mt-1 text-xs text-muted">
          {p.source}: {buildup.source}
        </p>
      )}
    </section>
  );
}

/** Window / door sash layout as seen from outside: dashed lines meet at the hinge side (turn), at the top (tilt), diamond = pivot. */
function SashDiagram({ width, height, transom, sashes }: { width: number; height: number; transom?: number; sashes: import('./schema').Sash[] }) {
  const k = 140 / Math.max(width, height);
  const W = width * k;
  const H = height * k;
  const T = (transom ?? 0) * k;
  let x = 0;
  return (
    <svg viewBox={`-4 -4 ${W + 8} ${H + 8}`} className="mx-auto block h-40" role="img" aria-label="sash layout">
      <rect x={0} y={0} width={W} height={H} fill="none" stroke="currentColor" strokeWidth={2} />
      {T > 0 && <line x1={0} y1={T} x2={W} y2={T} stroke="currentColor" strokeWidth={1.5} />}
      {sashes.map((s, i) => {
        const x0 = x;
        const w = s.width * k;
        x += w;
        const y0 = T;
        const h = H - T;
        const dash = { stroke: 'currentColor', strokeWidth: 1, strokeDasharray: '4 3', fill: 'none' } as const;
        const side = s.opens === 'turn' || s.opens === 'tilt-turn' || s.opens === 'door';
        const hingeX = s.hinge === 'right' ? x0 + w : x0;
        const freeX = s.hinge === 'right' ? x0 : x0 + w;
        return (
          <g key={i}>
            {i > 0 && <line x1={x0} y1={0} x2={x0} y2={H} stroke="currentColor" strokeWidth={1.5} />}
            {side && <polyline points={`${freeX},${y0} ${hingeX},${y0 + h / 2} ${freeX},${y0 + h}`} {...dash} />}
            {(s.opens === 'tilt' || s.opens === 'tilt-turn') && <polyline points={`${x0},${y0 + h} ${x0 + w / 2},${y0} ${x0 + w},${y0 + h}`} {...dash} />}
            {s.opens === 'pivot' && <polygon points={`${x0 + w / 2},${y0} ${x0 + w},${y0 + h / 2} ${x0 + w / 2},${y0 + h} ${x0},${y0 + h / 2}`} {...dash} />}
          </g>
        );
      })}
    </svg>
  );
}
