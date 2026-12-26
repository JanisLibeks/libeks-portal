export interface AppManifest {
  id: string;
  name: string;
  description: string;
  /** icon name the frontend maps to an icon component */
  icon: string;
  /**
   * Frontend route. Paths under /apps/ are client-side routes of the portal SPA; anything else
   * (e.g. /budget/) is a separate app behind the portal and is opened with a full page navigation.
   */
  path: string;
}

/** All apps the portal knows about (and admins can grant). Users see only the ones they're permitted to. */
export const APPS: AppManifest[] = [
  { id: 'ha', name: 'Māja', description: 'Home Assistant', icon: 'home', path: '/apps/ha' },
  { id: 'budget', name: 'Budžets', description: 'Mājas budžets', icon: 'wallet', path: '/budget/' },
  { id: 'car', name: 'Auto', description: 'Libeks Car diagnostika', icon: 'car', path: '/apps/car' },
  { id: 'docs', name: 'Shēmas', description: 'Mājas sistēmas arhitektūra', icon: 'diagram', path: '/apps/docs' },
  { id: 'foto', name: 'Foto', description: 'Foto rezerves kopijas uz mājas datora', icon: 'photo', path: '/apps/foto' },
  { id: 'plans', name: 'Plāns', description: 'Māja kā uzbūvēta: plāni, 3D, dizains', icon: 'plan', path: '/apps/plans' },
];

/** Apps only admins see (never granted to other users). */
export const ADMIN_ONLY_APPS = new Set(['car', 'docs', 'foto']);

/** Apps that are switched on in this installation (budget only when its proxy is configured, plans only with its repo). */
export function enabledApps(opts: { budget: boolean; plans?: boolean }): AppManifest[] {
  return APPS.filter((a) => (a.id !== 'budget' || opts.budget) && (a.id !== 'plans' || opts.plans === true));
}

export function appsForUser(isAdmin: boolean, permitted: string[], apps: AppManifest[] = APPS): AppManifest[] {
  return isAdmin ? apps : apps.filter((a) => permitted.includes(a.id) && !ADMIN_ONLY_APPS.has(a.id));
}
