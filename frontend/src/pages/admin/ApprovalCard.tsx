import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client';
import { Icon } from '../../components/Icon';
import { ta } from '../../i18n/lv-admin';
import { approvalActionText } from './actionText';
import { useAdminMutations, type Approval } from './api';
import { secondsLeft } from './guestForm';

/** One guest request with big Atļaut / Noraidīt buttons (used on /approve/:id and in the admin tab). */
export function ApprovalCard({ approval, onError }: { approval: Approval; onError?: (msg: string) => void }) {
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
