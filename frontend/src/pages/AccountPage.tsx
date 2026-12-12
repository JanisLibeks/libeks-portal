import { Link } from 'react-router';
import { useMe } from '../api/queries';
import { Icon } from '../components/Icon';
import { NameForm } from '../components/NameForm';
import { ErrorState, Skeleton } from '../components/States';
import { t } from '../i18n/lv';
import { FingerprintSection } from './account/FingerprintSection';
import { ThemeSection } from './account/ThemeSection';
import { useTheme } from '../theme/theme';
import { Chip, HUD, hudPanel, RingGauge } from '../components/hud/rings';
import { ta } from '../i18n/lv-admin';
import { greetingName } from './profile';

export function AccountPage() {
  const me = useMe();
  const hud = useTheme() === 'hud';

  if (hud)
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-4 pb-6">
        <div className="flex items-center gap-4">
          <Link to="/" aria-label={t.back} className="tap grid size-11 shrink-0 place-items-center self-start rounded-full border border-line text-accent">
            <Icon name="back" className="size-5" />
          </Link>
          <RingGauge size={124} frac={0.66} color={HUD.cyan} segments={24}>
            <span className="text-[34px] font-extralight">{me.data ? greetingName(me.data).charAt(0).toUpperCase() : ''}</span>
          </RingGauge>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-2xl font-light">{me.data?.displayName ?? t.account.title}</h1>
            <p className="mt-1 truncate font-mono text-[11px] text-muted">{me.data?.email}</p>
            {me.data?.isAdmin && (
              <span className="mt-2 inline-block">
                <Chip color={HUD.cyan}>{ta.admin.users.admin}</Chip>
              </span>
            )}
          </div>
        </div>
        {me.isPending && <Skeleton className="h-40" />}
        {me.isError && <ErrorState error={me.error} onRetry={() => void me.refetch()} />}
        {me.data && (
          <section className={`${hudPanel} p-4`}>
            <NameForm key={me.data.displayName ?? ''} initial={me.data.displayName ?? ''} />
          </section>
        )}
        {me.data && <FingerprintSection />}
        <ThemeSection />
      </div>
    );

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-1">
        <Link
          to="/"
          aria-label={t.back}
          className="tap -ml-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2"
        >
          <Icon name="back" className="size-5" />
        </Link>
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">{t.account.title}</h1>
      </div>

      {me.isPending && <Skeleton className="h-40" />}
      {me.isError && <ErrorState error={me.error} onRetry={() => void me.refetch()} />}
      {me.data && (
        <section className="space-y-5 rounded-card border border-line bg-surface p-4">
          <div>
            <p className="text-sm text-muted">{t.account.email}</p>
            <p className="mt-0.5 break-all font-medium">{me.data.email}</p>
          </div>
          <NameForm key={me.data.displayName ?? ''} initial={me.data.displayName ?? ''} />
        </section>
      )}
      <ThemeSection />
      {me.data && <FingerprintSection />}
    </div>
  );
}
