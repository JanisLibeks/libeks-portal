import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client';
import { Icon } from '../../components/Icon';
import { ta } from '../../i18n/lv-admin';
import { approvalActionText } from './actionText';
import { useAdminMutations, type Approval } from './api';
import { formatLv, secondsLeft } from './guestForm';
import { useTheme } from '../../theme/theme';
import { HUD, hudPanel, rgba, RingGauge } from '../../components/hud/rings';

/** One guest request with big Atļaut / Noraidīt buttons (used on /approve/:id and in the admin tab). */
export function ApprovalCard({ approval, onError, big = false }: { approval: Approval; onError?: (msg: string) => void; big?: boolean }) {
  const hud = useTheme() === 'hud';
  const { decide } = useAdminMutations();
  const [left, setLeft] = useState(() => secondsLeft(approval.expiresAt));
  const pending = approval.status === 'pending' && left > 0;

  useEffect(() => {
    if (approval.status !== 'pending') return;
    const timer = setInterval(() => setLeft(secondsLeft(approval.expiresAt)), 1_000);
    return () => clearInterval(timer);
  }, [approval.status, approval.expiresAt]);

  const act = async (decision: 'approve' | 'deny') => {
    try {
      await decide.mutateAsync({ id: approval.id, decision });
    } catch (err) {
      onError?.(err instanceof ApiError ? (ta.admin.errors[err.code] ?? `${ta.admin.failed} (${err.code})`) : ta.admin.failed);
    }
  };

  const status = pending ? 'pending' : approval.status === 'pending' ? 'expired' : approval.status;

  if (hud) {
    const total = Math.max(1, (Date.parse(approval.expiresAt) - Date.parse(approval.createdAt)) / 1000);
    const color = pending ? HUD.amber : status === 'approved' ? HUD.green : status === 'denied' ? HUD.red : HUD.muted;
    const mmss = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    const what = approvalActionText(approval.action, approval.value);
    const ring = (
      <RingGauge size={big ? 250 : 104} frac={pending ? left / total : status === 'approved' ? 1 : 0} color={color} segments={60} label={pending ? ta.admin.approvals.timeLeft(left) : ta.admin.approvals.status[status]}>
        <span>
          <span className={`block font-extralight tabular-nums ${big ? 'text-[52px]' : 'text-xl'}`} style={{ textShadow: `0 0 24px ${rgba(color, 0.5)}` }}>
            {pending ? mmss : status === 'approved' ? '✓' : '—'}
          </span>
          <span className="hud-label block text-[8px] text-muted">{pending ? ta.admin.approvals.leftLabel : ta.admin.approvals.status[status]}</span>
        </span>
      </RingGauge>
    );
    const buttons = pending && (
      <div className={big ? 'flex flex-col gap-2.5' : 'grid grid-cols-2 gap-2.5'}>
        <button
          type="button"
          disabled={decide.isPending}
          onClick={() => void act('approve')}
          className={`tap rounded-full bg-ok font-semibold text-bg shadow-[0_0_24px_rgb(70_240_176/0.35)] disabled:opacity-60 ${big ? 'h-[60px] text-lg' : 'h-12'}`}
        >
          {ta.admin.approvals.allow}
        </button>
        <button type="button" disabled={decide.isPending} onClick={() => void act('deny')} className={`tap rounded-full border border-danger/55 text-danger disabled:opacity-60 ${big ? 'h-[52px]' : 'h-12'}`}>
          {ta.admin.approvals.deny}
        </button>
      </div>
    );
    if (big)
      return (
        <article className="flex flex-col items-center gap-5 text-center">
          <p className={`hud-label text-[10px] ${pending ? 'text-warn hud-pulse' : 'text-muted'}`}>● {ta.admin.approvals.title}</p>
          {ring}
          <div>
            <p className="text-[26px] font-light">{ta.admin.approvals.wantsWho(approval.guestName)}</p>
            <p className="mt-1 text-xl" style={{ color }}>
              {approval.entityName} — {what}
            </p>
            <p className="mt-2 font-mono text-[11px] text-muted">
              {formatLv(approval.createdAt)} · {approval.guestEmail}
            </p>
          </div>
          <div className="w-full max-w-sm">{buttons}</div>
        </article>
      );
    return (
      <article className={`${hudPanel} flex flex-col gap-3.5 p-4`} style={pending ? { borderColor: rgba(HUD.amber, 0.55), boxShadow: `0 0 30px ${rgba(HUD.amber, 0.12)}` } : undefined}>
        <div className="flex items-center gap-4">
          {ring}
          <div className="min-w-0 flex-1">
            <p className="text-lg">{ta.admin.approvals.wantsWho(approval.guestName)}</p>
            <p className="text-[15px]" style={{ color }}>
              {approval.entityName} — {what}
            </p>
            <p className="mt-1 truncate font-mono text-[10px] text-muted">{approval.guestEmail}</p>
          </div>
        </div>
        {buttons}
      </article>
    );
  }

  return (
    <article className="space-y-4 rounded-card border border-line bg-surface p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
          <Icon name="shield" className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{ta.admin.approvals.wants(approval.guestName, approval.entityName, approvalActionText(approval.action, approval.value))}</p>
          <p className="text-sm text-muted">{approval.guestEmail}</p>
          <p className={`mt-1 text-sm tabular-nums ${pending ? 'text-accent' : 'text-muted'}`}>
            {pending ? ta.admin.approvals.timeLeft(left) : ta.admin.approvals.status[status]}
          </p>
        </div>
      </div>
      {pending && (
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => void act('deny')}
            className="tap h-14 rounded-2xl border border-line bg-surface-2 font-medium disabled:opacity-60"
          >
            {ta.admin.approvals.deny}
          </button>
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => void act('approve')}
            className="tap h-14 rounded-2xl bg-accent font-semibold text-bg disabled:opacity-60"
          >
            {ta.admin.approvals.allow}
          </button>
        </div>
      )}
    </article>
  );
}
