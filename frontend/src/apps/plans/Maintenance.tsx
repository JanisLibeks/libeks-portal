import { useMemo, useState } from 'react';
import { BottomSheet } from '../../components/BottomSheet';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { euros, groupTasks, inSeason, useMaintenance, usePlansPost, type TaskGroup, type TaskInput } from './care';
import { Block, List } from './Ideas';
import type { TaskView } from './schema';
import { Badge, Button, Card, Field, Section, inputCls, areaCls, parseRange } from './ui';

const AREAS = ['heating', 'water', 'roof', 'facade', 'windows', 'garage', 'garden', 'safety', 'electric', 'interior'] as const;
const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
const ORDER: TaskGroup[] = ['proposed', 'overdue', 'month', 'later'];
const today = () => new Date().toISOString().slice(0, 10);

/** Apkope: maintenance grouped Overdue / This month / Later, "done" log, own tasks, AI proposals. */
export function Maintenance() {
  const p = t.plans;
  const q = useMaintenance();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const groups = useMemo(() => groupTasks(q.data ?? []), [q.data]);
  const month = new Date().getMonth() + 1;
  const open = q.data?.find((x) => x.id === openId) ?? null;

  if (q.isPending) return <Skeleton className="h-[50dvh]" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <p className="flex-1 text-sm text-muted">{p.maintIntro}</p>
        <Button onClick={() => setAdding(true)}>{p.addTask}</Button>
      </div>
      {ORDER.filter((g) => groups[g].length > 0).map((g) => (
        <Section key={g} title={`${p.groups[g]} · ${groups[g].length}`}>
          <div className="space-y-2">
            {groups[g].map((x) => (
              <Card key={x.id} onClick={() => setOpenId(x.id)} highlight={g === 'proposed'}>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold">{x.title}</h3>
                  <Badge tone={x.overdue ? 'bad' : g === 'proposed' ? 'warn' : x.due ? 'accent' : 'muted'}>
                    {x.nextDue ?? p.never}
                  </Badge>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Badge>{p.areas[x.area]}</Badge>
                  <Badge>{p.every(x.every)}</Badge>
                  <Badge>{p.whoLabels[x.who]}</Badge>
                  {x.season && <Badge tone={inSeason(x.season, month) ? 'ok' : 'muted'}>{p.seasons[x.season]}{inSeason(x.season, month) ? ` · ${p.seasonNow}` : ''}</Badge>}
                  <Badge>{x.origin === 'repo' ? p.suggested : x.source === 'ai' ? p.aiProposed : p.own}</Badge>
                </div>
              </Card>
            ))}
          </div>
        </Section>
      ))}
      <TaskSheet key={openId ?? 'none'} task={open} onClose={() => setOpenId(null)} />
      <TaskForm open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}

