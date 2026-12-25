import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import type { Drawing, House } from './schema';

/**
 * Plāns: the house model (one JSON for 2D and 3D) and the photographed drawing sheets.
 * The data lives in a private repo and is synced by the backend; nothing about the real house is in this repo.
 */
export const HOUSE_URL = '/api/plans/house';
export const DRAWINGS_URL = '/api/plans/drawings';
/** Image of one drawing sheet (JPEG with an ETag; the browser may cache it). */
export const drawingUrl = (id: string) => `${DRAWINGS_URL}/${encodeURIComponent(id)}`;

/** Local development without a backend: `npm run dev` + ?demo opens the invented test house. */
const wantDemo = () => new URLSearchParams(window.location.search).has('demo');

export function useHouse() {
  return useQuery({
    queryKey: ['plans', 'house'],
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      // import.meta.env.DEV inline so production builds drop the fixture entirely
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
      // import.meta.env.DEV inline so production builds drop the fixture entirely
      if (import.meta.env.DEV && wantDemo()) return (await import('../../../test/fixtures/fakeHouse')).FAKE_DRAWINGS;
      return (await apiGet<{ drawings: Drawing[] }>(DRAWINGS_URL, signal)).drawings;
    },
  });
}
