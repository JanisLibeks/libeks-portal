import { useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../../api/client';
import { useHaAction, useHaEntities } from '../../api/queries';
import type { HaActionRequest, HaEntity } from '../../api/types';
import { BottomSheet } from '../../components/BottomSheet';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { Toast, useToast } from '../../components/Toast';
import { t } from '../../i18n/lv';
import { ClimateControls, CoverControls, LightControls } from './ControlSheets';
import { actionErrorMessage, actionLabel, classifyActionError, sheetKind, tapBehavior } from './controls';
import { fingerprintFor, isFingerprintCancel } from '../../auth/fingerprint';
import { homeLayout, nameInRoom, type Group } from './format';
import { useHaStream } from './stream';
import { isPending } from '../../api/types';
import { GuestBanner } from '../../components/GuestBanner';
import { PendingApprovals, useGuestApprovals } from './approvals';
import { EntityTile, GateTile, HeatCard, HeatList, stateLabel, WallClock } from './Tiles';

const haptic = () => {
  try {
    navigator.vibrate?.(10);
  } catch {
    // not supported
  }
};

/** Tiles inside a room: 2 per row on phones, more on wider screens; 2 per room column on the wall display. */
const GRID = 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 wall:grid-cols-2 wall:gap-2';
const SECTION_TITLE = 'mb-2 px-0.5 text-xs font-semibold tracking-wider text-muted uppercase';

/**
 * The Māja page. Phone: one column (gates, heating card, rooms).
 * Wall display / wide landscape (`wall:`): clock, gates and heating on the left, rooms in columns on
 * the right, everything on one screen.
 */
export function HaPage() {
  const live = useHaStream();
  const q = useHaEntities(live === 'live');
  const action = useHaAction();
  const toast = useToast();
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [heatOpen, setHeatOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ e: HaEntity; req: HaActionRequest } | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const approvals = useGuestApprovals();

  const entities = q.data?.entities ?? [];
  const sheetEntity = entities.find((x) => x.entityId === sheetFor) ?? null;
  const layout = homeLayout(entities);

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

  const onTap = (e: HaEntity) => {
    if (tapBehavior(e) === 'toggle') void run(e, { entityId: e.entityId, action: 'toggle' });
    else setSheetFor(e.entityId);
  };

  const kind = sheetEntity ? sheetKind(sheetEntity) : null;
  const sendFromSheet = (req: Omit<HaActionRequest, 'entityId'>) => {
    if (sheetEntity) void run(sheetEntity, { ...req, entityId: sheetEntity.entityId });
  };
  const sheetBusy = sheetEntity ? busyIds.has(sheetEntity.entityId) : false;

  const roomTitle = (key: string, title: string) => title || t.ha.groups[key.slice('type:'.length) as Group];

  return (
    <div className="space-y-5 wall:grid wall:h-[calc(100dvh-5.25rem)] wall:grid-cols-[minmax(300px,27%)_1fr] wall:gap-6 wall:space-y-0">
      {/* Left on the wall display: title, clock, notices, gates, heating */}
      <aside className="space-y-5 wall:min-h-0 wall:overflow-y-auto wall:pr-1">
        <div className="flex items-center gap-1">
          <Link
            to="/"
            aria-label={t.back}
            className="tap -ml-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2 wall:hidden"
          >
            <Icon name="back" className="size-5" />
          </Link>
          <h1 className="flex-1 text-2xl font-semibold tracking-tight wall:sr-only">{t.ha.title}</h1>
          {q.data && (
            <span
              role="status"
              title={live === 'live' ? t.ha.live : t.ha.polling}
              aria-label={live === 'live' ? t.ha.live : t.ha.polling}
              className={`size-2.5 rounded-full wall:hidden ${live === 'live' ? 'bg-ok' : 'bg-muted'} ${q.isFetching ? 'animate-pulse' : ''}`}
            />
          )}
        </div>

        <WallClock />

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

        {layout.gates.length > 0 && (
          <section>
            <h2 className={SECTION_TITLE}>{t.ha.gates}</h2>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 wall:grid-cols-1 wall:gap-2">
              {layout.gates.map((e) => (
                <GateTile key={e.entityId} e={e} busy={isBusy(e.entityId)} onTap={() => onTap(e)} />
              ))}
            </div>
          </section>
        )}

        {layout.climate.length > 0 && (
          <HeatCard zones={layout.climate} onOpen={() => setHeatOpen(true)} />
        )}
      </aside>

      {/* Right on the wall display: rooms in columns */}
      <div className="space-y-5 wall:min-h-0 wall:columns-3 wall:gap-5 wall:space-y-0 wall:overflow-y-auto">
        {q.isPending && (
          <div className={GRID}>
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        )}

        {q.isError && !q.data && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}

        {q.data && entities.length === 0 && (
          <p className="rounded-card border border-line bg-surface p-6 text-muted">{t.ha.empty}</p>
        )}

        {layout.rooms.map((room) => (
          <section key={room.key} className="wall:mb-4 wall:break-inside-avoid">
            <h2 className={SECTION_TITLE}>{roomTitle(room.key, room.title)}</h2>
            <div className={GRID}>
              {room.entities.map((e) => (
                <EntityTile
                  key={e.entityId}
                  e={e}
                  label={nameInRoom(e.name, room.title || undefined)}
                  busy={isBusy(e.entityId)}
                  onTap={() => onTap(e)}
                  onMore={() => setSheetFor(e.entityId)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>

      <BottomSheet open={heatOpen} onClose={() => setHeatOpen(false)} title={t.ha.heat.title}>
        <HeatList
          zones={layout.climate}
          onPick={(z) => {
            setHeatOpen(false);
            setSheetFor(z.entityId);
          }}
        />
      </BottomSheet>

      <BottomSheet open={!!sheetEntity && !!kind} onClose={() => setSheetFor(null)} title={sheetEntity?.name ?? ''}>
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
    </div>
  );
}
