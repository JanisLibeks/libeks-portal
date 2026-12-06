import { t } from '../../i18n/lv';
import { setTheme, THEMES, useTheme, type Theme } from '../../theme/theme';

/** Small preview of each theme (fixed colours, so it looks right whichever theme is active). */
const PREVIEW: Record<Theme, { bg: string; line: string; accent: string; text: string; radius: string; font: string }> = {
  klasisks: { bg: '#171a21', line: '#2a2f3a', accent: '#5b9cff', text: '#e8eaef', radius: '10px', font: 'inherit' },
  hud: { bg: '#04070c', line: 'rgb(57 208 255 / 0.5)', accent: '#39d0ff', text: '#d8f6ff', radius: '0', font: "'JetBrains Mono', monospace" },
};

/** Account → Izskats: classic or HUD, saved on this device only. */
export function ThemeSection() {
  const theme = useTheme();
  return (
    <section className="space-y-3 rounded-card border border-line bg-surface p-4 hud:hud-cut" aria-labelledby="theme-title">
      <div>
        <h2 id="theme-title" className="font-semibold hud:hud-label hud:text-[11px] hud:text-accent">
          {t.theme.title}
        </h2>
        <p className="text-sm text-muted">{t.theme.intro}</p>
      </div>
      <div role="radiogroup" aria-labelledby="theme-title" className="grid grid-cols-2 gap-2.5">
        {THEMES.map((id) => {
          const p = PREVIEW[id];
          const active = theme === id;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setTheme(id)}
              className={`tap flex flex-col gap-2 rounded-2xl border p-2.5 text-left ${active ? 'border-accent bg-accent-soft' : 'border-line bg-surface-2'}`}
            >
              <span
                aria-hidden
                className="flex h-16 flex-col justify-end gap-1 p-2"
                style={{ background: p.bg, border: `1px solid ${p.line}`, borderRadius: p.radius }}
              >
                <span className="h-1.5 w-8" style={{ background: p.accent, borderRadius: p.radius, boxShadow: id === 'hud' ? `0 0 8px ${p.accent}` : undefined }} />
                <span className="text-[10px] tracking-widest uppercase" style={{ color: p.text, fontFamily: p.font }}>
                  {t.theme.names[id]}
                </span>
              </span>
              <span>
                <span className="block font-semibold">{t.theme.names[id]}</span>
                <span className="block text-xs text-muted">{t.theme.hints[id]}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
