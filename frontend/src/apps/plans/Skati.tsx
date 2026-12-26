import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost } from '../../api/client';
import { useMe } from '../../api/queries';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { PanoViewer, type PanoPoint } from './PanoViewer';
import { Badge, Button, Pill, PillRow } from './ui';
import {
  groupOf,
  paintGroups,
  rendersDiffer,
  shownSet,
  usePanoramas,
  useRenders,
  variantColours,
  type PanoView,
  type RenderJob,
  type TimeOfDay,
  type WorkerState,
} from './panoData';
import type { House, Pt } from './schema';

/** Skati: walk through the 360° renders; day/evening; a variant's colours live, its materials as a PC render. */
export default function Skati({ house }: { house: House }) {
  const s = t.plans.skati;
  const pano = usePanoramas();
  const qp = new URLSearchParams(window.location.search);
  const [viewId, setViewId] = useState<string | null>(() => qp.get('view'));
  const [time, setTime] = useState<TimeOfDay>(() => (qp.get('time') === 'evening' ? 'evening' : 'day'));
  const [variantId, setVariantId] = useState<string | null>(() => qp.get('variant'));
  const [paint, setPaint] = useState<Record<string, Record<number, string>>>({});
  const [group, setGroup] = useState('walls');

  if (pano.isPending) return <Skeleton className="h-[60dvh]" />;
  if (pano.isError)
    return pano.error instanceof ApiError && pano.error.status === 404 ? (
      <p className="rounded-card border border-line bg-surface p-5 text-sm text-muted">{s.oldBackend}</p>
    ) : (
      <ErrorState error={pano.error} onRetry={() => void pano.refetch()} />
    );
  const m = pano.data.manifest;
  if (!m || m.views.length === 0) return <p className="rounded-card border border-line bg-surface p-5 text-sm text-muted">{s.none}</p>;

  const view = m.views.find((v) => v.id === viewId) ?? m.views.find((v) => v.id === m.start) ?? m.views[0]!;
  return (
    <SkatiView
      house={house}
      views={m.views}
      swatches={m.swatches}
      view={view}
      time={time === 'evening' && !view.variants.evening && variantId === null ? 'day' : time}
      setTime={setTime}
      onView={setViewId}
      variantId={variantId}
      setVariantId={setVariantId}
      paint={paint[view.id] ?? {}}
      setPaint={(c) => setPaint((p) => ({ ...p, [view.id]: c }))}
      group={group}
      setGroup={setGroup}
      worker={pano.data.worker}
    />
  );
}

