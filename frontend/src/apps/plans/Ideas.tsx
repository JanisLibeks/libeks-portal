import { useMemo, useState } from 'react';
import { BottomSheet } from '../../components/BottomSheet';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { euros, hours, sortIdeas, useIdeas, usePainPoints, usePlansPost, type IdeaInput } from './care';
import type { Idea, PainPoint } from './schema';
import { Badge, Button, Card, Field, Pill, PillRow, Section, areaCls, inputCls, parseRange } from './ui';

const CATS = ['heat', 'design', 'comfort', 'maintenance'] as const;
const EFFORTS = ['easy', 'medium', 'big'] as const;

const diyTone = (l: NonNullable<Idea['diy']>['level']) => (l === 'easy' ? 'ok' : l === 'pro-only' ? 'bad' : 'warn');

/** Ieteikumi: suggestions sorted cheap-and-easy first, with pro and DIY estimates. */
export function Ideas({ onShowOnPlan }: { onShowOnPlan: (targets: string[]) => void }) {
  const p = t.plans;
  const ideas = useIdeas();
  const pains = usePainPoints();
  const [cat, setCat] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const list = useMemo(() => sortIdeas((ideas.data ?? []).filter((i) => i.status !== 'rejected' && (!cat || i.category === cat) && (!effort || i.effort === effort))), [ideas.data, cat, effort]);
  const proposed = list.filter((i) => i.status === 'proposed');
  const rest = list.filter((i) => i.status !== 'proposed');
  const open = ideas.data?.find((i) => i.id === openId) ?? null;

  if (ideas.isPending) return <Skeleton className="h-[50dvh]" />;
  if (ideas.isError) return <ErrorState error={ideas.error} onRetry={() => void ideas.refetch()} />;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{p.ideasIntro}</p>
      <PillRow>
        <Pill on={cat === null} onClick={() => setCat(null)}>{p.all}</Pill>
        {CATS.map((c) => (
          <Pill key={c} on={cat === c} onClick={() => setCat(cat === c ? null : c)}>{p.categories[c]}</Pill>
        ))}
      </PillRow>
      <PillRow>
        {EFFORTS.map((e) => (
          <Pill key={e} on={effort === e} onClick={() => setEffort(effort === e ? null : e)}>{p.efforts[e]}</Pill>
        ))}
        <span className="flex-1" />
        <Button onClick={() => setAdding(true)}>{p.addIdea}</Button>
      </PillRow>
      {proposed.length > 0 && (
        <Section title={p.aiProposals}>
          {proposed.map((i) => <IdeaCard key={i.id} idea={i} onOpen={() => setOpenId(i.id)} />)}
        </Section>
      )}
      <div className="space-y-2">
        {rest.length === 0 && proposed.length === 0 && <p className="text-sm text-muted">{p.noIdeas}</p>}
        {rest.map((i) => <IdeaCard key={i.id} idea={i} onOpen={() => setOpenId(i.id)} />)}
      </div>
      <IdeaSheet idea={open} pains={pains.data ?? []} onClose={() => setOpenId(null)} onShowOnPlan={onShowOnPlan} />
      <IdeaForm open={adding} pains={pains.data ?? []} onClose={() => setAdding(false)} />
    </div>
  );
}

