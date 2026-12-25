import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../../api/client';
import type { Idea, PainPoint, TaskView } from './schema';

/**
 * Ieteikumi / Problēmas / Apkope data. Repo suggestions + the owner's own entries come from the backend;
 * AI (MCP) can only propose ideas and tasks, which the owner accepts or rejects here.
 */
const BASE = '/api/plans';
const wantDemo = () => new URLSearchParams(window.location.search).has('demo');
const demo = async <K extends 'FAKE_IDEAS' | 'FAKE_PAIN_POINTS' | 'FAKE_TASKS'>(k: K) => (await import('../../../test/fixtures/fakeHouse'))[k];

export function useIdeas() {
  return useQuery({
    queryKey: ['plans', 'ideas'],
    queryFn: async ({ signal }) => {
      if (import.meta.env.DEV && wantDemo()) return demo('FAKE_IDEAS');
      return (await apiGet<{ ideas: Idea[] }>(`${BASE}/ideas`, signal)).ideas;
    },
  });
}

export function usePainPoints() {
  return useQuery({
    queryKey: ['plans', 'pain-points'],
    queryFn: async ({ signal }) => {
      if (import.meta.env.DEV && wantDemo()) return demo('FAKE_PAIN_POINTS');
      return (await apiGet<{ painPoints: PainPoint[] }>(`${BASE}/pain-points`, signal)).painPoints;
    },
  });
}

export function useMaintenance() {
  return useQuery({
    queryKey: ['plans', 'maintenance'],
    queryFn: async ({ signal }) => {
      if (import.meta.env.DEV && wantDemo()) return demo('FAKE_TASKS');
      return (await apiGet<{ tasks: TaskView[] }>(`${BASE}/maintenance`, signal)).tasks;
    },
  });
}

/** POST to a Plāns endpoint and refresh the given list afterwards. */
export function usePlansPost<B = unknown>(list: 'ideas' | 'pain-points' | 'maintenance') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body }: { path: string; body?: B }) => apiPost<unknown>(`${BASE}/${path}`, body ?? {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['plans', list] }),
  });
}

export type IdeaInput = Omit<Idea, 'id' | 'status' | 'source'>;
export type PainInput = Omit<PainPoint, 'id' | 'created' | 'status'> & { status?: PainPoint['status'] };
export type TaskInput = Pick<TaskView, 'title' | 'area' | 'every' | 'who' | 'steps'> & Partial<Pick<TaskView, 'season' | 'minutes' | 'costPro'>>;

// ---------------------------------------------------------------- pure helpers (tested)

const EFFORT_RANK = { easy: 0, medium: 1, big: 2 } as const;
const STATUS_RANK = { proposed: 0, planned: 1, idea: 2, done: 3, rejected: 4 } as const;

/** Cheap and easy first: status (proposals, planned, ideas, done, rejected), effort, then the lower cost. */
export function sortIdeas(ideas: Idea[]): Idea[] {
  const cost = (i: Idea) => Math.min(i.costPro[0], i.diy && i.diy.level !== 'pro-only' ? i.diy.cost[0] : Infinity);
  return [...ideas].sort(
    (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || EFFORT_RANK[a.effort] - EFFORT_RANK[b.effort] || cost(a) - cost(b) || a.title.localeCompare(b.title),
  );
}

export type TaskGroup = 'proposed' | 'overdue' | 'month' | 'later';
/** Overdue / due this month (or never done) / later; AI proposals on their own; rejected left out. */
export function groupTasks(tasks: TaskView[]): Record<TaskGroup, TaskView[]> {
  const g: Record<TaskGroup, TaskView[]> = { proposed: [], overdue: [], month: [], later: [] };
  for (const t of tasks) {
    if (t.status === 'rejected') continue;
    if (t.status === 'proposed') g.proposed.push(t);
    else if (t.overdue) g.overdue.push(t);
    else if (t.due) g.month.push(t);
    else g.later.push(t);
  }
  const byDue = (a: TaskView, b: TaskView) => (a.nextDue ?? '').localeCompare(b.nextDue ?? '') || a.title.localeCompare(b.title);
  for (const k of Object.keys(g) as TaskGroup[]) g[k].sort(byDue);
  return g;
}

const SEASON_MONTHS = { spring: [3, 4, 5], summer: [6, 7, 8], autumn: [9, 10, 11], winter: [12, 1, 2] } as const;
/** true when the task's season is now (month 1–12) */
export const inSeason = (season: TaskView['season'], month: number) => (season ? (SEASON_MONTHS[season] as readonly number[]).includes(month) : false);

/** "50–150 €" */
export const euros = ([a, b]: [number, number]) => (a === b ? `${a.toLocaleString('lv-LV')} €` : `${a.toLocaleString('lv-LV')}–${b.toLocaleString('lv-LV')} €`);
export const hours = ([a, b]: [number, number]) => (a === b ? `${a} h` : `${a}–${b} h`);
