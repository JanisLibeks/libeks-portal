export interface AppManifest {
  id: string;
  name: string;
  description: string;
  icon: string;
  path: string;
}

export const APPS: AppManifest[] = [
  { id: 'ha', name: 'Māja', description: 'Home Assistant', icon: 'home', path: '/apps/ha' },
  { id: 'budget', name: 'Budžets', description: 'Mājas budžets', icon: 'wallet', path: '/budget/' },
  { id: 'car', name: 'Auto', description: 'Libeks Car diagnostika', icon: 'car', path: '/apps/car' },
  { id: 'docs', name: 'Shēmas', description: 'Mājas sistēmas arhitektūra', icon: 'diagram', path: '/apps/docs' },
  { id: 'foto', name: 'Foto', description: 'Foto rezerves kopijas uz mājas datora', icon: 'photo', path: '/apps/foto' },
  { id: 'plans', name: 'Plāns', description: 'Māja kā uzbūvēta: plāni, 3D, dizains', icon: 'plan', path: '/apps/plans' },
];

export const ADMIN_ONLY_APPS = new Set(['car', 'docs', 'foto']);

export function enabledApps(opts: { budget: boolean; plans?: boolean }): AppManifest[] {
  return APPS.filter((a) => (a.id !== 'budget' || opts.budget) && (a.id !== 'plans' || opts.plans === true));
}

export function appsForUser(isAdmin: boolean, permitted: string[], apps: AppManifest[] = APPS): AppManifest[] {
  return isAdmin ? apps : apps.filter((a) => permitted.includes(a.id) && !ADMIN_ONLY_APPS.has(a.id));
}
