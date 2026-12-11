import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n/lv';
import { Icon } from './Icon';

/** Ids of currently open sheets, bottom → top. */
const openSheets: string[] = [];

/**
 * Close sheets after this long without a touch/key (0 = never). The wall display (kiosk) turns
 * it on, like the old HA wall dashboard's popup timeout, so a popup never stays open for hours.
 */
let idleCloseMs = 0;
export function setSheetIdleClose(ms: number): void {
  idleCloseMs = ms;
}

/**
 * Phone-first bottom sheet: slides up from the bottom (thumb zone), closes on backdrop tap,
 * Esc or the close button, moves focus into the sheet and restores it afterwards.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  layer = 40,
  tone,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** z-index; a confirmation shown on top of another sheet uses a higher layer */
  layer?: number;
  /** 'warn' = amber edge (fingerprint confirmation of a gate) */
  tone?: 'warn';
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);

  // Animate in on the frame after mounting
  useEffect(() => {
    if (!open) {
      setShown(false);
      return;
    }
    const raf = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Keep the latest onClose without re-running the focus effect on every render
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Focus handling + Esc (only the top-most open sheet reacts)
  useEffect(() => {
    if (!open) return;
    openSheets.push(titleId);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && openSheets[openSheets.length - 1] === titleId) onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const i = openSheets.lastIndexOf(titleId);
      if (i >= 0) openSheets.splice(i, 1);
      previouslyFocused?.focus?.();
    };
  }, [open, titleId]);

  // Idle auto-close (kiosk): every touch, key or wheel anywhere restarts the countdown.
  useEffect(() => {
    if (!open || idleCloseMs <= 0) return;
    let timer = setTimeout(() => onCloseRef.current(), idleCloseMs);
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => onCloseRef.current(), idleCloseMs);
    };
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    for (const e of events) window.addEventListener(e, restart, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, restart, { capture: true });
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0" style={{ zIndex: layer }}>
      <button
        type="button"
        aria-label={t.ha.close}
        tabIndex={-1}
        onClick={onClose}
        className={`absolute inset-0 bg-black/60 transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`pb-safe absolute inset-x-0 bottom-0 mx-auto max-h-[85dvh] max-w-lg overflow-y-auto rounded-t-3xl border-t bg-surface px-5 ${tone === 'warn' ? 'border-warn/60 hud:shadow-[0_-10px_40px_rgb(255_179_71/0.12)]' : 'border-line hud:border-accent/50 hud:shadow-[0_-10px_40px_rgb(57_208_255/0.12)]'} hud:bg-[linear-gradient(180deg,#0e141c,#060a10)] pt-2 outline-none transition-transform duration-200 ease-out ${
          shown ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        <div className="mx-auto mb-1 h-1.5 w-10 rounded-full bg-line" aria-hidden />
        <div className="flex items-center gap-2">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-lg font-semibold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.ha.close}
            className="tap -mr-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted active:bg-surface-2"
          >
            <Icon name="close" className="size-5" />
          </button>
        </div>
        <div className="pt-3 pb-2">{children}</div>
      </div>
    </div>
  );
}
