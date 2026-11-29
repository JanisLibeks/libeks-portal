import { useCallback, useEffect, useRef, useState } from 'react';

const TOAST_MS = 3_500;

/** Small bottom snackbar for short messages (e.g. a failed action). */
export function useToast() {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = useCallback((text: string) => {
    clearTimeout(timer.current);
    setMessage(text);
    timer.current = setTimeout(() => setMessage(null), TOAST_MS);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return { message, show, dismiss: () => setMessage(null) };
}

export function Toast({ message, onDismiss }: { message: string | null; onDismiss: () => void }) {
  return (
    <div
      aria-live="assertive"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-60 flex justify-center px-4"
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 1rem)' }}
    >
      {message && (
        <button
          type="button"
          onClick={onDismiss}
          className="pointer-events-auto max-w-md rounded-xl border border-danger/40 bg-surface-2 px-4 py-3 text-left text-sm font-medium text-text shadow-lg shadow-black/40"
        >
          {message}
        </button>
      )}
    </div>
  );
}
