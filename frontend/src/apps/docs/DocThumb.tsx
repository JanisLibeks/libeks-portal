import { rgba } from '../../components/hud/rings';

/** Decorative diagram preview for a Shēmas card (the real pages can't be framed: frame-ancestors 'none'). */
export function DocThumb({ seed, color }: { seed: string; color: string }) {
  let s = [...seed].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 233280, 7);
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;
  const nodes = Array.from({ length: 6 }, (_, i) => ({ x: 14 + (i % 3) * 82 + rnd() * 18, y: 14 + Math.floor(i / 3) * 56 + rnd() * 10 }));
  const links = [
    [0, 1],
    [1, 2],
    [0, 3],
    [1, 4],
    [4, 5],
    [2, 5],
  ] as const;
  return (
    <svg viewBox="0 0 270 130" className="size-[88%]" aria-hidden>
      {links.map(([a, b]) => (
        <line key={`${a}-${b}`} x1={nodes[a]!.x + 26} y1={nodes[a]!.y + 11} x2={nodes[b]!.x + 26} y2={nodes[b]!.y + 11} stroke={rgba(color, 0.45)} />
      ))}
      {nodes.map((n, i) => (
        <g key={i}>
          <rect x={n.x} y={n.y} width="52" height="22" rx="5" fill={i === 1 ? rgba(color, 0.25) : 'rgb(10 22 34 / 0.9)'} stroke={rgba(color, 0.7)} />
          <rect x={n.x + 7} y={n.y + 9} width={20 + ((i * 7) % 18)} height="3" rx="1.5" fill={rgba(color, 0.6)} />
        </g>
      ))}
    </svg>
  );
}
