import { useQuery } from '@tanstack/react-query';
import { apiGet } from './client';
import type { HaEntitiesResponse, Me } from './types';

export const useMe = () =>
  useQuery({
    queryKey: ['me'],
    queryFn: ({ signal }) => apiGet<Me>('/api/me', signal),
    staleTime: 5 * 60_000,
  });

export const useHaEntities = () =>
  useQuery({
    queryKey: ['ha', 'entities'],
    queryFn: ({ signal }) => apiGet<HaEntitiesResponse>('/api/apps/ha/entities', signal),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
  });
