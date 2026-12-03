/**
 * Integration test in a REAL browser (Playwright Chromium): the Conversations page on a phone / small tablet (≤ 768px,
 * Conversations.jsx "phone layout"). Mounts the real page (tests/integration/ai-layout/index.html, in-memory Firebase,
 * fake AI API) at 390x844 and 768x1024, and at 1280x720 to check the desktop layout is unchanged:
 *   - one pane at a time: the inbox list first; tapping a conversation opens it with a Back button; Details opens as a
 *     full-width sheet; its close button and the browser's Back walk back (details -> thread -> list);
 *   - no horizontal scroll anywhere (page, composer, AI toolbar, thread header); everything fits in the window;
 *   - tap targets in the list, thread header, composer and Details sheet are at least 40px;
 *   - the AI card (Suggest Replies, the ✦ menu) still opens on top and inside the window;
 *   - desktop (1280x720) still shows the resizable panes and no phone panes.
 * Run: node tests/integration/conversations-phone.integration.mjs   (also part of `npm run test:pages`)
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

const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const fakeApi = async (route) => {
  const req = route.request();
  const url = req.url();
  if (url.endsWith('/v1/accounts/acc1/ai-assist')) return json(route, { configured: true, enabled: true, plan: { included: true }, available: true, settings: { enabled: true } });
  if (url.endsWith('/ai-assist/run')) return json(route, { status: 'ok', result: { suggestions: [{ label: 'Answer', text: 'Yes, Saturday 11:00 is free.' }, { label: 'Ask', text: 'Which time suits you best on Saturday?' }] } });
  return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
};

/* ---- in the page -------------------------------------------------------------------------------------------------- */
const noHScroll = () => {
  const W = window.innerWidth;
  const wide = [...document.querySelectorAll('body *')].filter((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.position === 'fixed' && el.closest('[data-radix-popper-content-wrapper]')) return false;
    // Inside a horizontal scroller (tabs, channel switch) is fine as long as the scroller itself fits.
    let p = el.parentElement;
    while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { const pr = p.getBoundingClientRect(); if (pr.right <= W + 1 && pr.left >= -1) return false; } p = p.parentElement; }
    return r.right > W + 1 || r.left < -1;
  }).slice(0, 5).map((el) => `${el.tagName}.${String(el.className).slice(0, 60)} [${Math.round(el.getBoundingClientRect().left)}..${Math.round(el.getBoundingClientRect().right)}]`);
  return { ok: document.documentElement.scrollWidth <= W + 1 && wide.length === 0, scrollWidth: document.documentElement.scrollWidth, W, wide };
};
// Visible, enabled controls in `root` smaller than 40px (checkboxes are excused: their label row is the target).
const smallTargets = (root) => {
  const scope = document.querySelector(root);
  if (!scope) return ['(no ' + root + ')'];
  return [...scope.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"], select, input:not([type="checkbox"]):not([type="radio"]):not([type="file"]), textarea')]
    .filter((el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && !el.disabled && !el.closest('.sr-only'); })
    .filter((el) => { const r = el.getBoundingClientRect(); return r.height < 39.5 || (el.matches('button, [role="radio"]') && r.width < 39.5); })
    .slice(0, 8)
    .map((el) => `${el.tagName}[${el.getAttribute('aria-label') || el.textContent.trim().slice(0, 20)}] ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`);
};
const probe = (selector) => {
  const el = document.querySelector(selector);
  if (!el) return { found: false };
  const r = el.getBoundingClientRect();
  const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 12, r.top + 12], [r.right - 12, r.bottom - 12]];
  const onTop = pts.every(([x, y]) => { const t = document.elementFromPoint(x, y); return Boolean(t && el.contains(t)); });
  return { found: true, onTop, inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5, rect: [r.left, r.top, r.width, r.height].map(Math.round).join(',') };
};
const pane = () => [...document.querySelectorAll('[data-phone-pane]')].map((e) => e.getAttribute('data-phone-pane')).join('+') || 'none';

// Warm-up
for (let attempt = 1; attempt <= 3; attempt++) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.route(`${API}/**`, fakeApi);
  try {
    await page.goto(`${ORIGIN}/tests/integration/ai-layout/index.html`, { timeout: 180000 });
    await page.waitForSelector('[data-conversation-row]', { timeout: 180000 });
    await context.close();
    break;
  } catch (err) {
    await context.close().catch(() => {});
    if (attempt === 3) check('the test page loads (warm-up)', false, String(err?.message || err).slice(0, 400));
  }
}

