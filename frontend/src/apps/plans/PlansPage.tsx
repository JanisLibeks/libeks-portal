import { lazy, Suspense, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { ApiError } from '../../api/client';
import { useHouse } from './api';
import { Drawings } from './Drawings';
import { InfoSheet } from './InfoSheet';
import { Plan2D } from './Plan2D';
import type { House } from './schema';
import type { Selection } from './selection';

// three.js (~0.5 MB) only loads when the 3D view is opened
const House3D = lazy(() => import('./House3D'));

type Tab = '2d' | '3d' | 'drawings';

/** Plāns: the house in 2D and 3D; tap anything to see what it is and how it is built. */
export function PlansPage() {
  const p = t.plans;
  const house = useHouse();
  const [tab, setTab] = useState<Tab>('2d');
  const [drawingId, setDrawingId] = useState<string | null>(null);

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
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            ['2d', p.view2d],
            ['3d', p.view3d],
            ['drawings', p.drawings],
          ]}
        />
      </div>
      {tab === 'drawings' ? (
        <Drawings openId={drawingId} onOpen={setDrawingId} />
      ) : house.isPending ? (
        <Skeleton className="h-[60dvh]" />
      ) : house.isError ? (
        house.error instanceof ApiError && house.error.status === 404 ? (
          <p className="rounded-card border border-line bg-surface p-5 text-sm text-muted">{p.noData}</p>
        ) : (
          <ErrorState error={house.error} onRetry={() => void house.refetch()} />
        )
      ) : (
        <Viewer house={house.data} mode={tab} onShowDrawing={showDrawing} />
      )}
    </div>
  );
}

function Viewer({ house, mode, onShowDrawing }: { house: House; mode: '2d' | '3d'; onShowDrawing: (id: string) => void }) {
  const p = t.plans;
  const levels = [...house.levels].sort((a, b) => a.z - b.z);
  const [levelId, setLevelId] = useState<string>(levels[0]?.id ?? 'site');
  const [show3dLevel, setShow3dLevel] = useState<string | null>(null);
  const [dims, setDims] = useState(true);
  const [labels, setLabels] = useState(true);
  const [roofOff, setRoofOff] = useState(false);
  const [sel, setSel] = useState<Selection | null>(null);
  const [fitKey, setFitKey] = useState(0);

  return (
    <>
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {mode === '2d' ? (
          <>
            {[...levels.map((l) => [l.id, l.name] as const), ['site', p.site] as const].map(([id, name]) => (
              <Pill key={id} on={levelId === id} onClick={() => setLevelId(id)}>
                {name}
              </Pill>
            ))}
            <span className="w-2 shrink-0" />
            <Pill on={dims} onClick={() => setDims((v) => !v)}>
              {p.dims}
            </Pill>
            <Pill on={labels} onClick={() => setLabels((v) => !v)}>
              {p.labels}
            </Pill>
            <Pill on={false} onClick={() => setFitKey((k) => k + 1)}>
              {p.fit}
            </Pill>
          </>
        ) : (
          <>
            {[[null, p.allLevels] as const, ...levels.map((l) => [l.id, l.name] as const)].map(([id, name]) => (
              <Pill key={id ?? 'all'} on={show3dLevel === id} onClick={() => setShow3dLevel(id)}>
                {name}
              </Pill>
            ))}
            <span className="w-2 shrink-0" />
            <Pill on={roofOff} onClick={() => setRoofOff((v) => !v)}>
              {p.roofOff}
            </Pill>
          </>
        )}
      </div>
      <div className="relative h-[calc(100dvh-15rem)] min-h-80 overflow-hidden rounded-card border border-line bg-bg">
        {mode === '2d' ? (
          <Plan2D house={house} levelId={levelId} showDims={dims} showLabels={labels} sel={sel} onSelect={setSel} fitKey={fitKey} />
        ) : (
          <Suspense fallback={<p className="grid h-full place-items-center text-sm text-muted">{p.loading3d}</p>}>
            <House3D house={house} roofOff={roofOff} showLevel={show3dLevel} sel={sel} onSelect={setSel} />
          </Suspense>
        )}
      </div>
      <p className="text-xs text-muted">{p.intro}</p>
      <InfoSheet house={house} sel={sel} onClose={() => setSel(null)} onShowDrawing={onShowDrawing} />
    </>
  );
}

function Pill({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`tap h-11 shrink-0 rounded-full border px-4 text-sm whitespace-nowrap ${on ? 'border-accent bg-accent-soft text-accent' : 'border-line text-text active:border-accent'}`}
    >
      {children}
    </button>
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
