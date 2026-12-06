import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

const TOAST_MS = 3_500;
const TOAST_WITH_LINK_MS = 7_000;

export interface ToastLink {
  label: string;
  to: string;
}

/** Small bottom snackbar for short messages (e.g. a failed action), optionally with a link. */
export function useToast() {
  const [message, setMessage] = useState<string | null>(null);
  const [link, setLink] = useState<ToastLink | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = useCallback((text: string, withLink?: ToastLink) => {
    clearTimeout(timer.current);
    setMessage(text);
    setLink(withLink ?? null);
    timer.current = setTimeout(() => setMessage(null), withLink ? TOAST_WITH_LINK_MS : TOAST_MS);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return { message, link, show, dismiss: () => setMessage(null) };
}

export function Toast({ message, link, onDismiss }: { message: string | null; link?: ToastLink | null; onDismiss: () => void }) {
  return (
    <div
      aria-live="assertive"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-60 flex justify-center px-4"
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 1rem)' }}
    >
      {message && (
        <div className="pointer-events-auto flex max-w-md items-center gap-2 rounded-xl border border-danger/40 bg-surface-2 hud:bg-[#0a1622] py-1.5 pr-1.5 pl-4 text-sm font-medium text-text shadow-lg shadow-black/40">
          <button type="button" onClick={onDismiss} className="min-h-11 flex-1 text-left">
            {message}
          </button>
          {link && (
            <Link to={link.to} onClick={onDismiss} className="tap grid h-11 place-items-center rounded-lg bg-accent px-3 text-bg">
              {link.label}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
