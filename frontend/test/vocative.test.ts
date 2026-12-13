import { describe, expect, it } from 'vitest';
import { greet, vocative } from '../src/i18n/vocative';

describe('Latvian greeting', () => {
  it('masculine names drop -s / -š', () => {
    expect(vocative('Jānis')).toBe('Jāni');
    expect(vocative('Edgars')).toBe('Edgar');
    expect(vocative('Mārtiņš')).toBe('Mārtiņ');
    expect(vocative('Ingus')).toBe('Ingu');
    expect(vocative('Jānis Lībeks')).toBe('Jāni Lībek');
  });

  it('feminine and foreign names stay as they are', () => {
    expect(vocative('Ilze')).toBe('Ilze');
    expect(vocative('Anna Liepa')).toBe('Anna Liepa');
    expect(vocative('John')).toBe('John');
  });

  it('greeting word follows the name', () => {
    expect(greet('Jānis')).toBe('Sveiks, Jāni!');
    expect(greet('Ilze')).toBe('Sveika, Ilze!');
    expect(greet('  Pēteris ')).toBe('Sveiks, Pēteri!');
  });
});
