import { Link } from 'react-router';
import { useMe } from '../api/queries';
import { Icon } from '../components/Icon';
import { NameForm } from '../components/NameForm';
import { ErrorState, Skeleton } from '../components/States';
import { t } from '../i18n/lv';
import { FingerprintSection } from './account/FingerprintSection';
import { ThemeSection } from './account/ThemeSection';

export function AccountPage() {
  const me = useMe();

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
