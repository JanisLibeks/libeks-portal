import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';

/** Screen transform: content point p is drawn at (p·s + x, p·s + y) in container pixels. */
export interface View { s: number; x: number; y: number }

const TAP_SLOP = 8; // px a finger may move and still count as a tap

/**
 * Pan (one finger / mouse drag), pinch zoom (two fingers) and wheel zoom for a container.
 * A pointer that did not move is a tap: `onTap` gets the element under it (no pointer capture until
 * the pointer really moves, so taps still hit the element underneath).
 */
export function usePanZoom(opts: { minS?: number; maxS?: number; onTap?: (target: Element, x: number, y: number) => void } = {}) {
  const { minS = 1e-4, maxS = 100 } = opts;
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const moved = useRef(false);
  const onTap = useRef(opts.onTap);
  onTap.current = opts.onTap;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const zoomAt = useCallback(
    (mx: number, my: number, k: number) =>
      setView((v) => {
        const s = Math.min(maxS, Math.max(minS, v.s * k));
        const f = s / v.s;
        return { s, x: mx - (mx - v.x) * f, y: my - (my - v.y) * f };
      }),
    [minS, maxS],
  );

  // Wheel needs a non-passive listener to stop the page from scrolling
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const local = (e: RPointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const handlers = {
    onPointerDown(e: RPointerEvent) {
      pointers.current.set(e.pointerId, local(e));
      if (pointers.current.size === 1) {
        downAt.current = local(e);
        moved.current = false;
      } else moved.current = true; // a second finger is never a tap
    },
    onPointerMove(e: RPointerEvent) {
      const prev = pointers.current.get(e.pointerId);
      if (!prev) return;
      const cur = local(e);
      if (!moved.current && downAt.current && Math.hypot(cur.x - downAt.current.x, cur.y - downAt.current.y) > TAP_SLOP) {
        moved.current = true;
        ref.current?.setPointerCapture?.(e.pointerId);
      }
      if (!moved.current) return;
      const pts = [...pointers.current.entries()];
      if (pts.length >= 2) {
        const other = pts.find(([id]) => id !== e.pointerId)![1];
        const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
        const d1 = Math.hypot(cur.x - other.x, cur.y - other.y);
        const m0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
        const m1 = { x: (cur.x + other.x) / 2, y: (cur.y + other.y) / 2 };
        setView((v) => ({ ...v, x: v.x + m1.x - m0.x, y: v.y + m1.y - m0.y }));
        if (d0 > 0) zoomAt(m1.x, m1.y, d1 / d0);
      } else setView((v) => ({ ...v, x: v.x + cur.x - prev.x, y: v.y + cur.y - prev.y }));
      pointers.current.set(e.pointerId, cur);
    },
    onPointerUp(e: RPointerEvent) {
      const wasTap = pointers.current.size === 1 && !moved.current;
      pointers.current.delete(e.pointerId);
      if (wasTap && onTap.current) {
        const p = local(e);
        onTap.current(e.target as Element, p.x, p.y);
      }
    },
    onPointerCancel(e: RPointerEvent) {
      pointers.current.delete(e.pointerId);
    },
  };

  /** Fit a content rectangle into the container (with a margin). */
  const fit = useCallback(
    (minX: number, minY: number, maxX: number, maxY: number, margin = 0.9) => {
      if (!size.w || !size.h) return;
      const w = Math.max(maxX - minX, 1);
      const h = Math.max(maxY - minY, 1);
      const s = Math.min(size.w / w, size.h / h) * margin;
      setView({ s, x: size.w / 2 - ((minX + maxX) / 2) * s, y: size.h / 2 - ((minY + maxY) / 2) * s });
    },
    [size.w, size.h],
  );

  const zoomBy = useCallback((k: number) => zoomAt(size.w / 2, size.h / 2, k), [zoomAt, size.w, size.h]);

  return { ref, view, size, handlers, fit, zoomBy };
}