function TaskSheet({ task: x, onClose }: { task: TaskView | null; onClose: () => void }) {
  const p = t.plans;
  const post = usePlansPost('maintenance');
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const id = x ? encodeURIComponent(x.id) : '';
  return (
    <BottomSheet open={Boolean(x)} onClose={onClose} title={x?.title ?? ''}>
      {x && (
        <div className="space-y-4 pb-2 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            <dt className="text-muted">{p.fArea}</dt>
            <dd className="text-right">{p.areas[x.area]}</dd>
            <dt className="text-muted">{p.fEvery}</dt>
            <dd className="text-right">{p.every(x.every)}{x.season ? ` · ${p.seasons[x.season]}` : ''}</dd>
            <dt className="text-muted">{p.fWho}</dt>
            <dd className="text-right">{p.whoLabels[x.who]}{x.minutes ? ` · ${x.minutes} min` : ''}</dd>
            {x.costPro && (
              <>
                <dt className="text-muted">{p.pro}</dt>
                <dd className="text-right font-mono">{euros(x.costPro)}</dd>
              </>
            )}
            <dt className="text-muted">{p.lastDone}</dt>
            <dd className="text-right font-mono">{x.lastDone ?? p.never}</dd>
            <dt className="text-muted">{p.nextDue}</dt>
            <dd className={`text-right font-mono ${x.overdue ? 'text-danger' : ''}`}>{x.nextDue ?? '—'}</dd>
          </dl>
          {x.steps.length > 0 && <Block title={p.how}><List items={x.steps} ordered /></Block>}

          {x.status === 'proposed' ? (
            <div className="grid grid-cols-2 gap-2">
              <Button kind="primary" disabled={post.isPending} onClick={() => post.mutate({ path: `maintenance/${id}/accept` }, { onSuccess: onClose })}>{p.accept}</Button>
              <Button kind="danger" disabled={post.isPending} onClick={() => post.mutate({ path: `maintenance/${id}/reject` }, { onSuccess: onClose })}>{p.reject}</Button>
            </div>
          ) : (
            <form
              className="space-y-2 rounded-xl border border-line p-3"
              onSubmit={(e) => {
                e.preventDefault();
                post.mutate({ path: `maintenance/${id}/done`, body: { date, ...(note.trim() ? { note: note.trim() } : {}) } }, { onSuccess: () => setNote('') });
              }}
            >
              <div className="grid grid-cols-2 gap-2">
                <Field label={p.fDate}><input type="date" className={inputCls} value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></Field>
                <Field label={p.fNote}><input className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
              </div>
              <Button kind="primary" type="submit" disabled={post.isPending || !date}>✓ {p.markDone}</Button>
            </form>
          )}

          <Block title={p.history}>
            {x.history.length === 0 ? (
              <p className="text-muted">{p.noHistory}</p>
            ) : (
              <ul className="space-y-1">
                {x.history.map((h, k) => (
                  <li key={k} className="flex gap-3">
                    <span className="font-mono">{h.date}</span>
                    {h.note && <span className="text-muted">{h.note}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Block>
          {post.isError && <p className="text-danger">{p.saveFailed}</p>}
          {x.origin === 'own' && x.status !== 'proposed' && (
            <Button kind="danger" disabled={post.isPending} onClick={() => post.mutate({ path: `maintenance/${id}/delete` }, { onSuccess: onClose })}>{p.delete}</Button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

function TaskForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = t.plans;
  const post = usePlansPost<TaskInput>('maintenance');
  const empty = { title: '', area: 'interior', every: '12', season: '', who: 'diy', minutes: '', proA: '', proB: '', steps: '' };
  const [f, setF] = useState(empty);
  const every = Number(f.every);
  const valid = f.title.trim() && Number.isInteger(every) && every >= 1 && every <= 240;
  const submit = () => {
    if (!valid) return;
    const cost = parseRange(f.proA, f.proB);
    const minutes = Number(f.minutes);
    const body: TaskInput = {
      title: f.title.trim(),
      area: f.area as TaskView['area'],
      every,
      who: f.who as TaskView['who'],
      steps: f.steps.split('\n').map((s) => s.trim()).filter(Boolean),
      ...(f.season ? { season: f.season as TaskView['season'] } : {}),
      ...(f.minutes && Number.isInteger(minutes) && minutes >= 0 ? { minutes } : {}),
      ...(cost ? { costPro: cost } : {}),
    };
    post.mutate({ path: 'maintenance', body }, { onSuccess: () => { setF(empty); onClose(); } });
  };
  return (
    <BottomSheet open={open} onClose={onClose} title={p.newTask}>
      <form className="space-y-3 pb-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label={p.fTitle}><input className={inputCls} value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label={p.fArea}>
            <select className={inputCls} value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })}>
              {AREAS.map((a) => <option key={a} value={a}>{p.areas[a]}</option>)}
            </select>
          </Field>
          <Field label={p.fEvery}><input className={inputCls} inputMode="numeric" value={f.every} onChange={(e) => setF({ ...f, every: e.target.value })} /></Field>
          <Field label={p.fSeason}>
            <select className={inputCls} value={f.season} onChange={(e) => setF({ ...f, season: e.target.value })}>
              <option value="">—</option>
              {SEASONS.map((s) => <option key={s} value={s}>{p.seasons[s]}</option>)}
            </select>
          </Field>
          <Field label={p.fWho}>
            <select className={inputCls} value={f.who} onChange={(e) => setF({ ...f, who: e.target.value })}>
              <option value="diy">{p.whoLabels.diy}</option>
              <option value="pro">{p.whoLabels.pro}</option>
            </select>
          </Field>
          <Field label={p.fMinutes}><input className={inputCls} inputMode="numeric" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} /></Field>
        </div>
        <Field label={p.fCostPro}>
          <div className="grid grid-cols-2 gap-2">
            <input className={inputCls} inputMode="numeric" value={f.proA} onChange={(e) => setF({ ...f, proA: e.target.value })} />
            <input className={inputCls} inputMode="numeric" value={f.proB} onChange={(e) => setF({ ...f, proB: e.target.value })} />
          </div>
        </Field>
        <Field label={p.fHow}><textarea className={areaCls} value={f.steps} onChange={(e) => setF({ ...f, steps: e.target.value })} /></Field>
        {post.isError && <p className="text-sm text-danger">{p.saveFailed}</p>}
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={onClose}>{p.cancel}</Button>
          <Button kind="primary" type="submit" disabled={!valid || post.isPending}>{p.save}</Button>
        </div>
      </form>
    </BottomSheet>
  );
}
