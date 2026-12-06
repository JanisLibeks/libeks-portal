import { useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { useMe } from '../../api/queries';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { ta } from '../../i18n/lv-admin';
import { useAdminMutations, useUsers } from './api';
import { roleOf, withBudget, withHaRole, type RoleChoice } from './grants';

function RoleSelect({ value, onChange, label }: { value: RoleChoice; onChange: (r: RoleChoice) => void; label: string }) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as RoleChoice)}
      className="h-11 rounded-xl border border-line bg-surface-2 px-3 text-sm text-text"
    >
      <option value="user">{ta.admin.users.roles['user']}</option>
      <option value="viewer">{ta.admin.users.roles['viewer']}</option>
      <option value="none">{ta.admin.users.noAccess}</option>
    </select>
  );
}

/** Grant/revoke the budget app (one level: the budget app has no viewer role in the portal). */
function BudgetToggle({ checked, onChange, label }: { checked: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <label className="tap flex h-11 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-sm" title={label}>
      <input type="checkbox" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-5 accent-accent" />
      <Icon name="wallet" className="size-5 text-muted" />
      <span>{ta.admin.users.budget}</span>
    </label>
  );
}

export function UsersTab({ onError }: { onError: (m: string) => void }) {
  const q = useUsers();
  const m = useAdminMutations();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<RoleChoice>('user');
  const [budget, setBudget] = useState(false);
  // Admins see every enabled app in /api/me, so this tells whether the budget app is switched on.
  const budgetEnabled = useMe().data?.apps.some((a) => a.id === 'budget') ?? false;

  const fail = (err: unknown) => onError(err instanceof ApiError ? (ta.admin.errors[err.code] ?? ta.admin.failed) : ta.admin.failed);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await m.addUser.mutateAsync({ email: email.trim(), apps: withBudget(withHaRole([], role), budgetEnabled && budget) });
      setEmail('');
      setBudget(false);
    } catch (err) {
      fail(err);
    }
  };

  if (q.isPending) return <Skeleton className="h-60" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;

  return (
    <div className="space-y-4">
      <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
        {q.data.users.map((u) => (
          <li key={u.email} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{u.displayName ?? u.email}</p>
              <p className="truncate text-sm text-muted">{u.email}</p>
            </div>
            {u.isAdmin ? (
              <span className="rounded-lg bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent">{ta.admin.users.admin}</span>
            ) : (
              <>
                <RoleSelect
                  label={`${ta.admin.users.role}: ${u.email}`}
                  value={roleOf(u.apps)}
                  onChange={(r) => m.setApps.mutateAsync({ email: u.email, apps: withHaRole(u.apps, r) }).catch(fail)}
                />
                {budgetEnabled && (
                  <BudgetToggle
                    label={`${ta.admin.users.budget}: ${u.email}`}
                    checked={u.apps.some((a) => a.app === 'budget')}
                    onChange={(on) => m.setApps.mutateAsync({ email: u.email, apps: withBudget(u.apps, on) }).catch(fail)}
                  />
                )}
                <button
                  type="button"
                  aria-label={`${ta.admin.delete}: ${u.email}`}
                  onClick={() => {
                    if (window.confirm(ta.admin.users.confirmDelete(u.email))) m.deleteUser.mutateAsync(u.email).catch(fail);
                  }}
                  className="tap grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2"
                >
                  <Icon name="trash" className="size-5" />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>

      <form onSubmit={(e) => void add(e)} className="space-y-3 rounded-card border border-line bg-surface p-4">
        <h2 className="font-semibold">{ta.admin.users.add}</h2>
        <label className="block space-y-1 text-sm">
          <span>{ta.admin.users.email}</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            className="h-12 w-full rounded-xl border border-line bg-surface-2 px-4 text-base text-text focus:border-accent focus:outline-none"
          />
        </label>
        <div className="flex items-center gap-2">
          <RoleSelect label={ta.admin.users.role} value={role} onChange={setRole} />
          {budgetEnabled && <BudgetToggle label={ta.admin.users.budget} checked={budget} onChange={setBudget} />}
          <button type="submit" disabled={m.addUser.isPending} className="tap h-11 flex-1 rounded-xl bg-accent font-semibold text-bg disabled:opacity-60">
            {ta.admin.users.add}
          </button>
        </div>
      </form>
    </div>
  );
}
