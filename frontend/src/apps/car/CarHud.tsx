import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { Arc, Chip, HUD, HudPageHead, hudPanel, hudPill, rgba, Segments, Ticks } from '../../components/hud/rings';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { useCarHistory, useCarSummary, type CarSummary } from './api';
import { DevicesSection } from './CarPage';
import { carName, faultTone, km, mileageTone, OPEN_ON_PHONE_URL, when, type Tone } from './view';

/**
 * Auto in the HUD theme: a dial per car (outer segments = modules that answered in the last scan,
 * inner arc = mileage), faults and history beside it; wide screens get three columns.
 */
const TONE_COLOR: Record<Tone, string> = { ok: HUD.green, warn: HUD.amber, bad: HUD.red, muted: HUD.muted };

/** Gauge scale: the next round 100 000 km above the mileage plus a quarter (min. 200 000). */
export function mileageScale(kmValue: number): number {
  return Math.max(200_000, Math.ceil((kmValue * 1.25) / 100_000) * 100_000);
}

function MileageDial({ car }: { car: CarSummary }) {
  const c = t.car;
  const S = 470;
  const C = S / 2;
  const scan = car.lastScan;
  const total = scan?.modulesTotal ?? 0;
  const answered = scan?.modulesAnswered ?? 0;
  const value = car.mileage?.clusterKm ?? null;
  const scale = mileageScale(value ?? 0);
  const mt = mileageTone(car.mileage?.verdict);
  const verdict = car.mileage ? (c.verdict[car.mileage.verdict] ?? car.mileage.verdict) : c.noMileage;
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[470px]">
      <svg viewBox={`0 0 ${S} ${S}`} className="absolute inset-0 size-full" aria-hidden>
        <defs>
          <radialGradient id="car-core" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor={HUD.cyan} stopOpacity="0.22" />
            <stop offset="1" stopColor={HUD.cyan} stopOpacity="0" />
          </radialGradient>
          <linearGradient id="car-km" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stopColor={HUD.cyan} />
            <stop offset="1" stopColor={HUD.violet} />
          </linearGradient>
        </defs>
        <circle cx={C} cy={C} r="150" fill="url(#car-core)" />
        {total > 0 ? (
          <g style={{ filter: `drop-shadow(0 0 4px ${rgba(HUD.green, 0.6)})` }}>
            <Segments c={C} r={212} n={total} gap={Math.min(3.2, 120 / total)} width={10} color={(i) => (i < answered ? HUD.green : rgba(HUD.red, 0.55))} />
          </g>
        ) : (
          <circle cx={C} cy={C} r="212" fill="none" stroke={rgba(HUD.cyan, 0.15)} strokeWidth="10" strokeDasharray="4 8" />
        )}
        <g className="hud-spin-r">
          <Ticks c={C} r={196} n={120} len={4} color={rgba(HUD.cyan, 0.35)} />
        </g>
        <Arc c={C} r={170} frac={value ? value / scale : 0} color={HUD.cyan} width={8} start={-135} span={270} />
        <g className="hud-spin">
          <circle cx={C} cy={C} r="140" fill="none" stroke={rgba(HUD.violet, 0.3)} strokeDasharray="2 10" />
        </g>
        {[0, 1, 2, 3, 4].map((i) => {
          const a = ((-135 + 67.5 * i) * Math.PI) / 180;
          return (
            <text key={i} x={C + 148 * Math.sin(a)} y={C - 148 * Math.cos(a)} fill={HUD.muted} fontFamily="JetBrains Mono, monospace" fontSize="10" textAnchor="middle" dominantBaseline="middle">
              {Math.round((scale / 4 / 1000) * i)}k
            </text>
          );
        })}
      </svg>
      <div className="absolute inset-[22%] flex flex-col items-center justify-center text-center">
        <span className="hud-label text-[10px] text-accent">{c.mileage}</span>
        <span className="hud-glow text-[clamp(30px,8vw,46px)] leading-tight font-extralight tabular-nums">
          {value != null ? km(value).replace(/\s?km$/, '') : '—'}
          <span className="text-lg text-muted"> km</span>
        </span>
        <span className="mt-1 flex items-center gap-2 text-sm" style={{ color: TONE_COLOR[mt] }}>
          <span className="size-2 rounded-full" style={{ background: TONE_COLOR[mt], boxShadow: `0 0 10px ${TONE_COLOR[mt]}` }} aria-hidden />
          {verdict}
        </span>
        {scan && <span className="hud-label mt-3 text-[10px] text-muted">{c.modules(answered, total)}</span>}
      </div>
    </div>
  );
}

const KIND_COLOR: Record<string, string> = { scan: HUD.amber, live: HUD.violet, mileage: HUD.green };

