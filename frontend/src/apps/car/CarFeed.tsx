import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { HUD } from '../../components/hud/rings';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { useCarFeed, type FeedItem } from './api';
import { FEED_FILTERS, feedSubject, groupFeed, type FeedRow } from './bookView';
import { when } from './view';

/**
 * The car's history: scans, fault reads, mileage checks, coding backups, live recordings, notes, plus
 * the service book's automatic entries for service functions, cleared faults and coding changes.
 * Every row names its kind in Latvian; tap a row for its full text.
 */
export const KIND_COLOR: Record<string, string> = {
  scan: HUD.amber,
  faults: HUD.amber,
  'faults-cleared': HUD.green,
  mileage: HUD.green,
  live: HUD.violet,
  'coding-backup': HUD.cyan,
  coding: HUD.cyan,
  fa: HUD.cyan,
  service: HUD.violet,
  note: HUD.muted,
};

const PAGE = 30;

export function CarFeed({ carId, preview, onAll }: { carId: string; /** only the newest rows, no filters */ preview?: number; onAll?: () => void }) {
  const f = t.car.feed;
  const [kind, setKind] = useState<string | null>(null);
  const [limit, setLimit] = useState(preview ?? PAGE);
  const q = useCarFeed(carId, kind, limit);

  const chips = !preview && (
    <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="radiogroup" aria-label={f.filterLabel}>
      {[null, ...FEED_FILTERS].map((k) => {
        const on = kind === k;
        return (
          <button
            key={k ?? 'all'}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => {
              setKind(k);
              setLimit(PAGE);
            }}
            className={`tap h-11 shrink-0 rounded-full border px-4 text-sm whitespace-nowrap ${on ? 'border-accent bg-accent-soft text-text' : 'border-line text-muted'}`}
          >
            {f.filters[k ?? 'all']}
          </button>
        );
      })}
    </div>
  );

  let body;
  if (q.isPending) body = <Skeleton className="h-32" />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.items.length === 0) body = <p className="py-3 text-sm text-muted">{kind ? f.emptyFilter : f.empty}</p>;
  else
    body = (
      <ul className="text-sm">
        {groupFeed(q.data.items).map((row, i) => (
          <Row key={row.type === 'item' ? row.item.id : row.items[0]!.id} row={row} first={i === 0} />
        ))}
      </ul>
    );

  return (
    <div className="flex flex-col gap-2">
      {chips}
      {body}
      {q.data && q.data.more && !preview && (
        <button type="button" onClick={() => setLimit((l) => l + PAGE)} disabled={q.isFetching} className="tap h-11 rounded-xl border border-line text-sm text-muted active:border-accent disabled:opacity-50">
          {f.more}
        </button>
      )}
      {preview && onAll && (
        <button type="button" onClick={onAll} className="tap flex h-11 items-center justify-center gap-2 rounded-xl border border-line text-sm active:border-accent">
          {f.all}
          <Icon name="chevron" className="size-4" />
        </button>
      )}
    </div>
  );
}

function Row({ row, first }: { row: FeedRow; first: boolean }) {
  const f = t.car.feed;
  const [open, setOpen] = useState(false);
  const item: FeedItem = row.type === 'item' ? row.item : row.items[0]!;
  const color = KIND_COLOR[item.kind] ?? HUD.cyan;
  const failed = item.ok === false;
  const subject = row.type === 'item' ? feedSubject(item) : '';
  const label = row.type === 'backups' ? f.backups(row.items.length) : (f.kinds[item.kind] ?? item.kind);
  const hasMore = row.type === 'backups' || !!item.note || !!item.details?.length || item.summary.length > 30;
  return (
    <li className={first ? '' : 'border-t border-line/50'}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={hasMore ? open : undefined}
        disabled={!hasMore}
        className="tap flex min-h-11 w-full items-start gap-3 py-2.5 text-left disabled:cursor-default"
      >
        <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: failed ? HUD.red : color, boxShadow: `0 0 8px ${failed ? HUD.red : color}` }} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block">
            <span className="font-medium">{label}</span>
            {subject && <span className="text-muted"> · {subject}</span>}
            {failed && <span className="text-danger"> · {f.failed}</span>}
          </span>
          <span className={`block font-mono text-[11px] text-muted ${open ? '' : 'truncate'}`}>
            {when(item.at)}
            {row.type === 'item' && item.summary ? ` · ${item.summary}` : ''}
            {row.type === 'backups' ? ` · ${row.items.map((x) => feedSubject(x)).join(', ')}` : ''}
          </span>
          {item.note && !open && <span className="mt-0.5 block truncate text-xs text-accent">✎ {item.note}</span>}
          {item.from === 'book' && <span className="hud-label mt-0.5 block text-[9px] text-muted">{f.fromBook}</span>}
        </span>
        {hasMore && <Icon name={open ? 'up' : 'down'} className="mt-1 size-4 shrink-0 text-muted" />}
      </button>
      {open && (
        <div className="space-y-1.5 pb-3 pl-5 text-xs">
          {row.type === 'backups' && (
            <ul className="space-y-1">
              {row.items.map((x) => (
                <li key={x.id} className="flex gap-2">
                  <span className="min-w-0 flex-1">{feedSubject(x)}</span>
                  <span className="font-mono text-muted">{x.summary}</span>
                </li>
              ))}
            </ul>
          )}
          {item.note && (
            <p className="rounded-lg bg-surface-2 px-2.5 py-2 whitespace-pre-wrap">
              <span className="text-muted">{f.note}: </span>
              {item.note}
            </p>
          )}
          {item.details?.map((d, i) => (
            <p key={i} className="font-mono text-muted">
              {d}
            </p>
          ))}
        </div>
      )}
    </li>
  );
}
