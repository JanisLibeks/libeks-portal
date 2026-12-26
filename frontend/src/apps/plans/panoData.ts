import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import { swatchOf } from './variants';
import type { House, Override } from './schema';

/**
 * Skati: 360° panoramas of the house rendered on the home PC (data synced by the backend from the private
 * repo, see backend/src/apps/plans/panoramas.ts) and renders of design variants from the PC render queue.
 */

export interface PanoSurface { index: number; slot: string; surface: string; albedo: string; label: string }
export interface PanoSet {
  exposure: number;
  rgbmRange: number;
  width: number;
  /** key → served file name (<sha>.<ext>) */
  files: Partial<Record<'beauty' | 'beauty8k' | 'light' | 'gloss' | 'albedo' | 'mask', string>>;
  surfaces: PanoSurface[];
}
export interface PanoView extends PanoSet {
  id: string;
  name: string;
  short: string;
  room: string | null;
  at: [number, number];
  floor: number;
  eye: number;
  yaw: number;
  links: string[];
  exterior: boolean;
  variants: { evening?: PanoSet };
}
export interface PanoManifest { start: string | null; renderVersion: string; views: PanoView[]; swatches: { name: string; hex: string }[] }
export interface WorkerState { configured: boolean; online: boolean; lastSeenAt: string | null; queued: number }
export type TimeOfDay = 'day' | 'evening';
export interface RenderJob {
  id: string;
  view: string;
  time: TimeOfDay;
  variantId: string | null;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** key → URL */
  files: Partial<Record<'beauty' | 'light' | 'gloss' | 'albedo' | 'mask', string>>;
  set: { exposure: number; rgbmRange: number; width: number; surfaces: PanoSurface[] } | null;
}

/** What the viewer shows: one image set with absolute URLs. */
export interface ShownSet {
  exposure: number;
  rgbmRange: number;
  width: number;
  urls: { beauty: string; light?: string; gloss?: string; albedo?: string; mask?: string };
  surfaces: PanoSurface[];
}

export const PANORAMAS_URL = '/api/plans/panoramas';
export const RENDERS_URL = '/api/plans/renders';
export const panoFile = (name: string) => `/api/plans/pano/${name}`;

export function usePanoramas() {
  return useQuery({
    queryKey: ['plans', 'panoramas'],
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) => apiGet<{ manifest: PanoManifest | null; updatedAt: string | null; worker: WorkerState }>(PANORAMAS_URL, signal),
  });
}

export function useRenders(variantId: string | null) {
  return useQuery({
    queryKey: ['plans', 'renders', variantId],
    enabled: variantId !== null,
    queryFn: ({ signal }) => apiGet<{ jobs: RenderJob[]; worker: WorkerState }>(`${RENDERS_URL}?variant=${encodeURIComponent(variantId!)}`, signal),
    // while something waits or renders, look again every 10 s
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === 'queued' || j.status === 'running') ? 10_000 : false),
  });
}

/** Floor group of a view, for the picker and the mini plan. */
export function groupOf(v: Pick<PanoView, 'room' | 'exterior' | 'floor'>): 'ground' | 'upper' | 'yard' {
  if (v.exterior || !v.room) return 'yard';
  return v.floor >= 2000 ? 'upper' : 'ground';
}

/** Same rule as the backend's renderOverrides: does this variant change what a render shows? */
export function rendersDiffer(overrides: Override[]): boolean {
  return overrides.some(
    (o) =>
      o.target.startsWith('material:') ||
      o.target.startsWith('furniture:') ||
      o.target === 'kitchen' ||
      o.target.startsWith('kitchen:') ||
      (o.target.startsWith('room:') && (o.field === 'wallColor' || o.field === 'floorColor')) ||
      (o.target.startsWith('fixture:') && (o.field === 'color' || o.field === 'remove')),
  );
}

/** The set to show: a finished render of the variant if there is one, else the synced panorama. */
export function shownSet(view: PanoView, time: TimeOfDay, job?: RenderJob | null): ShownSet {
  if (job && job.status === 'done' && job.files.beauty && job.set) {
    return { ...job.set, urls: { beauty: job.files.beauty, light: job.files.light, gloss: job.files.gloss, albedo: job.files.albedo, mask: job.files.mask } };
  }
  const s: PanoSet = (time === 'evening' && view.variants.evening) || view;
  const f = s.files;
  const u = (n?: string) => (n ? panoFile(n) : undefined);
  return {
    exposure: s.exposure,
    rgbmRange: s.rgbmRange,
    width: s.width,
    urls: { beauty: panoFile(f.beauty!), light: u(f.light), gloss: u(f.gloss), albedo: u(f.albedo), mask: u(f.mask) },
    surfaces: s.surfaces,
  };
}

