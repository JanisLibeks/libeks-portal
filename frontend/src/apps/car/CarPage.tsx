import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { useTheme } from '../../theme/theme';
import { CarHud } from './CarHud';
import { useCarDeviceMutations, useCarDevices, useCarHistory, useCarSummary, type CarSummary } from './api';
import { carName, faultTone, km, mileageTone, OPEN_ON_PHONE_URL, when, type Tone } from './view';

const TONE: Record<Tone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  bad: 'text-danger',
  muted: 'text-muted',
};
const DOT: Record<Tone, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  bad: 'bg-danger',
  muted: 'bg-muted',
};

/** Auto tile: synced Libeks Car diagnostics (admins only, read-only). */
export function CarPage() {
  return useTheme() === 'hud' ? <CarHud /> : <CarClassic />;
}

function CarClassic() {
  const summary = useCarSummary();
  const c = t.car;

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <Link to="/" aria-label={t.back} className="tap -ml-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2">
          <Icon name="back" className="size-5" />
        </Link>
        <h1 className="flex-1 text-2xl font-semibold tracking-tight">{c.title}</h1>
        <a href={OPEN_ON_PHONE_URL} className="tap flex h-11 items-center gap-2 rounded-xl border border-line px-3 text-sm active:border-accent">
          <Icon name="share" className="size-4" />
          {c.openOnPhone}
        </a>
      </div>
      <p className="text-sm text-muted">{c.intro}</p>

      {summary.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      ) : summary.isError ? (
        <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
      ) : summary.data.cars.length === 0 ? (
        <p className="rounded-card border border-line bg-surface p-5 text-sm text-muted">{c.empty}</p>
      ) : (
        summary.data.cars.map((car) => <CarCard key={car.carId} car={car} />)
      )}

      <DevicesSection />
    </div>
  );
}

