import { useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { useHaAction } from '../../api/queries';
import { isPending, type HaActionRequest, type HaEntity } from '../../api/types';
import { fingerprintFor, isFingerprintCancel } from '../../auth/fingerprint';
import { BottomSheet } from '../../components/BottomSheet';
import type { ToastLink } from '../../components/Toast';
import { t } from '../../i18n/lv';
import { useGuestApprovals } from './approvals';
import { actionErrorMessage, actionLabel, classifyActionError } from './controls';

const haptic = () => {
  try {
    navigator.vibrate?.(10);
  } catch {}
};

export type RunOutcome =
  | { kind: 'ok' }
  | { kind: 'pending' }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string; link?: ToastLink };

export interface RunOptions {
  source?: 'balss';
  onFingerprint?: () => void;
}

export function useActionRunner(notify: (message: string, link?: ToastLink) => void) {
  const action = useHaAction();
  const approvals = useGuestApprovals();
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [confirm, setConfirm] = useState<{ e: HaEntity; req: HaActionRequest } | null>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);

  const setBusy = (id: string, on: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const isBusy = (id: string) => busyIds.has(id) || approvals.pendingIds.has(id);

  const askConfirm = (e: HaEntity, req: HaActionRequest) =>
    new Promise<boolean>((resolve) => {
      answer.current?.(false);
      answer.current = resolve;
      setConfirm({ e, req });
    });
  const closeConfirm = (ok: boolean) => {
    answer.current?.(ok);
    answer.current = null;
    setConfirm(null);
  };

  const run = async (e: HaEntity, req: HaActionRequest, opts: RunOptions = {}, stepUpTried = false): Promise<RunOutcome> => {
    if (e.requiresConfirm && !req.confirm) {
      if (!(await askConfirm(e, req))) return { kind: 'cancelled' };
      req = { ...req, confirm: true };
    }
    haptic();
    const { outcome, retry } = await send(e, req, opts, stepUpTried);
    return retry ? retry() : outcome;
  };

  const send = async (
    e: HaEntity,
    req: HaActionRequest,
    opts: RunOptions,
    stepUpTried: boolean,
  ): Promise<{ outcome: RunOutcome; retry?: () => Promise<RunOutcome> }> => {
    setBusy(e.entityId, true);
    try {
      let body: HaActionRequest = opts.source ? { ...req, source: opts.source } : req;
      if (e.requiresStepUp || stepUpTried) {
        try {
          opts.onFingerprint?.();
          body = { ...body, stepUp: await fingerprintFor(req) };
        } catch (err) {
          if (isFingerprintCancel(err)) {
            notify(t.ha.actionErrors.stepUpCancelled);
            return { outcome: { kind: 'cancelled' } };
          }
          throw err;
        }
      }
      const res = await action.mutateAsync(body);
      if (isPending(res)) {
        approvals.track(res.approvalId, e.entityId, e.name);
        return { outcome: { kind: 'pending' } };
      }
      return { outcome: { kind: 'ok' } };
    } catch (err) {
      const status = err instanceof ApiError ? err.status : undefined;
      const code = err instanceof ApiError ? err.code : undefined;
      const outcome = classifyActionError(status, code, stepUpTried || e.requiresStepUp);
      switch (outcome.kind) {
        case 'confirm':
          return { outcome: { kind: 'cancelled' }, retry: () => run({ ...e, requiresConfirm: true }, { ...req, confirm: false }, opts) };
        case 'stepup-retry':
          return { outcome: { kind: 'cancelled' }, retry: () => run({ ...e, requiresStepUp: true }, req, opts, true) };
        case 'enroll': {
          const link = { label: t.ha.actionErrors.stepUpEnrollLink, to: '/account' };
          notify(t.ha.actionErrors.stepUpEnroll, link);
          return { outcome: { kind: 'error', message: t.ha.actionErrors.stepUpEnroll, link } };
        }
        case 'toast': {
          const message = actionErrorMessage(outcome.status, outcome.code);
          notify(message);
          return { outcome: { kind: 'error', message } };
        }
        case 'silent':
          return { outcome: { kind: 'error', message: t.ha.actionErrors.generic } };
      }
    } finally {
      setBusy(e.entityId, false);
    }
  };

  const confirmSheet = (
    <BottomSheet open={!!confirm} onClose={() => closeConfirm(false)} title={t.ha.confirm.title} layer={50}>
      {confirm && (
        <div className="space-y-5">
          <p className="text-base">{t.ha.confirm.text(confirm.e.name, actionLabel(confirm.e, confirm.req))}</p>
          <div className="grid grid-cols-2 gap-2.5">
            <button type="button" onClick={() => closeConfirm(false)} className="tap h-14 rounded-2xl border border-line bg-surface-2 font-medium">
              {t.ha.confirm.cancel}
            </button>
            <button type="button" onClick={() => closeConfirm(true)} className="tap h-14 rounded-2xl bg-accent font-semibold text-bg">
              {t.ha.confirm.ok}
            </button>
          </div>
        </div>
      )}
    </BottomSheet>
  );

  return { run, isBusy, busyIds, approvals, confirmSheet };
}
