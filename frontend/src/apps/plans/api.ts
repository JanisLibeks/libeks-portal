import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import type { Drawing, House } from './schema';

export const HOUSE_URL = '/api/plans/house';
export const DRAWINGS_URL = '/api/plans/drawings';
export const drawingUrl = (id: string) => `${DRAWINGS_URL}/${encodeURIComponent(id)}`;

const wantDemo = () => new URLSearchParams(window.location.search).has('demo');

export function useHouse() {
  return useQuery({
    queryKey: ['plans', 'house'],
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      if (import.meta.env.DEV && wantDemo()) return (await import('../../../test/fixtures/fakeHouse')).FAKE_HOUSE;
      return apiGet<House>(HOUSE_URL, signal);
    },
  });
}

export function useDrawings() {
  return useQuery({
    queryKey: ['plans', 'drawings'],
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      if (import.meta.env.DEV && wantDemo()) return (await import('../../../test/fixtures/fakeHouse')).FAKE_DRAWINGS;
      return (await apiGet<{ drawings: Drawing[] }>(DRAWINGS_URL, signal)).drawings;
    },
  });
}
