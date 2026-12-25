import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { drawingUrl, useDrawings } from './api';
import type { Drawing } from './schema';
import { usePanZoom } from './usePanZoom';

const KIND_ORDER: Drawing['kind'][] = ['site', 'plan', 'section', 'facade', 'buildup', 'schedule'];

/** Group drawings by kind in a fixed order (unknown kinds last). */
export function groupDrawings(list: Drawing[]): [Drawing['kind'], Drawing[]][] {
  const groups = new Map<Drawing['kind'], Drawing[]>();
  for (const d of list) groups.set(d.kind, [...(groups.get(d.kind) ?? []), d]);
  const rank = (k: string) => (KIND_ORDER.indexOf(k as Drawing['kind']) + 100) % 100;
  return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]));
}

/** "Rasējumi": the photographed drawing sheets, as thumbnails grouped by kind. */
export function Drawings({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const p = t.plans;
  const q = useDrawings();
  if (q.isPending) return <Skeleton className="h-60" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <p className="rounded-card border border-line bg-surface p-5 text-sm text-muted">{p.noDrawings}</p>;
  const open = q.data.find((d) => d.id === openId) ?? null;
  return (
    <div className="space-y-5 pb-6">
      {groupDrawings(q.data).map(([kind, list]) => (
        <section key={kind}>
          <h2 className="mb-2 text-sm font-semibold text-muted">{p.drawingKinds[kind] ?? kind}</h2>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {list.map((d) => (
              <li key={d.id}>
                <button type="button" onClick={() => onOpen(d.id)} className="tap block w-full overflow-hidden rounded-card border border-line bg-surface text-left active:border-accent">
                  <span className="block aspect-[3/4] w-full overflow-hidden bg-surface-2">
                    <img src={drawingUrl(d.id)} alt="" loading="lazy" decoding="async" className="size-full object-cover" style={d.rotate % 180 ? { transform: `rotate(${d.rotate}deg) scale(1.34)` } : d.rotate ? { transform: `rotate(${d.rotate}deg)` } : undefined} />
                  </span>
                  <span className="block truncate px-3 py-2 text-sm">
                    <span className="font-mono text-muted">{d.sheet}</span> {d.title}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {open && <DrawingViewer drawing={open} onClose={() => onOpen(null)} />}
    </div>
  );
}

/** Full-screen viewer: pinch / wheel zoom, drag to pan, rotate in 90° steps (some photos are sideways). */
export function DrawingViewer({ drawing, onClose }: { drawing: Drawing; onClose: () => void }) {
  const p = t.plans;
  const pz = usePanZoom({ minS: 0.02, maxS: 8 });
  const [rot, setRot] = useState(((drawing.rotate % 360) + 360) % 360);
  const [img, setImg] = useState<{ w: number; h: number } | null>(null);
  const { fit } = pz;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Fit the (rotated) image whenever it loads, rotates or the screen changes size
  useEffect(() => {
    if (!img) return;
    const side = rot % 180 !== 0;
    const w = side ? img.h : img.w;
    const h = side ? img.w : img.h;
    fit(-w / 2, -h / 2, w / 2, h / 2, 0.96);
  }, [img, rot, fit]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black" role="dialog" aria-modal="true" aria-label={drawing.title}>
      <div className="flex items-center gap-2 bg-black/80 px-2 py-1 text-white">
        <button type="button" onClick={onClose} aria-label={p.close} className="tap grid size-11 place-items-center rounded-xl active:bg-white/10">
          <Icon name="close" className="size-5" />
        </button>
        <p className="min-w-0 flex-1 truncate text-sm">
          <span className="font-mono opacity-70">{drawing.sheet}</span> {drawing.title}
        </p>
        <button type="button" onClick={() => pz.zoomBy(1 / 1.5)} aria-label="−" className="tap grid size-11 place-items-center rounded-xl active:bg-white/10">
          <Icon name="minus" className="size-5" />
        </button>
        <button type="button" onClick={() => pz.zoomBy(1.5)} aria-label="+" className="tap grid size-11 place-items-center rounded-xl active:bg-white/10">
          <Icon name="plus" className="size-5" />
        </button>
        <button type="button" onClick={() => setRot((r) => (r + 90) % 360)} aria-label={p.rotate} className="tap grid size-11 place-items-center rounded-xl active:bg-white/10">
          <Icon name="refresh" className="size-5" />
        </button>
      </div>
      <div ref={pz.ref} {...pz.handlers} className="relative flex-1 touch-none overflow-hidden">
        <img
          src={drawingUrl(drawing.id)}
          alt={drawing.title}
          draggable={false}
          onLoad={(e) => setImg({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          className="absolute top-0 left-0 max-w-none origin-top-left select-none"
          style={{
            width: img?.w,
            height: img?.h,
            // content (0,0) = image centre; rotate about it
            transform: img
              ? `translate(${pz.view.x}px, ${pz.view.y}px) scale(${pz.view.s}) rotate(${rot}deg) translate(${-img.w / 2}px, ${-img.h / 2}px)`
              : undefined,
            visibility: img ? 'visible' : 'hidden',
          }}
        />
      </div>
    </div>
  );
}
