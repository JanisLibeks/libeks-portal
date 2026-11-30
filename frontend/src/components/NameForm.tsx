import { useId, useState, type FormEvent } from 'react';
import { useUpdateMe } from '../api/queries';
import { t } from '../i18n/lv';
import { cleanName } from '../pages/profile';
import { Icon } from './Icon';

/** Display-name input + save; used on the launcher (first visit) and the account page. */
export function NameForm({ initial = '', autoFocus = false }: { initial?: string; autoFocus?: boolean }) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const update = useUpdateMe();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = cleanName(value);
    if (!name) {
      setError(t.account.invalidName);
      return;
    }
    setError(null);
    setSaved(false);
    try {
      await update.mutateAsync(name);
      setValue(name);
      setSaved(true);
    } catch {
      setError(t.account.saveFailed);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2" noValidate>
      <label htmlFor={id} className="block text-sm font-medium">
        {t.account.nameLabel}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="text"
          value={value}
          autoFocus={autoFocus}
          autoComplete="given-name"
          maxLength={60}
          placeholder={t.account.namePlaceholder}
          onChange={(e) => {
            setValue(e.target.value);
            setSaved(false);
          }}
          aria-invalid={!!error}
          aria-describedby={`${id}-hint`}
          className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-4 text-base text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <button
          type="submit"
          disabled={update.isPending}
          className="tap h-12 shrink-0 rounded-xl bg-accent px-5 font-semibold text-bg disabled:opacity-60"
        >
          {t.account.save}
        </button>
      </div>
      <p id={`${id}-hint`} className={`text-sm ${error ? 'text-danger' : 'text-muted'}`} role={error ? 'alert' : undefined}>
        {error ??
          (saved ? (
            <span className="inline-flex items-center gap-1 text-ok">
              <Icon name="check" className="size-4" />
              {t.account.saved}
            </span>
          ) : (
            t.account.nameHint
          ))}
      </p>
    </form>
  );
}