const shot = (page, name) => (process.env.AI_LAYOUT_SHOTS ? page.screenshot({ path: `${process.env.AI_LAYOUT_SHOTS}/phone-${name}.png` }) : null);

for (const size of [{ name: '390x844', width: 390, height: 844, mobile: true }, { name: '768x1024', width: 768, height: 1024, mobile: true }]) {
  const tag = `[${size.name}]`;
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.width < 768, hasTouch: true, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e?.message || e).slice(0, 200)));
  await page.route(`${API}/**`, fakeApi);
  try {
    await page.goto(`${ORIGIN}/tests/integration/ai-layout/index.html?details=1`);
    await page.waitForSelector('[data-phone-pane="list"] [data-conversation-row]', { timeout: 60000 });
    await page.waitForTimeout(300);
    await shot(page, `${size.name}-list`);
    check(`${tag} the list comes first, on its own (no resizable panes)`, await page.evaluate(pane) === 'list' && await page.evaluate(() => document.querySelectorAll('[data-panel]').length) === 0, await page.evaluate(pane));
    const h1 = await page.evaluate(noHScroll);
    check(`${tag} list: no horizontal scroll`, h1.ok, JSON.stringify(h1));
    const t1 = await page.evaluate(smallTargets, '[data-phone-pane="list"]');
    check(`${tag} list: tap targets are at least 40px`, t1.length === 0, t1.join(' | '));
    const headerNew = await page.locator('header button[aria-label="New Conversation"]').boundingBox();
    check(`${tag} the page header fits (New Conversation button inside the window, 40px)`, headerNew && headerNew.x + headerNew.width <= size.width && headerNew.height >= 40, JSON.stringify(headerNew));

    // Open a conversation
    await page.locator('[data-conversation-row]').first().click();
    await page.waitForSelector('[data-phone-pane="thread"] [data-testid="ai-conversation-tools"][data-ai-state="ready"]', { timeout: 20000 });
    await page.waitForTimeout(300);
    await shot(page, `${size.name}-thread`);
    check(`${tag} tapping a conversation shows the thread on its own`, await page.evaluate(pane) === 'thread');
    check(`${tag} the thread has a Back button`, await page.locator('button[aria-label="Back to conversations"]').isVisible());
    const h2 = await page.evaluate(noHScroll);
    check(`${tag} thread: no horizontal scroll (header, messages, composer, AI toolbar)`, h2.ok, JSON.stringify(h2));
    const fits = await page.evaluate(() => {
      const W = window.innerWidth; const H = window.innerHeight;
      const box = (s) => document.querySelector(s)?.getBoundingClientRect();
      const c = box('[data-chat-composer]'); const t = box('[data-ai-toolbar]'); const send = [...document.querySelectorAll('[data-chat-composer] button')].find((b) => /Send/.test(b.textContent))?.getBoundingClientRect();
      const comp = document.querySelector('[data-chat-composer]');
      return { composer: c && c.right <= W + 1 && c.bottom <= H + 1, toolbar: t && t.right <= W + 1, send: send && send.right <= W + 1 && send.bottom <= H + 1, overflow: comp.scrollWidth <= comp.clientWidth + 1, messages: box('[data-chat-messages]').height };
    });
    check(`${tag} the composer, its Send button and the AI toolbar fit in the window`, fits.composer && fits.toolbar && fits.send && fits.overflow, JSON.stringify(fits));
    check(`${tag} the messages keep room on screen`, fits.messages >= (size.height > 900 ? 300 : 120), JSON.stringify(fits));
    const t2 = await page.evaluate(smallTargets, '[data-phone-pane="thread"] [data-chat-composer]');
    check(`${tag} composer: tap targets are at least 40px`, t2.length === 0, t2.join(' | '));
    const hdr = await page.evaluate(() => [...document.querySelectorAll('[data-phone-pane="thread"] .h-14 button')].map((b) => { const r = b.getBoundingClientRect(); return r.width >= 39.5 && r.height >= 39.5 ? null : `${b.getAttribute('aria-label') || b.textContent.trim()} ${Math.round(r.width)}x${Math.round(r.height)}`; }).filter(Boolean));
    check(`${tag} thread header: tap targets are at least 40px`, hdr.length === 0, hdr.join(' | '));

    // The AI card on the phone thread
    await page.locator('[data-ai-toolbar] button', { hasText: 'Suggest Replies' }).click();
    await page.waitForSelector('[data-testid="ai-conversation-result"] >> text=Which time suits you best', { timeout: 15000 });
    await page.waitForTimeout(250);
    const p1 = await page.evaluate(probe, '[data-testid="ai-conversation-result"]');
    check(`${tag} Suggest Replies: the card is on top and inside the window`, p1.onTop && p1.inside, JSON.stringify(p1));
    await page.keyboard.press('Escape');
    await page.locator('[data-chat-composer] button[aria-label="AI assist"]').click();
    await page.waitForSelector('[data-ai-card] >> text=Rewrite Tone');
    await page.waitForTimeout(250);
    const p2 = await page.evaluate(probe, '[data-ai-card]');
    check(`${tag} the ✦ menu is on top and inside the window`, p2.onTop && p2.inside, JSON.stringify(p2));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Details as a sheet
    await page.locator('button[aria-label="Show details"]').click();
    await page.waitForSelector('[data-phone-pane="details"] aside[aria-label="Contact details"]', { timeout: 10000 });
    await page.waitForTimeout(600);
    await shot(page, `${size.name}-details`);
    const sheet = await page.locator('[data-phone-pane="details"]').boundingBox();
    check(`${tag} Details opens as a full-width sheet`, sheet && Math.round(sheet.width) === size.width && sheet.x >= -1, JSON.stringify(sheet));
    const h3 = await page.evaluate(noHScroll);
    check(`${tag} details: no horizontal scroll`, h3.ok, JSON.stringify(h3));
    const t3 = await page.evaluate(smallTargets, '[data-phone-pane="details"] aside > div:first-child');
    check(`${tag} details header: tap targets are at least 40px`, t3.length === 0, t3.join(' | '));
    await page.locator('[data-phone-pane="details"] button[aria-label="Close Panel"]').click();
    await page.waitForTimeout(500);
    check(`${tag} closing Details returns to the thread`, await page.evaluate(pane) === 'thread', await page.evaluate(pane));

    // Browser Back: details -> thread -> list
    await page.locator('button[aria-label="Show details"]').click();
    await page.waitForSelector('[data-phone-pane="details"]');
    await page.waitForTimeout(400);
    await page.goBack();
    await page.waitForTimeout(500);
    check(`${tag} the browser's Back closes Details`, await page.evaluate(pane) === 'thread', await page.evaluate(pane));
    await page.goBack();
    await page.waitForTimeout(400);
    check(`${tag} ...and Back again returns to the list`, await page.evaluate(pane) === 'list', await page.evaluate(pane));

    // The Back button
    await page.locator('[data-conversation-row]').nth(1).click();
    await page.waitForSelector('[data-phone-pane="thread"]');
    await page.locator('button[aria-label="Back to conversations"]').click();
    await page.waitForTimeout(300);
    check(`${tag} the Back button returns to the list`, await page.evaluate(pane) === 'list', await page.evaluate(pane));
    check(`${tag} no page errors`, errors.length === 0, errors.join(' | '));
  } catch (err) {
    check(`${tag} ran to the end`, false, String(err?.message || err).slice(0, 900));
    await Promise.resolve(shot(page, `${size.name}-FAIL`)).catch(() => {});
  } finally {
    await context.close().catch(() => {});
  }
}

// Desktop is unchanged
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.route(`${API}/**`, fakeApi);
  await page.goto(`${ORIGIN}/tests/integration/ai-layout/index.html?details=1`);
  await page.waitForSelector('[data-testid="ai-conversation-tools"][data-ai-state="ready"]', { timeout: 60000 });
  const d = await page.evaluate(() => ({ panels: document.querySelectorAll('[data-panel]').length, phone: document.querySelectorAll('[data-phone-pane]').length, back: Boolean(document.querySelector('button[aria-label="Back to conversations"]')), newText: [...document.querySelectorAll('header button')].some((b) => /New Conversation/.test(b.textContent)) }));
  check('[1280x720] desktop keeps the three resizable panes, no phone panes or Back button', d.panels === 3 && d.phone === 0 && !d.back && d.newText, JSON.stringify(d));
  await context.close();
} catch (err) {
  check('[1280x720] desktop ran to the end', false, String(err?.message || err).slice(0, 600));
}

await finish();
