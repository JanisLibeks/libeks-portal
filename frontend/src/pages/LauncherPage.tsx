import { Link } from 'react-router';
import { useMe } from '../api/queries';
import { Icon } from '../components/Icon';
import { ErrorState, Skeleton } from '../components/States';
import { t } from '../i18n/lv';

function firstName(email: string): string {
  const local = email.split('@')[0] ?? email;
  const name = local.split(/[._-]/)[0] ?? local;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function LauncherPage() {
  const me = useMe();

  if (me.isPending) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-9 w-56" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <Skeleton className="h-36" />
          <Skeleton className="h-36" />
        </div>
      </div>
    );
  }
  if (me.isError) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;

  const { email, apps } = me.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t.greeting(firstName(email))}</h1>
        <p className="mt-1 text-muted">{t.launcherSubtitle}</p>
      </div>

      {apps.length === 0 ? (
        <p className="rounded-card border border-line bg-surface p-6 text-muted">{t.noApps}</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {apps.map((app) => (
            <Link
              key={app.id}
              to={app.path}
              className="tap group flex min-h-36 flex-col justify-between gap-4 rounded-card border border-line bg-surface p-4 active:border-accent sm:hover:border-accent"
            >
              <span className="grid size-11 place-items-center rounded-xl bg-accent-soft text-accent">
                <Icon name={app.icon} className="size-6" />
              </span>
              <div>
                <h2 className="font-semibold group-hover:text-accent">{app.name}</h2>
                <p className="text-sm text-muted">{app.description}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
