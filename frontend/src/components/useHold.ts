import { useEffect, useRef, useState } from 'react';

/**
 * Press-and-hold: `onHold` fires after `ms` while the pointer stays down; a short press calls `onTap`
 * instead. Spread `handlers` on the element; `holding` drives a progress fill.
 * A keyboard "click" (no pointer) counts as a tap.
 */
export function useHold({ ms, onHold, onTap, enabled = true }: { ms: number; onHold: () => void; onTap?: () => void; enabled?: boolean }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const fired = useRef(false);
  const pointer = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  const start = () => {
    if (!enabled) return;
    pointer.current = true;
    fired.current = false;
    setHolding(true);
    timer.current = setTimeout(() => {
      fired.current = true;
      setHolding(false);
      onHold();
    }, ms);
  };
  const cancel = () => {
    clearTimeout(timer.current);
    setHolding(false);
  };

  return {
    holding,
    handlers: {
      onPointerDown: start,
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
      onContextMenu: (ev: { preventDefault(): void }) => enabled && ev.preventDefault(),
      onClick: () => {
        // after a pointer press the hold decided; a short press (or keyboard) is a tap
        if (pointer.current) {
          pointer.current = false;
          if (fired.current) return;
        }
        onTap?.();
      },
    },
  };
}
