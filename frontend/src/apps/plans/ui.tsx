import type { ReactNode } from 'react';

/** Toggle / filter pill (≥ 44 px tall). */
export function Pill({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`tap h-11 shrink-0 rounded-full border px-4 text-sm whitespace-nowrap ${on ? 'border-accent bg-accent-soft text-accent' : 'border-line text-text active:border-accent'}`}
    >
      {children}
    </button>
  );
}

/** A horizontally scrolling row of pills. */
export function PillRow({ children }: { children: ReactNode }) {
  return <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1">{children}</div>;
}

export function Badge({ tone = 'muted', children }: { tone?: 'muted' | 'accent' | 'warn' | 'ok' | 'bad'; children: ReactNode }) {
  const c = {
    muted: 'border-line text-muted',
    accent: 'border-accent/50 text-accent',
    warn: 'border-warn/60 text-warn',
    ok: 'border-ok/60 text-ok',
    bad: 'border-danger/60 text-danger',
  }[tone];
  return <span className={`inline-flex h-6 items-center rounded-full border px-2 text-xs whitespace-nowrap ${c}`}>{children}</span>;
}

export function Button({ onClick, children, kind = 'plain', disabled, type = 'button' }: { onClick?: () => void; children: ReactNode; kind?: 'plain' | 'primary' | 'danger'; disabled?: boolean; type?: 'button' | 'submit' }) {
  const c = {
    plain: 'border border-line active:border-accent',
    primary: 'bg-accent text-bg font-semibold active:opacity-80',
    danger: 'border border-danger/60 text-danger active:bg-danger/10',
  }[kind];
  return (
    <button type={type} disabled={disabled} onClick={onClick} className={`tap h-11 rounded-xl px-4 text-sm disabled:opacity-50 ${c}`}>
      {children}
    </button>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="text-muted">{label}</span>
      {children}
    </label>
  );
}

export const inputCls = 'h-11 w-full rounded-xl border border-line bg-bg px-3 text-base text-text focus:border-accent focus:outline-none';
export const areaCls = 'min-h-24 w-full rounded-xl border border-line bg-bg px-3 py-2 text-base text-text focus:border-accent focus:outline-none';

/** Card that opens details on tap. */
export function Card({ onClick, children, highlight }: { onClick: () => void; children: ReactNode; highlight?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`tap block w-full rounded-card border bg-surface p-4 text-left active:border-accent ${highlight ? 'border-accent/60' : 'border-line'}`}
    >
      {children}
    </button>
  );
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Parses "from–to" pairs typed into two number inputs; null when empty or invalid. */
export function parseRange(a: string, b: string): [number, number] | null {
  if (a.trim() === '' && b.trim() === '') return null;
  const x = Number(a.trim() === '' ? b : a);
  const y = Number(b.trim() === '' ? a : b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < x) return null;
  return [x, y];
}
