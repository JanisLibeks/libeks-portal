import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { useHaEntities, useMe } from '../../../api/queries';
import { cancelFingerprint } from '../../../auth/fingerprint';
import { BottomSheet } from '../../../components/BottomSheet';
import { Icon } from '../../../components/Icon';
import { ErrorState } from '../../../components/States';
import { t } from '../../../i18n/lv';
import { PendingApprovals } from '../approvals';
import { useActionRunner, type RunOutcome } from '../useActionRunner';
import { localStore, saveLastVoice } from './lastCommand';
import { doneText, groupLabel, intentText, parseBest, voiceExamples, type VoiceIntent, type VoiceTarget } from './parse';
import { useSpeech } from './speech';
import { useTheme } from '../../../theme/theme';
import { HUD, rgba, Segments, Ticks } from '../../../components/hud/rings';

type Status =
  | { kind: 'idle' }
  | { kind: 'running'; text: string; summary: string }
  | { kind: 'done'; text: string; summary?: string; ok: boolean; message: string; link?: { label: string; to: string } }
  | { kind: 'choices'; text: string; intent: VoiceIntent; value?: number; choices: VoiceTarget[] };

/** Fingerprint sheet for a secure device (design "Gala-Balss"). */
interface SecureAsk {
  title: string;
  text: string;
  /** when the phone's fingerprint prompt opened (the step-up challenge is valid 60 s) */
  startedAt: number | null;
  /** the browser wants a tap first (no user gesture after speaking) */
  needsTap: boolean;
  expired: boolean;
}

const STEP_UP_SECONDS = 60;
const BARS = Array.from({ length: 14 }, (_, i) => i);
const lowerFirst = (s: string) => (s ? s[0]!.toLocaleLowerCase('lv') + s.slice(1) : s);
const cap = (s: string) => (s ? s[0]!.toLocaleUpperCase('lv') + s.slice(1) : s);
const clock = (d: Date) => d.toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' });

/**
 * /balss — voice commands (phone only; the wall display has no microphone).
 * Speech → text → deterministic parser → the normal action API (fingerprint, approvals, kill switch).
 */
