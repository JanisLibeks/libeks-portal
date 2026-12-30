import { useMemo, useState } from 'react';
import { Icon } from '../../components/Icon';
import { HUD, hudPanel, rgba } from '../../components/hud/rings';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { bookPreviewUrl, useCarBook, type BookCosts, type BookEntry, type CarSummary, type KmPoint } from './api';
import { BOOK_CATEGORIES, BOOK_SYNC_VERSION, day, eur, filterBook, kmPlot, versionAtLeast } from './bookView';
import { km } from './view';

/**
 * "Servisa grāmata": the phone's service book for one car (read-only): costs, the km line, and the
 * timeline with category filter and search. Reminders / CBS are not synced, so they are not here.
 */
export function CarBook({ car }: { car: CarSummary }) {
  const b = t.car.book;
  const q = useCarBook(car.carId);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [auto, setAuto] = useState(true);
  const list = useMemo(() => (q.data ? filterBook(q.data.entries, { category, query, auto }) : []), [q.data, category, query, auto]);

  if (q.isPending) return <Skeleton className="h-64" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.entries.length === 0) return <BookEmpty car={car} />;

  const present = new Set(q.data.entries.map((e) => e.category));
  const cats = BOOK_CATEGORIES.filter((c) => present.has(c));

  return (
    // Phone: intro + costs, then the timeline, then the km line. Wide: timeline left, costs + km right.
    <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:grid-rows-[auto_1fr] lg:items-start lg:gap-x-6 lg:gap-y-4 lg:[grid-template-areas:'list_costs'_'list_km']">
      <div className="order-1 flex flex-col gap-3 lg:[grid-area:costs]">
        <p className="text-sm text-muted">{b.intro}</p>
        <Costs costs={q.data.costs} />
      </div>
      <div className="order-3 flex flex-col gap-3 lg:[grid-area:km]">
        <KmLine points={q.data.km} />
        <p className="px-1 text-xs text-muted">{b.notSynced}</p>
      </div>

      <section className="order-2 flex flex-col gap-3 lg:[grid-area:list]" aria-label={t.car.tabs['book']}>
        <label className="relative block">
          <span className="sr-only">{b.searchLabel}</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={b.search}
            className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-sm"
          />
        </label>
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="radiogroup" aria-label={b.categoryLabel}>
          {[null, ...cats].map((c) => {
            const on = category === c;
            return (
              <button
                key={c ?? 'all'}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setCategory(c)}
                className={`tap h-11 shrink-0 rounded-full border px-4 text-sm whitespace-nowrap ${on ? 'border-accent bg-accent-soft text-text' : 'border-line text-muted'}`}
              >
                {c ? (b.categories[c] ?? c) : b.allCategories}
              </button>
            );
          })}
          <button
            type="button"
            role="switch"
            aria-checked={auto}
            onClick={() => setAuto((v) => !v)}
            className={`tap flex h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-sm whitespace-nowrap ${auto ? 'border-line text-text' : 'border-line text-muted line-through'}`}
          >
            <Icon name={auto ? 'check' : 'close'} className="size-4" />
            {b.showAuto}
          </button>
        </div>
        <p className="hud-label px-1 text-[10px] text-muted">{b.count(list.length, q.data.entries.length)}</p>
        {list.length === 0 ? (
          <p className={`${hudPanel} p-4 text-sm text-muted`}>{b.none}</p>
        ) : (
          <ol className="relative flex flex-col gap-3 pl-5">
            <span className="absolute top-2 bottom-2 left-[5px] w-px bg-line" aria-hidden />
            {list.map((e) => (
              <Entry key={e.id} carId={car.carId} e={e} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function BookEmpty({ car }: { car: CarSummary }) {
  const b = t.car.book;
  const old = car.appVersion && !versionAtLeast(car.appVersion, BOOK_SYNC_VERSION);
  return (
    <div className={`${hudPanel} space-y-3 p-5 text-sm`}>
      <p className="flex items-center gap-2 font-medium">
        <Icon name="clock" className="size-5 text-accent" />
        {b.empty}
      </p>
      <p className="text-muted">{b.emptyHow}</p>
      {car.appVersion && <p className={old ? 'text-warn' : 'text-muted'}>{old ? b.phoneOld(car.appVersion) : b.phoneVersion(car.appVersion)}</p>}
      <p className="text-xs text-muted">{b.notSynced}</p>
    </div>
  );
}

function Entry({ carId, e }: { carId: string; e: BookEntry }) {
  const b = t.car.book;
  const [open, setOpen] = useState(false);
  const [big, setBig] = useState<string | null>(null);
  const isAuto = !!e.auto;
  const failed = e.auto?.ok === false;
  const color = failed ? HUD.red : isAuto ? HUD.muted : HUD.cyan;
  const who = e.doneBy === 'self' ? b.self : e.doneBy === 'shop' || e.shop ? (e.shop ?? b.shop) : null;
  return (
    <li className="relative">
      <span className="absolute top-4 -left-5 size-[11px] rounded-full border-2" style={{ borderColor: color, background: isAuto ? 'transparent' : color, boxShadow: `0 0 8px ${rgba(color, 0.7)}` }} aria-hidden />
      <div className={`${hudPanel} overflow-hidden`}>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="tap flex min-h-11 w-full items-start gap-3 px-4 py-3 text-left">
          <span className="min-w-0 flex-1">
            <span className="block font-mono text-[11px] text-muted">
              {day(e.date)}
              {e.km != null && e.km > 0 ? ` · ${km(e.km)}` : ''}
            </span>
            <span className="mt-0.5 block text-[15px] leading-snug">{e.title || '—'}</span>
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <Tag>{b.categories[e.category] ?? e.category}</Tag>
              {isAuto && <Tag color={failed ? HUD.red : HUD.violet}>{`${b.autoBadge} · ${b.auto[e.auto!.kind] ?? e.auto!.kind}`}</Tag>}
              {e.addedBy === 'claude' && <Tag color={HUD.violet}>{b.addedByClaude}</Tag>}
              {who && <span className="text-xs text-muted">{who}</span>}
              {e.attachments.length > 0 && (
                <span className="flex items-center gap-1 text-xs text-muted">
                  <Icon name="photo" className="size-3.5" />
                  {e.attachments.length}
                </span>
              )}
            </span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            {e.total > 0 && <span className="font-mono text-sm">{eur(e.total)}</span>}
            <Icon name={open ? 'up' : 'down'} className="size-4 text-muted" />
          </span>
        </button>
        {open && (
          <div className="space-y-3 border-t border-line/60 px-4 py-3 text-sm">
            {e.parts.length > 0 && (
              <div>
                <h4 className="hud-label mb-1 text-[10px] text-accent">{b.parts}</h4>
                <ul className="divide-y divide-line/50">
                  {e.parts.map((p, i) => (
                    <li key={i} className="flex items-start gap-3 py-1.5">
                      <span className="min-w-0 flex-1">
                        {p.name}
                        <span className="block font-mono text-[11px] text-muted">
                          {[p.number, p.brand, p.shop].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="shrink-0 text-right font-mono text-xs text-muted">
                        {p.qty} ×{p.price != null ? ` ${eur(p.price)}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(e.total > 0 || e.labour != null) && (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 font-mono text-xs">
                {e.partsCost > 0 && (
                  <>
                    <dt className="text-muted">{b.parts}</dt>
                    <dd className="text-right">{eur(e.partsCost)}</dd>
                  </>
                )}
                {e.labour != null && (
                  <>
                    <dt className="text-muted">{b.labour}</dt>
                    <dd className="text-right">{eur(e.labour)}</dd>
                  </>
                )}
                <dt className="text-muted">{b.total}</dt>
                <dd className="text-right font-medium">{eur(e.total)}</dd>
              </dl>
            )}
            {e.notes && (
              <div>
                <h4 className="hud-label mb-1 text-[10px] text-accent">{b.notes}</h4>
                <p className="whitespace-pre-wrap">{e.notes}</p>
              </div>
            )}
            {e.fixesFaults.length > 0 && (
              <div>
                <h4 className="hud-label mb-1 text-[10px] text-accent">{b.fixes}</h4>
                <ul className="space-y-0.5">
                  {e.fixesFaults.map((f, i) => (
                    <li key={i}>
                      <span className="font-mono text-xs text-muted">{f.moduleId}</span> {f.title}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {e.auto && e.auto.changes.length > 0 && (
              <div>
                <h4 className="hud-label mb-1 text-[10px] text-accent">{b.changes}</h4>
                <ul className="space-y-0.5 font-mono text-xs">
                  {e.auto.changes.map((c, i) => (
                    <li key={i}>
                      {c.moduleId} {c.keyword}: <span className="text-muted">{c.from}</span> → {c.to}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {e.auto && e.auto.details.length > 0 && (
              <div>
                <h4 className="hud-label mb-1 text-[10px] text-accent">{b.details}</h4>
                <ul className="space-y-0.5 font-mono text-xs text-muted">
                  {e.auto.details.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </div>
            )}
            {e.attachments.length > 0 && (
              <div>
                <h4 className="hud-label mb-1 text-[10px] text-accent">{b.photos}</h4>
                <div className="flex flex-wrap gap-2">
                  {e.attachments.map((a) =>
                    a.preview ? (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => setBig(a.id)}
                        className="tap relative size-20 overflow-hidden rounded-xl border border-line"
                        aria-label={`${a.kind === 'receipt' ? b.receipt : b.photo}${a.caption ? `: ${a.caption}` : ''}`}
                      >
                        <img src={bookPreviewUrl(carId, e.id, a.id)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
                        {a.kind === 'receipt' && <span className="absolute inset-x-0 bottom-0 bg-bg/80 text-center text-[10px]">{b.receipt}</span>}
                      </button>
                    ) : (
                      <span key={a.id} className="grid size-20 place-items-center rounded-xl border border-dashed border-line p-1 text-center text-[10px] text-muted">
                        {a.kind === 'receipt' ? b.receipt : b.photo}
                        <br />
                        {b.noPreview}
                      </span>
                    ),
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {big && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-bg/90 p-4" role="dialog" aria-modal="true" onClick={() => setBig(null)}>
          <img src={bookPreviewUrl(carId, e.id, big)} alt="" className="max-h-[70vh] w-full max-w-md rounded-xl object-contain [image-rendering:auto]" />
          {e.attachments.find((a) => a.id === big)?.caption && <p className="text-sm">{e.attachments.find((a) => a.id === big)!.caption}</p>}
          <p className="text-xs text-muted">{b.previewOnly}</p>
          <button type="button" className="tap h-11 rounded-full border border-line px-5 text-sm" onClick={() => setBig(null)}>
            {b.close}
          </button>
        </div>
      )}
    </li>
  );
}

function Tag({ children, color = HUD.cyan }: { children: string; color?: string }) {
  return (
    <span className="rounded-full border px-2 py-0.5 text-[11px] leading-tight" style={{ borderColor: rgba(color, 0.45), color: 'var(--color-text)', background: rgba(color, 0.08) }}>
      {children}
    </span>
  );
}

function Costs({ costs }: { costs: BookCosts }) {
  const b = t.car.book;
  const max = Math.max(1, ...costs.perCategory.map((c) => c.total));
  const split = costs.parts + costs.labour + costs.other;
  return (
    <section className={`${hudPanel} space-y-3 p-4`} aria-labelledby="book-costs">
      <h3 id="book-costs" className="hud-label text-[10px] text-accent">
        {b.costs}
      </h3>
      {costs.allTime <= 0 ? (
        <p className="text-sm text-muted">{b.noCosts}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl bg-surface-2 p-3">
              <p className="text-xs text-muted">{b.thisYear}</p>
              <p className="mt-0.5 font-mono text-lg">{eur(costs.thisYear)}</p>
            </div>
            <div className="rounded-xl bg-surface-2 p-3">
              <p className="text-xs text-muted">{b.allTime}</p>
              <p className="mt-0.5 font-mono text-lg">{eur(costs.allTime)}</p>
            </div>
          </div>
          <div>
            <h4 className="mb-1.5 text-xs text-muted">{b.split}</h4>
            <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
              {costs.parts > 0 && <span style={{ flex: costs.parts, background: HUD.cyan }} />}
              {costs.labour > 0 && <span style={{ flex: costs.labour, background: HUD.violet }} />}
              {costs.other > 0 && <span style={{ flex: costs.other, background: rgba(HUD.muted, 0.6) }} />}
            </div>
            <dl className="mt-2 grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 text-xs">
              {(
                [
                  [b.parts, costs.parts, HUD.cyan],
                  [b.labour, costs.labour, HUD.violet],
                  [b.other, costs.other, rgba(HUD.muted, 0.6)],
                ] as const
              )
                .filter(([, v]) => v > 0)
                .map(([label, v, c]) => (
                  <div key={label} className="contents">
                    <span className="size-2 rounded-full" style={{ background: c }} aria-hidden />
                    <dt className="text-muted">{label}</dt>
                    <dd className="text-right font-mono">
                      {eur(v)} <span className="text-muted">· {Math.round((v / split) * 100)}%</span>
                    </dd>
                  </div>
                ))}
            </dl>
          </div>
          <div>
            <h4 className="mb-1.5 text-xs text-muted">{b.perCategory}</h4>
            <ul className="space-y-1.5 text-xs">
              {costs.perCategory.map((c) => (
                <li key={c.category} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-2">
                  <span className="truncate">{b.categories[c.category] ?? c.category}</span>
                  <span className="h-2 rounded-r" style={{ width: `${Math.max(2, (c.total / max) * 100)}%`, background: HUD.cyan }} aria-hidden />
                  <span className="text-right font-mono">{eur(c.total)}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}

function KmLine({ points }: { points: KmPoint[] }) {
  const b = t.car.book;
  const W = 320;
  const H = 110;
  const plot = kmPlot(points, W, H);
  const [sel, setSel] = useState<number | null>(null);
  if (!plot) return null;
  const p = sel != null ? plot.points[sel] : plot.points[plot.points.length - 1];
  return (
    <section className={`${hudPanel} space-y-2 p-4`} aria-labelledby="book-km">
      <h3 id="book-km" className="hud-label text-[10px] text-accent">
        {b.km}
      </h3>
      {p && (
        <p className="text-xs">
          <span className="font-mono">{km(p.km)}</span> <span className="text-muted">· {day(p.date)} · {p.source === 'mileage' ? b.kmFromCar : p.title}</span>
        </p>
      )}
      <svg viewBox={`-6 -6 ${W + 12} ${H + 12}`} className="w-full" role="img" aria-label={`${b.km}: ${km(plot.minKm)} – ${km(plot.maxKm)}`}>
        <line x1="0" y1={H} x2={W} y2={H} stroke={rgba(HUD.muted, 0.35)} />
        <path d={plot.path} fill="none" stroke={HUD.cyan} strokeWidth="2" strokeLinejoin="round" />
        {plot.points.map((pt, i) => (
          <g key={i} onClick={() => setSel(i)} onPointerEnter={() => setSel(i)} className="cursor-pointer">
            <circle cx={pt.x} cy={pt.y} r="14" fill="transparent" />
            <circle
              cx={pt.x}
              cy={pt.y}
              r={sel === i ? 5 : 4}
              fill={pt.source === 'mileage' ? HUD.cyan : 'var(--color-bg)'}
              stroke={HUD.cyan}
              strokeWidth="2"
            />
          </g>
        ))}
      </svg>
      <div className="flex justify-between font-mono text-[10px] text-muted">
        <span>{day(plot.from)}</span>
        <span>{day(plot.to)}</span>
      </div>
      <p className="flex flex-wrap gap-x-4 text-[11px] text-muted">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full" style={{ background: HUD.cyan }} aria-hidden />
          {b.kmFromCar}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full border-2" style={{ borderColor: HUD.cyan }} aria-hidden />
          {b.kmTyped}
        </span>
      </p>
    </section>
  );
}
