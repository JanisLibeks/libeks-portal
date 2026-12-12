import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMe } from '../../api/queries';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { Toast, useToast } from '../../components/Toast';
import { t } from '../../i18n/lv';
import { ta } from '../../i18n/lv-admin';
import { usePendingApprovals, useAudit, useGuests, useUsers } from './api';
import { useTheme } from '../../theme/theme';
import { HudPageHead, hudPanel } from '../../components/hud/rings';
import { AuditFeed } from './hud';
import { ApprovalCard } from './ApprovalCard';
import { GuestsTab } from './GuestsTab';
import { UsersTab } from './UsersTab';
import { formatLv } from './guestForm';

type Tab = 'users' | 'guests' | 'approvals' | 'audit';
const TABS: Tab[] = ['users', 'guests', 'approvals', 'audit'];

export function AdminPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const tab = (TABS as string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'guests';
  const toast = useToast();
  const pending = usePendingApprovals();
  const pendingCount = pending.data?.approvals.length ?? 0;

  const hud = useTheme() === 'hud';

  if (me.data && !me.data.isAdmin) {
    return <p className="rounded-card border border-line bg-surface p-6 text-muted">{t.errors.forbiddenText}</p>;
  }

  const content = (
    <>
      {tab === 'users' && <UsersTab onError={toast.show} />}
      {tab === 'guests' && <GuestsTab onError={toast.show} />}
      {tab === 'approvals' && <ApprovalsTab onError={toast.show} />}
      {tab === 'audit' && <AuditTab />}
    </>
  );

  if (hud)
    return (
      <div className="flex flex-col gap-5 pb-6">
        <HudPageHead title={ta.admin.title} />
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[220px_minmax(0,1fr)_380px] lg:items-start lg:gap-6">
          <HudTabs tab={tab} pending={pendingCount} onPick={(id) => setParams({ tab: id }, { replace: true })} />
          <section className="min-w-0" aria-label={ta.admin.tabs[tab]}>
            {content}
          </section>
          <aside className="hidden flex-col gap-4 lg:flex">
            {tab !== 'approvals' &&
              (pendingCount > 0 ? (
                pending.data!.approvals.map((a) => <ApprovalCard key={a.id} approval={a} onError={toast.show} />)
              ) : (
                <p className={`${hudPanel} px-4 py-3 text-sm text-muted`}>{ta.admin.approvals.none}</p>
              ))}
            {tab !== 'audit' && <AuditFeed />}
          </aside>
        </div>
        <Toast message={toast.message} onDismiss={toast.dismiss} />
      </div>
    );

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-1">
        <Link to="/" aria-label={t.back} className="tap -ml-2 grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2">
          <Icon name="back" className="size-5" />
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{ta.admin.title}</h1>
      </div>

      <div role="tablist" className="flex gap-1.5 overflow-x-auto rounded-2xl bg-surface p-1">
        {TABS.map((id) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => setParams({ tab: id }, { replace: true })}
            className={`tap relative h-11 shrink-0 flex-1 rounded-xl px-3 text-sm font-medium ${tab === id ? 'bg-surface-2 text-text' : 'text-muted'}`}
          >
            {ta.admin.tabs[id]}
            {id === 'approvals' && pendingCount > 0 && (
              <span className="ml-1.5 rounded-full bg-accent px-1.5 text-xs font-bold text-bg">{pendingCount}</span>
            )}
          </button>
        ))}
      </div>

      {content}

      <Toast message={toast.message} onDismiss={toast.dismiss} />
    </div>
  );
}

function ApprovalsTab({ onError }: { onError: (m: string) => void }) {
  const q = usePendingApprovals();
  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.approvals.length === 0) return <p className="rounded-card border border-line bg-surface p-6 text-muted">{ta.admin.approvals.none}</p>;
  return (
    <div className="space-y-3">
      {q.data.approvals.map((a) => (
        <ApprovalCard key={a.id} approval={a} onError={onError} />
      ))}
    </div>
  );
}

function AuditTab() {
  const q = useAudit();
  const [open, setOpen] = useState<number | null>(null);
  if (q.isPending) return <Skeleton className="h-60" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.entries.length === 0) return <p className="rounded-card border border-line bg-surface p-6 text-muted">{ta.admin.empty}</p>;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
      {q.data.entries.map((e) => (
        <li key={e.id}>
          <button type="button" onClick={() => setOpen(open === e.id ? null : e.id)} className="block w-full px-4 py-3 text-left">
            <p className="flex justify-between gap-3 text-sm">
              <span className="truncate font-medium">{e.target ?? e.app}</span>
              <span className={`shrink-0 ${e.result.startsWith('ok') ? 'text-ok' : 'text-warn'}`}>{e.result.split(' ')[0]}</span>
            </p>
            <p className="truncate text-xs text-muted">
              {formatLv(e.ts.includes('T') ? e.ts : `${e.ts.replace(' ', 'T')}Z`)} · {e.email} · {e.action}
            </p>
            {open === e.id && (
              <p className="mt-1 text-xs break-all text-muted">
                {e.result}
                {e.ip ? ` · ${e.ip}` : ''}
              </p>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** HUD tabs: a row on phones, a vertical list with counts on wide screens. */
function HudTabs({ tab, pending, onPick }: { tab: Tab; pending: number; onPick: (t: Tab) => void }) {
  const users = useUsers().data?.users.length;
  const guests = useGuests().data?.guests.filter((g) => g.status === 'active' || g.status === 'scheduled').length;
  const count: Record<Tab, number | undefined> = { users, guests, approvals: pending, audit: undefined };
  return (
    <div role="tablist" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
      {TABS.map((id) => {
        const on = tab === id;
        const n = count[id];
        return (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={on}
            onClick={() => onPick(id)}
            className={`tap flex h-12 shrink-0 items-center gap-3 rounded-2xl border px-4 text-[15px] lg:w-full ${on ? 'border-accent/50 bg-accent-soft text-text shadow-[0_0_18px_rgb(57_208_255/0.12)]' : 'border-transparent text-muted'}`}
          >
            <span className="flex-1 text-left">{ta.admin.tabs[id]}</span>
            {n !== undefined && n > 0 && <span className={`font-mono text-xs ${id === 'approvals' ? 'text-warn' : 'text-accent'}`}>{n}</span>}
          </button>
        );
      })}
    </div>
  );
}