function IdeaCard({ idea: i, onOpen }: { idea: Idea; onOpen: () => void }) {
  const p = t.plans;
  return (
    <Card onClick={onOpen} highlight={i.status === 'proposed'}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-semibold">{i.title}</h3>
        <Badge tone={i.status === 'done' ? 'ok' : i.status === 'planned' ? 'accent' : i.status === 'proposed' ? 'warn' : 'muted'}>{p.ideaStatus[i.status]}</Badge>
      </div>
      {i.saving && <p className="mt-1 text-sm text-ok">{i.saving}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <Badge>{p.categories[i.category]}</Badge>
        <Badge>{p.efforts[i.effort]}</Badge>
        <span className="text-muted">{p.pro}:</span>
        <span className="font-mono">{euros(i.costPro)}</span>
        {i.diy && i.diy.level !== 'pro-only' && (
          <>
            <span className="text-muted">· {p.diy}:</span>
            <span className="font-mono">{euros(i.diy.cost)}</span>
            <span className="font-mono text-muted">{hours(i.diy.hours)}</span>
          </>
        )}
        {i.diy && <Badge tone={diyTone(i.diy.level)}>{p.diyLevels[i.diy.level]}</Badge>}
      </div>
    </Card>
  );
}

function IdeaSheet({ idea: i, pains, onClose, onShowOnPlan }: { idea: Idea | null; pains: PainPoint[]; onClose: () => void; onShowOnPlan: (targets: string[]) => void }) {
  const p = t.plans;
  const post = usePlansPost('ideas');
  const setStatus = (status: string) => i && post.mutate({ path: `ideas/${encodeURIComponent(i.id)}/status`, body: { status } }, { onSuccess: onClose });
  const linked = pains.filter((x) => i?.painPoints?.includes(x.id));
  return (
    <BottomSheet open={Boolean(i)} onClose={onClose} title={i?.title ?? ''}>
      {i && (
        <div className="space-y-4 pb-2 text-sm">
          <div className="flex flex-wrap gap-2">
            <Badge>{p.sources[i.source ?? 'repo']}</Badge>
            <Badge>{p.categories[i.category]}</Badge>
            <Badge>{p.efforts[i.effort]}</Badge>
            {i.diy && <Badge tone={diyTone(i.diy.level)}>{p.diyLevels[i.diy.level]}</Badge>}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
            {i.saving && (
              <>
                <dt className="text-muted">{p.saving}</dt>
                <dd className="text-right">{i.saving}</dd>
              </>
            )}
            <dt className="text-muted">{p.pro}</dt>
            <dd className="text-right font-mono">{euros(i.costPro)}</dd>
            {i.diy && i.diy.level !== 'pro-only' && (
              <>
                <dt className="text-muted">{p.diy}</dt>
                <dd className="text-right font-mono">{euros(i.diy.cost)} · {hours(i.diy.hours)}</dd>
              </>
            )}
          </dl>
          <Block title={p.why}><p>{i.why}</p></Block>
          {i.how.length > 0 && <Block title={p.how}><List items={i.how} /></Block>}
          {i.diy && (
            i.diy.level === 'pro-only' ? (
              <p className="rounded-xl border border-danger/50 p-3 text-danger">{p.proOnlyNote}</p>
            ) : null
          )}
          {i.diy?.safety && i.diy.safety.length > 0 && (
            <div className="rounded-xl border border-warn/60 bg-warn/10 p-3">
              <h3 className="mb-1 font-semibold text-warn">⚠ {p.safety}</h3>
              <List items={i.diy.safety} />
            </div>
          )}
          {i.diy && i.diy.tools.length > 0 && <Block title={p.tools}><p>{i.diy.tools.join(', ')}</p></Block>}
          {i.diy && i.diy.steps.length > 0 && <Block title={p.stepsTitle}><List items={i.diy.steps} ordered /></Block>}
          {linked.length > 0 && <Block title={p.addresses}><List items={linked.map((x) => x.title)} /></Block>}
          {i.targets && i.targets.length > 0 && (
            <Button onClick={() => { onShowOnPlan(i.targets!); onClose(); }}>{p.showOnPlan}</Button>
          )}
          {i.status === 'proposed' ? (
            <div className="grid grid-cols-2 gap-2">
              <Button kind="primary" disabled={post.isPending} onClick={() => setStatus('idea')}>{p.accept}</Button>
              <Button kind="danger" disabled={post.isPending} onClick={() => setStatus('rejected')}>{p.reject}</Button>
            </div>
          ) : (
            <div>
              <h3 className="mb-2 font-semibold">{p.setStatus}</h3>
              <div className="flex flex-wrap gap-2">
                {(['idea', 'planned', 'done', 'rejected'] as const).map((s) => (
                  <Pill key={s} on={i.status === s} onClick={() => setStatus(s)}>{p.ideaStatus[s]}</Pill>
                ))}
              </div>
            </div>
          )}
          {post.isError && <p className="text-danger">{p.saveFailed}</p>}
        </div>
      )}
    </BottomSheet>
  );
}

function IdeaForm({ open, pains, onClose }: { open: boolean; pains: PainPoint[]; onClose: () => void }) {
  const p = t.plans;
  const post = usePlansPost<IdeaInput>('ideas');
  const [f, setF] = useState({ title: '', category: 'heat', effort: 'easy', proA: '', proB: '', diyA: '', diyB: '', hA: '', hB: '', why: '', how: '', pains: [] as string[] });
  const set = (k: keyof typeof f, v: string | string[]) => setF((x) => ({ ...x, [k]: v }));
  const costPro = parseRange(f.proA, f.proB);
  const diyCost = parseRange(f.diyA, f.diyB);
  const diyHours = parseRange(f.hA, f.hB);
  const valid = f.title.trim() && f.why.trim() && costPro;
  const submit = () => {
    if (!valid) return;
    const body: IdeaInput = {
      title: f.title.trim(),
      category: f.category as Idea['category'],
      effort: f.effort as Idea['effort'],
      costPro: costPro!,
      why: f.why.trim(),
      how: f.how.split('\n').map((s) => s.trim()).filter(Boolean),
      ...(diyCost ? { diy: { level: 'handy', cost: diyCost, hours: diyHours ?? [0, 0], tools: [], steps: [] } } : {}),
      ...(f.pains.length ? { painPoints: f.pains } : {}),
    };
    post.mutate({ path: 'ideas', body }, { onSuccess: () => { onClose(); setF((x) => ({ ...x, title: '', why: '', how: '', proA: '', proB: '', diyA: '', diyB: '', hA: '', hB: '', pains: [] })); } });
  };
  return (
    <BottomSheet open={open} onClose={onClose} title={p.newIdea}>
      <form className="space-y-3 pb-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label={p.fTitle}><input className={inputCls} value={f.title} maxLength={120} onChange={(e) => set('title', e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label={p.fCategory}>
            <select className={inputCls} value={f.category} onChange={(e) => set('category', e.target.value)}>
              {CATS.map((c) => <option key={c} value={c}>{p.categories[c]}</option>)}
            </select>
          </Field>
          <Field label={p.fEffort}>
            <select className={inputCls} value={f.effort} onChange={(e) => set('effort', e.target.value)}>
              {EFFORTS.map((c) => <option key={c} value={c}>{p.efforts[c]}</option>)}
            </select>
          </Field>
        </div>
        <RangeField label={p.fCostPro} a={f.proA} b={f.proB} onA={(v) => set('proA', v)} onB={(v) => set('proB', v)} />
        <RangeField label={p.fCostDiy} a={f.diyA} b={f.diyB} onA={(v) => set('diyA', v)} onB={(v) => set('diyB', v)} />
        {diyCost && <RangeField label={p.fHoursDiy} a={f.hA} b={f.hB} onA={(v) => set('hA', v)} onB={(v) => set('hB', v)} />}
        <Field label={p.fWhy}><textarea className={areaCls} value={f.why} maxLength={3000} onChange={(e) => set('why', e.target.value)} /></Field>
        <Field label={p.fHow}><textarea className={areaCls} value={f.how} onChange={(e) => set('how', e.target.value)} /></Field>
        {pains.filter((x) => x.status === 'open').length > 0 && (
          <div className="space-y-1 text-sm">
            <span className="text-muted">{p.addresses}</span>
            <div className="flex flex-wrap gap-2">
              {pains.filter((x) => x.status === 'open').map((x) => (
                <Pill key={x.id} on={f.pains.includes(x.id)} onClick={() => set('pains', f.pains.includes(x.id) ? f.pains.filter((y) => y !== x.id) : [...f.pains, x.id])}>{x.title}</Pill>
              ))}
            </div>
          </div>
        )}
        {post.isError && <p className="text-sm text-danger">{p.saveFailed}</p>}
        <div className="grid grid-cols-2 gap-2">
          <Button onClick={onClose}>{p.cancel}</Button>
          <Button kind="primary" type="submit" disabled={!valid || post.isPending}>{p.save}</Button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function RangeField({ label, a, b, onA, onB }: { label: string; a: string; b: string; onA: (v: string) => void; onB: (v: string) => void }) {
  return (
    <Field label={label}>
      <div className="grid grid-cols-2 gap-2">
        <input className={inputCls} inputMode="numeric" value={a} onChange={(e) => onA(e.target.value)} />
        <input className={inputCls} inputMode="numeric" value={b} onChange={(e) => onB(e.target.value)} />
      </div>
    </Field>
  );
}

export function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-1 font-semibold">{title}</h3>
      {children}
    </div>
  );
}

export function List({ items, ordered }: { items: string[]; ordered?: boolean }) {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag className={`${ordered ? 'list-decimal' : 'list-disc'} space-y-1 pl-5`}>
      {items.map((x, k) => <li key={k}>{x}</li>)}
    </Tag>
  );
}
