import { useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { ta } from '../../i18n/lv-admin';
import { useAdminMutations, useUsers, type AppGrant } from './api';

type RoleChoice = 'none' | 'user' | 'viewer';
const grantsFor = (role: RoleChoice): AppGrant[] => (role === 'none' ? [] : [{ app: 'ha', role }]);
const roleOf = (apps: AppGrant[]): RoleChoice => apps.find((a) => a.app === 'ha')?.role ?? 'none';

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

export function UsersTab({ onError }: { onError: (m: string) => void }) {
  const q = useUsers();
  const m = useAdminMutations();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<RoleChoice>('user');

  const fail = (err: unknown) => onError(err instanceof ApiError ? (ta.admin.errors[err.code] ?? ta.admin.failed) : ta.admin.failed);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await m.addUser.mutateAsync({ email: email.trim(), apps: grantsFor(role) });
      setEmail('');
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
                  onChange={(r) => m.setApps.mutateAsync({ email: u.email, apps: grantsFor(r) }).catch(fail)}
                />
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
          <button type="submit" disabled={m.addUser.isPending} className="tap h-11 flex-1 rounded-xl bg-accent font-semibold text-bg disabled:opacity-60">
            {ta.admin.users.add}
          </button>
        </div>
      </form>
    </div>
  );
}
