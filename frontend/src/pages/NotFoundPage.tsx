import { Link } from 'react-router';
import { arcPath, HUD, rgba, Ticks } from '../components/hud/rings';
import { t } from '../i18n/lv';
import { useTheme } from '../theme/theme';

export function NotFoundPage() {
  if (useTheme() === 'hud')
    return (
      <div className="mt-10 flex flex-col items-center gap-5 text-center">
        <div className="relative size-60">
          <svg viewBox="0 0 240 240" className="absolute inset-0 size-full" aria-hidden>
            <g fill="none" strokeWidth="4" strokeLinecap="round">
              <path d={arcPath(120, 120, 100, 30, 150)} stroke={HUD.cyan} style={{ filter: `drop-shadow(0 0 8px ${HUD.cyan})` }} />
              <path d={arcPath(120, 120, 100, 170, 260)} stroke={rgba(HUD.cyan, 0.5)} />
              <path d={arcPath(120, 120, 100, 285, 340)} stroke={rgba(HUD.red, 0.8)} />
            </g>
            <g className="hud-spin">
              <Ticks c={120} r={84} n={72} color={rgba(HUD.cyan, 0.3)} />
            </g>
            <circle cx="120" cy="120" r="60" fill="none" stroke={rgba(HUD.violet, 0.3)} strokeDasharray="3 7" />
          </svg>
          <div className="absolute inset-0 grid place-items-center">
            <div>
              <p className="hud-glow font-mono text-[44px] text-accent">404</p>
              <p className="hud-label text-[10px] text-danger">{t.signalLost}</p>
            </div>
          </div>
        </div>
        <h1 className="text-xl font-light">{t.notFound}</h1>
        <Link to="/" className="tap inline-flex h-12 items-center rounded-full border border-accent/60 bg-accent-soft px-6 shadow-[0_0_18px_rgb(57_208_255/0.2)]">
          {t.toHome}
        </Link>
      </div>
    );
  return (
    <div className="mt-16 text-center">
      <p className="text-5xl font-semibold text-muted">404</p>
      <h1 className="mt-2 text-lg">{t.notFound}</h1>
      <Link to="/" className="mt-4 inline-block text-accent hover:underline">
        {t.toHome}
      </Link>
    </div>
  );
}
