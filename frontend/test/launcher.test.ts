import { describe, expect, it } from 'vitest';
import { eur } from '../src/pages/launcher/summary';

const plain = (s: string) => s.replace(/\s/g, ' ');

describe('launcher eur()', () => {
  it('shows cents below 10 € so 0.72 € is not "1 €" (or "72 €")', () => {
    expect(plain(eur(0.72))).toBe('0,72 €');
    expect(plain(eur(-3.5))).toBe('3,50 €'); // sign is in the wording ("pāri par")
  });
  it('whole euros from 10 € up', () => {
    expect(plain(eur(24.5))).toBe('25 €');
    expect(plain(eur(12345.4))).toBe('12 345 €');
    expect(plain(eur(5))).toBe('5 €');
  });
});
