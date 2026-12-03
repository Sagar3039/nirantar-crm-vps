/**
 * Integration test in a REAL browser (Playwright Chromium): where the AI cards of the Conversations page sit. jsdom has
 * no layout, so ai-assist-composer.integration.mjs cannot see whether a card is covered or off-screen; this suite can.
 *
 * Boots a Vite dev server with the in-memory Firebase (tests/integration/ai-layout/: the real Conversations page, the
 * app's CSS, the Ctrl+J provider) and a fake VPS AI API (page.route). At 1280x720, 1480x760, 1920x1080 and a phone
 * (390x844), with the Details panel open and closed:
 *   - Suggest Replies / Analyse (long answer) / the ✦ menu / Ctrl+J: the card is visible, inside the window, and on top
 *     (elementFromPoint at its centre and near its corners is inside it), also over a z-[55] tray and the page header;
 *   - opening it does not move or resize the message list or the composer;
 *   - a long answer scrolls inside the card and its buttons stay in view;
 *   - Esc closes and focus returns to the button; one AI card at a time;
 *   - selecting text inside the card and releasing outside does not close it;
 *   - light theme: the card takes the light surface.
 * Run: node tests/integration/ai-assist-layout.integration.mjs   (also part of `npm run test:pages`)
 * Needs the Chromium of @playwright/test (npx playwright install chromium); without it the suite says so and fails.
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
const LONG = Array.from({ length: 40 }, (_, i) => `Point ${i + 1}: the customer asked about Saturday slots, prices and parking near the salon.`);
const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const fakeApi = async (route) => {
  const req = route.request();
  const url = req.url();
  if (url.endsWith('/v1/accounts/acc1/ai-assist')) return json(route, { configured: true, enabled: true, plan: { included: true }, available: true, settings: { enabled: true } });
  if (url.endsWith('/ai-assist/run')) {
    const body = JSON.parse(req.postData() || '{}');
    if (body.stream) {
      const text = 'Yes, Saturday at 11:00 is free. Shall I book it for you?';
      const sse = [['start', {}], ['delta', { text }], ['done', { text }]].map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: sse });
    }
    if (body.action === 'suggest_replies') return json(route, { status: 'ok', result: { suggestions: [{ label: 'Answer', text: 'Yes, Saturday 11:00 is free.' }, { label: 'Ask', text: 'Which time suits you best on Saturday?' }, { label: 'Book', text: 'Shall I book the 11:00 slot for you and send a reminder the day before?' }] } });
    if (body.action === 'analyze_conversation') return json(route, { status: 'ok', result: { summary: LONG.slice(0, 3).join(' '), customer_intent: 'Book a facial on Saturday', sentiment: 'positive', sentiment_reason: 'Friendly and keen', urgency: 'high', open_questions: LONG.slice(0, 20), next_steps: LONG.slice(20) } });
  }
  return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
};

/* ---- helpers run in the page ------------------------------------------------------------------------------------ */
// Geometry of a card: inside the window, and elementFromPoint at its centre and 12px in from each corner lands in it,
// with page chrome over the whole window while it measures: a z-50 layer (popovers, menus, dialogs) and a z-[55] tray.
const probe = (selector) => {
  const el = document.querySelector(selector);
  if (!el) return { found: false };
  const chrome = [50, 55].map((z) => { const t = document.createElement('div'); t.style.cssText = `position:fixed;inset:0;z-index:${z};background:transparent`; document.body.appendChild(t); return t; });
  const r = el.getBoundingClientRect();
  const W = window.innerWidth; const H = window.innerHeight;
  const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 12, r.top + 12], [r.right - 12, r.top + 12], [r.left + 12, r.bottom - 12], [r.right - 12, r.bottom - 12]];
  const hits = pts.map(([x, y]) => { const t = document.elementFromPoint(x, y); return Boolean(t && el.contains(t)); });
  const who = pts.map(([x, y]) => { const t = document.elementFromPoint(x, y); return t ? `${t.tagName}.${String(t.className).slice(0, 40)}` : 'none'; });
  chrome.forEach((t) => t.remove());
  const style = getComputedStyle(el);
  return {
    found: true, rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
    inside: r.left >= 0 && r.top >= 0 && r.right <= W + 0.5 && r.bottom <= H + 0.5 && r.width > 150 && r.height > 60,
    onTop: hits.every(Boolean), hits, who, W, H, bg: style.backgroundColor, z: style.zIndex || getComputedStyle(el.parentElement).zIndex,
  };
};
const layout = () => {
  const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(',') : 'none'; };
  return { list: box('[data-chat-messages]'), composer: box('[data-chat-composer]'), toolbar: box('[data-testid="ai-conversation-tools"]') };
};

