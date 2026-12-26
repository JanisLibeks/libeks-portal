import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { ApiError } from '../../api/client';
import { BottomSheet } from '../../components/BottomSheet';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { Chip, HUD, HudPageHead, hudPanel, hudPill, hudPillSolid, RingGauge } from '../../components/hud/rings';
import { t } from '../../i18n/lv';
import { DEVICE_NAME, nf, pcTone, useFotoAlbums, useFotoDevices, useFotoMutations, useFotoStatus, when, type FotoSetup, type FotoStatus } from './api';

type Tab = 'status' | 'devices' | 'sort';
const TABS: Tab[] = ['status', 'devices', 'sort'];

/** Foto (Libeks Foto): PC status, phones (add/revoke), sorter albums. Admins only. */
export function FotoPage() {
  const f = t.foto;
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'status';
  const status = useFotoStatus();
  const tone = pcTone(status.data);
  const now = new Date();
  const color = tone === 'on' ? HUD.green : tone === 'off' ? HUD.red : HUD.muted;

  return (
    <div className="flex flex-col gap-5 pb-6">
      <HudPageHead
        title={f.title}
        ring={
          <RingGauge size={84} frac={tone === 'on' ? 1 : tone === 'off' ? 0.25 : 0} color={color} label={f.title}>
            <Icon name="photo" className="size-6" style={{ color }} />
          </RingGauge>
        }
        sub={status.data && <PcLine s={status.data} now={now} />}
      />

      <div role="tablist" className="grid grid-cols-3 gap-2">
        {TABS.map((id) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => setParams(id === 'status' ? {} : { tab: id }, { replace: true })}
            className={tab === id ? hudPillSolid : hudPill}
          >
            {f.tabs[id]}
          </button>
        ))}
      </div>

      {status.isPending ? (
        <Skeleton className="h-48" />
      ) : status.isError ? (
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      ) : !status.data.configured.immich ? (
        <section className={`${hudPanel} space-y-2 p-5`}>
          <Chip color={HUD.amber}>{f.notSet}</Chip>
          <p className="text-sm text-muted">{f.notSetText}</p>
        </section>
      ) : tab === 'status' ? (
        <StatusTab s={status.data} now={now} />
      ) : tab === 'devices' ? (
        <DevicesTab now={now} />
      ) : (
        <SortTab />
      )}
    </div>
  );
}

function PcLine({ s, now }: { s: FotoStatus; now: Date }) {
  const f = t.foto;
  const tone = pcTone(s);
  if (tone === 'unset') return <span>{f.notSet}</span>;
  if (tone === 'on') return <span><span className="text-ok">●</span> {f.pcOn} · {f.checked(when(s.pc.checkedAt, now))}</span>;
  if (tone === 'off') return <span><span className="text-danger">●</span> {f.pcOff} · {f.offSince(when(s.pc.offlineSince, now))}</span>;
  return <span>{f.pcUnknown}</span>;
}

function Row({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 py-2.5 last:border-0">
      <span className="text-sm text-muted">{label}</span>
      <span className="text-right">
        <span className="block">{value}</span>
        {sub && <span className="block font-mono text-[11px] text-muted">{sub}</span>}
      </span>
    </div>
  );
}

