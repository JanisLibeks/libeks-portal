import type { Me } from '../api/types';

export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  const name = local.split(/[._-]/)[0] ?? local;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function greetingName(me: Pick<Me, 'email' | 'displayName'>): string {
  return me.displayName?.trim() || nameFromEmail(me.email);
}

export function cleanName(input: string): string | null {
  const name = input.replace(/\s+/g, ' ').trim();
  return name.length >= 1 && [...name].length <= 40 ? name : null;
}

export function isPortalRoute(path: string): boolean {
  return path.startsWith('/apps/');
}
