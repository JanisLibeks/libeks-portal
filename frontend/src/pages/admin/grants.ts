import type { AppGrant } from './api';

export type RoleChoice = 'none' | 'user' | 'viewer';

export const roleOf = (apps: AppGrant[]): RoleChoice => apps.find((a) => a.app === 'ha')?.role ?? 'none';

export function withHaRole(apps: AppGrant[], role: RoleChoice): AppGrant[] {
  const rest = apps.filter((a) => a.app !== 'ha');
  return role === 'none' ? rest : [{ app: 'ha', role }, ...rest];
}

export function withBudget(apps: AppGrant[], on: boolean): AppGrant[] {
  const rest = apps.filter((a) => a.app !== 'budget');
  return on ? [...rest, { app: 'budget', role: 'user' }] : rest;
}
