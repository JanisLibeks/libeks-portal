import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import type { ApprovalStatus } from '../../api/types';
import { Icon } from '../../components/Icon';
import { ta } from '../../i18n/lv-admin';

interface Tracked {
  approvalId: string;
  entityId: string;
  name: string;
  status: ApprovalStatus;
}

const POLL_MS = 2_000;
const FINAL_SHOWN_MS = 6_000;

export const approvalMessage = (status: ApprovalStatus): string =>
  status === 'pending' ? ta.guest.waiting : ta.guest[status];

/**
 * Guest side of approvals: remembers pending requests, polls their status and refreshes the
 * device list once one is approved.
 */
export function useGuestApprovals() {
  const [items, setItems] = useState<Tracked[]>([]);
  const qc = useQueryClient();

  const track = useCallback((approvalId: string, entityId: string, name: string) => {
    setItems((prev) => [...prev.filter((x) => x.entityId !== entityId), { approvalId, entityId, name, status: 'pending' }]);
  }, []);

  const pendingIds = new Set(items.filter((x) => x.status === 'pending').map((x) => x.entityId));
  const hasPending = pendingIds.size > 0;

  useEffect(() => {
    if (!hasPending) return;
    const timer = setInterval(() => {
      for (const item of items.filter((x) => x.status === 'pending')) {
        apiGet<{ approval: { status: ApprovalStatus } }>(`/api/apps/ha/approvals/${encodeURIComponent(item.approvalId)}`)
          .then(({ approval }) => {
            if (approval.status === 'pending') return;
            setItems((prev) => prev.map((x) => (x.approvalId === item.approvalId ? { ...x, status: approval.status } : x)));
            if (approval.status === 'approved') void qc.invalidateQueries({ queryKey: ['ha', 'entities'] });
            setTimeout(() => setItems((prev) => prev.filter((x) => x.approvalId !== item.approvalId)), FINAL_SHOWN_MS);
          })
          .catch(() => undefined);
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [hasPending, items, qc]);

  return { items, track, pendingIds };
}

export function PendingApprovals({ items }: { items: Tracked[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-2" aria-live="polite">
      {items.map((x) => (
        <div
          key={x.approvalId}
          className={`flex items-center gap-3 rounded-card border px-4 py-3 text-sm ${
            x.status === 'approved' ? 'border-ok/40 bg-ok/10' : x.status === 'pending' ? 'border-accent/40 bg-accent-soft' : 'border-warn/40 bg-warn/10'
          }`}
        >
          {x.status === 'pending' ? (
            <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
          ) : (
            <Icon name={x.status === 'approved' ? 'check' : 'alert'} className="size-4 shrink-0" />
          )}
          <div>
            <p className="font-semibold">{approvalMessage(x.status)}</p>
            {x.status === 'pending' && <p className="text-muted">{ta.guest.waitingText(x.name)}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}
