/**
 * The Taste kit settings every marketing page shares: the palette tokens, the <html> attributes and the
 * extra head tags the kit reads. Used by MarketingPage (browser) and by the build prerender
 * (vite-plugin-seo.js), so the prerendered HTML and the live page look the same.
 */
/* The palette start.mjs printed for the client's colours (keep as printed). */
export const TOKENS = `:root {
  --p-bg: #08090a; --p-surface: #0f1011; --p-ink: #f7f8f8; --p-muted: #8a8f98;
  --p-accent: #2563eb; --p-accent-ink: #ffffff; --p-action: #2563eb; --p-action-ink: #ffffff;
  --p-inv-bg: #f7f8f8; --p-inv-surface: #e3e4e5; --p-inv-ink: #08090a; --p-inv-muted: #565858;
  --p-inv-accent: #2563eb; --p-inv-accent-ink: #ffffff; --p-inv-action: #2563eb; --p-inv-action-ink: #ffffff;
  --font-display: "Manrope", system-ui, sans-serif;
  --font-text: "Manrope", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  --display-weight: 500;
  --display-tracking: -0.035em;
  --display-tracking-xl: -0.045em;
  --ly-scale: 0.97;
  /* brand accent (src/lib/brand.js BRAND.colors.textOnDark, 9.3:1 on --p-bg): logo, hero highlight only */
  --p-brand: #f59e0b;
}
/* page CSS: the app-frame recipe (sections-library.md) and one panel height for the 2x2 */
.app.ui { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); margin-top: var(--s-7); background: var(--u-bg); border: 1px solid var(--u-border); border-radius: var(--u-r); box-shadow: var(--u-shadow); }
.app > .app__pane { position: relative; min-width: 0; min-height: 0; overflow: hidden; }
.app > .app__pane + .app__pane { border-left: 1px solid var(--u-line); }
.app > .app__pane > .ui-panel { width: 100%; border: 0; border-radius: 0; box-shadow: none; }
.app > .app__pane::after { content: ""; position: absolute; inset: auto 0 0 0; height: 64px; background: linear-gradient(transparent, var(--u-bg)); pointer-events: none; }
@media (min-width: 1024px) and (max-width: 1279px) { .app.ui { grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); } }
@media (max-width: 1023px) {
  .app.ui { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .app > .app__pane--list { max-height: 252px; }
  .app > .app__pane--list::after { display: none; }
  .app .ui-win__side { display: none; }
  .app .ui-win__body { grid-template-columns: minmax(0, 1fr); }
  .app > .app__pane + .app__pane { border-left: 0; border-top: 1px solid var(--u-line); }
}
@media (max-width: 639px) {
  .app.ui { grid-template-rows: minmax(0, 1fr); }
  .app > .app__pane--list { display: none; }
  .app > .app__pane + .app__pane { border-top: 0; }
}
#features .panel { --p-h: 336px; }
@media (max-width: 639px) { #features .panel { --p-h: 150px; } }
/* the Inasuitcase brand: the hero's highlighted words and its kicker dot */
.hero h1 .brand-em { color: var(--p-brand); }
.hero__kicker .dot { background: var(--p-brand); }
/* the close word keeps its whole glyphs (0.86 cut the cap tops); the statement close keeps the one action look */
.close__word { line-height: 1.08; }
/* UI windows on a lit frame keep the page's dark product palette (ink and surface together) */
.frame--lit .ui { --fx-bg: var(--p-surface); --fx-surface: #141516; --fx-ink: var(--p-ink); --fx-muted: var(--p-muted); --fx-accent: var(--p-accent); --fx-accent-ink: var(--p-accent-ink); }
.card--plan > .badge { justify-self: start; align-self: flex-start; width: max-content; }
.footer--statement { --action: var(--p-action); --action-ink: var(--p-action-ink); }
/* the integrations diagram fills its screen at desktop, so the section ends on its picture */
@media (min-width: 1024px) { #integrations .frame { aspect-ratio: auto; height: calc(100svh - var(--padt) - var(--padb) - 8px); } }
/* on a phone the hero window shows only the rows that sit above its fade */
@media (max-width: 639px) { .hero__media .ui-win__row:nth-child(n+5) { display: none; } #features .panel { --p-h: 140px; } }
/* inner pages: sections take their natural height (the kit's one-section-per-screen rhythm is for the
   home page's showcase), a text hero under the fixed nav, and alternate sections on the surface tone */
main.page > :is(section, .section) { height: auto; min-height: 0; padding: clamp(56px, 6vw, 88px) 0; }
main.page > :is(section, .section) > .wrap { height: auto; }
main.page > .page-hero { padding-top: calc(var(--nav, 64px) + clamp(48px, 7vw, 104px)); padding-bottom: clamp(40px, 5vw, 72px); }
.page-hero h1 { max-width: 20ch; }
.page-hero .btn-row { margin-top: var(--s-3, 12px); }
.card > .link { align-self: flex-start; }
.nav a[aria-current="page"] { color: inherit; }
.nav .menu-col a[aria-current="page"] { background: rgba(28, 21, 11, .07); }
.nav :is(.nav__link, .nav__logo, .nav__toggle, .nav__expand, .btn):focus-visible { outline-color: var(--nav-ink); }
.footer a[aria-current="page"] { color: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
.footer__legal a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
/* plan comparison table */
.cmp { overflow-x: auto; border: 1px solid var(--line, rgba(255,255,255,.08)); border-radius: 12px; }
.cmp:focus-visible { outline: 2px solid var(--p-accent); outline-offset: 2px; }
.cmp__table { width: 100%; min-width: 560px; border-collapse: collapse; font-size: 15px; }
.cmp__table th, .cmp__table td { padding: 14px 18px; text-align: left; border-bottom: 1px solid var(--line, rgba(255,255,255,.08)); vertical-align: top; }
.cmp__table thead th { font-weight: 600; color: var(--p-ink); }
.cmp__table tbody th { font-weight: 400; color: var(--p-muted); width: 46%; }
.cmp__table tbody tr:last-child > * { border-bottom: 0; }
@media (max-width: 639px) { .cmp__table { min-width: 0; font-size: 13px; } .cmp__table th, .cmp__table td { padding: 10px 8px; } .cmp__table tbody th { width: 40%; } }
/* legal text */
.legal { display: grid; gap: var(--s-4, 16px); }
.legal h2 { font-size: clamp(20px, 1vw + 16px, 24px); margin-top: var(--s-6, 32px); }
.legal ul { display: grid; gap: var(--s-2, 8px); padding-left: 1.2em; margin: 0; list-style: disc; }
.legal p, .legal li { color: var(--p-muted); line-height: 1.65; }
.legal strong { color: var(--p-ink); font-weight: 600; }
.legal a { color: var(--p-ink); text-decoration: underline; text-underline-offset: 3px; }
/* /compare calculator */
.calc__tools { border: 0; padding: 0; margin: 0; min-width: 0; }
.calc__tools legend { margin-bottom: var(--s-3, 12px); color: var(--p-muted); }
.calc__tools .rows > li { align-items: center; padding-block: var(--s-3, 12px); }
.calc__tool { display: flex; align-items: center; gap: 10px; min-height: 44px; cursor: pointer; }
.calc__tool input { width: 18px; height: 18px; accent-color: var(--p-accent); }
.calc__tools input[type="number"] { width: 96px; height: 40px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--line-strong, rgba(255,255,255,.16)); background: transparent; color: var(--p-ink); font: inherit; text-align: right; font-variant-numeric: tabular-nums; }
.field input[type="number"] { max-width: 160px; }
.calc__totals { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-4, 16px); margin: 0; padding: var(--s-5, 24px); border: 1px solid var(--line, rgba(255,255,255,.08)); border-radius: 12px; background: var(--p-surface); }
.calc__totals dt { font-size: 13px; color: var(--p-muted); }
.calc__totals dd { margin: 4px 0 0; font-size: clamp(24px, 2vw + 12px, 34px); font-weight: 600; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.calc__saving dd { color: #7aa2ff; }
@media (max-width: 639px) { .calc__totals { grid-template-columns: minmax(0, 1fr); } }
/* numbered steps */
.rows--steps > li { grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: var(--s-4, 16px); }
.rows--steps > li > span:last-child { color: var(--p-muted); }
.rows--steps strong { color: var(--p-ink); font-weight: 600; }
/* platform overview tabs */
.stages [role="tabpanel"] { margin-top: var(--s-6, 32px); }
.stages .card h3 a { color: inherit; text-decoration: none; }
.stages .card h3 a:hover { text-decoration: underline; text-underline-offset: 3px; }
/* sections below the first screen are laid out when they come near the viewport: a faster first paint on slow
   phones; "auto" keeps the measured height once rendered, so scrolling and #anchors stay put */
main > section:not(:first-of-type, .pg-s), .taste-page > .footer { content-visibility: auto; contain-intrinsic-size: auto 900px; }
/* navbar: the person who is signed in */
.nav__account { display: inline-flex; align-items: center; gap: 10px; }
.nav__avatar { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 999px; background: var(--p-brand); color: #1b1503; font: 600 14px/1 var(--font-text); }
.nav__account-name { max-width: 18ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* prices: the Monthly / Quarterly / Annual switch and the four package cards */
[data-pricing] [hidden], [data-offer-ends] [hidden], [data-offer-ends][hidden] { display: none !important; }
.cycle { display: inline-flex; align-self: center; width: max-content; max-width: 100%; margin: 0 auto; padding: 4px; gap: 2px; border: 1px solid var(--line-strong, rgba(255,255,255,.16)); border-radius: 999px; background: var(--p-surface); }
.cycle button { min-height: 44px; padding: 0 clamp(14px, 2.4vw, 24px); border: 0; border-radius: 999px; background: transparent; color: var(--p-muted); font: 500 15px/1 var(--font-text); cursor: pointer; transition: background-color .15s, color .15s; }
.cycle button:hover { color: var(--p-ink); }
.cycle button[aria-pressed="true"] { background: var(--p-ink); color: var(--p-bg); }
.cycle button:focus-visible { outline: 2px solid var(--p-accent); outline-offset: 2px; }
[data-pricing] { display: flex; flex-direction: column; }
.cycle__note { align-self: center; margin: var(--s-3, 12px) 0 var(--s-6, 32px); color: var(--p-brand); text-align: center; }
.plan-card__top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; }
.plan-card__for { min-height: 3em; }
.plan-card .price { flex-wrap: wrap; }
.plan-card__billed { min-height: 3em; font-variant-numeric: tabular-nums; }
.plan-card__save { color: #4ade80; white-space: nowrap; }
.plan-card__save:not(:empty)::before { content: "\\00b7\\00a0"; color: var(--p-muted); }
@media (min-width: 640px) and (max-width: 1179px) { .plan-grid > .plan-card { grid-column: auto / span 6; } }
@media (max-width: 639px) { .plan-card__for, .plan-card__billed { min-height: 0; } }
.cmp__table--num { font-variant-numeric: tabular-nums; }
.cmp__table .cmp__sub { display: block; font-size: 13px; color: var(--p-muted); }
.cmp__table--num tbody th { width: auto; color: var(--p-ink); font-weight: 500; }
.cmp__save { color: #4ade80; }
@media (max-width: 639px) { .cmp__table .cmp__sub { display: none; } }
/* what a trial costs, said next to the button that starts it */
.hero__note { margin: 16px 0 0; font-size: 15px; color: var(--p-muted); }
.badge.badge--offer { background: #e9c46a; color: #1b1503; border-color: transparent; }
.account-note { margin: 0; }`;

export const HTML_ATTRS = { lang: "en", "data-type": "software", "data-radius": "soft", "data-buttons": "solid", "data-ground": "sky", "data-motion": "" };
export const KIT_META = [
  ["theme-color", "#08090a"],
  ["site-kind", "software"],
  ["page-type", "software"],
];
