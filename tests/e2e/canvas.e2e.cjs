/**
 * Browser test of the workflow canvas with REAL mouse / keyboard / wheel events (puppeteer).
 * Not part of `npm test` (needs a browser). Start `npx vite --port 5199`, then run:  node tests/e2e/canvas.e2e.cjs
 * and the harness page tests/e2e/harness (served by the same dev server). Exits non-zero on the first failed check.
 */
const puppeteer = require(process.env.PUPPETEER_PATH || 'puppeteer');
const URL = process.env.CANVAS_URL || 'http://localhost:5199/tests/e2e/harness/index.html';

let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + extra}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox'], headless: 'new', executablePath: process.env.CHROME_PATH });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport({ width: 1300, height: 900 });

  const names = () => page.evaluate(() => window.__wf.steps.map((s) => s.name || s.kind));
  const innerNames = (slot) => page.evaluate((slot) => { const i = window.__wf.steps.find((s) => s.kind === 'if_else'); return (slot === 'else' ? i.else_steps : i.branches[0].steps).map((s) => s.name || s.kind); }, slot);
  const view = async () => { await sleep(80); return page.evaluate(() => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/.exec(document.querySelector('[data-testid=canvas-content]').style.transform); return { x: +m[1], y: +m[2], k: +m[3] }; }); };
  const rect = async (sel) => page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, l: r.left, t: r.top, w: r.width, h: r.height }; }, sel);
  const card = (label) => `[data-node-id]:has(button)`; // placeholder
  const cardByText = async (text) => page.evaluate((text) => { const el = [...document.querySelectorAll('[data-node-id]')].find((e) => (e.querySelector('.font-semibold')?.textContent || '').trim() === text); const r = el.getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2, id: el.dataset.nodeId }; }, text);
  const connector = async (parent, slot, index) => page.evaluate((p, s, i) => { const el = document.querySelector(`[data-drop-parent="${p}"][data-drop-slot="${s}"][data-drop-index="${i}"]`); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, parent, slot, index);
  const dragTo = async (from, to, { hold = false } = {}) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y + 12, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 14 });
    await sleep(60);
    if (!hold) await page.mouse.up();
  };

  await page.goto(URL, { waitUntil: 'networkidle0' });
  await sleep(400);

  // ---- layout
  let v = await view();
  check('opens at 100% zoom', Math.abs(v.k - 1) < 0.01, JSON.stringify(v));
  const box = await rect('[data-testid=canvas-content]');
  check('the workflow opens horizontally centred in the viewport', Math.abs(box.x - 650) < 40, `centre x=${box.x}`);

  // ---- click selects, clicking background clears
  const a = await cardByText('A');
  await page.mouse.click(a.x, a.y);
  check('clicking a step selects it (and is not mistaken for a drag)', (await page.evaluate(() => window.__sel?.id)) === a.id);
  await page.mouse.click(1100, 700);
  check('clicking empty canvas deselects', (await page.evaluate(() => window.__sel)) === null);

  // ---- pan by dragging the background
  v = await view();
  await page.mouse.move(1100, 600); await page.mouse.down(); await page.mouse.move(1000, 540, { steps: 6 }); await page.mouse.up();
  let v2 = await view();
  check('dragging the background pans the canvas', Math.abs(v2.x - (v.x - 100)) < 3 && Math.abs(v2.y - (v.y - 60)) < 3, `${JSON.stringify(v)} -> ${JSON.stringify(v2)}`);
  await page.mouse.click(a.x + (v2.x - v.x), a.y + (v2.y - v.y)); // select A again at its new on-screen position
  const selBefore = await page.evaluate(() => window.__sel?.id);
  await page.mouse.move(1150, 650); await page.mouse.down(); await page.mouse.move(1100, 620, { steps: 4 }); await page.mouse.up();
  check('a background drag (pan) does not deselect the selected step', selBefore && (await page.evaluate(() => window.__sel?.id)) === selBefore);
  await page.mouse.click(1150, 650);

  // ---- wheel pans, ctrl+wheel zooms toward the cursor
  v = await view();
  await page.mouse.move(700, 400); await page.mouse.wheel({ deltaY: 120 });
  await sleep(50);
  v2 = await view();
  check('mouse wheel pans vertically', Math.abs(v2.y - (v.y - 120)) < 2 && v2.k === v.k, `${JSON.stringify(v)} -> ${JSON.stringify(v2)}`);

  await page.keyboard.press('1'); await sleep(300); // fit, then measure a fixed screen point
  const before = await rect('[data-trigger-id]');
  const zk = await view();
  await page.keyboard.down('Control');
  await page.mouse.move(before.x, before.y); await page.mouse.wheel({ deltaY: -300 });
  await page.keyboard.up('Control');
  await sleep(60);
  const after = await rect('[data-trigger-id]');
  const zk2 = await view();
  check('ctrl + wheel zooms in', zk2.k > zk.k * 1.3, `${zk.k} -> ${zk2.k}`);
  check('zoom keeps the point under the cursor fixed', Math.abs(after.x - before.x) < 4 && Math.abs(after.y - before.y) < 4, `${before.x},${before.y} -> ${after.x},${after.y}`);

  // ---- clamps + buttons + keys
  for (let i = 0; i < 12; i++) { await page.keyboard.down('Control'); await page.mouse.wheel({ deltaY: -400 }); await page.keyboard.up('Control'); }
  check('zoom is capped at 200%', (await view()).k <= 2.0001);
  for (let i = 0; i < 25; i++) { await page.keyboard.down('Control'); await page.mouse.wheel({ deltaY: 400 }); await page.keyboard.up('Control'); }
  check('zoom is floored at 25%', (await view()).k >= 0.2499);
  await page.keyboard.press('0'); await sleep(300);
  check('"0" resets to 100%', Math.abs((await view()).k - 1) < 0.01);
  await page.click('[aria-label^="Zoom in"]'); await sleep(250);
  check('zoom-in button', (await view()).k > 1.2);
  await page.click('[aria-label^="Zoom out"]'); await page.click('[aria-label^="Zoom out"]'); await sleep(250);
  check('zoom-out button', (await view()).k < 1);
  await page.keyboard.press('1'); await sleep(300);
  v = await view();
  const trig = await rect('[data-trigger-id]');
  const last = await page.evaluate(() => { const els = [...document.querySelectorAll('[data-node-id]')]; const r = els[els.length - 1].getBoundingClientRect(); return { b: r.bottom }; });
  check('fit shows the whole workflow (top and bottom on screen)', trig.t >= 0 && last.b <= 900, `top=${trig.t} bottom=${last.b} k=${v.k}`);
  await page.keyboard.press('0'); await sleep(300);

  // ---- drag a step to reorder
  await page.keyboard.press('1'); await sleep(300);
  let A = await cardByText('A'), tgt = await connector('', 'root', 3); // between C and the If/Else
  await dragTo(A, tgt, { hold: true });
  check('while dragging, a ghost follows the pointer', await page.$('[data-testid=drag-ghost]') !== null);
  check('while dragging, the nearest valid "+" shows "Drop here"', (await page.evaluate(() => document.body.textContent.includes('Drop here'))) === true);
  await page.mouse.up(); await sleep(100);
  check('drag A to after C reorders the workflow', JSON.stringify(await names()) === JSON.stringify(['B', 'C', 'A', 'Branch?', 'D']), JSON.stringify(await names()));
  check('dropping a drag does not open the Add panel or select anything by accident', (await page.evaluate(() => window.__sel)) === null && (await page.evaluate(() => document.body.textContent.includes('Add action'))) === false);

  // ---- drag into a branch
  let D = await cardByText('D');
  tgt = await connector(await page.evaluate(() => window.__wf.steps.find((s) => s.kind === 'if_else').id), 'else', 0);
  await dragTo(D, tgt);
  await sleep(100);
  check('drag into the Else branch', JSON.stringify(await innerNames('else')) === JSON.stringify(['D']) && !(await names()).includes('D'), JSON.stringify(await names()));
  const yesId = await page.evaluate(() => { const i = window.__wf.steps.find((s) => s.kind === 'if_else'); return [i.id, i.branches[0].id]; });
  let Bc = await cardByText('B');
  tgt = await connector(yesId[0], yesId[1], 0);
  await dragTo(Bc, tgt);
  await sleep(100);
  check('drag into the first branch', JSON.stringify(await innerNames('yes')) === JSON.stringify(['B']), JSON.stringify(await innerNames('yes')));
  // and back out
  Bc = await cardByText('B');
  tgt = await connector('', 'root', 0);
  await dragTo(Bc, tgt);
  await sleep(100);
  check('drag back out of a branch to the top', (await names())[0] === 'B' && (await innerNames('yes')).length === 0, JSON.stringify(await names()));

  // ---- invalid: cannot drop an If/Else into itself
  const ifCard = await cardByText('Branch?');
  const before2 = JSON.stringify(await page.evaluate(() => window.__wf.steps));
  await dragTo(ifCard, await connector(yesId[0], yesId[1], 0), { hold: true });
  const hint = await page.evaluate(() => document.body.textContent.includes('Drop here'));
  await page.mouse.up(); await sleep(100);
  check('an If/Else cannot be dropped into its own branch', JSON.stringify(await page.evaluate(() => window.__wf.steps)) === before2 && hint === false);

  // ---- Escape cancels a drag
  const C = await cardByText('C');
  await dragTo(C, await connector('', 'root', 0), { hold: true });
  await page.keyboard.press('Escape'); await page.mouse.up(); await sleep(80);
  check('Escape cancels the drag - nothing moves', JSON.stringify(await names()) === JSON.stringify(['B', 'C', 'A', 'Branch?']), JSON.stringify(await names()));
  check('the ghost disappears after a drop / cancel', (await page.$('[data-testid=drag-ghost]')) === null);

  // ---- dragging in empty space (no target) changes nothing
  const A2 = await cardByText('A');
  await dragTo(A2, { x: 1200, y: 800 });
  check('releasing away from any "+" leaves the workflow unchanged', JSON.stringify(await names()) === JSON.stringify(['B', 'C', 'A', 'Branch?']));

  // ---- palette drag: open the Add panel (click +), drag an action onto the canvas
  await page.keyboard.press('1'); await sleep(300);
  const plus = await connector('', 'root', 1);
  await page.mouse.click(plus.x, plus.y); await sleep(250);
  check('clicking a "+" opens the Add action panel', (await page.evaluate(() => document.body.textContent.includes('Add action'))) === true);
  await page.evaluate(() => window.__surface.current.fit()); await sleep(300); // canvas narrowed by the panel: refit
  const item = await page.evaluate(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.includes('Send SMS')); const r = b.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; });
  const vBefore = await view();
  const tgtPalette = await connector('', 'root', 3);
  await dragTo(item, tgtPalette, { hold: true });
  const tgtLive = await connector('', 'root', 3);
  check('dragging in from the side panel does not scroll the canvas away from the drop targets', Math.abs(tgtLive.x - tgtPalette.x) < 4 && Math.abs(tgtLive.y - tgtPalette.y) < 4 && Math.abs((await view()).x - vBefore.x) < 3, `${JSON.stringify(tgtPalette)} -> ${JSON.stringify(tgtLive)}`);
  await page.mouse.up();
  await sleep(150);
  check('dragging an action from the panel creates it where dropped', JSON.stringify(await names()) === JSON.stringify(['B', 'C', 'A', 'NEW-send_sms', 'Branch?']), JSON.stringify(await names()));
  check('the panel closes after a drop', (await page.evaluate(() => document.body.textContent.includes('Add action'))) === false);

  // ---- clicking a palette item still adds it at the clicked "+"
  const plus2 = await connector('', 'root', 0);
  await page.mouse.click(plus2.x, plus2.y); await sleep(250);
  const item2 = await page.evaluate(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.includes('Add tag')); const r = b.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; });
  await page.mouse.click(item2.x, item2.y); await sleep(150);
  check('clicking a palette item still adds it at the chosen "+"', (await names())[0] === 'CLICK-add_tag', JSON.stringify(await names()));

  // ---- Space + drag pans even over a step, and does not move the step
  await page.keyboard.press('1'); await sleep(300);
  const onStep = await cardByText('NEW-send_sms');
  const orderBefore = JSON.stringify(await names());
  v = await view();
  await page.keyboard.down('Space');
  await page.mouse.move(onStep.x, onStep.y); await page.mouse.down(); await page.mouse.move(onStep.x + 80, onStep.y + 50, { steps: 6 }); await page.mouse.up();
  await page.keyboard.up('Space');
  v2 = await view();
  check('Space + drag over a step pans the canvas', Math.abs(v2.x - (v.x + 80)) < 3 && Math.abs(v2.y - (v.y + 50)) < 3, `${JSON.stringify(v)} -> ${JSON.stringify(v2)}`);
  check('...and does not move the step', JSON.stringify(await names()) === orderBefore);

  // ---- minimap
  await page.keyboard.press('0'); await sleep(300);
  const mm = await rect('[aria-label^="Workflow minimap"]');
  v = await view();
  await page.mouse.click(mm.l + mm.w - 14, mm.t + mm.h - 10); await sleep(100);
  v2 = await view();
  check('clicking the minimap moves the canvas', Math.abs(v2.x - v.x) + Math.abs(v2.y - v.y) > 20, `${JSON.stringify(v)} -> ${JSON.stringify(v2)}`);
  await page.click('[aria-label="Hide minimap"]'); await sleep(50);
  check('minimap can be hidden', (await page.$('[aria-label^="Workflow minimap"]')) === null);

  // ---- panning cannot lose the workflow
  await page.keyboard.press('1'); await sleep(300);
  await page.mouse.move(1100, 600); await page.mouse.down(); await page.mouse.move(-3000, -3000, { steps: 4 }); await page.mouse.up();
  const lost = await page.evaluate(() => { const r = document.querySelector('[data-testid=canvas-content]').getBoundingClientRect(); return { right: r.right, bottom: r.bottom }; });
  check('the workflow can never be panned completely off screen', lost.right > 100 && lost.bottom > 100, JSON.stringify(lost));

  check('no page errors', errors.length === 0, errors.join(' | '));

  // ---- long workflow: auto-pan while dragging near the bottom edge
  await page.goto(URL + '?v=long', { waitUntil: 'networkidle0' });
  await sleep(400);
  await page.keyboard.press('0'); await sleep(300);
  const L1 = await cardByText('L1');
  v = await view();
  await page.mouse.move(L1.x, L1.y); await page.mouse.down(); await page.mouse.move(L1.x + 10, L1.y + 20, { steps: 3 });
  await page.mouse.move(L1.x + 10, 890, { steps: 8 });
  await sleep(700);
  v2 = await view();
  check('dragging near the bottom edge scrolls the canvas by itself', v2.y < v.y - 100, `${v.y} -> ${v2.y}`);
  await page.mouse.up();

  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall canvas checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
