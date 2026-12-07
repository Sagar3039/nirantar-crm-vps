// Run with: node --test tests/shell-topbar-i18n.test.js
// The top-bar buttons (help "?", theme) are named in the person's language: their accessible names and tooltips were
// hard-coded English after the shell was translated (found in Spanish on live, 2026-12-07).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const json = (p) => JSON.parse(read(p));

describe('top bar in the person\'s language', () => {
  it('the help and theme buttons take their names and tooltips from t()', () => {
    const help = read('src/components/help/HelpMenu.jsx');
    assert.doesNotMatch(help, /aria-label="Help"|title="Help"|label: "Help Center"/);
    assert.match(help, /useTranslation\("shell"\)/);
    const theme = read('src/components/theme/ThemeToggle.jsx');
    assert.doesNotMatch(theme, /`Theme: |title="Theme"|THEME_LABELS\[/);
    assert.match(theme, /aria-label=\{label\}/);
    assert.match(theme, /tx\("topbar\.theme\.button", \{ name: nameOf\(theme\) \}\)/);
  });

  it('English reads as before; Spanish has every name, with the same placeholders', () => {
    const en = json('src/i18n/resources/en/shell/topbar.json');
    const es = json('src/i18n/resources/es/shell/topbar.json');
    assert.equal(en.theme.button.replace('{{name}}', en.theme.names.dark), 'Theme: Dark. Change theme');
    assert.equal(en.help.title, 'Help');
    assert.equal(es.theme.button, 'Tema: {{name}}. Cambiar tema');
    assert.equal(es.help.title, 'Ayuda');
    for (const id of ['dark', 'light', 'dark-nav', 'light-nav']) assert.ok(es.theme.names[id], id);
  });
});