/**
 * Paint colours a variant gives the surfaces of this panorama, applied live by the recolour shader:
 * room:<id> wallColor, material:<room>/wall with a #hex or a paint (kind wall) from the library, and the same for ceilings.
 * Tiles, floors and anything else need a real render.
 */
export function variantColours(house: House, surfaces: PanoSurface[], overrides: Override[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const o of overrides) {
    let room: string | null = null;
    let surface: 'wall' | 'ceiling' | null = null;
    if (o.target.startsWith('room:') && o.field === 'wallColor') [room, surface] = [o.target.slice(5), 'wall'];
    else if (o.target.startsWith('material:')) {
      const [r, s] = o.target.slice(9).split('/');
      if (s === 'wall' || s === 'ceiling') [room, surface] = [r ?? null, s];
      const lib = typeof o.value === 'string' ? house.materialLibrary?.find((m) => m.id === o.value) : undefined;
      if (lib && (lib.kind !== 'wall' || lib.render?.['plaster'])) continue;
    }
    if (!room || !surface) continue;
    const c = swatchOf(house, o.value);
    if (!c) continue;
    for (const s of surfaces) if (s.surface === surface && s.slot.startsWith(`${room}/${surface}`)) out[s.index] = c;
  }
  return out;
}

/** Choices in the paint panel: all walls, each wall direction, ceiling, facade. */
export function paintGroups(surfaces: PanoSurface[], labels: { walls: string; ceiling: string; facade: string }) {
  const out: { key: string; label: string; items: number[] }[] = [];
  const walls = surfaces.filter((s) => s.surface === 'wall');
  if (walls.length) out.push({ key: 'walls', label: labels.walls, items: walls.map((s) => s.index) });
  const byLabel = new Map<string, number[]>();
  for (const w of walls) byLabel.set(w.label, [...(byLabel.get(w.label) ?? []), w.index]);
  for (const [label, items] of byLabel) out.push({ key: `i${items[0]}`, label, items });
  const ceil = surfaces.filter((s) => s.surface === 'ceiling');
  if (ceil.length) out.push({ key: 'ceil', label: labels.ceiling, items: ceil.map((s) => s.index) });
  const fac = surfaces.filter((s) => s.surface === 'facade');
  if (fac.length) out.push({ key: 'facade', label: labels.facade, items: fac.map((s) => s.index) });
  return out;
}

/**
 * Screen position (0..1) of the jump marker for another viewpoint, or null when behind / off screen.
 * Panorama orientation: yaw 0 = plan +y, clockwise; pitch up positive; z up.
 */
export function projectDot(
  from: { at: [number, number]; floor: number; eye: number },
  to: { at: [number, number]; floor: number },
  cam: { yaw: number; pitch: number; fov: number; aspect: number },
): { x: number; y: number } | null {
  const rad = Math.PI / 180;
  const y = cam.yaw * rad;
  const p = cam.pitch * rad;
  const fwd = [Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), Math.sin(p)];
  const rgt = [Math.cos(y), -Math.sin(y), 0];
  const up = [rgt[1]! * fwd[2]! - rgt[2]! * fwd[1]!, rgt[2]! * fwd[0]! - rgt[0]! * fwd[2]!, rgt[0]! * fwd[1]! - rgt[1]! * fwd[0]!];
  const dx = to.at[0] - from.at[0];
  const dy = to.at[1] - from.at[1];
  const dist = Math.hypot(dx, dy);
  // a marker on the floor at the other point (raised a little for far ones so they stay visible)
  const dz = Math.max(to.floor, from.floor) - (from.floor + from.eye) + Math.min(dist * 0.04, 900);
  const v = [dx, dy, dz];
  const dot = (a: number[]) => v[0]! * a[0]! + v[1]! * a[1]! + v[2]! * a[2]!;
  const zc = dot(fwd);
  if (zc <= 0) return null;
  const t = Math.tan((cam.fov * rad) / 2);
  const sx = (dot(rgt) / zc / (t * cam.aspect)) * 0.5 + 0.5;
  const sy = 0.5 - (dot(up) / zc / t) * 0.5;
  if (sx < -0.05 || sx > 1.05 || sy < -0.05 || sy > 1.05) return null;
  return { x: sx, y: sy };
}