function StatusTab({ s, now }: { s: FotoStatus; now: Date }) {
  const f = t.foto;
  const tone = pcTone(s);
  const { wake } = useFotoMutations();
  const k = s.known;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className={`${hudPanel} p-5`} aria-live="polite">
        <div className="flex items-center gap-3">
          <span className={`text-2xl font-light ${tone === 'on' ? 'text-ok' : tone === 'off' ? 'text-danger' : 'text-muted'}`}>
            {tone === 'on' ? f.pcOn : tone === 'off' ? f.pcOff : f.pcUnknown}
          </span>
        </div>
        {tone === 'off' && (
          <>
            <p className="mt-1 font-mono text-xs text-muted">
              {f.offSince(when(s.pc.offlineSince, now))} · {f.lastSeen(when(s.pc.lastSeenAt, now))}
            </p>
            <p className="mt-3 text-sm text-muted">{f.queueNote}</p>
          </>
        )}
        <div className="mt-4">
          <Row label={f.lastUpload} value={k?.lastUpload ? when(k.lastUpload.at, now) : f.noUpload} sub={k?.lastUpload?.file} />
          <Row label={f.photos} value={nf(k?.photos)} />
          <Row label={f.videos} value={nf(k?.videos)} />
          {k?.version && <Row label={f.version} value={`v${k.version}`} />}
        </div>
        {!s.configured.apiKey && <p className="mt-3 text-xs text-muted">{f.noKey}</p>}
        {k && tone === 'off' && <p className="mt-3 font-mono text-[11px] text-muted">{f.knownAt(when(k.at, now))}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <a href={s.publicUrl} target="_blank" rel="noopener noreferrer" className={hudPill}>
            <Icon name="share" className="size-4" />
            {f.openImmich}
          </a>
          {s.configured.wake && tone !== 'on' && (
            <button type="button" className={hudPill} disabled={wake.isPending} onClick={() => wake.mutate()}>
              <Icon name="power" className="size-4" />
              {f.wake}
            </button>
          )}
        </div>
        {s.configured.wake && tone !== 'on' && (
          <p role="status" className="mt-2 text-xs text-muted">
            {wake.isSuccess ? f.wakeSent : wake.isError ? f.wakeFailed : f.wakeNote}
          </p>
        )}
      </section>

      {k && k.sessions.length > 0 && (
        <section className={`${hudPanel} p-5`}>
          <h2 className="hud-label text-[10px] text-muted">{f.appSessions}</h2>
          <ul className="mt-2">
            {k.sessions.map((x, i) => (
              <li key={i}>
                <Row label={[x.deviceType, x.deviceOS].filter(Boolean).join(' · ') || '—'} value={f.lastActive(when(x.lastActiveAt, now))} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function DevicesTab({ now }: { now: Date }) {
  const f = t.foto;
  const devices = useFotoDevices();
  const { revoke } = useFotoMutations();
  const [adding, setAdding] = useState(false);
  if (devices.isPending) return <Skeleton className="h-40" />;
  if (devices.isError) return <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />;
  const d = devices.data;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{d.configured.devices ? f.devicesIntro : f.devicesOff}</p>
      {d.configured.devices && (
        <button type="button" className={hudPillSolid} onClick={() => setAdding(true)}>
          <Icon name="plus" className="size-4" />
          {f.add}
        </button>
      )}
      {d.devices.length === 0 ? (
        <p className={`${hudPanel} p-5 text-sm text-muted`}>{f.noDevices}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {d.devices.map((x) => (
            <li key={x.id} className={`${hudPanel} flex items-center gap-3 p-4`}>
              <span className="grid size-11 shrink-0 place-items-center rounded-full border border-line text-accent">
                <Icon name="photo" className="size-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{x.name}</span>
                <span className="block font-mono text-[11px] text-muted">
                  {x.lastSeenRemoteAt ? f.remoteSeen(when(x.lastSeenRemoteAt, now)) : f.neverRemote} · {f.added(when(x.createdAt, now))}
                </span>
                {x.expiresAt && <span className="block font-mono text-[11px] text-muted">{f.expires(when(x.expiresAt, now))}</span>}
              </span>
              <button
                type="button"
                disabled={revoke.isPending}
                onClick={() => {
                  if (window.confirm(f.revokeConfirm(x.name))) revoke.mutate(x.id);
                }}
                className="tap h-11 shrink-0 rounded-full border border-line px-3 text-sm text-danger active:border-danger"
              >
                {f.revoke}
              </button>
            </li>
          ))}
        </ul>
      )}
      {revoke.isError && <p role="alert" className="text-sm text-danger">{errorText(revoke.error)}</p>}
      {d.lastUpload && <p className="font-mono text-[11px] text-muted">{f.lastUpload}: {when(d.lastUpload.at, now)}</p>}
      <AddDeviceSheet open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}

const errorText = (e: unknown) => (e instanceof ApiError ? (t.foto.errors[e.code] ?? e.code) : t.foto.errors.cloudflare_failed!);

/** Wizard: name → one-time setup values (server URL, the two header values) + steps for the Immich app. */
function AddDeviceSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const w = t.foto.wizard;
  const { add } = useFotoMutations();
  const [name, setName] = useState('');
  const [setup, setSetup] = useState<FotoSetup | null>(null);
  const close = () => {
    // the secret must not stay in memory/UI after the sheet closes
    setSetup(null);
    setName('');
    add.reset();
    onClose();
  };
  const valid = DEVICE_NAME.test(name.trim());
  return (
    <BottomSheet open={open} onClose={close} title={w.title}>
      {!setup ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) add.mutate(name.trim(), { onSuccess: (r) => setSetup(r) });
          }}
        >
          <label className="block text-sm">
            {w.nameLabel}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              placeholder={w.namePlaceholder}
              autoComplete="off"
              className="mt-1 h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-base"
            />
          </label>
          {add.isError && <p role="alert" className="text-sm text-danger">{errorText(add.error)}</p>}
          <button type="submit" disabled={!valid || add.isPending} className={`${hudPillSolid} w-full`}>
            {add.isPending ? w.creating : w.create}
          </button>
        </form>
      ) : (
        <div className="space-y-4">
          <p className="rounded-xl border border-warn/60 p-3 text-sm text-warn">{w.onceTitle}</p>
          {setup.warning && <p className="text-sm text-warn">{t.foto.groupWarn}</p>}
          <CopyField label={w.server} value={setup.setup.serverUrl} />
          {setup.setup.headers.map((h) => (
            <div key={h.name} className="space-y-1.5 rounded-xl border border-line p-3">
              <CopyField label={w.header} value={h.name} />
              <CopyField label={w.value} value={h.value} secret={h.name.endsWith('Secret')} />
            </div>
          ))}
          {setup.setup.localUrl && <CopyField label={w.local} value={setup.setup.localUrl} />}
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            {w.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p className="text-xs text-muted">{w.labelsNote}</p>
          <button type="button" onClick={close} className={`${hudPillSolid} w-full`}>
            {w.done}
          </button>
        </div>
      )}
    </BottomSheet>
  );
}

function CopyField({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const w = t.foto.wizard;
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="hud-label text-[10px] text-muted">{label}</div>
      <div className="mt-1 flex items-center gap-2">
        <code className={`min-w-0 flex-1 rounded-lg bg-surface-2 px-2 py-2 font-mono text-xs break-all ${secret ? 'text-warn' : ''}`}>{value}</code>
        <button
          type="button"
          onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true))}
          className="tap h-11 shrink-0 rounded-full border border-line px-3 text-sm active:border-accent"
        >
          {copied ? w.copied : w.copy}
        </button>
      </div>
    </div>
  );
}

function SortTab() {
  const f = t.foto;
  const albums = useFotoAlbums(true);
  const now = new Date();
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{f.sortIntro}</p>
      {albums.isPending ? (
        <Skeleton className="h-32" />
      ) : albums.isError ? (
        <ErrorState error={albums.error} onRetry={() => void albums.refetch()} />
      ) : (
        <>
          {!albums.data.online && albums.data.at && <p className="font-mono text-[11px] text-muted">{f.albumsCached(when(albums.data.at, now))}</p>}
          {albums.data.albums.length === 0 ? (
            <p className={`${hudPanel} p-5 text-sm text-muted`}>{f.noAlbums}</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {albums.data.albums.map((a) => (
                <li key={a.id}>
                  <a href={a.url} target="_blank" rel="noopener noreferrer" className={`${hudPanel} tap block min-h-20 p-4`}>
                    <span className="block truncate">{a.name}</span>
                    <span className="font-mono text-[11px] text-muted">{f.items(a.count)}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <section className={`${hudPanel} p-4`}>
        <pre className="overflow-x-auto font-mono text-xs leading-6 text-accent">{f.sortSteps.join('\n')}</pre>
        <p className="mt-2 text-xs text-muted">{f.sortHow}</p>
      </section>
    </div>
  );
}
