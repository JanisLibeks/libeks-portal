const isFeminine = (word: string) => /[ae]$/i.test(word);

export function vocative(name: string): string {
  const words = name.trim().split(/\s+/);
  if (isFeminine(words[0] ?? '')) return words.join(' ');
  return words.map((w) => ([...w].length >= 3 && /\p{L}[sš]$/iu.test(w) ? w.slice(0, -1) : w)).join(' ');
}

export function greet(name: string): string {
  const word = isFeminine(name.trim().split(/\s+/)[0] ?? '') ? 'Sveika' : 'Sveiks';
  return `${word}, ${vocative(name)}!`;
}
