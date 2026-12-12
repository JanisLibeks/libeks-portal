import { Link, useParams } from 'react-router';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { Toast, useToast } from '../../components/Toast';
import { ta } from '../../i18n/lv-admin';
import { useApproval } from './api';
import { ApprovalCard } from './ApprovalCard';
import { useTheme } from '../../theme/theme';
import { HudPageHead } from '../../components/hud/rings';

/** /approve/:id — opened from the phone notification ("Atvērt"). Works from anywhere via the portal. */
export function ApprovePage() {
  const { id = '' } = useParams();
  const q = useApproval(id);
  const toast = useToast();
  const hud = useTheme() === 'hud';

  return (
    <div className="space-y-5">
      {hud ? (
        <HudPageHead title={ta.admin.approvals.title} back="/admin" backLabel={ta.admin.approvals.openAdmin} />
      ) : (
      <div className="flex items-center gap-1">
        <Link to="/admin" aria-label={ta.admin.approvals.openAdmin} className="tap -ml-2 grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2">
          <Icon name="back" className="size-5" />
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{ta.admin.approvals.title}</h1>
      </div>
      )}
      {q.isPending && <Skeleton className="h-40" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && <ApprovalCard approval={q.data.approval} onError={toast.show} big />}
      <Toast message={toast.message} onDismiss={toast.dismiss} />
    </div>
  );
}
