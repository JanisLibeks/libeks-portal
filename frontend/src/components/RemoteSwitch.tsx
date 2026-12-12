import { useSetRemoteAccess } from '../api/queries';
import { ApiError } from '../api/client';
import type { RemoteAccess } from '../api/types';
import { t } from '../i18n/lv';
import { useHold } from './useHold';

const HOLD_MS = 1_200;

/**
 * Remote access switch for admins: hold to switch OFF (from anywhere); switching ON again only
 * works on the home network. Everyone else only sees it while it is off.
 */
export function RemoteSwitch({ remote, onMessage, className = '' }: { remote: RemoteAccess; onMessage: (m: string) => void; className?: string }) {
  const set = useSetRemoteAccess();
  const send = (enabled: boolean) =>
    set.mutate(enabled, {
      onSuccess: () => onMessage(enabled ? t.remote.turnedOn : t.remote.turnedOff),
      onError: (err) => onMessage(err instanceof ApiError && err.code === 'not_at_home' ? t.remote.notAtHome : t.errors.genericTitle),
    });
  const hold = useHold({ ms: HOLD_MS, enabled: remote.canTurnOff && !set.isPending, onHold: () => send(false), onTap: () => onMessage(t.remote.holdToTurnOff) });

  if (remote.enabled && !remote.canTurnOff) return null;

  if (remote.enabled) {
    return (
      <button
        type="button"
        {...hold.handlers}
        aria-label={`${t.remote.label}: ${t.remote.on}. ${t.remote.holdToTurnOff}`}
        className={`tap relative flex min-h-14 w-full touch-pan-y [-webkit-touch-callout:none] items-center gap-3 overflow-hidden rounded-full border border-ok/55 bg-ok/8 py-2 pr-2.5 pl-4 text-left shadow-[0_0_18px_rgb(70_240_176/0.18)] select-none ${className}`}
      >
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 bg-danger/30"
          style={{ width: hold.holding ? '100%' : '0%', transition: hold.holding ? `width ${HOLD_MS}ms linear` : 'width 150ms' }}
        />
        <span className="relative min-w-0 flex-1">
          <span className="hud-label block text-[10px] text-ok">{t.remote.label}</span>
          <span className="block truncate text-[13px] text-[#9fb5c3]">
            {t.remote.on} · {t.remote.holdToTurnOff}
          </span>
        </span>
        <Toggle on />
      </button>
    );
  }

  return (
    <div className={`flex min-h-14 w-full items-center gap-3 rounded-full border border-danger/55 bg-danger/10 py-2 pr-2.5 pl-4 ${className}`}>
      <span className="min-w-0 flex-1">
        <span className="hud-label block text-[10px] text-danger">{t.remote.label}</span>
        <span className="block text-[13px] leading-tight text-[#ffb3bf]">
          {t.remote.off} · {remote.canTurnOn ? t.remote.atHome : t.remote.onlyFromHome}
        </span>
        {!remote.canTurnOn && remote.ip && <span className="block truncate font-mono text-[10px] text-muted">{t.remote.seenIp(remote.ip)}</span>}
      </span>
      {remote.canTurnOn ? (
        <button
          type="button"
          disabled={set.isPending}
          onClick={() => send(true)}
          className="tap h-11 shrink-0 rounded-full border border-ok/60 bg-ok/15 px-4 text-sm font-medium text-ok disabled:opacity-50"
        >
          {t.remote.turnOn}
        </button>
      ) : (
        <Toggle on={false} />
      )}
    </div>
  );
}

function Toggle({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={`relative h-[30px] w-[52px] shrink-0 rounded-full border ${on ? 'border-ok bg-ok/35' : 'border-danger/60 bg-danger/15'}`}>
      <span
        className={`absolute top-[2px] size-6 rounded-full ${on ? 'right-[2px] bg-ok shadow-[0_0_10px_var(--color-ok)]' : 'left-[2px] bg-danger/70'}`}
      />
    </span>
  );
}
