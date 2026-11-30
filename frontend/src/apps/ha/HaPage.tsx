import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { useHaAction, useHaEntities, useMe } from '../../api/queries';
import type { HaAction, HaActionRequest, HaEntity } from '../../api/types';
import { BottomSheet } from '../../components/BottomSheet';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { Toast, useToast } from '../../components/Toast';
import { t } from '../../i18n/lv';
import { ClimateControls, CoverControls, LightControls } from './ControlSheets';
import { actionErrorMessage, actionLabel, classifyActionError, sheetKind } from './controls';
import { fingerprintFor, isFingerprintCancel } from '../../auth/fingerprint';
import { useHaStream } from './stream';
import { isPending } from '../../api/types';
import { GuestBanner } from '../../components/GuestBanner';
import { PendingApprovals, useGuestApprovals } from './approvals';
import { dashboard, type CoverRow, type Dashboard } from './dashboard';
import {
  BatteryChip,
  Clock,
  CoverChildren,
  CoverRowView,
  Forecast,
  GateButton,
  HeatCard,
  heatAside,
  HeatGrid,
  LightTile,
  Section,
  stateLabel,
  useNow,
  WasteChip,
  WasteList,
  WeatherNow,
} from './Tiles';

const haptic = () => {
  try {
    navigator.vibrate?.(10);
  } catch {
    // not supported
  }
};

