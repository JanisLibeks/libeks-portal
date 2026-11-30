import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import type { FingerprintDevice } from '../../api/types';
import {
  defaultDeviceName,
  fingerprintSupported,
  isFingerprintCancel,
  listFingerprintDevices,
  registerThisPhone,
  removeFingerprintDevice,
  startEnrollment,
} from '../../auth/fingerprint';
import { t } from '../../i18n/lv';

const KEY = ['webauthn', 'credentials'] as const;
const f = t.account.fingerprint;

const fmtDate = (iso: string | null) => {
  if (!iso) return '';
  // SQLite datetime('now') is UTC without a zone marker
  const d = new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('lv-LV', { day: 'numeric', month: 'short', year: 'numeric' });
};

export function errorText(err: unknown): string {
  if (isFingerprintCancel(err)) return t.ha.actionErrors.stepUpCancelled;
  if (err instanceof ApiError) return f.errors[err.code] ?? f.errors.generic!;
  return f.errors.generic!;
}

type Step = { kind: 'idle' } | { kind: 'code'; code: string; name: string };

/** Account page section: phones registered for fingerprint step-up + registering this one. */
export function FingerprintSection() {
  const qc = useQueryClient();
  const devices = useQuery({ queryKey: KEY, queryFn: ({ signal }) => listFingerprintDevices(signal) });
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const setList = (list: FingerprintDevice[]) => qc.setQueryData(KEY, list);

  const start = useMutation({
    mutationFn: startEnrollment,
    onMutate: () => {
      setError(null);
      setNotice(null);
    },
    onSuccess: () => setStep({ kind: 'code', code: '', name: defaultDeviceName() }),
    onError: (err) => setError(errorText(err)),
  });

  const register = useMutation({
    mutationFn: ({ code, name }: { code: string; name: string }) => registerThisPhone(code, name),
    onMutate: () => setError(null),
    onSuccess: (list) => {
      setList(list);
      setStep({ kind: 'idle' });
      setNotice(f.done);
    },
    onError: (err) => {
      setError(errorText(err));
      // these need a new code
      if (err instanceof ApiError && ['code_expired', 'too_many_attempts', 'registration_expired'].includes(err.code)) {
        setStep({ kind: 'idle' });
      }
    },
  });

  const remove = useMutation({
    mutationFn: removeFingerprintDevice,
    onSuccess: setList,
    onError: (err) => setError(errorText(err)),
  });

  const supported = fingerprintSupported();

  return (
    <section aria-labelledby="fp-title" className="space-y-4 rounded-card border border-line bg-surface p-4">
      <div>
        <h2 id="fp-title" className="font-semibold">
          {f.title}
        </h2>
        <p className="mt-1 text-sm text-muted">{f.intro}</p>
      </div>

      {devices.data && devices.data.length === 0 && <p className="text-sm text-muted">{f.none}</p>}
      {devices.data && devices.data.length > 0 && (
        <ul className="space-y-2">
          {devices.data.map((d) => (
            <li key={d.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface-2 py-2 pr-2 pl-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{d.deviceName}</p>
                <p className="text-xs text-muted">
                  {f.added(fmtDate(d.createdAt))} · {d.lastUsedAt ? f.lastUsed(fmtDate(d.lastUsedAt)) : f.neverUsed}
                </p>
              </div>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm(f.removeConfirm(d.deviceName))) remove.mutate(d.id);
                }}
                className="tap h-11 rounded-xl border border-line px-3 text-sm text-muted active:bg-surface sm:hover:border-danger sm:hover:text-danger"
              >
                {f.remove}
              </button>
            </li>
          ))}
        </ul>
      )}

      {!supported && <p className="text-sm text-warn">{f.unsupported}</p>}

      {supported && step.kind === 'idle' && (
        <button
          type="button"
          onClick={() => start.mutate()}
          disabled={start.isPending}
          className="tap h-11 w-full rounded-xl bg-accent px-4 text-sm font-semibold text-bg disabled:opacity-60"
        >
          {f.register}
        </button>
      )}

      {supported && step.kind === 'code' && (
        <form
          className="space-y-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            register.mutate({ code: step.code, name: step.name });
          }}
        >
          <p className="text-sm">{f.codeSent}</p>
          <label className="block">
            <span className="text-sm text-muted">{f.codeLabel}</span>
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={step.code}
              onChange={(ev) => setStep({ ...step, code: ev.target.value.replace(/\D/g, '').slice(0, 6) })}
              className="mt-1 h-12 w-full rounded-xl border border-line bg-surface-2 px-3 text-center text-2xl tracking-[0.4em] tabular-nums outline-none focus:border-accent"
            />
          </label>
          <label className="block">
            <span className="text-sm text-muted">{f.deviceLabel}</span>
            <input
              value={step.name}
              maxLength={40}
              onChange={(ev) => setStep({ ...step, name: ev.target.value })}
              className="mt-1 h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-base outline-none focus:border-accent"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setStep({ kind: 'idle' });
                setError(null);
              }}
              className="tap h-11 flex-1 rounded-xl border border-line text-sm"
            >
              {f.cancel}
            </button>
            <button
              type="submit"
              disabled={register.isPending || step.code.length !== 6}
              className="tap h-11 flex-[2] rounded-xl bg-accent text-sm font-semibold text-bg disabled:opacity-60"
            >
              {f.confirm}
            </button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-ok">
          {notice}
        </p>
      )}
    </section>
  );
}
