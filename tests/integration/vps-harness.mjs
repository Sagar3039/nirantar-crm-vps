/**
 * Page tests against the REAL VPS API: a page is mounted in jsdom with the sub-account on PostgreSQL
 * (VITE_CRM_API_URL + VITE_PG_ACCOUNTS), and every fetch the page makes to the API is answered by the real Fastify app
 * (server/src/app.js) on a real PostgreSQL (server/test/helpers/pg.js: embedded PostgreSQL 17, or TEST_DATABASE_URL).
 * Nothing is mocked between the page and the database except sign-in (token "tok:u1") and the live stream
 * (EventSource is a stub the test can fire: `stream.emit(accountId, { entity_type, ... })`).
 * E-mail / SMS: the calendars module gets fake providers (`sent.email`, `sent.sms`); nothing real is ever sent.
 *
 *   const t = await startVpsPage({ path: '/account/acc1/contacts' });
 *   await t.api('POST', '/v1/accounts/acc1/contacts', { first_name: 'A' });     // seed through the API (as u1)
 *   t.mount(element) ... t.check(name, ok, detail) ... await t.finish();         // prints PASS / FAIL, exits
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ACCOUNT = 'acc1';
export const UID = 'u1';

export async function startVpsPage({ path = `/account/${ACCOUNT}/dashboard`, quietErrors = [], config: extraConfig = {}, realAuth = false, aliases = [] } = {}) {
  const API = 'http://api.test';
  process.env.VITE_CRM_API_URL = API;
  process.env.VITE_PG_ACCOUNTS = ACCOUNT;
  process.env.BILLING_METERING ??= 'off';

  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: `http://localhost${path}`, pretendToBeVisual: true });
  const w = dom.window;
  for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
  globalThis.localStorage = w.localStorage;
  globalThis.sessionStorage = w.sessionStorage;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  globalThis.matchMedia ??= w.matchMedia;
  class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
  w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
  w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
  w.requestAnimationFrame ??= (cb) => setTimeout(cb, 0); globalThis.requestAnimationFrame ??= w.requestAnimationFrame;
  const errors = [];
  console.error = (...a) => { const m = String(a[0]); if (!quietErrors.some((q) => (q instanceof RegExp ? q.test(m) : m.includes(q)))) errors.push(m.slice(0, 300)); };
  console.warn = () => {};
  process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 200)}`); });

  // ---- the real API on a real PostgreSQL ----
  const serverDir = new URL('../../server/', import.meta.url);
  const imp = (p) => import(pathToFileURL(fileURLToPath(new URL(p, serverDir))).href);
  const { startPg } = await imp('test/helpers/pg.js');
  const { fakeIdentity, USERS, SUBS } = await imp('test/helpers/fixtures.js');
  const tenancy = await imp('src/repo/tenancy.js');
  const { buildApp } = await imp('src/app.js');
  const { calendarsConfig } = await imp('src/calendars/config.js');
  const { createJobRunner } = await imp('src/jobs/runner.js');
  const db = await startPg({ utf8: true });
  const profile = { status: 'active', role: 'agency_owner', agency_id: 'ag1', email: 'owner@example.com', full_name: 'Test Owner' };
  USERS[UID] = profile;
  // a viewer of the sub-account: may read, may not change opportunities
  USERS.viewer1 = { status: 'active', role: 'staff', agency_id: 'ag1', assigned_subaccounts: [ACCOUNT], subaccount_access: { [ACCOUNT]: { role: 'viewer' } }, email: 'viewer@example.com' };
  USERS.teammate = { status: 'active', role: 'staff', agency_id: 'ag1', assigned_subaccounts: [ACCOUNT], email: 'mate@example.com', full_name: 'Team Mate' };
  SUBS[ACCOUNT] = { id: ACCOUNT, agency_id: 'ag1', owner_uid: UID, name: 'Test Account', timezone: 'UTC', country: 'IN' };
  await tenancy.upsertAgencyDoc(db.pool, 'ag1', { name: 'Agency', status: 'active', owner_uid: UID, owner_email: 'owner@example.com' });
  await tenancy.upsertSubAccountDoc(db.pool, ACCOUNT, { ...SUBS[ACCOUNT], name: 'Test Account', timezone: 'UTC', country: 'IN' });
  await tenancy.upsertUserDoc(db.pool, UID, profile);
  await tenancy.upsertUserDoc(db.pool, 'teammate', USERS.teammate);
  await tenancy.upsertUserDoc(db.pool, 'viewer1', USERS.viewer1);
  await tenancy.upsertPlatformSetting(db.pool, 'platform_config', { maintenanceMode: false });
  await db.pool.query("INSERT INTO backend_config (id, pg_accounts) VALUES ('default', $1) ON CONFLICT (id) DO UPDATE SET pg_accounts = EXCLUDED.pg_accounts", [[ACCOUNT]]).catch(() => {});
  const sent = { email: [], sms: [] };
  const calendarServices = {
    email: { idempotent: true, async send(m) { sent.email.push(m); return { id: `e${sent.email.length}`, provider: 'fake' }; } },
    sms: { idempotent: true, async send(m) { sent.sms.push(m); return { id: `s${sent.sms.length}`, status: 'sent' }; } },
  };
  const calendars = calendarsConfig({ APPOINTMENT_LINK_SECRET: 'test-link-secret-0123456789', APP_ORIGIN: 'http://localhost', CALENDAR_REMINDERS_ACCOUNTS: '*', CREDENTIALS_KEY: 'ab'.repeat(32), PUBLIC_API_URL: API });
  const app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: 'page-test', corsOrigins: [], calendarServices, calendars, ...extraConfig } }); // extraConfig: fake Twilio / e-mail transport etc. per test
  await app.ready();
  // server jobs (bulk actions, imports, stage moves): drained when the test says so, as the worker would
  const runner = createJobRunner({ pool: db.pool, chunkSize: 50, leaseMs: 30000 });
  const jobs = { async drain() { let n = 0; for (let k; (k = await runner.runOnce()) > 0;) n += k; return n; } };
  const requests = [];
  globalThis.fetch = w.fetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    if (!url.startsWith(API)) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    requests.push({ method, path: u.pathname, query: u.search });
    const headers = {};
    for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = v;
    const r = await app.inject({ method, url: u.pathname + u.search, headers, ...(init.body !== undefined && init.body !== null ? { payload: init.body } : {}) });
    return { ok: r.statusCode < 400, status: r.statusCode, headers: { get: (k) => r.headers[k.toLowerCase()] || null }, json: async () => JSON.parse(r.body || '{}'), text: async () => r.body };
  };
  // The live stream: a stub the test fires (the page re-reads through the API, as with the real stream).
  const streams = [];
  class FakeEventSource {
    constructor(url) { this.url = url; this.listeners = {}; streams.push(this); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    close() { this.closed = true; }
  }
  globalThis.EventSource = w.EventSource = FakeEventSource;
  const stream = {
    emit(payload) { for (const s of streams) if (!s.closed) for (const fn of s.listeners.change || []) fn({ data: JSON.stringify(payload), lastEventId: String(Date.now()) }); },
  };
  /** Calls the API as the signed-in person (seed data, read back what the page wrote). */
  const api = async (method, url, body, uid = UID) => {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer tok:${uid}` }, ...(body !== undefined ? { payload: body } : {}) });
    if (r.statusCode >= 400) throw new Error(`${method} ${url} -> ${r.statusCode} ${r.body.slice(0, 300)}`);
    return JSON.parse(r.body || '{}');
  };

  // ---- the page (vite SSR modules, firebase / sonner / auth stand-ins) ----
  const here = (f) => fileURLToPath(new URL(f, import.meta.url));
  const FIREBASE = here('./firebase-mock.js');
  const SONNER = here('./sonner-mock.js');
  const { createServer } = await import('vite');
  const server = await createServer({
    root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: [] },
    define: { 'import.meta.env.VITE_CRM_API_URL': JSON.stringify(API), 'import.meta.env.VITE_PG_ACCOUNTS': JSON.stringify(ACCOUNT) },
    resolve: { alias: [
      ...aliases, // a test's own stand-ins: [{ find, replacement }]
      // realAuth: the real AuthContext over a fake firebase/auth that really signs in (firebase-auth-fake.js)
      ...(realAuth ? [{ find: /^firebase\/auth$/, replacement: here('./firebase-auth-fake.js') }] : []),
      ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
      { find: /^sonner$/, replacement: SONNER },
      { find: /^canvas-confetti$/, replacement: 'data:text/javascript,export default () => {}' },
      ...(realAuth ? [] : [{ find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') }]),
    ] },
  });
  const React = (await import('react')).default;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const mock = await server.ssrLoadModule(FIREBASE);
  const { toasts } = await server.ssrLoadModule(SONNER);
  const firebase = await server.ssrLoadModule('/src/lib/firebase.js');
  // the signed-in person's ID token (the API's fake identity reads "tok:<uid>")
  // the signed-in person's ID token (the API's fake identity reads "tok:<uid>"); signInAs() swaps the person the API sees
  let signedIn = UID;
  const signIn = (a) => { if (a && a.currentUser) a.currentUser.getIdToken = async () => `tok:${signedIn}`; };
  signIn(firebase.auth);
  const signInAs = (uid) => { signedIn = uid; };
  const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
  if (backendEnv.VITE_CONTACTS_BACKEND !== 'postgres') throw new Error(`the page is not on the VPS: ${JSON.stringify({ api: backendEnv.VITE_CRM_API_URL, b: backendEnv.VITE_CONTACTS_BACKEND })}`);

  const results = [];
  const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 600)]);
  const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
  const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
  const openMenu = async (el) => { await act(async () => { el.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, button: 0 })); }); await settle(4); };
  const menuItem = (label) => [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === label);
  const click = async (el) => { if (!el) { results.push(['FAIL', 'click: element not found', String(new Error().stack).split(/\n/)[2]]); return; } await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
  const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
  const typeInto = async (el, value) => {
    await act(async () => {
      const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new w.Event('input', { bubbles: true }));
      el.dispatchEvent(new w.Event('change', { bubbles: true }));
    });
    await settle(3);
  };
  const waitFor = async (fn, { tries = 60 } = {}) => { for (let i = 0; i < tries; i++) { if (await fn()) return true; await settle(2); } return false; };
  let root = null;
  const mount = async (element) => {
    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(element); });
    await settle(15);
  };
  const unmount = async () => { try { await act(async () => { root?.unmount(); }); } catch { /* gone */ } root = null; document.body.innerHTML = '<div id="root"></div>'; };
  const finish = async () => {
    try { await act(async () => { root?.unmount(); }); } catch { /* already gone */ }
    for (const [s, n, d] of results) console.log(`${s}  ${n}${d ? `\n      ${d}` : ''}`);
    const bad = results.filter((r) => r[0] === 'FAIL').length;
    if (errors.length) console.log(`console errors:\n  ${errors.slice(0, 10).join('\n  ')}`);
    console.log(`\n${results.length - bad}/${results.length} passed`);
    await server.close();
    await app.close();
    await db.stop();
    process.exit(bad || errors.length ? 1 : 0);
  };
  return { imp, w, React, h: React.createElement, act, server, mock, signInAs, toasts, db, app, api, sent, requests, stream, jobs, openMenu, menuItem, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, finish, errors, ACCOUNT, UID };
}
