import { useEffect } from 'react';
import { Link, Outlet, useLocation, useMatch } from 'react-router';
import { useMe } from '../api/queries';
import { t } from '../i18n/lv';
import { ta } from '../i18n/lv-admin';
import { setSheetIdleClose } from './BottomSheet';
import { Icon } from './Icon';
import { applyKioskDefault, otherTheme, setTheme, useTheme } from '../theme/theme';

const KIOSK_SHEET_IDLE_MS = 30_000;

/** HUD brand suffix per page ("LIBEKS // AUTO"). */
const SECTION: [RegExp, string][] = [
  [/^\/apps\/car/, t.car.title],
  [/^\/apps\/docs/, t.docs.title],
  [/^\/admin/, ta.admin.title],
  [/^\/approve\//, ta.admin.title],
  [/^\/account/, t.account.title],
];
/** HUD pages with a three-column layout on wide screens */
const WIDE_HUD = /^\/(apps\/car|apps\/docs|admin)(\/|$)/;

export function Layout() {
  const me = useMe();
  // The Māja page uses the whole width of a wall display; other pages stay centred
  const wide = useMatch('/apps/ha') !== null;
  // The HUD launcher (JARVIS dial + two side columns) needs more room than the other pages
  const home = useMatch('/') !== null;
  const theme = useTheme();
  const path = useLocation().pathname;
  const section = SECTION.find(([re]) => re.test(path))?.[1];
  const wideHud = home || WIDE_HUD.test(path);
  // Rounded JARVIS look on every HUD page except the phone Māja page (it keeps its own HUD)
  useEffect(() => {
    const on = theme === 'hud' && !wide;
    document.documentElement.classList.toggle('jarvis', on);
    return () => document.documentElement.classList.remove('jarvis');
  }, [theme, wide]);
  const kiosk = me.data?.isKiosk === true;
  // The wall display starts in HUD unless the device has its own choice (?theme=…)
  useEffect(() => {
    if (kiosk) applyKioskDefault();
    // Popups on the wall close by themselves 30 s after the last touch (as on the old HA wall).
    setSheetIdleClose(kiosk ? KIOSK_SHEET_IDLE_MS : 0);
  }, [kiosk]);

  return (
    <div className="flex min-h-dvh flex-col">
      {/* Compact sticky top bar; extends under the status bar when installed as an app.
          The wall display (kiosk) has nothing to navigate to, so it gets the whole screen. */}
      <header className={`pt-safe sticky top-0 z-10 border-b border-line/60 bg-bg/85 backdrop-blur-md ${me.data?.isKiosk ? 'hidden' : ''}`}>
        <div className={`mx-auto flex h-14 max-w-5xl items-center justify-between gap-3 px-4 sm:px-6 ${wideHud ? 'hud:max-w-7xl' : ''} ${wide ? 'wall:h-12 wall:max-w-none' : ''}`}>
          <Link to="/" className="tap -ml-2 flex h-11 items-center gap-2 rounded-xl px-2 text-lg font-semibold tracking-tight">
            <span className="grid size-8 place-items-center rounded-lg bg-accent-soft text-accent hud:border hud:border-accent/50 hud:bg-transparent hud:hud-glow-box">
              <Icon name="home" className="size-5" />
            </span>
            <span className="hud:font-mono hud:text-sm hud:font-medium hud:tracking-[0.3em] hud:text-accent hud:uppercase hud:hud-glow">
              {t.brand}
              {section && <span className="hidden whitespace-nowrap sm:hud:inline"> // {section}</span>}
            </span>
          </Link>
          <div className="flex min-w-0 items-center gap-2 text-sm">
            {me.data && <span className="hidden truncate text-muted sm:inline">{me.data.displayName ?? me.data.email}</span>}
            <button
              type="button"
              onClick={() => setTheme(otherTheme(theme))}
              aria-label={`${t.theme.toggle}: ${t.theme.names[otherTheme(theme)]}`}
              title={t.theme.toggle}
              className="tap grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2 sm:hover:text-text"
            >
              <Icon name="theme" className="size-5" />
            </button>
            {me.data?.isAdmin && (
              <Link
                to="/admin"
                aria-label={ta.admin.open}
                className="tap grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2 sm:hover:text-text"
              >
                <Icon name="shield" className="size-5" />
              </Link>
            )}
            {!me.data?.isGuest && !me.data?.isKiosk && (
              <Link
                to="/account"
                aria-label={t.account.open}
                className="tap grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2 sm:hover:text-text"
              >
                <Icon name="user" className="size-5" />
              </Link>
            )}
            {!me.data?.isKiosk && (
            <a
              href="/cdn-cgi/access/logout"
              aria-label={t.logout}
              className="tap grid size-11 place-items-center rounded-xl text-muted active:bg-surface-2 sm:flex sm:h-9 sm:w-auto sm:gap-1.5 sm:border sm:border-line sm:px-3 sm:hover:border-accent sm:hover:text-text"
            >
              <Icon name="logout" className="size-5 sm:size-4" />
              <span className="hidden sm:inline">{t.logout}</span>
            </a>
            )}
          </div>
        </div>
      </header>
      <main className={`pb-safe mx-auto w-full flex-1 px-4 pt-5 sm:px-6 ${wideHud ? 'max-w-5xl hud:max-w-7xl' : 'max-w-5xl'} ${wide ? 'wall:max-w-none wall:pt-4' : ''}`}>
        <Outlet />
      </main>
    </div>
  );
}