function CarCard({ car }: { car: CarSummary }) {
  const c = t.car;
  const [showHistory, setShowHistory] = useState(false);
  const ft = faultTone(car);
  const mt = mileageTone(car.mileage?.verdict);
  return (
    <section className="space-y-4 rounded-card border border-line bg-surface p-4" aria-labelledby={`car-${car.carId}`}>
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
          <Icon name="car" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={`car-${car.carId}`} className="font-semibold">
            {carName(car)}
          </h2>
          <p className="text-xs text-muted">
            {c.synced(when(car.lastSyncAt))}
            {car.appVersion ? ` · ${c.appVersion(car.appVersion)}` : ''}
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl bg-surface-2 p-3">
          <p className="text-xs text-muted">{c.lastScan}</p>
          {car.lastScan ? (
            <>
              <p className={`mt-1 flex items-center gap-2 font-medium ${TONE[ft]}`}>
                <span className={`size-2.5 rounded-full ${DOT[ft]}`} aria-hidden="true" />
                {c.faults(car.lastScan.faultCount, car.lastScan.activeCount)}
              </p>
              <p className="mt-1 text-xs text-muted">
                {when(car.lastScan.at)} · {c.modules(car.lastScan.modulesAnswered, car.lastScan.modulesTotal)}
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">{c.noScan}</p>
          )}
        </div>
        <div className="rounded-xl bg-surface-2 p-3">
          <p className="text-xs text-muted">{c.mileage}</p>
          {car.mileage ? (
            <>
              <p className="mt-1 font-mono text-lg">{km(car.mileage.clusterKm)}</p>
              <p className={`text-xs ${TONE[mt]}`}>
                {c.verdict[car.mileage.verdict] ?? car.mileage.verdict}
                {car.mileage.highestKm != null && car.mileage.highestKm !== car.mileage.clusterKm ? ` · ${c.highest(km(car.mileage.highestKm))}` : ''}
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">{c.noMileage}</p>
          )}
        </div>
      </div>

      {car.openFaults.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-medium">{c.openFaults}</h3>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {car.openFaults.map((f) => (
              <li key={`${f.moduleId}|${f.code}|${f.title}`} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                <span className="w-14 shrink-0 font-mono text-xs text-muted">{f.moduleId}</span>
                <span className="min-w-0 flex-1">
                  {f.title || f.code}
                  {f.types?.length ? <span className="block text-xs text-muted">{f.types.join(', ')}</span> : null}
                </span>
                <span className={`shrink-0 text-xs ${f.status === 'active' ? 'text-danger' : 'text-muted'}`}>{f.status === 'active' ? c.active : c.stored}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <button
        type="button"
        onClick={() => setShowHistory((v) => !v)}
        aria-expanded={showHistory}
        className="tap flex h-11 w-full items-center justify-between rounded-xl border border-line px-3 text-sm active:border-accent"
      >
        {c.history} ({car.records})
        <Icon name={showHistory ? 'up' : 'down'} className="size-4" />
      </button>
      {showHistory && <History carId={car.carId} />}
    </section>
  );
}

function History({ carId }: { carId: string }) {
  const q = useCarHistory(carId);
  if (q.isPending) return <Skeleton className="h-24" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <ul className="divide-y divide-line rounded-xl border border-line text-sm">
      {q.data.records.map((r) => (
        <li key={r.id} className="px-3 py-2.5">
          <p className="font-medium">{r.title}</p>
          <p className="text-xs text-muted">
            {when(r.createdAt)} · {r.summary}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function DevicesSection() {
  const d = t.car.devices;
  const devices = useCarDevices();
  const { add, remove } = useCarDeviceMutations();
  const [name, setName] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const res = await add.mutateAsync(name.trim());
    setToken(res.token);
    setName('');
    setCopied(false);
  };

  return (
    <section className="space-y-3 rounded-card border border-line bg-surface p-4" aria-labelledby="car-devices">
      <h2 id="car-devices" className="font-semibold">
        {d.title}
      </h2>
      {token ? (
        <div className="space-y-2 rounded-xl border border-accent/40 bg-accent-soft p-3">
          <p className="text-sm font-medium">{d.tokenTitle}</p>
          <code className="block break-all rounded-lg bg-surface p-2 font-mono text-xs select-all">{token}</code>
          <p className="text-xs text-muted">{d.tokenHint}</p>
          <div className="flex gap-2">
            <button
              type="button"
              className="tap h-11 rounded-xl border border-line px-4 text-sm"
              onClick={() => void navigator.clipboard?.writeText(token).then(() => setCopied(true))}
            >
              {copied ? d.copied : d.copy}
            </button>
            <button type="button" className="tap h-11 rounded-xl bg-accent px-4 text-sm font-medium text-bg" onClick={() => setToken(null)}>
              {d.done}
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="flex flex-wrap gap-2">
          <label className="sr-only" htmlFor="car-device-name">
            {d.nameLabel}
          </label>
          <input
            id="car-device-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder={d.namePlaceholder}
            className="h-11 min-w-40 flex-1 rounded-xl border border-line bg-surface-2 px-3 text-sm"
          />
          <button type="submit" disabled={!name.trim() || add.isPending} className="tap h-11 rounded-xl bg-accent px-4 text-sm font-medium text-bg disabled:opacity-50">
            {d.add}
          </button>
        </form>
      )}
      {devices.data && devices.data.devices.length === 0 && <p className="text-sm text-muted">{d.none}</p>}
      {devices.data && devices.data.devices.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line text-sm">
          {devices.data.devices.map((dev) => (
            <li key={dev.id} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1">
                {dev.name}
                <span className="block text-xs text-muted">{dev.lastSeenAt ? d.lastSeen(when(Date.parse(dev.lastSeenAt))) : d.never}</span>
              </span>
              <button
                type="button"
                className="tap h-11 rounded-xl px-3 text-sm text-danger active:bg-surface-2"
                onClick={() => {
                  if (window.confirm(d.removeConfirm(dev.name))) remove.mutate(dev.id);
                }}
              >
                {d.remove}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
