import type { AppGrant } from './api';

export type RoleChoice = 'none' | 'user' | 'viewer';

/** The user's role in the Māja (HA) app. */
export const roleOf = (apps: AppGrant[]): RoleChoice => apps.find((a) => a.app === 'ha')?.role ?? 'none';

/** Replaces only the HA grant; other apps (budget …) are kept. */
export function withHaRole(apps: AppGrant[], role: RoleChoice): AppGrant[] {
  const rest = apps.filter((a) => a.app !== 'ha');
  return role === 'none' ? rest : [{ app: 'ha', role }, ...rest];
}

/** Grants or revokes the budget app; other grants are kept. */
export function withBudget(apps: AppGrant[], on: boolean): AppGrant[] {
  const rest = apps.filter((a) => a.app !== 'budget');
  return on ? [...rest, { app: 'budget', role: 'user' }] : rest;
}
