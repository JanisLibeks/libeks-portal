/**
 * Latvian greeting forms.
 *
 * Masculine names and surnames drop the final -s / -š in the vocative (Jānis → Jāni, Edgars → Edgar,
 * Mārtiņš → Mārtiņ, Ingus → Ingu); feminine ones (-a, -e) stay as they are. A name whose first word
 * ends in -a / -e is taken as feminine: "Sveika" instead of "Sveiks". Other endings (foreign names)
 * are left unchanged.
 */
const isFeminine = (word: string) => /[ae]$/i.test(word);

/** "Jānis Lībeks" → "Jāni Lībek"; "Ilze" → "Ilze". */
export function vocative(name: string): string {
  const words = name.trim().split(/\s+/);
  if (isFeminine(words[0] ?? '')) return words.join(' ');
  return words.map((w) => ([...w].length >= 3 && /\p{L}[sš]$/iu.test(w) ? w.slice(0, -1) : w)).join(' ');
}

/** "Sveiks, Jāni!" / "Sveika, Ilze!" */
export function greet(name: string): string {
  const word = isFeminine(name.trim().split(/\s+/)[0] ?? '') ? 'Sveika' : 'Sveiks';
  return `${word}, ${vocative(name)}!`;
}