export function VoicePage() {
  const me = useMe();
  const q = useHaEntities();
  const location = useLocation();
  const runner = useActionRunner(() => undefined);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [typed, setTyped] = useState('');
  const [secure, setSecure] = useState<SecureAsk | null>(null);
  const [quietError, setQuietError] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const userCancelled = useRef(false);
  const expired = useRef(false);
  const retry = useRef<(() => void) | null>(null);
  const waiting = useRef<string[] | null>(null);
  const entities = q.data?.entities;

  const finish = (text: string, s: Omit<Extract<Status, { kind: 'done' }>, 'kind' | 'text'>) => {
    setStatus({ kind: 'done', text, ...s });
    saveLastVoice(localStore(), { text, result: [s.summary, s.message].filter(Boolean).join(' · '), ok: s.ok, at: new Date().toISOString() });
  };

  /** Runs the targets one after another (several = "all lights in …", never secure devices). */
  const execute = async (
    text: string,
    intent: VoiceIntent,
    targets: VoiceTarget[],
    label: string,
    group: boolean,
    value: number | undefined,
    /** fingerprint sheet title, e.g. "Atvērt garāžas vārtus?" */
    question: string,
  ) => {
    const summary = `${intentText(intent, value)} — ${label}`;
    setStatus({ kind: 'running', text, summary });
    const first = targets[0]!;
    if (targets.length === 1 && first.entity.requiresStepUp) return executeSecure(text, intent, first, label, value, question);

    let ok = 0;
    let failure: Extract<RunOutcome, { kind: 'error' }> | null = null;
    let last: RunOutcome = { kind: 'ok' };
    for (const tg of targets) {
      last = await runner.run(tg.entity, { entityId: tg.entity.entityId, action: tg.action, ...(tg.value !== undefined ? { value: tg.value } : {}) }, { source: 'balss' });
      if (last.kind === 'ok') ok++;
      else if (last.kind === 'error') failure ??= last;
      else if (last.kind === 'cancelled') break;
    }
    const done = `${label} — ${doneText(intent, group, value)}`;
    if (ok === targets.length) return finish(text, { summary: done, ok: true, message: '' });
    if (last.kind === 'pending') return finish(text, { summary: label, ok: true, message: t.voice.pending });
    if (!failure) return finish(text, { summary: label, ok: false, message: t.voice.cancelled });
    if (ok > 0) return finish(text, { summary: `${label} — ${t.voice.partial(ok, targets.length)}`, ok: false, message: failure.message });
    return finish(text, { summary: label, ok: false, message: failure.message, link: failure.link });
  };

  const executeSecure = async (text: string, intent: VoiceIntent, tg: VoiceTarget, label: string, value: number | undefined, question: string) => {
    userCancelled.current = false;
    expired.current = false;
    let openedAt = 0;
    setSecure({ title: question, text, startedAt: null, needsTap: false, expired: false });
    const attempt = async () => {
      setSecure((s) => s && { ...s, needsTap: false, expired: false });
      const out = await runner.run(
        tg.entity,
        { entityId: tg.entity.entityId, action: tg.action, ...(tg.value !== undefined ? { value: tg.value } : {}) },
        {
          source: 'balss',
          onFingerprint: () => {
            openedAt = Date.now();
            setSecure((s) => s && { ...s, startedAt: openedAt });
          },
        },
      );
      if (userCancelled.current) return;
      if (expired.current) {
        setSecure(null);
        finish(text, { summary: label, ok: false, message: t.voice.expired });
        return;
      }
      // Prompt refused at once = the browser wants a tap (no gesture since speaking): ask for one
      if (out.kind === 'cancelled' && openedAt > 0 && Date.now() - openedAt < 1500) {
        retry.current = () => void attempt();
        setSecure((s) => s && { ...s, needsTap: true, startedAt: null });
        return;
      }
      setSecure(null);
      if (out.kind === 'ok') finish(text, { summary: `${label} — ${doneText(intent, false, value)}`, ok: true, message: '' });
      else if (out.kind === 'pending') finish(text, { summary: label, ok: true, message: t.voice.pending });
      else if (out.kind === 'cancelled') finish(text, { summary: label, ok: false, message: t.voice.cancelled });
      else finish(text, { summary: label, ok: false, message: out.message, link: out.link });
    };
    await attempt();
  };

  const cancelSecure = () => {
    userCancelled.current = true;
    cancelFingerprint();
    const text = secure?.text ?? '';
    setSecure(null);
    finish(text, { ok: false, message: t.voice.cancelled });
  };

  // a plain function: useSpeech keeps the latest one, so it always sees the current entities
  const handle = (alternatives: string[]) => {
    if (!entities) {
      waiting.current = alternatives;
      return;
    }
    const { text, result } = parseBest(alternatives, entities);
    switch (result.kind) {
      case 'ok': {
        // a single device: its own name; a group: the words the user said ("Ēdamzonas gaismas")
        const one = result.targets.length === 1 && !result.group ? result.targets[0]!.entity : null;
        const question = `${cap(intentText(result.intent, result.value))} ${lowerFirst(groupLabel(text))}?`;
        void execute(text, result.intent, result.targets, one ? one.name : result.label, result.group, result.value, question);
        break;
      }
      case 'ambiguous':
        setStatus({ kind: 'choices', text, intent: result.intent, value: result.value, choices: result.choices });
        break;
      case 'no-intent':
        finish(text, { ok: false, message: t.voice.noIntent });
        break;
      case 'no-device':
        finish(text, { ok: false, message: t.voice.noDevice(result.words) });
        break;
      case 'no-value':
        finish(text, { ok: false, message: t.voice.noValue });
        break;
      case 'bad-value':
        finish(text, { ok: false, message: t.voice.badValue(result.value.toLocaleString('lv-LV')) });
        break;
      case 'unsupported':
        finish(text, { ok: false, message: t.voice.unsupportedAction(result.entity.name) });
        break;
    }
  };

  const speech = useSpeech(handle);

  // a command spoken before the device list arrived
  useEffect(() => {
    if (entities && waiting.current) {
      const alts = waiting.current;
      waiting.current = null;
      handle(alts);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entities]);

  // Opened from the app-icon shortcut or the Māja mic button: try to listen at once.
  // Browsers may require a tap first — then only the big mic button is shown (no error).
  const auto = /[?&](src=shortcut|auto=1)/.test(location.search);
  const autoTried = useRef(false);
  useEffect(() => {
    if (!auto || autoTried.current || !speech.supported || me.data?.isKiosk) return;
    autoTried.current = true;
    setQuietError(true);
    speech.start();
  }, [auto, speech, me.data?.isKiosk]);

  // countdown of the fingerprint challenge
  useEffect(() => {
    if (!secure?.startedAt) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [secure?.startedAt]);
  const left = secure?.startedAt ? Math.max(0, STEP_UP_SECONDS - Math.floor((now - secure.startedAt) / 1000)) : STEP_UP_SECONDS;
  useEffect(() => {
    if (secure?.startedAt && left === 0 && !secure.expired) {
      expired.current = true;
      cancelFingerprint();
      setSecure((s) => s && { ...s, expired: true });
    }
  }, [left, secure]);

  if (me.data?.isKiosk) return <Navigate to="/apps/ha" replace />;

  const listening = speech.state === 'listening';
  const toggleMic = () => {
    setQuietError(false);
    if (listening) speech.stop();
    else speech.start();
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const text = typed.trim();
    if (!text) return;
    setTyped('');
    handle([text]);
  };
  const pick = (tg: VoiceTarget) => {
    if (status.kind !== 'choices') return;
    void execute(status.text, status.intent, [tg], tg.entity.name, false, status.value, `${cap(intentText(status.intent, status.value))}: ${tg.entity.name}?`);
  };
  const hudTheme = useTheme() === 'hud';
  const help = entities ? voiceExamples(entities) : null;
  const error = !quietError && speech.error ? t.voice.errors[speech.error] : null;

  return (
    <div className="flex min-h-[calc(100dvh-7rem)] flex-col gap-5">
      <header className="flex items-center gap-1">
        <Link to="/apps/ha" aria-label={t.back} className="tap -ml-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2 hud:ml-0 hud:mr-2 hud:rounded-full hud:border hud:border-line hud:text-accent">
          <Icon name="back" className="size-5" />
        </Link>
        <h1 className="flex-1 text-sm font-semibold tracking-wider text-muted uppercase hud:hud-label hud:text-[11px] hud:tracking-[0.3em] hud:text-accent">
          <span className="hud:hidden">{t.voice.title}</span>
          <span className="hidden hud:inline">{t.voice.brand}</span>
        </h1>
      </header>

      <PendingApprovals items={runner.approvals.items} />
      {q.isError && !q.data && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}

      <StatusPanel status={status} interim={listening ? speech.interim : ''} />

      {status.kind === 'choices' && (
        <section aria-labelledby="voice-pick" className="flex flex-col gap-2">
          <h2 id="voice-pick" className="px-0.5 text-xs font-semibold tracking-wider text-muted uppercase hud:hud-label">
            {t.voice.pick}
          </h2>
          {status.choices.map((c) => (
            <button
              key={c.entity.entityId}
              type="button"
              onClick={() => pick(c)}
              className="tap flex min-h-14 items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 text-left active:border-accent hud:hud-cut"
            >
              <span>
                <span className="block font-semibold">{c.entity.name}</span>
                {c.entity.area && <span className="block text-[13px] text-muted">{c.entity.area}</span>}
              </span>
              <span className="text-sm text-accent hud:font-mono hud:text-[11px] hud:tracking-widest hud:uppercase">{intentText(status.intent, status.value)}</span>
            </button>
          ))}
        </section>
      )}

      <form onSubmit={submit} className="flex flex-col gap-2">
        <label htmlFor="voice-text" className="px-0.5 text-xs font-semibold tracking-wider text-muted uppercase hud:hud-label">
          {speech.supported ? t.voice.typeLabel : t.voice.unsupported}
        </label>
        <div className="flex gap-2">
          <input
            id="voice-text"
            value={typed}
            onChange={(ev) => setTyped(ev.target.value)}
            placeholder={t.voice.typePlaceholder}
            autoComplete="off"
            enterKeyHint="send"
            className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3.5 text-base outline-none placeholder:text-muted/70 focus:border-accent"
          />
          <button type="submit" disabled={!typed.trim() || !entities} className="tap h-12 shrink-0 rounded-xl bg-accent px-4 font-semibold text-bg disabled:opacity-40">
            {t.voice.send}
          </button>
        </div>
      </form>

      {help && (help.groups.length > 0 || help.phrases.length > 0) && (
        <details className="group rounded-2xl border border-line bg-surface hud:hud-cut">
          <summary className="tap flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 font-semibold hud:font-mono hud:text-[11px] hud:tracking-[0.2em] hud:uppercase">
            {t.voice.helpTitle}
            <Icon name="chevron" className="size-4 text-muted transition-transform group-open:rotate-90" />
          </summary>
          <div className="flex flex-col gap-4 px-4 pb-4 text-sm">
            <p className="text-muted">{t.voice.helpIntro}</p>
            {help.groups.map((g) => (
              <div key={g.verbs}>
                <p className="font-semibold text-accent hud:font-mono hud:text-xs">
                  {g.verbs}
                  {g.note && <span className="font-normal text-muted"> · {g.note}</span>}
                </p>
                <p className="mt-1 text-text/90">{g.names.join(', ')}</p>
              </div>
            ))}
            {help.phrases.length > 0 && (
              <div>
                <p className="text-xs font-semibold tracking-wider text-muted uppercase hud:hud-label">{t.voice.examples}</p>
                <ul className="mt-1.5 flex flex-col gap-1.5">
                  {help.phrases.map((p) => (
                    <li key={p}>
                      <button type="button" onClick={() => handle([p])} className="tap text-left italic text-[#9fc4d6] underline-offset-4 active:underline">
                        “{p}”
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-muted">{t.voice.secureNote}</p>
          </div>
        </details>
      )}

      <aside className="rounded-2xl border border-dashed border-line px-4 py-3 text-sm text-muted">
        <p className="font-semibold text-text">{t.voice.shortcutTitle}</p>
        <p className="mt-0.5">{t.voice.shortcutText}</p>
      </aside>

      {/* thumb zone: the microphone */}
      <div className="sticky bottom-0 -mx-4 mt-auto flex flex-col items-center gap-2.5 border-t border-line bg-bg/92 px-4 pt-4 pb-[max(env(safe-area-inset-bottom),1rem)] backdrop-blur-md sm:-mx-6">
        {speech.supported ? (
          <>
            <div className={`h-[22px] items-center gap-1 ${hudTheme ? 'hidden' : 'flex'}`} aria-hidden>
              {BARS.map((i) => (
                <span
                  key={i}
                  className={`h-[22px] w-[3px] bg-accent ${listening ? 'voice-bar' : 'scale-y-[0.2] opacity-40'}`}
                  style={listening ? { animationDelay: `${(i % 7) * 0.12}s` } : undefined}
                />
              ))}
            </div>
            <p className="min-h-5 text-center text-sm text-[#9fc4d6]" aria-live="polite">
              {error ?? (listening ? t.voice.listening : t.voice.tapToTalk)}
            </p>
            <div className={hudTheme ? 'relative size-[210px]' : 'relative size-[76px]'}>
              {hudTheme && <MicOrb listening={listening} />}
              {listening && <span className={`voice-ring absolute rounded-full border-2 border-accent ${hudTheme ? 'inset-[29%]' : 'inset-0'}`} aria-hidden />}
              <button
                type="button"
                onClick={toggleMic}
                aria-pressed={listening}
                aria-label={listening ? t.voice.stop : t.voice.start}
                className="tap absolute inset-0 grid place-items-center rounded-full border border-accent hud:inset-[29%] bg-[radial-gradient(circle,var(--color-accent-soft),transparent)] text-accent shadow-[0_0_24px_var(--color-accent-soft)] hud:bg-[radial-gradient(circle,rgb(57_208_255/0.35),rgb(57_208_255/0.08))] hud:text-[#eafaff] hud:shadow-[0_0_24px_rgb(57_208_255/0.55)]"
              >
                <Icon name="mic" className="size-[30px]" />
              </button>
            </div>
            <p className="text-[11px] tracking-wider text-muted uppercase hud:hud-label">{t.voice.secureNote.split(' (')[0]}</p>
          </>
        ) : (
          <p className="py-2 text-center text-sm text-muted">{t.voice.unsupported}</p>
        )}
      </div>

      <BottomSheet open={!!secure} onClose={cancelSecure} title={secure?.title ?? ''} layer={45} tone="warn">
        {secure && (
          <div className="flex flex-col items-center gap-3.5 pb-2 text-center">
            <p className="hud-label text-muted">{t.voice.secureLabel}</p>
            <p className="text-[15px] text-[#9fc4d6] italic">“{secure.text}”</p>
            <div className="relative my-2 size-[120px]">
              {!secure.needsTap && !secure.expired && <span className="voice-ring absolute inset-[10px] rounded-full border-2 border-warn" aria-hidden />}
              <button
                type="button"
                disabled={!secure.needsTap && !secure.expired}
                onClick={() => retry.current?.()}
                aria-label={t.voice.tapToConfirm}
                className="absolute inset-[10px] grid place-items-center rounded-full border border-warn bg-[radial-gradient(circle,rgb(255_179_71/0.22),rgb(255_179_71/0.04))] text-[#ffcf8a] shadow-[0_0_26px_rgb(255_179_71/0.45)] disabled:cursor-default"
              >
                <Icon name="fingerprint" className="size-12" strokeWidth={1.4} />
              </button>
            </div>
            <p className="text-sm text-[#ffcf8a]" aria-live="polite">
              {secure.expired ? t.voice.expired : secure.needsTap ? t.voice.tapToConfirm : t.voice.touchSensor}
            </p>
            {secure.startedAt && !secure.expired && <p className="hud-label text-muted">{t.voice.validFor(left)}</p>}
            <button type="button" onClick={cancelSecure} className="tap mt-1 h-12 w-full rounded-xl border border-muted/40 text-[15px] tracking-wide">
              {t.voice.cancel}
            </button>
          </div>
        )}
      </BottomSheet>
      {runner.confirmSheet}
    </div>
  );
}

/** "Sapratu: izslēgt — Ēdamzonas gaismas" while running, then the result (✓ / error). */
function StatusPanel({ status, interim }: { status: Status; interim: string }) {
  if (status.kind === 'idle' && !interim) return null;
  const tone =
    status.kind === 'done' ? (status.ok ? 'border-ok/45 bg-ok/6' : 'border-danger/45 bg-danger/6') : 'border-accent/45 bg-accent-soft';
  const heard = interim || (status.kind !== 'idle' ? status.text : '');
  return (
    <section aria-live="polite" className={`flex flex-col gap-1.5 rounded-2xl border px-4 py-3 hud:hud-cut ${tone}`}>
      <p className="text-xs font-semibold tracking-wider text-muted uppercase hud:hud-label">
        {t.voice.heard} · {clock(new Date())}
      </p>
      {heard && <p className="text-[15px] text-[#9fc4d6] italic">“{heard}”</p>}
      {status.kind === 'running' && (
        <p className="flex items-center gap-2 text-sm">
          <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
          <span>
            {t.voice.understood}: <span className="font-semibold">{status.summary}</span>
          </span>
        </p>
      )}
      {status.kind === 'done' && (
        <p className={`flex items-start gap-2 text-sm ${status.ok ? 'text-ok' : 'text-danger'}`}>
          <Icon name={status.ok ? 'check' : 'alert'} className="mt-0.5 size-4 shrink-0" />
          <span>
            {status.summary && <span className="font-semibold">{status.summary}</span>}
            {status.summary && status.message && ' · '}
            {status.message}
            {status.link && (
              <Link to={status.link.to} className="ml-2 underline">
                {status.link.label}
              </Link>
            )}
          </span>
        </p>
      )}
    </section>
  );
}

/** HUD: rings and radial level bars around the microphone (the bars move while listening). */
function MicOrb({ listening }: { listening: boolean }) {
  const S = 210;
  const c = S / 2;
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="absolute inset-0 size-full" aria-hidden>
      <defs>
        <radialGradient id="mic-core" cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor={HUD.cyan} stopOpacity={listening ? 0.5 : 0.28} />
          <stop offset="0.6" stopColor={HUD.cyan} stopOpacity="0.06" />
          <stop offset="1" stopColor={HUD.cyan} stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx={c} cy={c} r={c} fill="url(#mic-core)" />
      <g className="hud-spin">
        <Segments c={c} r={98} n={40} gap={3} width={3} color={(i) => (i % 5 === 0 ? HUD.violet : rgba(HUD.cyan, 0.5))} />
      </g>
      <g className="hud-spin-r">
        <Ticks c={c} r={88} n={80} len={2} color={rgba(HUD.cyan, 0.35)} />
      </g>
      {Array.from({ length: 32 }, (_, i) => {
        const a = (i * 360) / 32;
        const h = 6 + ((i * 37) % 17);
        return (
          <g key={i} transform={`rotate(${a} ${c} ${c})`}>
            <line
              x1={c}
              y1={c - 64}
              x2={c}
              y2={c - 64 - h}
              stroke={HUD.cyan}
              strokeWidth="2.5"
              strokeLinecap="round"
              opacity={listening ? 0.95 : 0.35}
              className={listening ? 'voice-bar' : undefined}
              style={listening ? { animationDelay: `${(i % 7) * 0.12}s`, transformBox: 'fill-box', transformOrigin: '50% 100%' } : undefined}
            />
          </g>
        );
      })}
    </svg>
  );
}
