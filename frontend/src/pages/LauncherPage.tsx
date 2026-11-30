import { Link, Navigate } from 'react-router';
import { useMe } from '../api/queries';
import { Icon } from '../components/Icon';
import { NameForm } from '../components/NameForm';
import { GuestBanner } from '../components/GuestBanner';
import { ErrorState, Skeleton } from '../components/States';
import { t } from '../i18n/lv';
import { greetingName } from './profile';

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

  // The wall display only has the Māja page
  if (me.data.isKiosk) return <Navigate to="/apps/ha" replace />;

  const { apps, displayName } = me.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t.greeting(greetingName(me.data))}</h1>
        <p className="mt-1 text-muted">{t.launcherSubtitle}</p>
      </div>

      <GuestBanner />

      {displayName === null && !me.data.isGuest && (
        <section className="space-y-3 rounded-card border border-accent/40 bg-accent-soft p-4" aria-labelledby="name-prompt">
          <div>
            <h2 id="name-prompt" className="font-semibold">
              {t.account.promptTitle}
            </h2>
            <p className="text-sm text-muted">{t.account.promptText}</p>
          </div>
          <NameForm />
        </section>
      )}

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
