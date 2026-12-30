import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { HaEntitiesResponse, HaEntity } from '../../api/types';

export const STREAM_URL = '/api/apps/ha/stream';
export const ENTITIES_KEY = ['ha', 'entities'] as const;

export type StreamStatus = 'live' | 'polling';

export function applyStateEvent(data: HaEntitiesResponse | undefined, entity: HaEntity): HaEntitiesResponse | undefined {
  if (!data) return data;
  const i = data.entities.findIndex((e) => e.entityId === entity.entityId);
  if (i === -1) return { entities: [...data.entities, entity] };
  if (JSON.stringify(data.entities[i]) === JSON.stringify(entity)) return data;
  const entities = data.entities.slice();
  entities[i] = entity;
  return { entities };
}

export const streamRetryMs = (attempt: number) => Math.min(60_000, 2_000 * 2 ** Math.max(0, attempt));

export function useHaStream(enabled = true): StreamStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<StreamStatus>('polling');

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let disposed = false;

    const close = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      source?.close();
      source = null;
      setStatus('polling');
    };

    const open = () => {
      if (disposed || source || document.visibilityState === 'hidden') return;
      const es = new EventSource(STREAM_URL);
      source = es;
      es.addEventListener('hello', (ev) => {
        attempt = 0;
        try {
          const { connected } = JSON.parse((ev as MessageEvent<string>).data) as { connected: boolean };
          setStatus(connected ? 'live' : 'polling');
        } catch {
          setStatus('polling');
        }
      });
      es.addEventListener('state', (ev) => {
        try {
          const entity = JSON.parse((ev as MessageEvent<string>).data) as HaEntity;
          qc.setQueryData<HaEntitiesResponse>(ENTITIES_KEY, (old) => applyStateEvent(old, entity));
        } catch {}
      });
      es.onerror = () => {
        es.close();
        if (source === es) source = null;
        setStatus('polling');
        if (!disposed) retryTimer = setTimeout(open, streamRetryMs(attempt++));
      };
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        close();
      } else {
        attempt = 0;
        open();
        void qc.invalidateQueries({ queryKey: ENTITIES_KEY });
      }
    };

    open();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      close();
    };
  }, [enabled, qc]);

  return status;
}
