import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../../api/client';

/** Shēmas: private HTML pages stored in the portal database (admins only). See backend/src/apps/docs. */

export interface DocFile {
  name: string;
  size: number;
  uploadedBy: string;
  updatedAt: string;
  /** 'github' = synced from the private diagrams repo, 'upload' = uploaded by hand */
  source: 'github' | 'upload';
}

export interface DocsSyncStatus {
  configured: boolean;
  running: boolean;
  lastAt: string | null;
  ok: boolean | null;
  error: string | null;
  added: number;
  updated: number;
  removed: number;
}

export interface DocsList {
  files: DocFile[];
  /** null = GitHub sync not set up (upload only) */
  sync: DocsSyncStatus | null;
}

/** Same rule as the backend (DOC_NAME). */
export const DOC_NAME = /^[a-z0-9][a-z0-9-]{0,78}\.html$/;
export const MAX_DOC_BYTES = 6 * 1024 * 1024;
/** The diagram set's entry page, shown first. */
export const START_PAGE = 'overview.html';

export const viewUrl = (name: string) => `/api/apps/docs/view/${encodeURIComponent(name)}`;

/** Start page first, then by name. */
export function sortDocs(files: DocFile[]): DocFile[] {
  return [...files].sort((a, b) => Number(b.name === START_PAGE) - Number(a.name === START_PAGE) || a.name.localeCompare(b.name));
}

const KEY = ['docs', 'files'] as const;

export function useDocs() {
  return useQuery({ queryKey: KEY, queryFn: ({ signal }) => apiGet<DocsList>('/api/apps/docs/files', signal) });
}

export function useDocMutations() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const upload = useMutation({
    mutationFn: (f: { name: string; html: string }) => apiPost<{ name: string; size: number }>('/api/apps/docs/files', f),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (name: string) => apiPost<{ ok: true }>(`/api/apps/docs/files/${encodeURIComponent(name)}/delete`, {}),
    onSettled: refresh,
  });
  const sync = useMutation({
    mutationFn: () => apiPost<{ sync: DocsSyncStatus }>('/api/apps/docs/sync', {}),
    onSettled: refresh,
  });
  return { upload, remove, sync };
}
