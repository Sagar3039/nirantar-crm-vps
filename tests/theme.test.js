/**
 * Theme of the CRM (dark, light, dark nav + light content, light nav + dark content): which pages follow it, the start-up
 * script, the color tokens of both looks (complete, readable, scoped per region), the menu and the nav regions in every
 * layout, and no new colors that only work on the dark ground.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_THEME, LIGHT_CONTENT_THEMES, THEMES, THEME_BAR_COLOR, THEME_KEY, THEME_LABELS, THEME_PARTS, contentTheme, isTheme,
  isThemedPath, navTheme, themeBootScript, themeForPath,
} from '../src/lib/themeModel.js';
import { MARKETING_PATHS, VISITOR_PREFIXES, isMarketingPath, isVisitorPath } from '../src/lib/publicPaths.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const require = createRequire(import.meta.url);

describe('Theme: which pages follow it', () => {
  it('four themes, dark the default; each paints the navigation and the content dark or light', () => {
    assert.deepEqual(THEMES, ['dark', 'light', 'dark-nav', 'light-nav']);
    assert.equal(DEFAULT_THEME, 'dark');
    assert.equal(isTheme('blue'), false);
    const parts = (t) => `${navTheme(t)}/${contentTheme(t)}`;
    assert.equal(parts('dark'), 'dark/dark');
    assert.equal(parts('light'), 'light/light');
    assert.equal(parts('dark-nav'), 'dark/light');
    assert.equal(parts('light-nav'), 'light/dark');
    assert.equal(parts('nonsense'), 'dark/dark');
    assert.equal(parts(undefined), 'dark/dark');
    assert.deepEqual(LIGHT_CONTENT_THEMES, ['light', 'dark-nav']);
    assert.equal(new Set(THEMES.map(parts)).size, 4);
    for (const t of THEMES) {
      assert.ok(THEME_LABELS[t], t);
      assert.deepEqual(Object.keys(THEME_PARTS[t]).sort(), ['content', 'nav']);
    }
    for (const t of ['dark', 'light']) assert.match(THEME_BAR_COLOR[t], /^#[0-9a-f]{6}$/);
  });

  it('every page of the signed-in app follows it, every public page keeps its own look', () => {
    const app = read('src/App.jsx');
    const paths = [...app.matchAll(/path="(\/[^"*]*)"/g)].map((m) => m[1]);
    assert.ok(paths.length > 40, `${paths.length} routes`);
    const ownLook = (p) => isMarketingPath(p) || isVisitorPath(p) || ['/login', '/signup', '/status'].includes(p) || /^\/(join|invite)\//.test(p);
    let themed = 0;
    for (const p of paths) {
      const sample = p.replace(/:[a-zA-Z]+/g, 'x1');
      assert.equal(isThemedPath(sample), !ownLook(sample), p);
      if (!ownLook(sample)) themed += 1;
    }
    assert.ok(themed > 25, `${themed} themed routes`);
  });

  it('never a marketing, visitor, sign-in or portal page, nor a customer site', () => {
    for (const p of MARKETING_PATHS) assert.equal(isThemedPath(p), false, p);
    for (const p of VISITOR_PREFIXES) assert.equal(isThemedPath(`${p}abc`), false, p);
    for (const p of ['/', '/login', '/signup', '/join/t', '/invite/t', '/status', '/portal/a', '/about-us', '/contactsx', '', undefined]) assert.equal(isThemedPath(p), false, String(p));
    assert.equal(themeForPath('light', '/account/a1/contacts'), 'light');
    assert.equal(themeForPath('dark-nav', '/account/a1/contacts'), 'light');
    assert.equal(themeForPath('light-nav', '/dashboard'), 'dark');
    assert.equal(themeForPath('nonsense', '/platform'), 'dark');
    assert.equal(themeForPath('dark-nav', '/login'), null);
    assert.equal(themeForPath('light', '/book/a1/slug'), null);
  });

  it('the start-up script sets light before the first paint, only on CRM pages, and never throws', () => {
    const js = themeBootScript().match(/^<script>([\s\S]*)<\/script>$/)[1];
    const run = (pathname, stored) => {
      const attrs = {};
      vm.runInNewContext(js, {
        location: { pathname },
        localStorage: { getItem: (k) => { if (stored === 'throw') throw new Error('blocked'); return k === THEME_KEY ? stored : null; } },
        document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } },
      });
      return attrs['data-theme'] || null;
    };
    assert.equal(run('/account/a1/dashboard', 'light'), 'light');
    assert.equal(run('/dashboard', 'light'), 'light');
    assert.equal(run('/dashboard', 'dark'), null);
    assert.equal(run('/account/a1/contacts', 'dark-nav'), 'light');
    assert.equal(run('/account/a1/contacts', 'light-nav'), null);
    assert.equal(run('/login', 'dark-nav'), null);
    assert.equal(run('/dashboard', null), null);
    assert.equal(run('/login', 'light'), null);
    assert.equal(run('/book/a1/x', 'light'), null);
    assert.equal(run('/dashboard', 'throw'), null);
    // served as /boot.js (no inline script: the staff CSP forbids it), host guard first, then the theme boot
    assert.match(read('vite-plugin-seo.js'), /\$\{scriptBody\(hostGuard\(extraHosts\)\)\};\\n\$\{scriptBody\(themeBootScript\(\)\)\}/);
    assert.match(read('vite-plugin-seo.js'), /const extra = \[bootHead\(appHosts\)/);
  });
});

describe('Theme: the menu and the navigation regions', () => {
  it('sits beside the "?" in all three top bars', () => {
    for (const f of ['SubAccountLayout', 'Layout', 'PlatformLayout']) {
      // on phones it is in the menu instead: the top bar has no room for it
      assert.match(read(`src/components/${f}.jsx`), /<HelpMenu [^\n]*\/>\s*(\{\/\*[^*]*\*\/\}\s*)?<span className="hidden sm:contents"><ThemeToggle \/>/, f);
      assert.match(read(`src/components/${f}.jsx`), /sm:hidden"><ThemeToggle \/><LanguageMenu \/>/, f);
    }
    assert.match(read('src/App.jsx'), /<ThemeHost \/>/);
    assert.match(read('src/lib/AuthContext.jsx'), /ui_theme: data\.ui_theme \|\| null/);
  });

  it('a radio menu of the four themes, each with a preview, labelled for screen readers', () => {
    const src = read('src/components/theme/ThemeToggle.jsx');
    assert.match(src, /DropdownMenuRadioGroup/);
    assert.match(src, /THEMES\.map\(\(t\) => \(\s*<DropdownMenuRadioItem key=\{t\} value=\{t\}/);
    assert.match(src, /<ThemePreview theme=\{t\} \/>/);
    assert.match(src, /aria-label=\{label\}/);
    assert.match(src, /saveToProfile\(next\)/);
  });

  it('every layout puts the navigation look on its sidebar(s), mobile menu and top bar; the page keeps the content look', () => {
    const want = {
      Layout: ['<aside', '<SheetContent', '<header'],
      PlatformLayout: ['<aside', '<SheetContent', '<header'],
      SubAccountLayout: ['<aside', '<aside', '<SheetContent', '<header', '<nav'],
    };
    for (const [f, tags] of Object.entries(want)) {
      const src = read(`src/components/${f}.jsx`);
      assert.match(src, /const navTheme = useNavTheme\(\);/, f);
      const got = [...src.matchAll(/(<[A-Za-z]+) data-theme=\{navTheme\}/g)].map((m) => m[1]);
      assert.deepEqual(got, tags, f);
      assert.doesNotMatch(src, /<main[^>]*data-theme/, f);
    }
    // what floats over the page (portals at body level) follows <html>, i.e. the content
    assert.match(read('src/components/billing/StripeCardForm.jsx'), /contentTheme\(useTheme\(\)\)/);
    assert.match(read('src/components/ui/sonner.jsx'), /useAppliedTheme\(\)/);
  });

  it('the field saved on the profile is one people may change themselves', () => {
    const privileged = read('firestore.rules').match(/function privilegedUserFields\(\)[\s\S]*?\}/)[0];
    assert.doesNotMatch(privileged, /ui_theme/);
  });

  it('white-label: the logo made for the background in use', () => {
    for (const f of ['SubAccountLayout', 'Layout']) {
      assert.ok(read(`src/components/${f}.jsx`).includes('theme === "light" ? branding.logo_light_url || branding.logo_dark_url : branding.logo_dark_url || branding.logo_light_url'), f);
    }
  });
});

describe('Theme: colors', () => {
  const css = read('src/index.css');
  const block = (selector) => {
    const i = css.indexOf(`${selector} {`);
    assert.ok(i >= 0, selector);
    return Object.fromEntries([...css.slice(i, css.indexOf('\n  }', i)).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  };
  const dark = block(':root, [data-theme="dark"]');
  const light = block('[data-theme="light"]');
  const mapped = block(':root, [data-theme]');
  const rgb = (hsl) => {
    const [h, s, l] = hsl.match(/[\d.]+/g).map(Number);
    const f = (n) => { const k = (n + h / 30) % 12; const a = (s / 100) * Math.min(l / 100, 1 - l / 100); return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0), f(8), f(4)].map((v) => v * 255);
  };
  const lum = (c) => { const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

  it('light has its own value for every ground, ink, hairline, shadow and chart token', () => {
    const needed = Object.keys(dark).filter((k) => /^--(canvas|surface|ink|line|scrim|shade|edge|warn|note|chart-(pale|quiet|track))/.test(k));
    assert.ok(needed.length >= 20, String(needed.length));
    for (const k of needed) assert.ok(light[k], `${k} has no light value`);
    for (const k of Object.keys(light)) assert.ok(dark[k] !== undefined, `${k} exists in light only`);
    assert.match(css, /\[data-theme="light"\] \{\s*color-scheme: light;/);
    assert.match(css, /html\[data-theme-switching\] \*/);
  });

  it('text inks, --ink-4 included (it is used for text), meet WCAG AA 4.5:1 on every ground of both looks', () => {
    const grounds = ['--canvas', '--surface-1', '--surface-2', '--surface-3'];
    for (const [name, look, min4] of [['light', light, 4.5], ['dark', dark, 4.5]]) {
      for (const ink of ['--ink', '--ink-2', '--ink-3']) for (const g of grounds) assert.ok(ratio(rgb(look[ink]), rgb(look[g])) >= 4.5, `${name} ${ink} on ${g}: ${ratio(rgb(look[ink]), rgb(look[g])).toFixed(2)}`);
      for (const g of grounds) assert.ok(ratio(rgb(look['--ink-4']), rgb(look[g])) >= min4, `${name} --ink-4 on ${g}: ${ratio(rgb(look['--ink-4']), rgb(look[g])).toFixed(2)}`);
    }
  });

  it('a region with its own data-theme gets its own copy of every token: no value leaks in from <html>', () => {
    // the two looks hold values (or a var() declared in both); everything mapped onto them is declared on every [data-theme]
    for (const [k, v] of [...Object.entries(dark), ...Object.entries(light)]) {
      if (v.includes('var(')) assert.ok(dark[k] !== undefined && light[k] !== undefined, `${k}: ${v} must be declared in both looks`);
    }
    for (const k of ['--background', '--foreground', '--card', '--popover', '--muted', '--border', '--input', '--sidebar-bg', '--sidebar-accent']) assert.match(mapped[k] || '', /var\(--/, k);
    // no rule reaching from a light <html> into a dark sidebar (or back); a fill that resolves per element is fine
    const reach = [...css.matchAll(/\[data-theme="(?:light|dark)"\] +[^{,]+\{[^}]*\}/g)].map((m) => m[0]);
    assert.deepEqual(reach.filter((r) => !/^\[data-theme="light"\] :where\(input[^{]*\{ background-color: hsl\(var\(--surface-1\)\); \}$/.test(r)), []);
  });

  it('colored text: the Tailwind color on dark, a darker shade readable on white in light', () => {
    const config = require('tailwindcss/loadConfig')(path.join(ROOT, 'tailwind.config.js'));
    const base = {};
    for (const p of config.plugins) {
      const handler = typeof p === 'function' ? p : p.handler;
      if (!handler || p.__isOptionsFunction) continue;
      try { handler({ addBase: (rules) => Object.assign(base, rules), addUtilities() {}, addComponents() {}, matchUtilities() {}, theme: () => ({}), config: () => ({}), e: (x) => x, prefix: (x) => x }); } catch { /* another plugin */ }
    }
    const d = base[':root, [data-theme="dark"]'];
    const l = base['[data-theme="light"]'];
    assert.equal(d['--t-red-300'], '252 165 165');
    assert.equal(l['--t-red-300'], '185 28 28');
    assert.deepEqual(Object.keys(d).sort(), Object.keys(l).sort());
    const white = [255, 255, 255];
    for (const [k, v] of Object.entries(l)) assert.ok(ratio(v.split(' ').map(Number), white) >= 4.4, `${k} ${v}`);
    for (const [hue, shades] of Object.entries(config.theme.extend.textColor)) for (const [shade, value] of Object.entries(shades)) assert.equal(value, `rgb(var(--t-${hue}-${shade}) / <alpha-value>)`);
  });

  it('no color that only works on the dark ground comes back into the CRM', () => {
    const OWN = /^src\/pages\/(Login|AcceptInvitation|LandingPage)\.jsx$|^src\/pages\/landing\//;
    const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.jsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const bad = [];
    for (const f of walk('src')) {
      if (OWN.test(f)) continue;
      const s = read(f);
      for (const re of [
        /\[color-scheme:dark\]/, // native pickers take the scheme from the theme
        /(?:bg|border|ring)-\[#(?:[0-3][0-9a-f]){3}\]/i, // near-black grounds and lines
        /(?:stroke|fill|stopColor)="#(?:23252a|34343a|62666d|8a8f98|1c1d1f|08090a)"/i, // chart parts drawn for the dark ground
        /^(?!.*hover:bg-(?:primary|blue|red|emerald)).*hover:text-white(?![/\w-])/m, // white text on hover with no solid fill under it
      ]) {
        const m = re.exec(s);
        if (m) bad.push(`${f}: ${m[0].trim().slice(0, 120)}`);
      }
    }
    assert.deepEqual(bad, []);
  });
});
