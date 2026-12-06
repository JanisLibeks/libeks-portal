import type { Me } from '../api/types';

/** "janis.libeks@…" → "Janis" (used until the user sets a display name). */
export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  const name = local.split(/[._-]/)[0] ?? local;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function greetingName(me: Pick<Me, 'email' | 'displayName'>): string {
  return me.displayName?.trim() || nameFromEmail(me.email);
}

/** Same rule as the backend: 1–40 characters after trimming and collapsing whitespace. */
export function cleanName(input: string): string | null {
  const name = input.replace(/\s+/g, ' ').trim();
  return name.length >= 1 && [...name].length <= 40 ? name : null;
}

/**
 * Launcher tiles: the portal's own pages (/apps/…) are client-side routes; separate apps behind the
 * portal (e.g. /budget/, served by the Worker proxy) need a full page navigation.
 */
export function isPortalRoute(path: string): boolean {
  return path.startsWith('/apps/');
}
