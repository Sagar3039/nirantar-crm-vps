/**
 * Integration test in a REAL browser (Playwright Chromium): the AI card on every kind of screen that has a ✦ AI button
 * (docs/vps/AI_ASSIST.md, "In the page: one AI card, one set of rules"). ai-assist-layout.integration.mjs covers the
 * Conversations page; this suite mounts one real screen per container type (tests/integration/ai-layout/screens.jsx):
 * a page under a sticky header (workflow email step: subject + body), a Radix dialog (bulk SMS), a FormDialog with its
 * <form>, a sheet (task drawer), a rich-text editor (documents text block), the email builder inside the template
 * editor's z-50 overlay, and a window above the AI layer (z 9999, like the dialer). At 1280x720 and 390x844:
 *   - the ✦ card opens on top of its container (elementFromPoint at its centre and corners) and inside the window;
 *   - "Fix Grammar & Spelling" -> "Replace Text" writes into the right field (subject vs body; html paragraphs in the
 *     rich-text editor), the card closes, focus returns to the ✦ button, and the dialog / sheet stays open;
 *   - Ctrl+J in the field opens the card for that field (in the rich-text editor: that editor's ✦ card), on top and in
 *     the window; Esc puts the cursor back and leaves the container open;
 *   - in a FormDialog, Enter in the card's "Other language" box does not submit the dialog's form;
 *   - no page errors.
 * Run: node tests/integration/ai-assist-screens.integration.mjs   (also part of `npm run test:pages`)
 */
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.unref();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const port = await freePort();
const ORIGIN = `http://127.0.0.1:${port}`;
const API = `${ORIGIN}/__fake-vps`;
process.env.VITE_AI_ASSIST = 'on';
process.env.VITE_CRM_API_URL = API;

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), appType: 'mpa', logLevel: 'error', clearScreen: false,
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false, ws: false, fs: { strict: false } },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    { find: /^sonner$/, replacement: here('./sonner-mock.js') },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
await server.listen();

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
let browser;
const finish = async (code) => {
  const fails = results.filter((r) => r[0] === 'FAIL');
  for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 1800)}` : '');
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  await browser?.close().catch(() => {});
  await server.close();
  process.exit(code ?? (fails.length ? 1 : 0));
};

const { chromium } = await import('@playwright/test');
try {
  browser = await chromium.launch();
} catch (err) {
  check('Chromium for Playwright is installed (npx playwright install chromium)', false, String(err?.message || err).slice(0, 300));
  await finish(1);
}

/* ---- the fake VPS AI API ---------------------------------------------------------------------------------------- */
const RESULT = 'We are open on Saturday.';
const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const fakeApi = async (route) => {
  const req = route.request();
  const url = req.url();
  if (url.endsWith('/v1/accounts/acc1/ai-assist')) return json(route, { configured: true, enabled: true, plan: { included: true }, available: true, settings: { enabled: true } });
  if (url.endsWith('/ai-assist/run')) {
    const body = JSON.parse(req.postData() || '{}');
    if (body.stream) {
      const sse = [['start', {}], ['delta', { text: RESULT }], ['done', { text: RESULT }]].map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse });
    }
    return json(route, { status: 'ok', result: { text: RESULT, subjects: [RESULT] } });
  }
  return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
};

/* ---- in the page -------------------------------------------------------------------------------------------------- */
// Inside the window, and elementFromPoint at the centre and 12px in from each corner is inside the card, with page
// chrome over the whole window while it measures (a z-50 and a z-[55] layer), on top of the screen's own layers.
const probe = (selector) => {
  const el = document.querySelector(selector);
  if (!el) return { found: false };
  const chrome = [50, 55].map((z) => { const t = document.createElement('div'); t.style.cssText = `position:fixed;inset:0;z-index:${z};background:transparent`; document.body.appendChild(t); return t; });
  const r = el.getBoundingClientRect();
  const W = window.innerWidth; const H = window.innerHeight;
  const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 12, r.top + 12], [r.right - 12, r.top + 12], [r.left + 12, r.bottom - 12], [r.right - 12, r.bottom - 12]];
  const who = pts.map(([x, y]) => { const t = document.elementFromPoint(x, y); return t && el.contains(t) ? 'card' : t ? `${t.tagName}.${String(t.className).slice(0, 50)}` : 'none'; });
  chrome.forEach((t) => t.remove());
  return {
    found: true, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(','), W, H, who,
    inside: r.left >= 0 && r.top >= 0 && r.right <= W + 0.5 && r.bottom <= H + 0.5 && r.width > 150 && r.height > 60,
    onTop: who.every((w) => w === 'card'),
    z: getComputedStyle(el.parentElement).zIndex,
  };
};
const noHorizontalScroll = () => document.documentElement.scrollWidth <= window.innerWidth + 1;

/* ---- the screens --------------------------------------------------------------------------------------------------- */
// trigger: the ✦ button; field: where its result must land; read: the field's value after "Replace Text";
// container: must still be open afterwards; ctrlJ: "dialog" (the Ctrl+J card) | "menu" (the editor's own ✦ card).
const SCREENS = [
  { name: 'page: workflow email subject', screen: 'page', trigger: '[data-ai-assist-trigger] >> nth=0', field: 'input[aria-label="Subject"]', expect: RESULT, subjectCard: true, ctrlJ: 'dialog' },
  { name: 'page: workflow email body', screen: 'page', trigger: '[data-ai-assist-trigger] >> nth=1', field: 'textarea[aria-label="Email body"]', other: 'input[aria-label="Subject"]', expect: RESULT, ctrlJ: 'dialog' },
  { name: 'dialog: bulk SMS', screen: 'dialog', trigger: '[role="dialog"] [data-ai-assist-trigger]', field: '[role="dialog"] textarea >> nth=0', container: '[role="dialog"]', fill: 'we is open saturday', expect: RESULT, ctrlJ: 'dialog' },
  { name: 'form dialog: invoice notes', screen: 'formdialog', trigger: '[role="dialog"] [data-ai-assist-trigger]', field: 'textarea[aria-label="Notes"]', container: '[role="dialog"]', expect: RESULT, ctrlJ: 'dialog', formSubmit: true },
  { name: 'sheet: task drawer', screen: 'sheet', trigger: '[role="dialog"] [data-ai-assist-trigger]', field: '#task-description', container: '[role="dialog"]', fill: 'we is open saturday', expect: RESULT, ctrlJ: 'dialog' },
  { name: 'rich text: documents text block', screen: 'richtext', trigger: '[data-ai-assist-trigger]', field: '.ql-editor', readHtml: '[data-testid="state"]', expectHtml: `<p>${RESULT}</p>`, ctrlJ: 'menu' },
  { name: 'builder: email builder in the template editor', screen: 'builder', trigger: '[data-ai-assist-trigger]', field: '.fixed textarea >> nth=0', expect: RESULT, ctrlJ: 'dialog' },
  { name: 'window above the AI layer (z 9999)', screen: 'high', trigger: '[data-testid="high-window"] [data-ai-assist-trigger]', field: 'textarea[aria-label="Call notes"]', container: '[data-testid="high-window"]', expect: RESULT, ctrlJ: 'dialog', above: 9999 },
];
const SIZES = [
  { name: '1280x720', width: 1280, height: 720 },
  { name: '390x844', width: 390, height: 844, mobile: true },
];

// Warm-up (Vite transforms everything on the first load).
for (let attempt = 1; attempt <= 3; attempt++) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.route(`${API}/**`, fakeApi);
  try {
    await page.goto(`${ORIGIN}/tests/integration/ai-layout/screens.html?screen=dialog`, { timeout: 180000 });
    await page.waitForSelector('[data-ai-assist-trigger]', { timeout: 180000 });
    await context.close();
    break;
  } catch (err) {
    await context.close().catch(() => {});
    if (attempt === 3) check('the test page loads (warm-up)', false, String(err?.message || err).slice(0, 400));
  }
}

for (const size of SIZES) {
  for (const s of SCREENS.filter((x) => !process.env.AI_SCREENS_ONLY || x.screen === process.env.AI_SCREENS_ONLY)) {
    const tag = `[${size.name}] ${s.name}`;
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: Boolean(size.mobile), hasTouch: Boolean(size.mobile), deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e?.message || e).slice(0, 200)));
    await page.route(`${API}/**`, fakeApi);
    try {
      await page.goto(`${ORIGIN}/tests/integration/ai-layout/screens.html?screen=${s.screen}`);
      await page.waitForSelector(s.trigger.split(' >> ')[0], { timeout: 60000 });
      await page.waitForTimeout(300);
      if (s.fill) await page.locator(s.field).fill(s.fill);
      const otherBefore = s.other ? await page.locator(s.other).inputValue() : null;

      // The ✦ card
      const trigger = page.locator(s.trigger);
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      await page.waitForSelector('[data-ai-card] >> text=Fix Grammar', { timeout: 15000 });
      await page.waitForTimeout(250);
      const p1 = await page.evaluate(probe, '[data-ai-card]');
      if (process.env.AI_LAYOUT_SHOTS) await page.screenshot({ path: `${process.env.AI_LAYOUT_SHOTS}/screens-${size.name}-${s.screen}-${s.field.length}.png` });
      check(`${tag}: the ✦ card is inside the window`, p1.inside, JSON.stringify(p1));
      check(`${tag}: the ✦ card is on top of its container${s.above ? ` (layer ${p1.z} > ${s.above})` : ''}`, p1.onTop && (!s.above || Number(p1.z) > s.above), JSON.stringify(p1));
      if (s.subjectCard) check(`${tag}: the subject card offers subject lines`, await page.locator('[data-ai-card] >> text=Suggest Subject Lines').count() === 1);

      if (s.formSubmit) {
        const other = page.locator('[data-ai-card] input[aria-label="Other language"]');
        await other.fill('Bengali');
        await other.press('Enter');
        await page.waitForSelector('[data-ai-card] >> text=Replace Text', { timeout: 15000 });
        check(`${tag}: Enter in "Other language" does not submit the dialog's form`, await page.evaluate(() => window.__submits) === 0, String(await page.evaluate(() => window.__submits)));
      } else {
        await page.locator('[data-ai-card] button', { hasText: 'Fix Grammar & Spelling' }).click();
      }
      const replace = page.locator('[data-ai-card] button', { hasText: 'Replace Text' });
      await replace.waitFor({ timeout: 15000 });
      await page.waitForFunction(() => { const b = [...document.querySelectorAll('[data-ai-card] button')].find((x) => /Replace Text/.test(x.textContent)); return b && !b.disabled; }, null, { timeout: 15000 });
      await replace.click();
      await page.waitForTimeout(300);
      check(`${tag}: "Replace Text" closes the card`, await page.locator('[data-ai-card]').count() === 0);
      if (s.readHtml) {
        const html = await page.locator(s.readHtml).textContent();
        check(`${tag}: the result lands in the editor as a paragraph`, html === s.expectHtml, html);
        const shown = await page.locator(s.field).innerText();
        check(`${tag}: ...and the editor shows it`, shown.trim() === RESULT, shown);
      } else {
        const v = await page.locator(s.field).inputValue();
        check(`${tag}: the result lands in the right field`, v === s.expect, v);
      }
      if (s.other) check(`${tag}: ...and not in the other field`, await page.locator(s.other).inputValue() === otherBefore);
      check(`${tag}: focus returns to the ✦ button`, await page.evaluate(() => document.activeElement?.hasAttribute('data-ai-assist-trigger')), await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
      if (s.container) check(`${tag}: the container stays open`, await page.locator(s.container).count() >= 1);

      // Ctrl+J in the field
      const field = page.locator(s.field);
      await field.click();
      await field.press('Control+j');
      const cardSel = s.ctrlJ === 'dialog' ? '[data-ai-assist-dialog]' : '[data-ai-card]';
      await page.waitForSelector(cardSel, { timeout: 10000 });
      await page.waitForTimeout(250);
      const p2 = await page.evaluate(probe, cardSel);
      check(`${tag}: Ctrl+J opens the card for this field, inside the window and on top`, p2.inside && p2.onTop && (!s.above || Number(p2.z) > s.above), JSON.stringify(p2));
      if (s.ctrlJ === 'dialog') {
        const hasText = await page.locator(`${cardSel} button`, { hasText: 'Fix Grammar & Spelling' }).isEnabled();
        check(`${tag}: ...it works on this field's text`, hasText);
        if (s.subjectCard) check(`${tag}: ...as a subject line`, await page.locator(`${cardSel} >> text=Suggest Subject Lines`).count() === 1);
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      const back = await page.locator(s.field).evaluate((el) => {
        const a = document.activeElement;
        return { closed: !document.querySelector('[data-ai-card]'), focusBack: Boolean(a && (a === el || el.contains(a))), active: a?.outerHTML.slice(0, 100) };
      });
      check(`${tag}: Esc closes it and the cursor is back in the field`, back.closed && back.focusBack, JSON.stringify(back));
      if (s.container) check(`${tag}: ...the container is still open`, await page.locator(s.container).count() >= 1);
      check(`${tag}: no horizontal scroll`, await page.evaluate(noHorizontalScroll));
      check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    } catch (err) {
      check(`${tag}: ran to the end`, false, String(err?.message || err).slice(0, 900));
      if (process.env.AI_LAYOUT_SHOTS) await page.screenshot({ path: `${process.env.AI_LAYOUT_SHOTS}/screens-FAIL-${size.name}-${s.screen}.png` }).catch(() => {});
    } finally {
      await context.close().catch(() => {});
    }
  }
}

await finish();