/** Same condition as the `wall:` CSS variant (index.css): wide landscape screen. */
const WALL_QUERY = '(min-width: 1100px) and (orientation: landscape)';
function useIsWall(): boolean {
  const [wall, setWall] = useState(() => typeof window !== 'undefined' && window.matchMedia(WALL_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(WALL_QUERY);
    const on = () => setWall(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wall;
}

/** The action a gate button sends (pulse switch, script, button). */
function gateAction(e: HaEntity): HaAction | null {
  for (const a of ['toggle', 'turn_on', 'press'] as const) if (e.controls.includes(a)) return a;
  return null;
}

/**
 * The Māja page, following the design canvas: phone = concept A (one column),
 * wall display / wide landscape = concept C (three columns, one screen, no scrolling).
 */
export function HaPage() {
  const live = useHaStream();
  const q = useHaEntities(live === 'live');
  const me = useMe();
  const action = useHaAction();
  const toast = useToast();
  const now = useNow();
  const isWall = useIsWall();
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [groupFor, setGroupFor] = useState<string | null>(null);
  const [heatOpen, setHeatOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ e: HaEntity; req: HaActionRequest } | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const approvals = useGuestApprovals();

  const entities = q.data?.entities ?? [];
  const d = dashboard(entities, now);
  const sheetEntity = entities.find((x) => x.entityId === sheetFor) ?? null;
  const group = d.covers.find((r) => r.e.entityId === groupFor) ?? null;

  const setBusy = (id: string, on: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const isBusy = (id: string) => busyIds.has(id) || approvals.pendingIds.has(id);

  /**
   * Sends an action: asks for confirmation first when the entity requires it, and for secure
   * entities (gates, doors) asks the phone for a fingerprint bound to exactly this action.
   */
  const run = async (e: HaEntity, req: HaActionRequest, stepUpTried = false) => {
    if (e.requiresConfirm && !req.confirm) {
      setConfirm({ e, req });
      return;
    }
    haptic();
    setBusy(e.entityId, true);
    try {
      let send = req;
      if (e.requiresStepUp || stepUpTried) {
        try {
          send = { ...req, stepUp: await fingerprintFor(req) };
        } catch (err) {
          if (isFingerprintCancel(err)) {
            toast.show(t.ha.actionErrors.stepUpCancelled);
            return;
          }
          throw err;
        }
      }
      // exactly one request per user action
      const res = await action.mutateAsync(send);
      // Guest on a secure device: wait for the owner's approval
      if (isPending(res)) approvals.track(res.approvalId, e.entityId, e.name);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : undefined;
      const code = err instanceof ApiError ? err.code : undefined;
      const outcome = classifyActionError(status, code, stepUpTried || e.requiresStepUp);
      switch (outcome.kind) {
        case 'confirm':
          // Backend says this needs confirmation (e.g. config changed): ask, then resend with confirm
          setConfirm({ e: { ...e, requiresConfirm: true }, req: { ...req, confirm: false } });
          break;
        case 'stepup-retry':
          // Backend says this is a secure device (e.g. a label was just added): retry with a fingerprint
          await run({ ...e, requiresStepUp: true }, req, true);
          break;
        case 'enroll':
          toast.show(t.ha.actionErrors.stepUpEnroll, { label: t.ha.actionErrors.stepUpEnrollLink, to: '/account' });
          break;
        case 'toast':
          toast.show(actionErrorMessage(outcome.status, outcome.code));
          break;
        case 'silent':
          break;
      }
    } finally {
      setBusy(e.entityId, false);
    }
  };

  const toggle = (e: HaEntity) => void run(e, { entityId: e.entityId, action: 'toggle' });
  const coverAction = (e: HaEntity, a: HaAction) => void run(e, { entityId: e.entityId, action: a });
  const openCover = (row: CoverRow) => (row.children.length > 0 ? setGroupFor(row.e.entityId) : setSheetFor(row.e.entityId));
  const runGate = (e: HaEntity, confirmed: boolean) => {
    if (e.domain === 'cover') return setSheetFor(e.entityId);
    const a = gateAction(e);
    if (a) void run(e, { entityId: e.entityId, action: a, ...(confirmed ? { confirm: true } : {}) });
  };
  const pickZone = (z: HaEntity) => {
    setHeatOpen(false);
    setSheetFor(z.entityId);
  };

  const kind = sheetEntity ? sheetKind(sheetEntity) : null;
  const sendFromSheet = (req: Omit<HaActionRequest, 'entityId'>) => {
    if (sheetEntity) void run(sheetEntity, { ...req, entityId: sheetEntity.entityId });
  };
  const sheetBusy = sheetEntity ? busyIds.has(sheetEntity.entityId) : false;

  const parts: Parts = {
    d,
    now,
    isBusy,
    toggle,
    more: (e) => setSheetFor(e.entityId),
    coverAction,
    openCover,
    runGate,
    gateHint: () => toast.show(t.ha.gateHoldToast),
    pickZone,
    openHeat: () => setHeatOpen(true),
  };

  const notices = (
    <>
      <GuestBanner />
      <PendingApprovals items={approvals.items} />
      {q.isError && q.data && (
        <p className="flex items-center gap-2 rounded-card border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">
          <Icon name="offline" className="size-4 shrink-0" />
          {t.errors.homeOfflineTitle}
        </p>
      )}
      {q.data?.remoteEnabled === false && (
        <div role="status" className="flex items-start gap-3 rounded-card border border-warn/40 bg-warn/10 px-4 py-3 text-sm">
          <Icon name="power" className="mt-0.5 size-5 shrink-0 text-warn" />
          <div>
            <p className="font-semibold text-warn">{t.ha.remoteDisabledTitle}</p>
            <p className="text-muted">{t.ha.remoteDisabledText}</p>
          </div>
        </div>
      )}
    </>
  );

  const liveDot = q.data && (
    <span
      role="status"
      title={live === 'live' ? t.ha.live : t.ha.polling}
      aria-label={live === 'live' ? t.ha.live : t.ha.polling}
      className={`size-2.5 shrink-0 rounded-full ${live === 'live' ? 'bg-ok' : 'bg-muted'} ${q.isFetching ? 'animate-pulse' : ''}`}
    />
  );

  let body;
  if (q.isPending) {
    body = (
      <div className="grid grid-cols-2 gap-2.5">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
    );
  } else if (q.isError && !q.data) {
    body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  } else if (entities.length === 0) {
    body = <p className="rounded-card border border-line bg-surface p-6 text-muted">{t.ha.empty}</p>;
  } else {
    body = isWall ? <WallView p={parts} notices={notices} liveDot={liveDot} kiosk={Boolean(me.data?.isKiosk)} /> : <PhoneView p={parts} notices={notices} liveDot={liveDot} />;
  }

  return (
    <>
      {body}

      <BottomSheet open={heatOpen} onClose={() => setHeatOpen(false)} title={t.ha.heat.title}>
        <HeatGrid zones={d.climate} onPick={pickZone} columns={1} />
      </BottomSheet>

      <BottomSheet open={!!group} onClose={() => setGroupFor(null)} title={group?.e.name ?? ''}>
        {group && (
          <div className="space-y-4">
            <CoverRowView row={{ e: group.e, children: [] }} busy={isBusy(group.e.entityId)} onAction={coverAction} onOpen={(r) => setSheetFor(r.e.entityId)} />
            <CoverChildren rows={group.children} busyIds={isBusy} onAction={coverAction} onOpen={(r) => setSheetFor(r.e.entityId)} />
          </div>
        )}
      </BottomSheet>

      <BottomSheet open={!!sheetEntity && !!kind} onClose={() => setSheetFor(null)} title={sheetEntity?.name ?? ''} layer={45}>
        {sheetEntity && (
          <>
            <p className="-mt-2 mb-4 text-sm text-muted">{stateLabel(sheetEntity)}</p>
            {kind === 'light' && <LightControls e={sheetEntity} send={sendFromSheet} busy={sheetBusy} />}
            {kind === 'cover' && <CoverControls e={sheetEntity} send={sendFromSheet} busy={sheetBusy} />}
            {kind === 'climate' && <ClimateControls e={sheetEntity} send={sendFromSheet} busy={sheetBusy} />}
          </>
        )}
      </BottomSheet>

      <BottomSheet open={!!confirm} onClose={() => setConfirm(null)} title={t.ha.confirm.title} layer={50}>
        {confirm && (
          <div className="space-y-5">
            <p className="text-base">{t.ha.confirm.text(confirm.e.name, actionLabel(confirm.e, confirm.req))}</p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setConfirm(null)}
                className="tap h-14 rounded-2xl border border-line bg-surface-2 font-medium"
              >
                {t.ha.confirm.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  const { e, req } = confirm;
                  setConfirm(null);
                  void run(e, { ...req, confirm: true });
                }}
                className="tap h-14 rounded-2xl bg-accent font-semibold text-bg"
              >
                {t.ha.confirm.ok}
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      <Toast message={toast.message} link={toast.link} onDismiss={toast.dismiss} />
    </>
  );
}

interface Parts {
  d: Dashboard;
  now: Date;
  isBusy: (id: string) => boolean;
  toggle: (e: HaEntity) => void;
  more: (e: HaEntity) => void;
  coverAction: (e: HaEntity, a: HaAction) => void;
  openCover: (row: CoverRow) => void;
  runGate: (e: HaEntity, confirmed: boolean) => void;
  gateHint: () => void;
  pickZone: (e: HaEntity) => void;
  openHeat: () => void;
}

const lightsOn = (d: Dashboard) => d.lights.filter((l) => l.state === 'on').length;

function Lights({ p, cols }: { p: Parts; cols: string }) {
  if (p.d.lights.length === 0) return null;
  return (
    <Section title={t.ha.lights} aside={t.ha.lightsOn(lightsOn(p.d))}>
      <div className={`grid gap-2.5 ${cols}`}>
        {p.d.lights.map((e) => (
          <LightTile key={e.entityId} e={e} busy={p.isBusy(e.entityId)} onTap={() => p.toggle(e)} onMore={() => p.more(e)} />
        ))}
      </div>
    </Section>
  );
}

function Blinds({ p, className }: { p: Parts; className?: string }) {
  if (p.d.covers.length === 0) return null;
  return (
    <Section title={t.ha.blinds} className={className}>
      <div className="flex flex-col gap-2 wall:gap-1">
        {p.d.covers.map((row) => (
          <CoverRowView key={row.e.entityId} row={row} busy={p.isBusy(row.e.entityId)} onAction={p.coverAction} onOpen={p.openCover} />
        ))}
      </div>
    </Section>
  );
}

function Gates({ p, cols, className, wideLast = false }: { p: Parts; cols: string; className?: string; wideLast?: boolean }) {
  if (p.d.gates.length === 0) return null;
  const odd = p.d.gates.length % 2 === 1;
  return (
    <Section title={t.ha.gates} className={className}>
      <div className={`grid gap-2.5 ${cols}`}>
        {p.d.gates.map((e, i) => (
          <GateButton
            key={e.entityId}
            e={e}
            busy={p.isBusy(e.entityId)}
            onRun={(confirmed) => p.runGate(e, confirmed)}
            onHint={p.gateHint}
            wide={wideLast && odd && i === p.d.gates.length - 1}
          />
        ))}
      </div>
    </Section>
  );
}

function Others({ p }: { p: Parts }) {
  if (p.d.other.length === 0) return null;
  return (
    <Section title={t.ha.other}>
      <ul className="flex flex-col gap-2">
        {p.d.other.map((e) => (
          <li key={e.entityId} className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-3.5">
            <span className="truncate">{e.name}</span>
            <span className="text-sm text-muted tabular-nums">{stateLabel(e)}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Phone (concept A): header with clock + weather, chips, then lights, blinds, heating, gates, waste. */
function PhoneView({ p, notices, liveDot }: { p: Parts; notices: React.ReactNode; liveDot: React.ReactNode }) {
  const { d, now } = p;
  return (
    <div className="flex flex-col gap-6 pb-4">
      <header className="flex flex-col gap-3">
        <div className="flex items-center gap-1">
          <Link to="/" aria-label={t.back} className="tap -ml-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2">
            <Icon name="back" className="size-5" />
          </Link>
          <h1 className="flex-1 text-sm font-semibold tracking-wider text-muted uppercase">{t.ha.title}</h1>
          {liveDot}
        </div>
        <div className="flex items-end justify-between gap-3">
          <Clock now={now} />
          {d.weather && <WeatherNow e={d.weather} />}
        </div>
        {(d.batteries.length > 0 || d.waste.length > 0) && (
          <div className="flex flex-wrap gap-2">
            {d.batteries.map((e) => (
              <BatteryChip key={e.entityId} e={e} />
            ))}
            {d.waste.map((e) => (
              <WasteChip key={e.entityId} e={e} now={now} />
            ))}
          </div>
        )}
      </header>

      {notices}

      <Lights p={p} cols="grid-cols-2 sm:grid-cols-3" />
      <Blinds p={p} />
      {d.climate.length > 0 && (
        <Section title={t.ha.heat.title}>
          <HeatCard zones={d.climate} onOpen={p.openHeat} />
        </Section>
      )}
      <Gates p={p} cols="grid-cols-3" />
      {d.waste.length > 0 && (
        <Section title={t.ha.waste}>
          <WasteList items={d.waste} now={now} />
        </Section>
      )}
      <Others p={p} />
    </div>
  );
}

/** Wall display (concept C): clock/weather/waste/phones | lights + blinds | heating + gates. */
function WallView({ p, notices, liveDot, kiosk }: { p: Parts; notices: React.ReactNode; liveDot: React.ReactNode; kiosk: boolean }) {
  const { d, now } = p;
  const col = 'flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto';
  return (
    <div
      className={`grid grid-cols-[340px_minmax(0,1fr)_360px] gap-5 ${kiosk ? 'h-[calc(100dvh-3.5rem)]' : 'h-[calc(100dvh-6rem)]'} 2xl:grid-cols-[400px_minmax(0,1fr)_440px]`}
    >
      <div className={col}>
        <div className="flex items-start justify-between px-1 pt-2">
          <Clock now={now} />
          {liveDot}
        </div>
        {d.weather && (
          <section className="flex flex-col gap-3 rounded-[22px] border border-line bg-surface p-4">
            <WeatherNow e={d.weather} />
            <Forecast entityId={d.weather.entityId} />
          </section>
        )}
        {d.waste.length > 0 && (
          <Section title={t.ha.waste}>
            <WasteList items={d.waste} now={now} />
          </Section>
        )}
        {d.batteries.length > 0 && (
          <section className="flex flex-wrap justify-between gap-2 rounded-[22px] border border-line bg-surface p-4">
            {d.batteries.map((e) => (
              <BatteryChip key={e.entityId} e={e} />
            ))}
          </section>
        )}
      </div>

      <div className={col}>
        {notices}
        <Lights p={p} cols="grid-cols-3" />
        <Blinds p={p} className="flex-1" />
        <Others p={p} />
      </div>

      <div className={col}>
        {d.climate.length > 0 && (
          <Section title={t.ha.heat.title} aside={<span className="text-[#ff8a50]">{heatAside(d.climate)}</span>}>
            <HeatGrid zones={d.climate} onPick={p.pickZone} />
          </Section>
        )}
        <Gates p={p} cols="grid-cols-2" className="flex-1" wideLast />
      </div>
    </div>
  );
}
