import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { ApiError, apiPost } from '../../api/client';
import { useHouse } from './api';
import { Drawings } from './Drawings';
import { Ideas } from './Ideas';
import { Maintenance } from './Maintenance';
import { PainPoints } from './PainPoints';
import { Badge, Button, Pill, PillRow } from './ui';
import { centroid } from './geometry';
import { applyVariant, changedFixtures } from './variants';
import { InfoSheet } from './InfoSheet';
import { Plan2D } from './Plan2D';
import type { House, Variant } from './schema';
import type { Selection } from './selection';

// three.js (~0.5 MB) only loads when the 3D view is opened
const House3D = lazy(() => import('./House3D'));
// the panorama viewer only loads when Skati is opened
const Skati = lazy(() => import('./Skati'));

type Tab = '2d' | '3d' | 'skati' | 'drawings' | 'ideas' | 'pains' | 'maint';

/** Plāns: the house in 2D and 3D; tap anything to see what it is and how it is built. */
export function PlansPage() {
  const p = t.plans;
  const house = useHouse();
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    return (['2d', '3d', 'skati', 'drawings', 'ideas', 'pains', 'maint'] as const).find((x) => x === t) ?? '2d';
  });
  const [drawingId, setDrawingId] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);

  const showOnPlan = (targets: string[]) => {
    setHighlight(targets);
    setTab('2d');
  };

  const showDrawing = (id: string) => {
    setTab('drawings');
    setDrawingId(id);
  };

  return (
    <div className="flex flex-col gap-3 pb-4">
      <div className="flex items-center gap-2">
        <Link to="/" aria-label={t.back} className="tap -ml-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2">
          <Icon name="back" className="size-5" />
        </Link>
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">{p.title}</h1>
      </div>
      {/* six tabs: a segmented control that scrolls sideways on a phone */}
      <div className="no-scrollbar -mx-1 overflow-x-auto px-1">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            ['2d', p.view2d],
            ['3d', p.view3d],
            ['skati', p.viewSkati],
            ['drawings', p.drawings],
            ['ideas', p.ideasTab],
            ['pains', p.painsTab],
            ['maint', p.maintTab],
          ]}
        />
      </div>
      {tab === 'drawings' ? (
        <Drawings openId={drawingId} onOpen={setDrawingId} />
      ) : tab === 'ideas' ? (
        <Ideas onShowOnPlan={showOnPlan} />
      ) : tab === 'pains' ? (
        <PainPoints house={house.data} />
      ) : tab === 'maint' ? (
        <Maintenance />
      ) : tab === 'skati' && house.data ? (
        <Suspense fallback={<Skeleton className="h-[60dvh]" />}>
          <Skati house={house.data} />
        </Suspense>
      ) : house.isPending ? (
        <Skeleton className="h-[60dvh]" />
      ) : house.isError ? (
        house.error instanceof ApiError && house.error.status === 404 ? (
          <p className="rounded-card border border-line bg-surface p-5 text-sm text-muted">{p.noData}</p>
        ) : (
          <ErrorState error={house.error} onRetry={() => void house.refetch()} />
        )
      ) : (
        <Viewer house={house.data} mode={tab === '3d' ? '3d' : '2d'} onShowDrawing={showDrawing} highlight={highlight} onClearHighlight={() => setHighlight([])} />
      )}
    </div>
  );
}

