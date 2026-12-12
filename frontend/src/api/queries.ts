import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { optimisticEntity, replaceEntity } from '../apps/ha/controls';
import { apiGet, apiPost } from './client';
import { isPending, type HaActionRequest, type HaActionResult, type HaEntitiesResponse, type Me, type RemoteAccess } from './types';

const ME_KEY = ['me'] as const;

export const useMe = () =>
  useQuery({
    queryKey: ME_KEY,
    queryFn: ({ signal }) => apiGet<Me>('/api/me', signal),
    staleTime: 5 * 60_000,
  });

/** Saves the display name; the server's answer replaces the cached profile. */
export function useUpdateMe() {
  const qc = useQueryClient();
  return useMutation({
    // POST, not PUT: the Worker proxy only forwards GET and POST
    mutationFn: (displayName: string) => apiPost<Me>('/api/me', { displayName }),
    onSuccess: (me) => qc.setQueryData(ME_KEY, me),
  });
}

/** Remote access switch (admins: off anywhere, on only from home). Everything else is re-read afterwards. */
export function useSetRemoteAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => apiPost<RemoteAccess>('/api/remote-access', { enabled }),
    onSuccess: (remote) => {
      qc.setQueryData<Me>(ME_KEY, (old) => (old ? { ...old, remote } : old));
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    },
  });
}

const ENTITIES_KEY = ['ha', 'entities'] as const;

/** `live`: the SSE stream keeps the cache fresh, so polling only acts as a slow safety net. */
export const useHaEntities = (live = false, enabled = true) =>
  useQuery({
    enabled,
    queryKey: ENTITIES_KEY,
    queryFn: ({ signal }) => apiGet<HaEntitiesResponse>('/api/apps/ha/entities', signal),
    refetchInterval: live ? 60_000 : 10_000,
    refetchIntervalInBackground: false,
  });

/** How long after an action to re-read all states (HA needs a moment, e.g. for covers). */
const REFRESH_AFTER_ACTION_MS = 1_500;

/**
 * Sends an action. The entities cache is updated optimistically (e.g. a light flips at once),
 * rolled back on error, replaced with Home Assistant's answer on success, and re-read shortly after.
 */
export function useHaAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: HaActionRequest) => apiPost<HaActionResult>('/api/apps/ha/actions', req),
    onMutate: async (req) => {
      await qc.cancelQueries({ queryKey: ENTITIES_KEY });
      const previous = qc.getQueryData<HaEntitiesResponse>(ENTITIES_KEY);
      if (previous) {
        const current = previous.entities.find((e) => e.entityId === req.entityId);
        if (current) {
          qc.setQueryData<HaEntitiesResponse>(ENTITIES_KEY, {
            ...previous,
            entities: replaceEntity(previous.entities, optimisticEntity(current, req)),
          });
        }
      }
      return { previous };
    },
    onError: (_err, _req, ctx) => {
      if (ctx?.previous) qc.setQueryData(ENTITIES_KEY, ctx.previous);
    },
    onSuccess: (res, _req, ctx) => {
      // Guest waiting for approval: nothing changed yet, undo the optimistic state
      if (isPending(res)) {
        if (ctx?.previous) qc.setQueryData(ENTITIES_KEY, ctx.previous);
        return;
      }
      qc.setQueryData<HaEntitiesResponse>(ENTITIES_KEY, (old) =>
        old ? { ...old, entities: replaceEntity(old.entities, res.entity) } : old,
      );
    },
    onSettled: () => {
      setTimeout(() => void qc.invalidateQueries({ queryKey: ENTITIES_KEY }), REFRESH_AFTER_ACTION_MS);
    },
  });
}
