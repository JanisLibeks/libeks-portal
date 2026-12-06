import { describe, expect, it } from 'vitest';
import { cleanName, greetingName, nameFromEmail } from '../src/pages/profile';

describe('profile helpers', () => {
  it('derives a name from the email', () => {
    expect(nameFromEmail('janis.libeks@example.com')).toBe('Janis');
    expect(nameFromEmail('x_y@example.com')).toBe('X');
  });

  it('greets with the display name when set', () => {
    expect(greetingName({ email: 'abc@example.com', displayName: 'Jānis' })).toBe('Jānis');
    expect(greetingName({ email: 'abc@example.com', displayName: null })).toBe('Abc');
    expect(greetingName({ email: 'abc@example.com', displayName: '   ' })).toBe('Abc');
  });

  it('validates names like the backend', () => {
    expect(cleanName('  Jānis   Bērziņš ')).toBe('Jānis Bērziņš');
    expect(cleanName('   ')).toBeNull();
    expect(cleanName('ā'.repeat(40))).toBe('ā'.repeat(40));
    expect(cleanName('x'.repeat(41))).toBeNull();
  });
});

describe('launcher links', () => {
  it('uses client-side routes only for the portal apps', async () => {
    const { isPortalRoute } = await import('../src/pages/profile');
    expect(isPortalRoute('/apps/ha')).toBe(true);
    expect(isPortalRoute('/budget/')).toBe(false);
  });
});
