/**
 * The product brand (src/lib/brand.js): one name everywhere a user reads it, the copies that cannot import it kept equal
 * (the server's brand.cjs, the help site's SITE, index.html), the suitcase mark files in step, AA contrast for the accent,
 * and no old product name left in what users see (internal identifiers such as localStorage keys stay, see brand.js).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { BRAND, BRAND_MARK_PATHS, brandMarkSvg, brandTitle } from '../src/lib/brand.js';
import { buildManifest } from '../src/lib/pwa/manifest.js';
import { SITE_NAME } from '../src/lib/seo.js';
import { SITE } from '../docs-site/build.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const require = createRequire(import.meta.url);

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe('brand', () => {
  test('one product name, in every copy that cannot import src/lib/brand.js', () => {
    assert.equal(BRAND.name, 'Inasuitcase');
    assert.equal(require('../server/src/lib/brand.cjs').BRAND.name, BRAND.name, 'server/src/lib/brand.cjs');
    assert.equal(SITE.brand, BRAND.name, 'docs-site/build.mjs SITE.brand');
    assert.equal(SITE.name, `${BRAND.name} Help Center`);
    assert.equal(SITE.url, BRAND.urls.docs);
    assert.match(read('index.html'), new RegExp(`<title>${BRAND.name}</title>`));
    assert.equal(SITE_NAME, BRAND.name);
    assert.equal(buildManifest().name, BRAND.name);
    assert.ok(BRAND.shortName.length <= 12, 'launchers cut longer names');
    assert.equal(brandTitle('Pricing'), `Pricing | ${BRAND.name}`);
  });

  test('the mark: favicon, help-site icon and the React / string versions draw the same suitcase', () => {
    const fav = read('public/favicon.svg');
    assert.ok(fav.includes(BRAND_MARK_PATHS), 'public/favicon.svg is built from BRAND_MARK_PATHS (scripts/generate-og-images.mjs)');
    assert.equal(read('docs-site/assets/favicon.svg'), fav);
    assert.equal(read('public/brand/inasuitcase-mark.svg'), fav);
    assert.match(brandMarkSvg({ size: 16 }), /^<svg [^>]*width="16"[^>]*aria-hidden="true">/);
    const jsx = read('src/components/brand/BrandMark.jsx');
    for (const d of BRAND_MARK_PATHS.match(/ (?:d|x|y|cx|cy|r|rx|width|height)="[^"]+"/g)) assert.ok(jsx.includes(d.trim()), `BrandMark.jsx has ${d.trim()}`);
  });

  test('icon files: favicon.ico holds 16, 32 and 48; PNGs at their sizes', () => {
    const ico = fs.readFileSync(path.join(root, 'public/favicon.ico'));
    assert.equal(ico.readUInt16LE(2), 1);
    assert.deepEqual([0, 1, 2].map((i) => ico[6 + 16 * i]), [16, 32, 48]);
    const png = (rel) => { const b = fs.readFileSync(path.join(root, rel)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
    assert.deepEqual(png('public/favicon-48.png'), [48, 48]);
    assert.deepEqual(png('public/apple-touch-icon.png'), [180, 180]);
    assert.deepEqual(png('public/og/nirantar-og.png'), [1200, 630]);
    assert.deepEqual(png('public/og/nirantar-logo.png'), [512, 512]);
  });

  test('accent colours meet WCAG AA', () => {
    const { mark, markInk, textOnLight, textOnDark } = BRAND.colors;
    assert.ok(contrast(markInk, mark) >= 4.5, 'the "i" on the case');
    assert.ok(contrast(mark, '#08090a') >= 3, 'the mark on the dark canvas (graphics: 3:1)');
    assert.ok(contrast(mark, '#ffffff') >= 3, 'the mark on white');
    assert.ok(contrast(textOnLight, '#ffffff') >= 4.5, 'accent text on light');
    assert.ok(contrast(textOnDark, '#08090a') >= 4.5, 'accent text on the dark canvas');
    assert.ok(contrast(textOnDark, '#0f1011') >= 4.5, 'accent text on surface-1');
  });

  test('no old product name where users read it (identifiers excepted)', () => {
    const files = execFileSync('git', ['ls-files', 'src', 'public', 'docs-site', 'index.html', 'server/src', 'deploy/vps/www', 'vite-plugin-seo.js'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((f) => f && /\.(jsx?|mjs|cjs|html|css|md|txt|json|svg)$/.test(f));
    // Identifiers that keep the old name on purpose: Twilio app names found by name, webhook header and User-Agent
    // strings that receivers may filter on (see src/lib/brand.js and server/src/lib/brand.cjs).
    const allowed = /X-Nirantar-Signature|Nirantar-Workflow\/1\.0|Nirantar-AI-Knowledge\/1\.0|NirantarSocialPlanner\/1\.0|"Nirantar CRM( - Browser Dialer)?"|"Nirantar CRM - <(sub-account )?id>"/g;
    const hits = [];
    for (const f of files) {
      const lines = fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => { if (/Nirantar/.test(line.replace(allowed, ''))) hits.push(`${f}:${i + 1}`); });
    }
    assert.deepEqual(hits, []);
  });
});
