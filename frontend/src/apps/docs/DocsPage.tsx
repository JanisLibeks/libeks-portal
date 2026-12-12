import { useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { useTheme } from '../../theme/theme';
import { Chip, HUD, HudPageHead, hudPanel, hudPill, hudPillSolid, RingGauge } from '../../components/hud/rings';
import { DocThumb } from './DocThumb';
import { DOC_NAME, MAX_DOC_BYTES, START_PAGE, sortDocs, useDocMutations, useDocs, viewUrl, type DocsSyncStatus } from './api';

const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;
const DOC_COLORS = [HUD.cyan, HUD.amber, HUD.violet, HUD.green, HUD.red];
/** "home-assistant.html" → "Home assistant" */
export const docTitle = (name: string) => {
  const s = name.replace(/\.html$/, '').replace(/-/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
/** "12.12. 22:00" */
const shortDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString('lv-LV', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' })}`;
};
const date = (iso: string) => new Date(iso).toLocaleString('lv-LV', { dateStyle: 'medium', timeStyle: 'short' });

/** Shēmas: private pages (architecture diagrams) uploaded by an admin, opened as full sandboxed pages. */
export function DocsPage() {
  const d = t.docs;
  const docs = useDocs();
  const { upload, remove, sync } = useDocMutations();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<{ text: string; errors: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (files.length === 0) return;
    setBusy(true);
    const errors: string[] = [];
    let ok = 0;
    for (const [i, f] of files.entries()) {
      setStatus({ text: d.uploading(i, files.length), errors });
      if (!DOC_NAME.test(f.name)) errors.push(d.badName(f.name));
      else if (f.size > MAX_DOC_BYTES) errors.push(d.tooLarge(f.name));
      else {
        try {
          await upload.mutateAsync({ name: f.name, html: await f.text() });
          ok++;
        } catch {
          errors.push(d.failed(f.name));
        }
      }
    }
    setStatus({ text: d.uploaded(ok), errors });
    setBusy(false);
  }

  const hud = useTheme() === 'hud';
  const fileInput = <input ref={input} type="file" accept=".html,text/html" multiple hidden onChange={(e) => void onFiles(e)} />;
  const statusBox = status && (
    <div role="status" className="space-y-1 rounded-card border border-line bg-surface p-3 text-sm">
      <p>{status.text}</p>
      {status.errors.map((err) => (
        <p key={err} className="text-danger">
          {err}
        </p>
      ))}
    </div>
  );

  if (hud) {
    const files = docs.data ? sortDocs(docs.data.files) : [];
    const syncStatus = docs.data?.sync;
    const syncBusy = Boolean(syncStatus?.running);
    return (
      <div className="flex flex-col gap-5 pb-6">
        <HudPageHead
          title={d.title}
          ring={
            <RingGauge size={84} frac={syncStatus?.configured ? 1 : 0.5} color={HUD.violet} label={d.title}>
              <span className="font-mono text-sm">{files.length}</span>
            </RingGauge>
          }
          sub={docs.data && <HudSyncLine status={docs.data.sync} running={sync.isPending} />}
          actions={
            <>
              {docs.data?.sync?.configured && (
                <button type="button" disabled={sync.isPending || syncBusy} onClick={() => sync.mutate()} className={hudPillSolid}>
                  <Icon name="refresh" className="size-4" />
                  {d.syncNow}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => input.current?.click()} className={hudPill}>
                <Icon name="plus" className="size-4" />
                {d.upload}
              </button>
              {fileInput}
            </>
          }
        />
        {statusBox}
        {docs.isPending ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Skeleton className="h-56" />
            <Skeleton className="h-56" />
          </div>
        ) : docs.isError ? (
          <ErrorState error={docs.error} onRetry={() => void docs.refetch()} />
        ) : files.length === 0 ? (
          <p className={`${hudPanel} p-5 text-sm text-muted`}>{d.empty}</p>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr] lg:auto-rows-[260px]">
            {files.map((f, i) => {
              const color = DOC_COLORS[i % DOC_COLORS.length]!;
              const big = i === 0 && f.name === START_PAGE;
              return (
                <li key={f.name} className={`${hudPanel} relative flex flex-col overflow-hidden ${big ? 'lg:row-span-2' : ''}`} style={{ borderColor: `${color}55` }}>
                  <a href={viewUrl(f.name)} className="tap flex min-h-0 flex-1 flex-col">
                    <span
                      className="grid min-h-36 flex-1 place-items-center border-b"
                      style={{ borderColor: `${color}33`, background: `radial-gradient(circle at 50% 50%, ${color}22, transparent 70%)` }}
                    >
                      <DocThumb seed={f.name} color={color} />
                    </span>
                    <span className="block px-4 pt-3 pb-3.5 pr-14">
                      <span className="block truncate text-base">{docTitle(f.name)}</span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-2">
                        <Chip color={HUD.muted}>{f.source === 'github' ? d.fromGithub : d.uploadedByHand}</Chip>
                        <span className="font-mono text-[11px] text-muted">{d.updated(shortDate(f.updatedAt))}</span>
                      </span>
                    </span>
                  </a>
                  {f.name === START_PAGE && (
                    <span className="absolute top-2.5 left-2.5 rounded-full bg-bg/70">
                      <Chip color={HUD.cyan}>{d.start}</Chip>
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`${d.remove} ${f.name}`}
                    onClick={() => {
                      if (window.confirm(d.removeConfirm(f.name))) remove.mutate(f.name);
                    }}
                    className="tap absolute right-2 bottom-2 grid size-11 place-items-center rounded-full text-muted active:bg-surface-2"
                  >
                    <Icon name="trash" className="size-5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-muted">{d.replaceHint}</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <Link to="/" aria-label={t.back} className="tap -ml-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2">
          <Icon name="back" className="size-5" />
        </Link>
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">{d.title}</h1>
        <button
          type="button"
          disabled={busy}
          onClick={() => input.current?.click()}
          className="tap flex h-11 items-center gap-2 rounded-xl border border-line px-3 text-sm active:border-accent disabled:opacity-50"
        >
          <Icon name="plus" className="size-4" />
          {d.upload}
        </button>
        {fileInput}
      </div>
      <p className="text-sm text-muted">{d.intro}</p>

      {docs.data && <SyncBar status={docs.data.sync} running={sync.isPending} onSync={() => sync.mutate()} />}

      {statusBox}

      {docs.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      ) : docs.isError ? (
        <ErrorState error={docs.error} onRetry={() => void docs.refetch()} />
      ) : docs.data.files.length === 0 ? (
        <p className="rounded-card border border-line bg-surface p-5 text-sm text-muted">{d.empty}</p>
      ) : (
        <ul className="space-y-3">
          {sortDocs(docs.data.files).map((f) => (
            <li key={f.name} className="flex items-center gap-3 rounded-card border border-line bg-surface p-3">
              <a href={viewUrl(f.name)} className="tap flex min-w-0 flex-1 items-center gap-3 rounded-xl">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
                  <Icon name="diagram" className="size-6" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">
                    {f.name}
                    {f.name === START_PAGE && <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">{d.start}</span>}
                  </span>
                  <span className="block text-xs text-muted">
                    {f.source === 'github' ? d.fromGithub : d.uploadedByHand} · {kb(f.size)} · {d.updated(date(f.updatedAt))}
                  </span>
                </span>
              </a>
              <a href={viewUrl(f.name)} className="tap hidden h-11 items-center rounded-xl border border-line px-3 text-sm active:border-accent sm:flex">
                {d.open}
              </a>
              <button
                type="button"
                aria-label={`${d.remove} ${f.name}`}
                onClick={() => {
                  if (window.confirm(d.removeConfirm(f.name))) remove.mutate(f.name);
                }}
                className="tap grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2"
              >
                <Icon name="trash" className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted">{d.replaceHint}</p>
    </div>
  );
}

/** GitHub sync state + "Sinhronizēt" (only when the sync is set up in the app options). */
function SyncBar({ status, running, onSync }: { status: DocsSyncStatus | null; running: boolean; onSync: () => void }) {
  const d = t.docs;
  if (!status?.configured) return <p className="rounded-card border border-line bg-surface p-3 text-sm text-muted">{d.syncOff}</p>;
  const busy = running || status.running;
  const text = !status.lastAt
    ? d.syncNever
    : status.ok
      ? d.syncOk(date(status.lastAt), status.added, status.updated, status.removed)
      : d.syncFailed(date(status.lastAt), status.error ?? '');
  return (
    <div className="flex items-center gap-3 rounded-card border border-line bg-surface p-3">
      <p role="status" className={`flex-1 text-sm ${status.ok === false ? 'text-danger' : 'text-muted'}`}>
        {busy ? d.syncing : text}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={onSync}
        className="tap flex h-11 shrink-0 items-center rounded-xl border border-line px-3 text-sm active:border-accent disabled:opacity-50"
      >
        {d.syncNow}
      </button>
    </div>
  );
}

/** HUD: one mono line under the title (sync state). */
function HudSyncLine({ status, running }: { status: DocsSyncStatus | null; running: boolean }) {
  const d = t.docs;
  if (!status?.configured) return <span>{d.syncOff}</span>;
  if (running || status.running) return <span className="text-accent">{d.syncing}</span>;
  const text = !status.lastAt
    ? d.syncNever
    : status.ok
      ? d.syncOk(shortDate(status.lastAt), status.added, status.updated, status.removed)
      : d.syncFailed(shortDate(status.lastAt), status.error ?? '');
  return (
    <span role="status" className={status.ok === false ? 'text-danger' : undefined}>
      <span className={status.ok === false ? 'text-danger' : 'text-ok'}>●</span> {text}
    </span>
  );
}