function SkatiView({
  house,
  views,
  swatches,
  view,
  time,
  setTime,
  onView,
  variantId,
  setVariantId,
  paint,
  setPaint,
  group,
  setGroup,
  worker: worker0,
}: {
  house: House;
  views: PanoView[];
  swatches: { name: string; hex: string }[];
  view: PanoView;
  time: TimeOfDay;
  setTime: (t: TimeOfDay) => void;
  onView: (id: string) => void;
  variantId: string | null;
  setVariantId: (id: string | null) => void;
  paint: Record<number, string>;
  setPaint: (c: Record<number, string>) => void;
  group: string;
  setGroup: (g: string) => void;
  worker: WorkerState;
}) {
  const s = t.plans.skati;
  const variants = house.variants ?? [];
  const variant = variants.find((v) => v.id === variantId) ?? null;
  const renders = useRenders(variant ? variant.id : null);
  const worker = renders.data?.worker ?? worker0;
  const job = renders.data?.jobs.find((j) => j.view === view.id && j.time === time) ?? null;
  const set = useMemo(() => shownSet(view, time, job), [view, time, job]);
  const fromVariant = useMemo(() => (variant ? variantColours(house, set.surfaces, variant.overrides) : {}), [house, set.surfaces, variant]);
  // a finished render already shows the variant; otherwise its paint colours are applied live
  const colours = useMemo(() => ({ ...(job?.status === 'done' ? {} : fromVariant), ...paint }), [fromVariant, paint, job]);
  const links: PanoPoint[] = useMemo(
    () => view.links.flatMap((id) => views.filter((v) => v.id === id).map((v) => ({ id: v.id, label: v.short || v.name, at: v.at, floor: v.floor }))),
    [view, views],
  );
  const groups = paintGroups(set.surfaces, { walls: s.allWalls, ceiling: s.ceiling, facade: s.facade });
  const g = groups.find((x) => x.key === group) ?? groups[0];
  const recolourable = Boolean(set.urls.light && set.urls.mask) && groups.length > 0;
  const needsRender = variant !== null && rendersDiffer(variant.overrides);

  const doPaint = (hex: string) => {
    if (!g) return;
    const next = { ...paint };
    for (const i of g.items) next[i] = hex;
    setPaint(next);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="relative h-[58dvh] min-h-72 overflow-hidden rounded-card border border-line">
        <PanoViewer set={set} from={view} yaw0={view.yaw} links={links} colours={colours} onJump={onView} />
        <div className="pointer-events-none absolute top-2 left-2 rounded-full bg-black/60 px-3 py-1 text-sm text-white">
          {view.name} · {time === 'evening' ? s.evening : s.day}
          {job?.status === 'done' ? ` · ${variant?.name ?? ''}` : ''}
        </div>
      </div>

      <label className="block min-w-0 text-sm">
        <span className="sr-only">{s.view}</span>
        <select value={view.id} onChange={(e) => onView(e.target.value)} className="h-11 w-full min-w-0 max-w-full truncate rounded-xl border border-line bg-bg px-3 text-base text-text">
          {(['ground', 'upper', 'yard'] as const).map((grp) => {
            const vs = views.filter((v) => groupOf(v) === grp);
            return vs.length ? (
              <optgroup key={grp} label={s.groups[grp]}>
                {vs.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
      </label>

      <PillRow>
        <Pill on={time === 'day'} onClick={() => setTime('day')}>
          {s.day}
        </Pill>
        <Pill on={time === 'evening'} onClick={() => setTime('evening')}>
          {s.evening}
        </Pill>
        <span className="mx-1 w-px shrink-0 bg-line" />
        <Pill on={variantId === null} onClick={() => setVariantId(null)}>
          {t.plans.asBuilt}
        </Pill>
        {variants.map((v) => (
          <Pill key={v.id} on={variantId === v.id} onClick={() => setVariantId(v.id)}>
            {v.name}
          </Pill>
        ))}
      </PillRow>
      {time === 'evening' && !view.variants.evening && !job && <p className="text-sm text-muted">{s.noEvening}</p>}

      {needsRender && variant && <RenderBox view={view} time={time} variantId={variant.id} job={job} worker={worker} />}

      {recolourable && (
        <section className="space-y-2 rounded-card border border-line bg-surface p-3">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 text-sm font-semibold">{s.paint}</h2>
            {Object.keys(paint).length > 0 && (
              <button type="button" className="tap h-11 px-2 text-sm text-accent" onClick={() => setPaint({})}>
                {s.reset}
              </button>
            )}
          </div>
          <select value={g?.key} onChange={(e) => setGroup(e.target.value)} className="h-11 w-full min-w-0 max-w-full truncate rounded-xl border border-line bg-bg px-3 text-base text-text" aria-label={s.surface}>
            {groups.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap items-center gap-2">
            {swatches.map((c) => (
              <button key={c.hex} type="button" title={c.name} aria-label={c.name} onClick={() => doPaint(c.hex)} className="tap size-11 rounded-full border border-line" style={{ background: c.hex }} />
            ))}
            <label className="tap grid size-11 place-items-center rounded-full border border-dashed border-line text-xs text-muted">
              <span className="sr-only">{s.ownColour}</span>
              <input type="color" className="size-8 cursor-pointer border-0 bg-transparent p-0" onChange={(e) => doPaint(e.target.value)} />
            </label>
          </div>
          <p className="text-xs text-muted">{s.paintHint}</p>
        </section>
      )}

      <MiniPlan house={house} views={views} current={view} onView={onView} />
      <WorkerAdmin worker={worker} />
    </div>
  );
}

function RenderBox({ view, time, variantId, job, worker }: { view: PanoView; time: TimeOfDay; variantId: string; job: RenderJob | null; worker: WorkerState }) {
  const s = t.plans.skati;
  const qc = useQueryClient();
  const req = useMutation({
    mutationFn: () => apiPost<{ job: RenderJob }>('/api/plans/renders', { view: view.id, time, variant: variantId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['plans', 'renders', variantId] }),
  });
  const waiting = job && (job.status === 'queued' || job.status === 'running');
  return (
    <section className="space-y-2 rounded-card border border-line bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 font-semibold">{s.renderTitle}</h2>
        {job && <Badge tone={job.status === 'done' ? 'ok' : job.status === 'failed' ? 'bad' : 'accent'}>{s.status[job.status]}</Badge>}
      </div>
      {!job && <p className="text-muted">{s.renderHint}</p>}
      {job?.status === 'failed' && <p className="text-danger">{job.error}</p>}
      {waiting && !worker.online && <p className="font-medium text-warn">{s.pcOff}</p>}
      {waiting && worker.online && <p className="text-muted">{s.pcOn(worker.queued)}</p>}
      {(!job || job.status === 'failed') && (
        <Button kind="primary" disabled={req.isPending} onClick={() => req.mutate()}>
          {s.render}
        </Button>
      )}
      {req.isError && <p className="text-danger">{req.error instanceof ApiError ? s.errors(req.error.code) : s.errors('')}</p>}
    </section>
  );
}

/** The level's rooms with the viewpoints; tap a point to go there. */
function MiniPlan({ house, views, current, onView }: { house: House; views: PanoView[]; current: PanoView; onView: (id: string) => void }) {
  const s = t.plans.skati;
  const grp = groupOf(current);
  const levels = [...house.levels].sort((a, b) => a.z - b.z);
  const level = grp === 'upper' ? (levels[1] ?? levels[0]) : levels[0];
  if (!level) return null;
  const shown = views.filter((v) => (grp === 'yard' ? groupOf(v) !== 'upper' : groupOf(v) === grp));
  const pts: Pt[] = [...level.rooms.flatMap((r) => r.polygon), ...shown.map((v) => v.at)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const pad = 800;
  const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
  const r = Math.max(x1 - x0, y1 - y0) / 45;
  return (
    <section className="space-y-2 rounded-card border border-line bg-surface p-3">
      <h2 className="text-sm font-semibold">
        {s.onPlan} · {grp === 'yard' ? s.groups.yard : level.name}
      </h2>
      <svg viewBox={`${x0} ${-y1} ${x1 - x0} ${y1 - y0}`} className="max-h-80 w-full" role="group" aria-label={s.onPlan}>
        {level.rooms.map((room) => (
          <polygon
            key={room.id}
            points={room.polygon.map((p) => `${p[0]},${-p[1]}`).join(' ')}
            className={room.outdoor ? 'fill-transparent stroke-line' : room.id === current.room ? 'fill-accent-soft stroke-accent' : 'fill-surface-2 stroke-line'}
            strokeWidth={r / 6}
          />
        ))}
        {shown.map((v) => {
          const on = v.id === current.id;
          // the direction the panorama starts looking
          const yaw = (v.yaw * Math.PI) / 180;
          return (
            <g key={v.id} onClick={() => onView(v.id)} className="cursor-pointer" role="button" aria-label={v.name}>
              <circle cx={v.at[0]} cy={-v.at[1]} r={r * 2.2} className="fill-transparent" />
              {on && <line x1={v.at[0]} y1={-v.at[1]} x2={v.at[0] + Math.sin(yaw) * r * 3} y2={-v.at[1] - Math.cos(yaw) * r * 3} className="stroke-accent" strokeWidth={r / 3} />}
              <circle cx={v.at[0]} cy={-v.at[1]} r={on ? r * 1.1 : r * 0.8} className={on ? 'fill-accent' : 'fill-text/70'} />
            </g>
          );
        })}
      </svg>
    </section>
  );
}

/** Admins: the key the PC render worker uses (shown once). */
function WorkerAdmin({ worker }: { worker: WorkerState }) {
  const s = t.plans.skati;
  const me = useMe();
  const qc = useQueryClient();
  const [token, setToken] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => apiPost<{ token: string }>('/api/plans/render-worker/token', {}),
    onSuccess: (r) => {
      setToken(r.token);
      void qc.invalidateQueries({ queryKey: ['plans', 'panoramas'] });
    },
  });
  if (!me.data?.isAdmin) return null;
  return (
    <details className="rounded-card border border-line bg-surface p-3 text-sm">
      <summary className="tap flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
        <span className="flex-1">{s.worker}</span>
        <Badge tone={worker.online ? 'ok' : 'muted'}>{worker.configured ? (worker.online ? s.workerOn : s.workerOff) : s.workerNone}</Badge>
      </summary>
      <div className="mt-2 space-y-2">
        <p className="text-muted">{s.workerHint}</p>
        {token ? (
          <p className="rounded-xl border border-warn/60 p-2 break-all">
            {s.tokenOnce}
            <br />
            <code className="text-text select-all">{token}</code>
          </p>
        ) : (
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            {worker.configured ? s.tokenNew : s.tokenCreate}
          </Button>
        )}
      </div>
    </details>
  );
}