const SIZES = [
  { name: '1280x720', width: 1280, height: 720 },
  { name: '1480x760', width: 1480, height: 760 },
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: 'phone 390x844', width: 390, height: 844, mobile: true },
];
const RESULT = '[data-testid="ai-conversation-result"]';
const ANY_CARD = '[data-ai-card]';

async function openPage({ width, height, mobile }, { details = true, theme = 'dark' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: Boolean(mobile), hasTouch: Boolean(mobile), deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e?.message || e).slice(0, 200)));
  await page.route(`${API}/**`, fakeApi);
  await page.goto(`${ORIGIN}/tests/integration/ai-layout/index.html?details=${details ? 1 : 0}&theme=${theme}`);
  if (mobile) {
    // Phone layout: the list comes first; open the conversation.
    await page.waitForSelector('[data-phone-pane="list"] [data-conversation-row]', { timeout: 60000 });
    await page.locator('[data-conversation-row]').first().click();
  }
  await page.waitForSelector('[data-testid="ai-conversation-tools"][data-ai-state="ready"]', { timeout: 60000 });
  await page.waitForTimeout(300);
  if (process.env.AI_LAYOUT_SHOTS) await page.screenshot({ path: `${process.env.AI_LAYOUT_SHOTS}/${width}x${height}-${details ? 'details' : 'nodetails'}-${theme}.png` });
  return { context, page, errors };
}
const shot = (page, name) => (process.env.AI_LAYOUT_SHOTS ? page.screenshot({ path: `${process.env.AI_LAYOUT_SHOTS}/${name}.png` }) : null);
const tool = (page, label) => page.locator('[data-ai-toolbar] button', { hasText: label });

// Warm-up: the first load makes Vite transform the whole page (and maybe optimise a dependency and reload), which can
// take minutes on a cold cache. Load it until it is ready (up to 3 tries) before anything is measured.
for (let attempt = 1; attempt <= 3; attempt++) {
  const context = await browser.newContext({ viewport: { width: 1480, height: 760 } });
  const page = await context.newPage();
  await page.route(`${API}/**`, fakeApi);
  try {
    await page.goto(`${ORIGIN}/tests/integration/ai-layout/index.html`, { timeout: 180000 });
    await page.waitForSelector('[data-testid="ai-conversation-tools"][data-ai-state="ready"]', { timeout: 180000 });
    await context.close();
    break;
  } catch (err) {
    await context.close().catch(() => {});
    if (attempt === 3) check('the test page loads (warm-up)', false, String(err?.message || err).slice(0, 400));
  }
}