function Viewer({
  house: asBuilt,
  mode,
  onShowDrawing,
  highlight,
  onClearHighlight,
}: {
  house: House;
  mode: '2d' | '3d';
  onShowDrawing: (id: string) => void;
  /** element ids from an idea's targets (Rādīt plānā) */
  highlight: string[];
  onClearHighlight: () => void;
}) {
  const p = t.plans;
  const qp = new URLSearchParams(window.location.search);
  const levels = [...asBuilt.levels].sort((a, b) => a.z - b.z);
  const [levelId, setLevelId] = useState<string>(() => { const q = qp.get('plan'); return q && (q === 'site' || levels.some((l) => l.id === q)) ? q : levels[0]?.id ?? 'site'; });
  const [show3dLevel, setShow3dLevel] = useState<string | null>(() => qp.get('level'));
  const narrow = useNarrow();
  // on a phone the dimension chains crowd the plan: off until asked for
  const [dims, setDims] = useState(() => !window.matchMedia(NARROW).matches);
  const [optsOpen, setOptsOpen] = useState(false);
  const [full, setFull] = useState(() => qp.get('full') === '1');
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full]);
  const [labels, setLabels] = useState(true);
  const [roofOff, setRoofOff] = useState(() => qp.get('roof') === 'off');
  const [sel, setSel] = useState<Selection | null>(null);
  const [fitKey, setFitKey] = useState(0);

  // ?heat=1, ?walk=1 (or x,y,heading° in plan mm), ?sun=2026-06-21T15:30 — for links and screenshots
  const [heat, setHeat] = useState(() => qp.get('heat') === '1');
  const [walk, setWalk] = useState(() => qp.has('walk'));
  const [sunOpen, setSunOpen] = useState(false);
  const sunParam = qp.get('sun')?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/);
  const [sunDate, setSunDate] = useState(() => sunParam?.[1] ?? new Date().toISOString().slice(0, 10));
  const [sunHour, setSunHour] = useState(() => (sunParam ? Number(sunParam[2]) + Number(sunParam[3]) / 60 : 13));
  const [furniture, setFurniture] = useState(() => qp.get('furniture') !== '0');

  // design variants
  const variants = asBuilt.variants ?? [];
  const [variantId, setVariantId] = useState<string | null>(() => qp.get('variant'));
  const [compare, setCompare] = useState(false);
  const [arrange, setArrange] = useState(false);
  const [edits, setEdits] = useState<Record<string, { x: number; y: number; turn: number }>>({});
  const variant = variants.find((v) => v.id === variantId) ?? null;
  const editOverrides = useMemo(
    () => Object.entries(edits).map(([id, e]) => ({ target: `fixture:${id}`, field: 'place', value: `${Math.round(e.x)},${Math.round(e.y)},${e.turn}` })),
    [edits],
  );
  const base = useMemo(() => (compare ? asBuilt : applyVariant(asBuilt, variant)), [asBuilt, variant, compare]);
  const house = useMemo(() => (editOverrides.length ? applyVariant(base, { overrides: editOverrides }) : base), [base, editOverrides]);
  const shown = useMemo(() => [...highlight, ...(compare ? [] : changedFixtures(variant)), ...Object.keys(edits)], [highlight, variant, compare, edits]);

  const fixtureCentre = (id: string) => {
    for (const l of house.levels) {
      const f = l.fixtures?.find((x) => x.id === id);
      if (f) return centroid(f.polygon);
    }
    return null;
  };
  const onArrange = (id: string, dx: number, dy: number) => {
    const c = fixtureCentre(id);
    if (!c) return;
    // the edit's centre is absolute; its turn is relative to the piece before arranging
    setEdits((e) => ({ ...e, [id]: { x: c[0] + dx, y: c[1] + dy, turn: e[id]?.turn ?? 0 } }));
  };
  const rotateSel = () => {
    if (sel?.kind !== 'fixture') return;
    const c = fixtureCentre(sel.id);
    if (!c) return;
    setEdits((e) => ({ ...e, [sel.id]: { x: c[0], y: c[1], turn: ((e[sel.id]?.turn ?? 0) + 90) % 360 } }));
  };

  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['plans', 'house'] });
  const decide = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'accept' | 'reject' }) => apiPost<unknown>(`/api/plans/variants/${encodeURIComponent(id)}/${action}`, {}),
    onSuccess: refresh,
  });
  const [name, setName] = useState('');
  const save = useMutation({
    mutationFn: () =>
      apiPost<{ variant: Variant }>('/api/plans/variants', {
        name: name.trim() || p.arrange,
        overrides: [...(variant?.overrides ?? []), ...editOverrides],
        ...(variant && { note: `${p.asBuilt}: ${variant.name} + ${p.arrange.toLowerCase()}` }),
      }),
    onSuccess: async (r) => {
      setEdits({});
      setArrange(false);
      setName('');
      await refresh();
      setVariantId(r.variant.id);
    },
  });
  const links = useMemo(() => house.levels.flatMap((l) => (l.fixtures ?? []).filter((f) => f.link && shown.includes(f.id))), [house, shown]);

  const sunAt = useMemo(() => {
    const d = new Date(`${sunDate}T00:00:00`);
    if (Number.isNaN(d.getTime())) return undefined;
    d.setHours(Math.floor(sunHour), Math.round((sunHour % 1) * 60));
    return d;
  }, [sunDate, sunHour]);
  const hhmm = `${String(Math.floor(sunHour)).padStart(2, '0')}:${String(Math.round((sunHour % 1) * 60)).padStart(2, '0')}`;

  const chooseVariant = (id: string | null) => {
    setVariantId(id);
    setCompare(false);
  };
  const levelPills =
    mode === '2d' ? (
      [...levels.map((l) => [l.id, l.name] as const), ['site', p.site] as const].map(([id, nm]) => (
        <Pill key={id} on={levelId === id} onClick={() => setLevelId(id)}>
          {nm}
        </Pill>
      ))
    ) : (
      <>
        <Pill on={walk} onClick={() => setWalk((v) => !v)}>
          {p.walk}
        </Pill>
        {!walk &&
          [[null, narrow ? p.allLevelsShort : p.allLevels] as const, ...levels.map((l) => [l.id, l.name] as const)].map(([id, nm]) => (
            <Pill key={id ?? 'all'} on={show3dLevel === id} onClick={() => setShow3dLevel(id)}>
              {nm}
            </Pill>
          ))}
      </>
    );
  const optionPills =
    mode === '2d' ? (
      <>
        {levelId !== 'site' && (
          <Pill on={arrange} onClick={() => setArrange((v) => !v)}>
            {p.arrange}
          </Pill>
        )}
        <Pill on={dims} onClick={() => setDims((v) => !v)}>
          {p.dims}
        </Pill>
        <Pill on={labels} onClick={() => setLabels((v) => !v)}>
          {p.labels}
        </Pill>
        <Pill on={false} onClick={() => setFitKey((k) => k + 1)}>
          {p.fit}
        </Pill>
        {highlight.length > 0 && (
          <Pill on onClick={onClearHighlight}>
            {p.showOnPlan} ✕
          </Pill>
        )}
      </>
    ) : (
      <>
        {!walk && (
          <Pill on={roofOff} onClick={() => setRoofOff((v) => !v)}>
            {p.roofOff}
          </Pill>
        )}
        <Pill on={furniture} onClick={() => setFurniture((v) => !v)}>
          {p.furniture}
        </Pill>
        <Pill on={sunOpen} onClick={() => setSunOpen((v) => !v)}>
          {p.sun} {hhmm}
        </Pill>
        <Pill on={heat} onClick={() => setHeat((v) => !v)}>
          {p.heatView}
        </Pill>
      </>
    );
  const optionsActive = mode === '2d' ? arrange || !labels || (narrow ? dims : !dims) || highlight.length > 0 : roofOff || !furniture || heat || sunOpen;
  /** One row: (phone: variant menu) · levels · (phone: "Skats" menu, else the options inline) */
  const toolbar = (
    <>
      <div className="flex items-center gap-2">
      <div className="no-scrollbar -mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-1">
        {narrow && variants.length > 0 && (
          <select
            aria-label={p.variants}
            value={variantId ?? ''}
            onChange={(e) => chooseVariant(e.target.value || null)}
            className={`tap h-11 max-w-40 shrink-0 truncate rounded-full border bg-bg px-3 text-sm ${variantId ? 'border-accent text-accent' : 'border-line text-text'}`}
          >
            <option value="">{p.asBuilt}</option>
            {variants.map((v) => (
              <option key={v.id} value={v.id}>
                {v.status === 'rejected' ? `✕ ${v.name}` : v.name}
              </option>
            ))}
          </select>
        )}
        {levelPills}
        {!narrow && (
          <>
            <span className="w-2 shrink-0" />
            {optionPills}
          </>
        )}
      </div>
      {narrow && (
        <Pill on={optsOpen || optionsActive} onClick={() => setOptsOpen((v) => !v)}>
          {p.viewOptions} {optsOpen ? '▴' : '▾'}
        </Pill>
      )}
      </div>
      {narrow && optsOpen && <div className="flex flex-wrap gap-2">{optionPills}</div>}
    </>
  );

  return (
    <>
      {!narrow && (variants.length > 0 || arrange) && (
        <PillRow>
          <Pill on={variantId === null} onClick={() => chooseVariant(null)}>
            {p.asBuilt}
          </Pill>
          {variants.map((v) => (
            <Pill key={v.id} on={variantId === v.id} onClick={() => chooseVariant(v.id)}>
              {v.status === 'rejected' ? <s>{v.name}</s> : v.name}
            </Pill>
          ))}
        </PillRow>
      )}
      {!full && toolbar}
      {variant && <VariantCard variant={variant} links={links} compare={compare} onCompare={() => setCompare((v) => !v)} deciding={decide.isPending} onDecide={(action) => decide.mutate({ id: variant.id, action })} />}
      {mode === '3d' && sunOpen && (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-surface p-3 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-muted">{p.sunDate}</span>
            <input type="date" value={sunDate} onChange={(e) => setSunDate(e.target.value)} className="h-11 rounded-xl border border-line bg-bg px-3 text-text" />
          </label>
          <label className="flex min-w-60 flex-1 items-center gap-2">
            <span className="text-muted">{p.sunTime}</span>
            <input type="range" min={4} max={22} step={0.25} value={sunHour} onChange={(e) => setSunHour(Number(e.target.value))} className="h-11 flex-1 accent-[var(--color-accent)]" />
            <span className="w-12 font-mono">{hhmm}</span>
          </label>
        </div>
      )}
      {mode === '3d' && heat && <p className="text-xs text-muted">{p.heatLegend}</p>}
      {mode === '2d' && arrange && (
        <div className="flex flex-wrap items-center gap-2 rounded-card border border-accent/50 bg-surface p-3 text-sm">
          <p className="w-full text-muted">{p.arrangeHint}</p>
          <Button disabled={sel?.kind !== 'fixture'} onClick={rotateSel}>
            {p.rotate90}
          </Button>
          {editOverrides.length > 0 && (
            <>
              <span className="text-muted">{p.moved(editOverrides.length)}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={p.variantName} maxLength={80} className="h-11 min-w-40 flex-1 rounded-xl border border-line bg-bg px-3 text-text" />
              <Button kind="primary" disabled={save.isPending} onClick={() => save.mutate()}>
                {p.saveVariant}
              </Button>
              <Button onClick={() => setEdits({})}>{p.discard}</Button>
            </>
          )}
        </div>
      )}
      <div
        className={
          full
            ? 'fixed inset-0 z-30 flex flex-col bg-bg'
            : 'relative flex h-[calc(100dvh-16.5rem)] min-h-80 flex-col sm:h-[calc(100dvh-15rem)] overflow-hidden rounded-card border border-line bg-bg'
        }
      >
        {full && (
          <div className="pt-safe flex flex-col gap-2 border-b border-line/60 bg-bg/90 px-3 pb-2">
            <div className="flex items-center gap-2 pt-2">
              <div className="min-w-0 flex-1">{toolbar}</div>
            </div>
          </div>
        )}
        <div className="relative min-h-0 flex-1">
        {mode === '2d' ? (
          <Plan2D house={house} levelId={levelId} showDims={dims} showLabels={labels} sel={sel} onSelect={setSel} fitKey={fitKey} highlight={shown} onArrange={arrange ? onArrange : undefined} />
        ) : (
          <Suspense fallback={<p className="grid h-full place-items-center text-sm text-muted">{p.loading3d}</p>}>
            <House3D house={house} roofOff={roofOff} showLevel={show3dLevel} sel={sel} onSelect={setSel} furniture={furniture} heat={heat} sunAt={sunAt} walk={walk} />
          </Suspense>
        )}
          <button
            type="button"
            aria-label={full ? p.fullscreenOff : p.fullscreen}
            onClick={() => setFull((v) => !v)}
            className="tap absolute top-2 left-2 grid size-11 place-items-center rounded-full border border-line bg-surface/85 text-text"
          >
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              {full ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /> : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
            </svg>
          </button>
        </div>
      </div>
      <p className="text-xs text-muted">{p.intro}</p>
      <InfoSheet house={house} sel={sel} onClose={() => setSel(null)} onShowDrawing={onShowDrawing} />
    </>
  );
}

