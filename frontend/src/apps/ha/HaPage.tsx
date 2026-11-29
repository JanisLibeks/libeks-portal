import { Link } from 'react-router';
import { useHaEntities } from '../../api/queries';
import type { HaEntity } from '../../api/types';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { groupEntities, groupOf, isActive, tileDetail } from './format';

function stateLabel(e: HaEntity): string {
  if (groupOf(e.domain) === 'sensor' && e.attributes.unit_of_measurement) {
    return `${e.state} ${e.attributes.unit_of_measurement}`;
  }
  return t.ha.states[e.state] ?? e.state;
}

/** Compact phone tile (2 per row on phones). Whole tile will become the tap target for controls. */
function EntityTile({ e }: { e: HaEntity }) {
  const active = isActive(e);
  const unavailable = e.state === 'unavailable' || e.state === 'unknown';
  const detail = tileDetail(e);
  return (
    <div
      className={`flex min-h-28 flex-col justify-between gap-3 rounded-card border p-3.5 ${
        active ? 'border-accent/40 bg-accent-soft' : 'border-line bg-surface'
      } ${unavailable ? 'opacity-50' : ''}`}
    >
      <span
        className={`grid size-9 place-items-center rounded-xl ${active ? 'bg-accent text-bg' : 'bg-surface-2 text-muted'}`}
      >
        <Icon name={groupOf(e.domain)} className="size-5" />
      </span>
      <div className="min-w-0">
        <p className="line-clamp-2 text-[15px] leading-snug font-medium">{e.name}</p>
        <p className={`mt-0.5 truncate text-sm tabular-nums ${active ? 'text-accent' : 'text-muted'}`}>
          {stateLabel(e)}
          {/* short details ("35 %") inline; longer ones ("21,5 °C → 22 °C") on their own line so nothing gets cut */}
          {detail && detail.length <= 6 && <span className="text-muted"> · {detail}</span>}
        </p>
        {detail && detail.length > 6 && <p className="truncate text-sm text-muted tabular-nums">{detail}</p>}
      </div>
    </div>
  );
}

const GRID = 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4';

export function HaPage() {
  const q = useHaEntities();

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
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">{t.ha.title}</h1>
        {q.isFetching && q.data && <span className="size-2 animate-pulse rounded-full bg-accent" aria-hidden />}
      </div>

      {q.isPending && (
        <div className={GRID}>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      )}

      {q.isError && !q.data && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}

      {q.isError && q.data && (
        <p className="flex items-center gap-2 rounded-card border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">
          <Icon name="offline" className="size-4 shrink-0" />
          {t.errors.homeOfflineTitle}
        </p>
      )}

      {q.data && q.data.entities.length === 0 && (
        <p className="rounded-card border border-line bg-surface p-6 text-muted">{t.ha.empty}</p>
      )}

      {q.data &&
        groupEntities(q.data.entities).map(([group, entities]) => (
          <section key={group}>
            <h2 className="mb-2 px-0.5 text-xs font-semibold tracking-wider text-muted uppercase">{t.ha.groups[group]}</h2>
            <div className={GRID}>
              {entities.map((e) => (
                <EntityTile key={e.entityId} e={e} />
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}