for (const size of SIZES.filter((x) => !process.env.AI_LAYOUT_ONLY || x.name.includes(process.env.AI_LAYOUT_ONLY))) {
  for (const details of size.mobile ? [false] : [true, false]) {
    const tag = `${size.name}, Details ${details ? 'open' : 'closed'}`;
    let ctx;
    try {
      const { context, page, errors } = await openPage(size, { details });
      ctx = context;
      const panels = await page.evaluate(() => (document.querySelector('[data-phone-pane="thread"]') ? 'phone thread' : document.querySelectorAll('[data-panel]').length));
      if (size.mobile) check(`[${tag}] the phone shows the open conversation on its own`, panels === 'phone thread', String(panels));
      else check(`[${tag}] the page shows ${details ? 3 : 2} panes`, panels === (details ? 3 : 2), String(panels));

      const before = await page.evaluate(layout);
      await tool(page, 'Suggest Replies').click();
      await page.waitForSelector(`${RESULT} >> text=Which time suits you best`, { timeout: 15000 });
      await page.waitForTimeout(250);
      const p1 = await page.evaluate(probe, RESULT);
      await shot(page, `${size.name}-${details ? 'details' : 'nodetails'}-suggest`.replace(/ /g, '_'));
      const after = await page.evaluate(layout);
      check(`[${tag}] Suggest Replies: the card is inside the window`, p1.inside, JSON.stringify(p1));
      check(`[${tag}] Suggest Replies: the card is on top (centre and corners), also over z-50 / z-[55] page layers`, p1.onTop, JSON.stringify(p1));
      check(`[${tag}] opening it does not move or resize the message list or the composer`, JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      const escOk = await page.evaluate((sel) => !document.querySelector(sel) && document.activeElement?.getAttribute('data-ai-trigger') === 'replies', RESULT);
      check(`[${tag}] Esc closes it and focus returns to Suggest Replies`, escOk, await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));

      await tool(page, 'Analyse').click();
      await page.waitForSelector(`${RESULT} >> text=Suggested Next Steps`, { timeout: 15000 });
      await page.waitForTimeout(250);
      const p2 = await page.evaluate(probe, RESULT);
      await shot(page, `${size.name}-${details ? 'details' : 'nodetails'}-analyse`.replace(/ /g, '_'));
      const scroll = await page.evaluate((sel) => {
        const card = document.querySelector(sel);
        const body = card.querySelector('.overflow-y-auto');
        const btn = [...card.querySelectorAll('button')].find((b) => /Analyse Again/.test(b.textContent));
        const r = btn.getBoundingClientRect();
        const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { scrolls: body.scrollHeight > body.clientHeight + 4, footerVisible: Boolean(t && btn.contains(t)) };
      }, RESULT);
      check(`[${tag}] a long analysis stays inside the window and on top`, p2.inside && p2.onTop, JSON.stringify(p2));
      check(`[${tag}] ...it scrolls inside the card and its buttons stay in view`, scroll.scrolls && scroll.footerVisible, JSON.stringify(scroll));
      check(`[${tag}] ...and the page did not move`, JSON.stringify(await page.evaluate(layout)) === JSON.stringify(before), JSON.stringify(await page.evaluate(layout)));

      // Select text inside the card and release the mouse outside: the card stays open.
      const para = await page.locator(`${RESULT} p`).first().boundingBox();
      await page.mouse.move(para.x + 4, para.y + para.height / 2);
      await page.mouse.down();
      await page.mouse.move(para.x + para.width - 4, para.y + para.height / 2, { steps: 5 });
      await page.mouse.move(5, size.height - 5, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(150);
      check(`[${tag}] selecting text in the card and releasing outside does not close it`, await page.locator(RESULT).count() === 1);

      // A click outside (the page title) closes it.
      // (on a phone the tall card covers the title: click the page's top-left corner, which the card never covers)
      if (size.mobile) await page.mouse.click(4, 4);
      else await page.locator('h1', { hasText: 'Conversations' }).click();
      await page.waitForTimeout(150);
      check(`[${tag}] a click outside closes the card`, await page.locator(RESULT).count() === 0);

      // The ✦ menu (one card at a time: it replaces the Analyse card).
      await tool(page, 'Analyse').click();
      await page.waitForSelector(RESULT);
      await page.locator('[data-chat-composer] button[aria-label="AI assist"]').click();
      await page.waitForSelector(`${ANY_CARD} >> text=Rewrite Tone`);
      await page.waitForTimeout(250);
      const cards = await page.locator(ANY_CARD).count();
      const p3 = await page.evaluate(probe, ANY_CARD);
      await shot(page, `${size.name}-${details ? 'details' : 'nodetails'}-menu`.replace(/ /g, '_'));
      check(`[${tag}] the AI assist menu replaces the Analyse card (one AI card at a time)`, cards === 1 && await page.locator(RESULT).count() === 0, String(cards));
      check(`[${tag}] the AI assist menu is inside the window and on top`, p3.inside && p3.onTop, JSON.stringify(p3));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      check(`[${tag}] Esc closes the AI assist menu and focus returns to its button`, await page.evaluate(() => !document.querySelector('[data-ai-card]') && document.activeElement?.getAttribute('aria-label') === 'AI assist'));

      // Ctrl+J in the composer.
      const box = page.locator('[data-chat-composer] textarea').first();
      await box.fill('we is open saturday');
      await box.press('Control+j');
      await page.waitForSelector('[data-ai-assist-dialog]');
      await page.waitForTimeout(250);
      const p4 = await page.evaluate(probe, '[data-ai-assist-dialog]');
      await shot(page, `${size.name}-${details ? 'details' : 'nodetails'}-ctrlj`.replace(/ /g, '_'));
      check(`[${tag}] Ctrl+J: the card is inside the window and on top`, p4.inside && p4.onTop, JSON.stringify(p4));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      check(`[${tag}] Esc closes Ctrl+J and the cursor is back in the message box`, await page.evaluate(() => !document.querySelector('[data-ai-card]') && document.activeElement?.tagName === 'TEXTAREA'));
      check(`[${tag}] no page errors`, errors.length === 0, errors.join(' | '));
    } catch (err) {
      check(`[${tag}] ran to the end`, false, String(err?.stack || err).slice(0, 600) + String(err?.message || "").slice(-900));
    } finally {
      await ctx?.close().catch(() => {});
    }
  }
}

/* ---- light theme ------------------------------------------------------------------------------------------------ */
try {
  const { context, page } = await openPage(SIZES[1], { theme: 'light' });
  await tool(page, 'Suggest Replies').click();
  await page.waitForSelector(`${RESULT} >> text=Which time suits you best`, { timeout: 15000 });
  const p = await page.evaluate(probe, RESULT);
  await shot(page, 'light-suggest');
  const lum = (rgb) => { const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) || []).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
  check('[light theme] the card takes the light surface and stays on top', lum(p.bg) > 0.85 && p.onTop && p.inside, JSON.stringify(p));
  await context.close();
} catch (err) {
  check('[light theme] ran to the end', false, String(err?.stack || err).slice(0, 600) + String(err?.message || "").slice(-900));
}

await finish();
