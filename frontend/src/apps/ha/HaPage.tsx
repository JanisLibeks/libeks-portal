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
import { actionErrorMessage, actionLabel, classifyActionError, hasMoreControls, sheetKind, tapBehavior } from './controls';
import { fingerprintFor, isFingerprintCancel } from '../../auth/fingerprint';
import { groupEntities, groupOf, isActive, tileDetail } from './format';
import { useHaStream } from './stream';
import { isPending } from '../../api/types';
import { GuestBanner } from '../../components/GuestBanner';
import { PendingApprovals, useGuestApprovals } from './approvals';

function stateLabel(e: HaEntity): string {
  if (groupOf(e.domain) === 'sensor' && e.attributes.unit_of_measurement) {
    return `${e.state} ${e.attributes.unit_of_measurement}`;
  }
  return t.ha.states[e.state] ?? e.state;
}

const haptic = () => {
  try {
    navigator.vibrate?.(10);
  } catch {
    // not supported
  }
};

/** Compact phone tile (2 per row). Tap toggles or opens the control sheet; read-only tiles don't react. */
function EntityTile({
  e,
  busy,
  onTap,
  onMore,
}: {
  e: HaEntity;
  busy: boolean;
  onTap: () => void;
  onMore: () => void;
}) {
  const active = isActive(e);
  const unavailable = e.state === 'unavailable' || e.state === 'unknown';
  const detail = tileDetail(e);
  const behavior = unavailable ? 'none' : tapBehavior(e);
  const more = !unavailable && hasMoreControls(e);

  return (
    <div
      className={`relative flex min-h-28 flex-col justify-between gap-3 rounded-card border p-3.5 transition-colors ${
        active ? 'border-accent/40 bg-accent-soft' : 'border-line bg-surface'
      } ${unavailable ? 'opacity-50' : ''} ${behavior !== 'none' ? 'tap' : ''}`}
      aria-busy={busy}
    >
      {behavior !== 'none' && (
        <button
          type="button"
          onClick={onTap}
          aria-label={`${e.name}: ${stateLabel(e)}`}
          aria-pressed={behavior === 'toggle' ? e.state === 'on' : undefined}
          className="absolute inset-0 rounded-card outline-offset-2"
        />
      )}
      <div className="pointer-events-none relative flex items-start justify-between">
        <span
          className={`grid size-9 place-items-center rounded-xl ${active ? 'bg-accent text-bg' : 'bg-surface-2 text-muted'}`}
        >
          {busy ? (
            <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />
          ) : (
            <Icon name={groupOf(e.domain)} className="size-5" />
          )}
        </span>
      </div>
      {more && (
        <button
          type="button"
          onClick={onMore}
          aria-label={`${t.ha.moreControls}: ${e.name}`}
          className="absolute top-1.5 right-1.5 z-10 grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2"
        >
          <Icon name="more" className="size-5" strokeWidth={3} />
        </button>
      )}
      <div className="pointer-events-none relative min-w-0">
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
  const live = useHaStream();
  const q = useHaEntities(live === 'live');
  const action = useHaAction();
  const toast = useToast();
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ e: HaEntity; req: HaActionRequest } | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const approvals = useGuestApprovals();

  const entities = q.data?.entities ?? [];
  const sheetEntity = entities.find((x) => x.entityId === sheetFor) ?? null;

  const setBusy = (id: string, on: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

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
      await action.mutateAsync(send);
      const res = await action.mutateAsync(req);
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
        {q.data && (
          <span
            role="status"
            title={live === 'live' ? t.ha.live : t.ha.polling}
            aria-label={live === 'live' ? t.ha.live : t.ha.polling}
            className={`size-2.5 rounded-full ${live === 'live' ? 'bg-ok' : 'bg-muted'} ${q.isFetching ? 'animate-pulse' : ''}`}
          />
        )}
      </div>

      <GuestBanner />
      <PendingApprovals items={approvals.items} />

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

      {q.data?.remoteEnabled === false && (
        <div role="status" className="flex items-start gap-3 rounded-card border border-warn/40 bg-warn/10 px-4 py-3 text-sm">
          <Icon name="power" className="mt-0.5 size-5 shrink-0 text-warn" />
          <div>
            <p className="font-semibold text-warn">{t.ha.remoteDisabledTitle}</p>
            <p className="text-muted">{t.ha.remoteDisabledText}</p>
          </div>
        </div>
      )}

      {q.data && entities.length === 0 && (
        <p className="rounded-card border border-line bg-surface p-6 text-muted">{t.ha.empty}</p>
      )}

      {q.data &&
        groupEntities(entities).map(([group, list]) => (
          <section key={group}>
            <h2 className="mb-2 px-0.5 text-xs font-semibold tracking-wider text-muted uppercase">{t.ha.groups[group]}</h2>
            <div className={GRID}>
              {list.map((e) => (
                <EntityTile
                  key={e.entityId}
                  e={e}
                  busy={busyIds.has(e.entityId) || approvals.pendingIds.has(e.entityId)}
                  onTap={() => onTap(e)}
                  onMore={() => setSheetFor(e.entityId)}
                />
              ))}
            </div>
          </section>
        ))}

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
