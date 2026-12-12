import { Link, Navigate } from 'react-router';
import { useMe } from '../api/queries';
import { Icon } from '../components/Icon';
import { NameForm } from '../components/NameForm';
import { GuestBanner } from '../components/GuestBanner';
import { ErrorState, Skeleton } from '../components/States';
import { t } from '../i18n/lv';
import { greetingName, isPortalRoute } from './profile';
import { RemoteSwitch } from '../components/RemoteSwitch';
import { Toast, useToast } from '../components/Toast';
import { useTheme } from '../theme/theme';
import { JarvisLauncher } from './launcher/JarvisLauncher';

export function LauncherPage() {
  const me = useMe();
  const theme = useTheme();
  const toast = useToast();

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

  const namePrompt = displayName === null && !me.data.isGuest && (
    <section className="mb-6 space-y-3 rounded-card border border-accent/40 bg-accent-soft p-4" aria-labelledby="name-prompt">
      <div>
        <h2 id="name-prompt" className="font-semibold">
          {t.account.promptTitle}
        </h2>
        <p className="text-sm text-muted">{t.account.promptText}</p>
      </div>
      <NameForm />
    </section>
  );
  const toastView = <Toast message={toast.message} link={toast.link} onDismiss={toast.dismiss} />;

  // HUD: the JARVIS dial (apps as orbs, live readouts, remote access switch)
  if (theme === 'hud' && apps.length > 0) {
    return (
      <>
        {namePrompt}
        <JarvisLauncher me={me.data} onMessage={toast.show} />
        {toastView}
      </>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="hidden font-mono text-[11px] tracking-[0.3em] text-accent hud:block">{t.hudBrand}</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl hud:mt-1 hud:font-light hud:tracking-normal">{t.greeting(greetingName(me.data))}</h1>
        <p className="mt-1 text-muted hud:hud-label hud:mt-2">{t.launcherSubtitle}</p>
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
          {apps.map((app) => {
            const tileClass =
              'tap group flex min-h-36 flex-col justify-between gap-4 rounded-card border border-line bg-surface p-4 active:border-accent sm:hover:border-accent hud:hud-cut hud:border-accent/30 hud:active:bg-accent-soft';
            const content = (
              <>
                <span className="grid size-11 place-items-center rounded-xl bg-accent-soft text-accent hud:border hud:border-accent/50 hud:bg-transparent hud:hud-glow-box">
                  <Icon name={app.icon} className="size-6" />
                </span>
                <div>
                  <h2 className="font-semibold group-hover:text-accent hud:font-medium hud:tracking-wide">{app.name}</h2>
                  <p className="text-sm text-muted">{app.description}</p>
                </div>
              </>
            );
            // Separate apps behind the portal (e.g. /budget/) need a full page load, not a client-side route.
            return isPortalRoute(app.path) ? (
              <Link key={app.id} to={app.path} className={tileClass}>
                {content}
              </Link>
            ) : (
              <a key={app.id} href={app.path} className={tileClass}>
                {content}
              </a>
            );
          })}
        </div>
      )}

      {me.data.remote && <RemoteSwitch remote={me.data.remote} onMessage={toast.show} className="sm:max-w-sm" />}
      {toastView}
    </div>
  );
}
