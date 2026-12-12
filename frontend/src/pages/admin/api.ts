import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost } from '../../api/client';
import { fingerprintFor } from '../../auth/fingerprint';
import type { ApprovalStatus } from '../../api/types';

export interface AppGrant {
  app: string;
  role: 'user' | 'viewer';
}
export interface AdminUser {
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  createdAt: string;
  apps: AppGrant[];
}
export interface Guest {
  id: number;
  email: string;
  name: string;
  createdBy: string;
  validFrom: string;
  validUntil: string;
  revokedAt: string | null;
  needsApprovalSecure: boolean;
  createdAt: string;
  entities: string[];
  status: 'active' | 'scheduled' | 'expired' | 'revoked';
}
export interface Approval {
  id: string;
  guestEmail: string;
  guestName: string;
  entityId: string;
  entityName: string;
  action: string;
  value: number | null;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}
export interface AuditEntry {
  id: number;
  ts: string;
  email: string;
  app: string;
  action: string;
  target: string | null;
  result: string;
  ip: string | null;
}
export interface NewGuest {
  email: string;
  name: string;
  entities: string[];
  validUntil: string;
  needsApprovalSecure: boolean;
}

/**
 * Creates a guest. A grant with a gate / garage / door needs the admin's fingerprint: the server answers
 * 409 stepup_required, then the phone signs a challenge bound to the guest's email and we send again.
 */
export async function createGuest(g: NewGuest, sign: typeof fingerprintFor = fingerprintFor): Promise<{ guest: Guest }> {
  try {
    return await apiPost<{ guest: Guest }>('/api/admin/guests', g);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 409 && err.code === 'stepup_required')) throw err;
  }
  const stepUp = await sign({ entityId: `guest:${g.email.trim().toLowerCase()}`, action: 'create_guest' });
  return apiPost<{ guest: Guest }>('/api/admin/guests', { ...g, stepUp });
}

const K = {
  users: ['admin', 'users'] as const,
  guests: ['admin', 'guests'] as const,
  approvals: ['admin', 'approvals'] as const,
  audit: ['admin', 'audit'] as const,
};

export const useUsers = () => useQuery({ queryKey: K.users, queryFn: ({ signal }) => apiGet<{ users: AdminUser[] }>('/api/admin/users', signal) });
export const useGuests = () =>
  useQuery({ queryKey: K.guests, queryFn: ({ signal }) => apiGet<{ guests: Guest[] }>('/api/admin/guests', signal), refetchInterval: 60_000 });
export const usePendingApprovals = () =>
  useQuery({
    queryKey: K.approvals,
    queryFn: ({ signal }) => apiGet<{ approvals: Approval[] }>('/api/admin/approvals?status=pending', signal),
    refetchInterval: 5_000,
  });
export const useAudit = () =>
  useQuery({ queryKey: K.audit, queryFn: ({ signal }) => apiGet<{ entries: AuditEntry[] }>('/api/admin/audit?limit=100', signal) });
export const useApproval = (id: string) =>
  useQuery({
    queryKey: ['admin', 'approval', id],
    queryFn: ({ signal }) => apiGet<{ approval: Approval }>(`/api/admin/approvals/${encodeURIComponent(id)}`, signal),
    refetchInterval: (q) => (q.state.data?.approval.status === 'pending' ? 3_000 : false),
  });

export function useAdminMutations() {
  const qc = useQueryClient();
  const usersSet = (data: { users: AdminUser[] }) => qc.setQueryData(K.users, data);
  return {
    addUser: useMutation({
      mutationFn: (b: { email: string; apps: AppGrant[] }) => apiPost<{ users: AdminUser[] }>('/api/admin/users', b),
      onSuccess: usersSet,
    }),
    setApps: useMutation({
      mutationFn: (b: { email: string; apps: AppGrant[] }) =>
        apiPost<{ users: AdminUser[] }>(`/api/admin/users/${encodeURIComponent(b.email)}/apps`, { apps: b.apps }),
      onSuccess: usersSet,
    }),
    deleteUser: useMutation({
      mutationFn: (email: string) => apiPost<{ users: AdminUser[] }>(`/api/admin/users/${encodeURIComponent(email)}/delete`, {}),
      onSuccess: usersSet,
    }),
    addGuest: useMutation({
      mutationFn: (g: NewGuest) => createGuest(g),
      onSuccess: () => void qc.invalidateQueries({ queryKey: K.guests }),
    }),
    revokeGuest: useMutation({
      mutationFn: (id: number) => apiPost<{ guest: Guest }>(`/api/admin/guests/${id}/revoke`, {}),
      onSuccess: () => void qc.invalidateQueries({ queryKey: K.guests }),
    }),
    decide: useMutation({
      mutationFn: (b: { id: string; decision: 'approve' | 'deny' }) =>
        apiPost<{ approval: Approval }>(`/api/admin/approvals/${encodeURIComponent(b.id)}/${b.decision}`, {}),
      onSettled: (_d, _e, b) => {
        void qc.invalidateQueries({ queryKey: K.approvals });
        void qc.invalidateQueries({ queryKey: ['admin', 'approval', b.id] });
      },
    }),
  };
}
