import { useState } from 'react';
import { BottomSheet } from '../../components/BottomSheet';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { useIdeas, usePainPoints, usePlansPost, type PainInput } from './care';
import { Block, List } from './Ideas';
import type { House, PainPoint } from './schema';
import { Badge, Button, Card, Field, Pill, areaCls, inputCls } from './ui';

const SEASONS = ['winter', 'summer', 'all'] as const;

/** Problēmas: the owner's own pain points, most annoying first, with the ideas that address them. */
export function PainPoints({ house }: { house: House | undefined }) {
  const p = t.plans;
  const pains = usePainPoints();
  const ideas = useIdeas();
  const [edit, setEdit] = useState<PainPoint | 'new' | null>(null);
  const rooms = (house?.levels ?? []).flatMap((l) => l.rooms.map((r) => ({ id: r.id, name: `${r.name} (${l.name})` })));
  const roomName = (id: string) => rooms.find((r) => r.id === id)?.name ?? id;

  if (pains.isPending) return <Skeleton className="h-[40dvh]" />;
  if (pains.isError) return <ErrorState error={pains.error} onRetry={() => void pains.refetch()} />;

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <p className="flex-1 text-sm text-muted">{p.painsIntro}</p>
        <Button onClick={() => setEdit('new')}>{p.addPain}</Button>
      </div>
      {pains.data.length === 0 && <p className="text-sm text-muted">{p.noPains}</p>}
      <div className="space-y-2">
        {pains.data.map((x) => {
          const n = (ideas.data ?? []).filter((i) => i.painPoints?.includes(x.id) && i.status !== 'rejected').length;
          return (
            <Card key={x.id} onClick={() => setEdit(x)}>
              <div className="flex items-start justify-between gap-2">
                <h3 className={`font-semibold ${x.status === 'solved' ? 'text-muted line-through' : ''}`}>{x.title}</h3>
                <Badge tone={x.status === 'solved' ? 'ok' : x.priority === 1 ? 'bad' : x.priority === 2 ? 'warn' : 'muted'}>
                  {x.status === 'solved' ? p.solved : p.priorities[x.priority]}
                </Badge>
              </div>
              {x.detail && <p className="mt-1 line-clamp-2 text-sm text-muted">{x.detail}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {x.season && <Badge>{p.seasons[x.season]}</Badge>}
                {x.where?.map((w) => <Badge key={w}>{roomName(w)}</Badge>)}
                {n > 0 && <Badge tone="accent">{p.ideasTab}: {n}</Badge>}
              </div>
            </Card>
          );
        })}
      </div>
      <PainForm key={edit === 'new' ? 'new' : edit?.id ?? 'none'} pain={edit} rooms={rooms} onClose={() => setEdit(null)} ideas={(ideas.data ?? []).filter((i) => edit && edit !== 'new' && i.painPoints?.includes(edit.id) && i.status !== 'rejected').map((i) => i.title)} />
    </div>
  );
}

function PainForm({ pain, rooms, ideas, onClose }: { pain: PainPoint | 'new' | null; rooms: { id: string; name: string }[]; ideas: string[]; onClose: () => void }) {
  const p = t.plans;
  const post = usePlansPost<PainInput>('pain-points');
  const cur = pain && pain !== 'new' ? pain : null;
  const [f, setF] = useState({
    title: cur?.title ?? '',
    detail: cur?.detail ?? '',
    where: cur?.where ?? [],
    season: cur?.season ?? '',
    priority: cur?.priority ?? 2,
  });
  const body = (status?: PainPoint['status']): PainInput => ({
    title: f.title.trim(),
    priority: f.priority as PainPoint['priority'],
    ...(f.detail.trim() ? { detail: f.detail.trim() } : {}),
    ...(f.where.length ? { where: f.where } : {}),
    ...(f.season ? { season: f.season as PainPoint['season'] } : {}),
    ...(status ? { status } : {}),
  });
  const save = (status?: PainPoint['status']) => {
    if (!f.title.trim()) return;
    post.mutate({ path: cur ? `pain-points/${encodeURIComponent(cur.id)}` : 'pain-points', body: body(status ?? cur?.status) }, { onSuccess: onClose });
  };
  const remove = () => cur && post.mutate({ path: `pain-points/${encodeURIComponent(cur.id)}/delete` }, { onSuccess: onClose });

  return (
    <BottomSheet open={pain !== null} onClose={onClose} title={cur ? p.editPain : p.newPain}>
      <form className="space-y-3 pb-2" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label={p.fTitle}><input className={inputCls} value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label={p.fDetail}><textarea className={areaCls} value={f.detail} maxLength={2000} onChange={(e) => setF({ ...f, detail: e.target.value })} /></Field>
        <div className="space-y-1 text-sm">
          <span className="text-muted">{p.fPriority}</span>
          <div className="flex gap-2">
            {([1, 2, 3] as const).map((n) => <Pill key={n} on={f.priority === n} onClick={() => setF({ ...f, priority: n })}>{p.priorities[n]}</Pill>)}
          </div>
        </div>
        <div className="space-y-1 text-sm">
          <span className="text-muted">{p.fSeason}</span>
          <div className="flex flex-wrap gap-2">
            {SEASONS.map((s) => <Pill key={s} on={f.season === s} onClick={() => setF({ ...f, season: f.season === s ? '' : s })}>{p.seasons[s]}</Pill>)}
          </div>
        </div>
        {rooms.length > 0 && (
          <div className="space-y-1 text-sm">
            <span className="text-muted">{p.fWhere}</span>
            <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
              {rooms.map((r) => (
                <Pill key={r.id} on={f.where.includes(r.id)} onClick={() => setF({ ...f, where: f.where.includes(r.id) ? f.where.filter((x) => x !== r.id) : [...f.where, r.id] })}>{r.name}</Pill>
              ))}
            </div>
          </div>
        )}
        {cur && <Block title={p.ideasFor}>{ideas.length ? <List items={ideas} /> : <p className="text-sm text-muted">{p.noIdeasFor}</p>}</Block>}
        {post.isError && <p className="text-sm text-danger">{p.saveFailed}</p>}
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={onClose}>{p.cancel}</Button>
          <Button kind="primary" type="submit" disabled={!f.title.trim() || post.isPending}>{p.save}</Button>
        </div>
        {cur && (
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={() => save(cur.status === 'solved' ? 'open' : 'solved')} disabled={post.isPending}>{cur.status === 'solved' ? p.reopen : p.markSolved}</Button>
            <Button kind="danger" onClick={remove} disabled={post.isPending}>{p.delete}</Button>
          </div>
        )}
      </form>
    </BottomSheet>
  );
}
