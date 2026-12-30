import { useEffect, useRef, useState } from 'react';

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
        if (pointer.current) {
          pointer.current = false;
          if (fired.current) return;
        }
        onTap?.();
      },
    },
  };
}
