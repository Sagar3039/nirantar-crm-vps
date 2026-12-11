#!/usr/bin/env node
/**
 * Writes the brand files from src/lib/brand.js: the SVG mark and wordmark, then the share images (headless Chromium,
 * Playwright, a dev dependency):
 *
 *   public/favicon.svg, public/brand/inasuitcase-mark.svg   the suitcase mark (32 x 32)
 *   public/brand/inasuitcase-wordmark.svg                   mark + name; the name follows the light / dark scheme
 *   public/og/nirantar-og.png    1200 x 630 Open Graph / Twitter card (seo.js DEFAULT_OG_IMAGE)
 *   public/og/nirantar-logo.png  512 x 512 logo for schema.org Organization (seo.js organizationLd)
 *
 * The file names are kept so links already shared keep working. Re-run after changing the brand:
 *
 *   node scripts/generate-og-images.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { BRAND, BRAND_MARK_PATHS, brandMarkSvg } from "../src/lib/brand.js";
import { MARKETING_META } from "../src/pages/landing/meta.js";

// The lowest price, read from the pricing page's own title so the picture cannot fall behind it.
const fromPrice = MARKETING_META["/pricing"].title.match(/from \$\d+ a month/i)?.[0];
if (!fromPrice) throw new Error("no \"from $N a month\" in the pricing page title");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const font = pathToFileURL(path.join(root, "src/assets/fonts/manrope-latin.woff2")).href;
const base = `@font-face{font-family:Manrope;font-weight:400 700;src:url('${font}') format('woff2')}
*{margin:0;box-sizing:border-box}html,body{background:#08090a;color:#f7f8f8;font-family:Manrope,system-ui,sans-serif}`;

const og = `<!doctype html><meta charset="utf-8"><style>${base}
body{width:1200px;height:630px;position:relative;overflow:hidden;padding:72px 80px}
.glow{position:absolute;right:-180px;top:-200px;width:720px;height:720px;border-radius:50%;background:radial-gradient(closest-side,rgba(180,83,9,.38),rgba(180,83,9,0))}
.lock{display:flex;align-items:center;gap:18px;font-size:34px;font-weight:600;letter-spacing:-.02em;position:relative}
h1{margin-top:64px;font-size:76px;line-height:1.04;font-weight:600;letter-spacing:-.04em;max-width:960px;position:relative}
h1 em{font-style:normal;color:${BRAND.colors.textOnDark}}
p{margin-top:24px;font-size:30px;line-height:1.4;color:#a3a8b1;max-width:900px;position:relative}
.pills{display:flex;gap:14px;margin-top:44px;position:relative}.pills span{border:1px solid #2a2c31;background:#0f1011;border-radius:999px;padding:14px 22px;font-size:22px;font-weight:600}
</style><body><div class="glow"></div>
<div class="lock">${brandMarkSvg({ size: 64 })}<span>${BRAND.name}</span></div>
<h1>Your whole agency, <em>packed in one place</em></h1>
<p>A sub-account per client with contacts, pipelines, calendars and one inbox for SMS, WhatsApp, email and calls.</p>
<div class="pills"><span>14-day free trial</span><span>${fromPrice.replace(/^f/, "F")}</span></div></body>`;

const logo = `<!doctype html><meta charset="utf-8"><style>${base}
body{width:512px;height:512px;display:grid;place-items:center;background:#ffffff}</style><body>${brandMarkSvg({ size: 400 })}</body>`;

const markSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${BRAND_MARK_PATHS}</svg>
`;
const wordmarkSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 196 32" role="img" aria-label="${BRAND.name}">
<style>text{font:600 21px Manrope,system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:-.02em;fill:#08090a}@media (prefers-color-scheme:dark){text{fill:#f7f8f8}}</style>
${BRAND_MARK_PATHS}<text x="40" y="23">${BRAND.name}</text></svg>
`;
fs.mkdirSync(path.join(root, "public", "brand"), { recursive: true });
for (const [file, svg] of [["favicon.svg", markSvg], ["brand/inasuitcase-mark.svg", markSvg], ["brand/inasuitcase-wordmark.svg", wordmarkSvg]]) {
  fs.writeFileSync(path.join(root, "public", file), svg);
  console.log(`public/${file}`);
}

const browser = await chromium.launch();
try {
  for (const [file, html, width, height] of [["og/nirantar-og.png", og, 1200, 630], ["og/nirantar-logo.png", logo, 512, 512]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const tmp = path.join(root, "public", "og", ".render.html");
    fs.writeFileSync(tmp, html);
    await page.goto(pathToFileURL(tmp).href);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(root, "public", file) });
    fs.rmSync(tmp);
    await page.close();
    console.log(`public/${file} (${width}x${height})`);
  }
} finally {
  await browser.close();
}
