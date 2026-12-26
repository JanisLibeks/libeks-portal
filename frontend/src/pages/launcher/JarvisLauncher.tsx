import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { AppManifest, Me } from '../../api/types';
import { degrees } from '../../apps/ha/dashboard';
import { useNow } from '../../apps/ha/Tiles';
import { Icon } from '../../components/Icon';
import { RemoteSwitch } from '../../components/RemoteSwitch';
import { GuestBanner } from '../../components/GuestBanner';
import { t } from '../../i18n/lv';
import { greetingName, isPortalRoute } from '../profile';
import { eur, useLauncherSummary, type LauncherSummary } from './summary';
import { when } from '../../apps/foto/api';

/**
 * HUD launcher ("JARVIS"): the apps sit as glowing orbs on a multi-ring dial with live readouts in
 * the core; left = greeting, weather and the remote access switch, right = today's one-liners.
 * Wide screens get three columns; phones stack dial → today → the rest.
 */

/** One colour per app, shared by its orb, its arc on the dial and its "today" card. */
const APP_COLOR: Record<string, string> = { ha: '#39d0ff', budget: '#46f0b0', car: '#ffb347', docs: '#8b9dff', plans: '#ff8fb1', foto: '#46f0b0' };
const colorOf = (id: string) => APP_COLOR[id] ?? '#39d0ff';
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`;
};

const C = 290; // dial centre (viewBox 580)
const circ = (r: number) => 2 * Math.PI * r;

function AppLink({ app, className, style, children, label }: { app: AppManifest; className: string; style?: React.CSSProperties; children: ReactNode; label?: string }) {
  // Separate apps behind the portal (e.g. /budget/) need a full page load, not a client-side route.
  return isPortalRoute(app.path) ? (
    <Link to={app.path} className={className} style={style} aria-label={label}>
      {children}
    </Link>
  ) : (
    <a href={app.path} className={className} style={style} aria-label={label}>
      {children}
    </a>
  );
}

/** Short status under an app orb / in its card. */
function appLine(id: string, s: LauncherSummary): { title?: string; sub?: string; short?: string } {
  if (id === 'ha' && s.ha) {
    if (s.ha.offline) return { title: t.launcher.homeOffline, short: '—' };
    return {
      title: t.launcher.lightsOn(s.ha.lightsOn),
      sub: [s.ha.blinds !== undefined ? t.launcher.blinds(s.ha.blinds) : undefined, s.ha.zones ? t.launcher.heatingNow(s.ha.heating) : undefined].filter(Boolean).join(' · '),
      short: t.launcher.lightsShort(s.ha.lightsOn),
    };
  }
  if (id === 'budget' && s.budget) {
    const over = s.budget.leftToday < 0;
    return {
      title: over ? t.launcher.budgetOver(eur(s.budget.leftToday)) : t.launcher.budgetToday(eur(s.budget.leftToday)),
      sub: t.launcher.budgetPeriod(s.budget.periodPct),
      short: eur(s.budget.leftToday),
    };
  }
  if (id === 'car' && s.car) {
    const when = s.car.lastScanAt ? new Date(s.car.lastScanAt).toLocaleDateString('lv-LV', { day: 'numeric', month: 'short' }) : null;
    return {
      title: `${s.car.name} · ${s.car.faults ? t.launcher.carFaults(s.car.faults) : t.launcher.carOk}`,
      sub: when ? t.launcher.carScan(when) : t.launcher.carNoScan,
      short: s.car.faults ? t.launcher.carFaults(s.car.faults) : t.launcher.carOk,
    };
  }
  if (id === 'docs') return { sub: t.launcher.docs };
  if (id === 'plans') return { sub: t.launcher.plans };
  if (id === 'foto' && s.foto) {
    const f = s.foto;
    if (f.tone === 'unset') return { title: t.launcher.fotoUnset, short: t.launcher.fotoUnset };
    const upload = f.lastUploadAt ? t.launcher.fotoUpload(when(f.lastUploadAt, new Date())) : undefined;
    if (f.tone === 'off') return { title: t.launcher.fotoOff(when(f.offlineSince, new Date())), sub: upload, short: t.launcher.fotoOffShort };
    if (f.tone === 'on') return { title: t.launcher.fotoOn, sub: upload, short: t.launcher.fotoOn };
  }
  return {};
}

function Dial({ apps, s, now }: { apps: AppManifest[]; s: LauncherSummary; now: Date }) {
  const n = Math.max(apps.length, 1);
  const step = 360 / n;
  const R_ARC = 256;
  const arcGap = n > 1 ? 16 : 0;
  const rings: { r: number; w: number; color: string; f: number }[] = [];
  if (s.ha && !s.ha.offline && s.ha.lights) rings.push({ r: 214, w: 10, color: APP_COLOR.ha!, f: s.ha.lightsOn / s.ha.lights });
  if (s.budget) rings.push({ r: 196, w: 6, color: APP_COLOR.budget!, f: s.budget.periodPct / 100 });
  if (s.ha && !s.ha.offline && s.ha.zones) rings.push({ r: 182, w: 4, color: '#ff5a3c', f: s.ha.heating / s.ha.zones });

  const status = s.blocked
    ? { text: t.remote.offTitle, cls: 'text-danger' }
    : s.ha?.offline
      ? { text: t.launcher.homeOffline, cls: 'text-warn' }
      : { text: t.launcher.allOk, cls: 'text-ok' };

  return (
    <div className="relative mx-auto aspect-square w-full max-w-[580px]">
      <svg viewBox="0 0 580 580" className="absolute inset-0 size-full" aria-hidden>
        <defs>
          <radialGradient id="jv-core" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#39d0ff" stopOpacity="0.35" />
            <stop offset="55%" stopColor="#0b3a55" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#03060b" stopOpacity="0" />
          </radialGradient>
        </defs>
        <line x1="290" y1="20" x2="290" y2="560" stroke="rgb(57 208 255 / 0.10)" />
        <line x1="20" y1="290" x2="560" y2="290" stroke="rgb(57 208 255 / 0.10)" />
        <g className="hud-spin-r">
          <circle cx={C} cy={C} r="278" fill="none" stroke="rgb(57 208 255 / 0.45)" strokeWidth="8" strokeDasharray="1.2 6" />
        </g>
        <circle cx={C} cy={C} r="266" fill="none" stroke="rgb(57 208 255 / 0.2)" />
        {/* one arc per app, following its orb */}
        <g transform={`rotate(-90 ${C} ${C})`} fill="none" strokeWidth="5" strokeLinecap="round">
          {apps.map((a, i) => {
            const len = ((step - 2 * arcGap) / 360) * circ(R_ARC);
            const offset = -((i * step + arcGap) / 360) * circ(R_ARC);
            const c = colorOf(a.id);
            return (
              <circle
                key={a.id}
                cx={C}
                cy={C}
                r={R_ARC}
                stroke={c}
                strokeDasharray={`${len} ${circ(R_ARC) - len}`}
                strokeDashoffset={offset}
                style={{ filter: `drop-shadow(0 0 6px ${rgba(c, 0.9)})` }}
              />
            );
          })}
        </g>
        <g className="hud-spin">
          <circle cx={C} cy={C} r="236" fill="none" stroke="rgb(57 208 255 / 0.3)" strokeWidth="3" strokeDasharray="60 14 8 14" />
        </g>
        {/* live progress rings: lights on, budget period, heating zones */}
        <g transform={`rotate(-90 ${C} ${C})`} fill="none" strokeLinecap="round">
          {rings.map((g) => (
            <g key={g.r}>
              <circle cx={C} cy={C} r={g.r} stroke={rgba(g.color, 0.13)} strokeWidth={g.w} />
              <circle
                cx={C}
                cy={C}
                r={g.r}
                stroke={g.color}
                strokeWidth={g.w}
                strokeDasharray={`${Math.max(0.001, g.f * circ(g.r))} ${circ(g.r)}`}
                style={{ filter: `drop-shadow(0 0 6px ${rgba(g.color, 0.8)})`, transition: 'stroke-dasharray 600ms ease' }}
              />
            </g>
          ))}
        </g>
        <g className="hud-spin">
          <circle cx={C} cy={C} r="162" fill="none" stroke="rgb(139 157 255 / 0.5)" strokeWidth="1.5" strokeDasharray="4 10 40 10" />
        </g>
        <circle cx={C} cy={C} r="150" fill="url(#jv-core)" />
        <circle cx={C} cy={C} r="120" fill="rgb(4 12 20 / 0.9)" stroke={s.blocked ? 'rgb(255 77 106 / 0.7)' : 'rgb(57 208 255 / 0.6)'} strokeWidth="1.5" />
        <circle cx={C} cy={C} r="112" fill="none" stroke="rgb(57 208 255 / 0.25)" strokeDasharray="2 4" />
      </svg>

      {/* core: clock, overall status, ring legend */}
      <div className="absolute inset-[30%] flex flex-col items-center justify-center text-center">
        <span className="hud-label text-[9px] tracking-[0.35em] text-accent sm:text-[10px]">LIBEKS</span>
        <span className="hud-glow text-[clamp(28px,9vw,64px)] leading-[1.05] font-extralight tabular-nums">
          {now.toLocaleTimeString('lv-LV', { hour: '2-digit', minute: '2-digit' })}
        </span>
        <span className={`hud-label mt-1 text-[8px] sm:text-[10px] ${status.cls}`}>{status.text}</span>
        {rings.length > 0 && (
          <span className="mt-2 hidden flex-wrap justify-center gap-x-2 font-mono text-[9px] tracking-[0.12em] text-muted uppercase sm:flex">
            {s.ha && !s.ha.offline && s.ha.lights > 0 && (
              <span>
                <span className="text-accent">━</span> {t.ha.hud.lights(s.ha.lightsOn, s.ha.lights)}
              </span>
            )}
            {s.budget && (
              <span>
                <span className="text-ok">━</span> {t.launcher.budgetPeriod(s.budget.periodPct)}
              </span>
            )}
            {s.ha && !s.ha.offline && s.ha.zones > 0 && (
              <span>
                <span className="text-[#ff5a3c]">━</span> {t.ha.hud.heating(s.ha.heating, s.ha.zones)}
              </span>
            )}
          </span>
        )}
      </div>

      {/* app orbs around the dial */}
      {apps.map((a, i) => {
        const ang = (i * step * Math.PI) / 180;
        const x = 50 + 39.66 * Math.sin(ang);
        const y = 50 - 39.66 * Math.cos(ang);
        const c = colorOf(a.id);
        const line = appLine(a.id, s);
        return (
          <AppLink
            key={a.id}
            app={a}
            label={[a.name, line.title].filter(Boolean).join(': ')}
            className="tap absolute flex size-[20%] flex-col items-center justify-center gap-0.5 rounded-full border-[1.5px] text-text sm:gap-1"
            style={{
              left: `${x - 10}%`,
              top: `${y - 10}%`,
              borderColor: c,
              background: `radial-gradient(circle, ${rgba(c, 0.28)}, rgb(4 12 20 / 0.95) 70%)`,
              boxShadow: `0 0 30px ${rgba(c, 0.5)}, inset 0 0 18px ${rgba(c, 0.3)}`,
            }}
          >
            <Icon name={a.icon} className="size-5 sm:size-[30px]" style={{ color: c }} strokeWidth={1.8} />
            <span className="text-[11px] font-medium sm:text-base">{a.name}</span>
            {line.short && (
              <span className="hidden font-mono text-[9px] tracking-[0.08em] uppercase sm:block" style={{ color: c }}>
                {line.short}
              </span>
            )}
          </AppLink>
        );
      })}
    </div>
  );
}

function TodayCard({ app, s }: { app: AppManifest; s: LauncherSummary }) {
  const c = colorOf(app.id);
  const line = appLine(app.id, s);
  return (
    <AppLink
      app={app}
      className="tap block rounded-[20px] border px-4 py-3.5 text-text"
      style={{ borderColor: rgba(c, 0.4), background: rgba(c, 0.06) }}
    >
      <span className="hud-label block text-[10px]" style={{ color: c }}>
        {app.name}
      </span>
      <span className="mt-1 block text-[17px] leading-snug">{line.title ?? app.description}</span>
      {app.id === 'budget' && s.budget ? (
        <span className="mt-2 block h-[5px] rounded-full" style={{ background: `linear-gradient(90deg, ${c} ${s.budget.periodPct}%, ${rgba(c, 0.15)} ${s.budget.periodPct}%)` }} />
      ) : null}
      {line.sub && <span className="mt-1 block text-xs text-muted">{line.sub}</span>}
    </AppLink>
  );
}

function InfoBox({ label, color, children }: { label: string; color: string; children: ReactNode }) {
  return (
    <div className="rounded-[18px] border px-4 py-3" style={{ borderColor: rgba(color, 0.45), background: rgba(color, 0.08) }}>
      <div className="hud-label text-[10px]" style={{ color }}>
        {label}
      </div>
      <div className="text-[20px] font-light">{children}</div>
    </div>
  );
}

export function JarvisLauncher({ me, onMessage }: { me: Me; onMessage: (m: string) => void }) {
  const now = useNow();
  const s = useLauncherSummary(me, now);
  const ha = s.ha && !s.ha.offline ? s.ha : undefined;

  return (
    <div className="flex flex-col gap-6 pb-6 lg:grid lg:grid-cols-[250px_minmax(0,1fr)_270px] lg:items-stretch">
      {/* left: greeting, weather, remote access */}
      <div className="order-3 flex flex-col gap-4 lg:order-1">
        <div className="hidden lg:block">
          <h1 className="text-[32px] font-light">{t.greeting(greetingName(me))}</h1>
          <p className="hud-label mt-1.5 text-[11px] text-muted">{now.toLocaleDateString('lv-LV', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })}</p>
        </div>
        {ha && (ha.outside !== undefined || ha.inside !== undefined || ha.waste) && (
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-1">
            {ha.outside !== undefined && (
              <InfoBox label={t.launcher.outside} color="#39d0ff">
                {degrees(ha.outside)} {ha.weather && <span className="text-[13px] text-[#9fb5c3]">{ha.weather.toLocaleLowerCase('lv')}</span>}
              </InfoBox>
            )}
            {ha.inside !== undefined && (
              <InfoBox label={t.launcher.inside} color="#ff5a3c">
                {degrees(ha.inside)} {ha.zones > 0 && <span className="text-[13px] text-[#ffb3a3]">{t.launcher.heatingNow(ha.heating)}</span>}
              </InfoBox>
            )}
            {ha.waste && (
              <InfoBox label={ha.waste.today ? 'Šodien' : 'Rīt'} color="#ffb347">
                <span className="text-[17px]">{ha.waste.name}</span>
              </InfoBox>
            )}
          </div>
        )}
        {me.remote && <RemoteSwitch remote={me.remote} onMessage={onMessage} className="lg:mt-auto" />}
      </div>

      {/* centre: the dial */}
      <div className="order-1 flex flex-col gap-4 lg:order-2 lg:justify-center">
        <div className="lg:hidden">
          <h1 className="text-[28px] font-light">{t.greeting(greetingName(me))}</h1>
          <p className="hud-label mt-1 text-[11px] text-muted">{now.toLocaleDateString('lv-LV', { weekday: 'long', day: 'numeric', month: 'short' })}</p>
        </div>
        <GuestBanner />
        <Dial apps={me.apps} s={s} now={now} />
      </div>

      {/* right: today */}
      <div className="order-2 flex flex-col gap-2.5 lg:order-3">
        <h2 className="hud-label text-[11px] text-muted">{t.launcher.today}</h2>
        {me.isAdmin && s.approvals > 0 && (
          <Link to="/admin" className="tap block rounded-[20px] border border-danger/55 bg-danger/10 px-4 py-3.5 text-text shadow-[0_0_18px_rgb(255_77_106/0.2)]">
            <span className="hud-label block text-[10px] text-[#ff8a9c]">{t.launcher.waitingTitle}</span>
            <span className="mt-1 block text-[15px]">{t.launcher.approvals(s.approvals)}</span>
          </Link>
        )}
        {me.apps.map((a) => (
          <TodayCard key={a.id} app={a} s={s} />
        ))}
      </div>
    </div>
  );
}
