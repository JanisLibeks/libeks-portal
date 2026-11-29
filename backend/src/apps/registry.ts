export interface AppManifest {
  id: string;
  name: string;
  description: string;
  /** icon name the frontend maps to an icon component */
  icon: string;
  /** frontend route */
  path: string;
}

/** All apps the portal knows about. Users see only the ones they're permitted to. */
export const APPS: AppManifest[] = [
  { id: 'ha', name: 'Māja', description: 'Home Assistant', icon: 'home', path: '/apps/ha' },
];

export function appsForUser(isAdmin: boolean, permitted: string[]): AppManifest[] {
  return isAdmin ? APPS : APPS.filter((a) => permitted.includes(a.id));
}