function HistoryList({ carId }: { carId: string }) {
  const q = useCarHistory(carId);
  if (q.isPending) return <Skeleton className="h-32" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <ul className="text-sm">
      {q.data.records.map((r, i) => (
        <li key={r.id} className={`flex items-start gap-3 py-2.5 ${i ? 'border-t border-line/50' : ''}`}>
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full" style={{ background: KIND_COLOR[r.kind] ?? HUD.cyan, boxShadow: `0 0 8px ${KIND_COLOR[r.kind] ?? HUD.cyan}` }} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block">{r.title}</span>
            <span className="block truncate font-mono text-[11px] text-muted">
              {when(r.createdAt)} · {r.summary}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Faults({ car }: { car: CarSummary }) {
  const c = t.car;
  const scan = car.lastScan;
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="car-faults">
      <div className="flex items-center gap-2">
        <h2 id="car-faults" className="hud-label flex-1 text-[10px] text-accent">
          {c.openFaults}
        </h2>
        {scan && <Chip color={TONE_COLOR[faultTone(car)]}>{c.faults(scan.faultCount, scan.activeCount)}</Chip>}
      </div>
      {!scan && <p className={`${hudPanel} p-4 text-sm text-muted`}>{c.noScan}</p>}
      {car.openFaults.map((f) => {
        const active = f.status === 'active';
        const col = active ? HUD.red : HUD.amber;
        return (
          <div key={`${f.moduleId}|${f.code}|${f.title}`} className="flex items-center gap-3 rounded-2xl border px-3.5 py-3" style={{ borderColor: rgba(col, 0.4), background: rgba(col, active ? 0.07 : 0.04) }}>
            <span className="w-12 shrink-0 font-mono text-[13px]" style={{ color: col }}>
              {f.code || '—'}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm">{f.title || f.code}</span>
              <span className="hud-label block text-[9px] text-muted">
                {f.moduleId}
                {f.types?.length ? ` · ${f.types.join(', ')}` : ''}
              </span>
            </span>
            <Chip color={col}>{active ? c.active : c.stored}</Chip>
          </div>
        );
      })}
    </section>
  );
}

export function CarHud() {
  const c = t.car;
  const summary = useCarSummary();
  const cars = summary.data?.cars ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const car = cars.find((x) => x.carId === picked) ?? cars[0];

  const head = (
    <HudPageHead
      title={c.title}
      sub={c.readOnly}
      actions={
        <a href={OPEN_ON_PHONE_URL} className={hudPill}>
          <Icon name="share" className="size-4" />
          {c.openOnPhone}
        </a>
      }
    />
  );

  if (summary.isPending)
    return (
      <div className="space-y-5 pb-6">
        {head}
        <Skeleton className="mx-auto aspect-square w-full max-w-[470px] rounded-full" />
      </div>
    );
  if (summary.isError)
    return (
      <div className="space-y-5 pb-6">
        {head}
        <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
      </div>
    );

  return (
    <div className="flex flex-col gap-5 pb-6">
      {head}
      {!car ? (
        <>
          <p className={`${hudPanel} p-5 text-sm text-muted`}>{c.empty}</p>
          {/* The phone needs a device token before the first sync, so the list must show without a car too. */}
          <DevicesSection />
        </>
      ) : (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[260px_minmax(0,1fr)_360px] lg:items-start lg:gap-6">
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-1" role="radiogroup" aria-label={c.title}>
              {cars.map((x) => {
                const on = x.carId === car.carId;
                return (
                  <button
                    key={x.carId}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setPicked(x.carId)}
                    className={`tap rounded-[18px] border px-4 py-3 text-left ${on ? 'border-accent bg-accent-soft shadow-[0_0_24px_rgb(57_208_255/0.18)]' : 'border-line bg-surface opacity-75'}`}
                  >
                    <span className="flex items-center gap-2 text-[17px]">
                      <span className="size-2 rounded-full" style={{ background: on ? HUD.cyan : HUD.muted, boxShadow: on ? `0 0 10px ${HUD.cyan}` : undefined }} aria-hidden />
                      <span className="truncate">{carName(x)}</span>
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[11px] text-muted">{c.synced(when(x.lastSyncAt))}</span>
                  </button>
                );
              })}
            </div>
            <div className="hidden lg:block">
              <DevicesSection />
            </div>
          </div>
          <div className="flex flex-col items-center gap-3">
            <MileageDial car={car} />
            <p className="hud-label flex flex-wrap justify-center gap-x-5 gap-y-1 text-[9px] text-muted">
              <span>
                <span style={{ color: HUD.green }}>●</span> {c.legendAnswered}
              </span>
              <span>
                <span style={{ color: HUD.red }}>●</span> {c.legendSilent}
              </span>
              <span>
                <span style={{ color: HUD.cyan }}>●</span> km
              </span>
              {car.appVersion && <span>{c.appVersion(car.appVersion)}</span>}
            </p>
          </div>
          <div className="flex flex-col gap-4">
            <Faults car={car} />
            <section className={`${hudPanel} px-4 py-3`} aria-labelledby="car-history">
              <h2 id="car-history" className="hud-label mb-1 text-[10px] text-accent">
                {c.history} · {car.records}
              </h2>
              <HistoryList carId={car.carId} />
            </section>
          </div>
          <div className="lg:hidden">
            <DevicesSection />
          </div>
        </div>
      )}
    </div>
  );
}