const NARROW = '(max-width: 639px)';
/** true on a phone-width screen; follows rotation and window resizes */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const m = window.matchMedia(NARROW);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

function VariantCard({
  variant,
  links,
  compare,
  onCompare,
  deciding,
  onDecide,
}: {
  variant: Variant;
  links: { id: string; name: string; link?: string }[];
  compare: boolean;
  onCompare: () => void;
  deciding: boolean;
  onDecide: (action: 'accept' | 'reject') => void;
}) {
  const p = t.plans;
  const [more, setMore] = useState(false);
  return (
    <div className="space-y-2 rounded-card border border-line bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{variant.name}</span>
        <Badge tone={variant.author === 'ai' ? 'accent' : 'muted'}>{p.variantBy[variant.author]}</Badge>
        <Badge tone={variant.status === 'accepted' ? 'ok' : variant.status === 'rejected' ? 'bad' : 'warn'}>{p.variantStatus[variant.status]}</Badge>
        <span className="text-muted">{p.changes(variant.overrides.length)}</span>
      </div>
      {variant.note && (
        <button type="button" onClick={() => setMore((v) => !v)} className={`w-full text-left whitespace-pre-line text-muted ${more ? '' : 'line-clamp-2'}`}>
          {variant.note}
        </button>
      )}
      {links.map((f) => (
        <a key={f.id} href={f.link} target="_blank" rel="noopener noreferrer" className="block truncate text-accent underline">
          {f.name}
        </a>
      ))}
      <div className="flex flex-wrap gap-2">
        <Pill on={compare} onClick={onCompare}>
          {compare ? p.showingAsBuilt : p.compare}
        </Pill>
        {variant.status === 'proposed' && (
          <>
            <Button kind="primary" disabled={deciding} onClick={() => onDecide('accept')}>
              {p.accept}
            </Button>
            <Button kind="danger" disabled={deciding} onClick={() => onDecide('reject')}>
              {p.reject}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div role="tablist" className="flex shrink-0 rounded-full border border-line p-0.5">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={value === v}
          onClick={() => onChange(v)}
          className={`tap h-10 min-w-11 rounded-full px-3 text-sm ${value === v ? 'bg-accent-soft text-accent' : 'text-muted'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
