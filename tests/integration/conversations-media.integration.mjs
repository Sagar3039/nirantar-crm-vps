/**
 * Media in Conversations, on the REAL ConversationBubble in jsdom (Firebase SDK faked by firebase-mock.js, the VPS API
 * by a fake fetch): what senders send (pictures, videos, voice notes, files) and voicemail.
 *   - a stored picture: thumbnail from the CRM file store, full size in a lightbox
 *   - a video: a player; a voice note: an audio player (AMR: a download, browsers can't play it); a PDF: a download
 *   - media still on Twilio: never put in a tag (the browser can't open it); the server is asked to copy it
 *     (POST .../messages/:id/media/fetch) and the copy is shown; a failed copy says "Not available"
 *   - voicemail: the player asks the audio link of the conversation's own sub-account (it used to need the
 *     Recordings page to have been opened first)
 *
 * Part of `npm run test:pages`. Run from the project root: node tests/integration/conversations-media.integration.mjs
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/conversations', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.ResizeObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
w.HTMLMediaElement.prototype.play = function play() { return Promise.resolve(); };
w.HTMLMediaElement.prototype.pause = () => {};
w.HTMLMediaElement.prototype.load = () => {};
URL.createObjectURL = () => 'blob:recording-audio';
URL.revokeObjectURL = () => {};
console.warn = () => {};

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const MOCK = here('./firebase-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })),
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Routes, Route } = await import('react-router-dom');
(await server.ssrLoadModule('/src/lib/firebase.js')).auth.currentUser.getIdToken = async () => 'test-id-token';
const { default: ConversationBubble } = await server.ssrLoadModule('/src/components/conversations/ConversationBubble.jsx');
console.log('modules loaded');
const h = React.createElement;

/* ---- fake VPS API ------------------------------------------------------------------------------------------------ */

const TW = (me) => `https://api.twilio.com/2010-04-01/Accounts/AC${'1'.repeat(32)}/Messages/MM${'2'.repeat(32)}/Media/${me}`;
const FILE = (name) => `/api/v1/files/accounts/acc1/conversations/inbound/mms/MM1/1_abc_${name}`;
const requests = [];
const copies = {}; // message id -> attachments the server answers
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url), 'http://localhost');
  requests.push({ method: init.method || 'GET', path: u.pathname, auth: init.headers?.authorization || init.headers?.Authorization || null });
  let m;
  if ((m = u.pathname.match(/^\/v1\/accounts\/([^/]+)\/messages\/([^/]+)\/media\/fetch$/))) {
    return json({ attachments: copies[m[2]] || [], stored: (copies[m[2]] || []).filter((a) => a.path).length, failed: 0 });
  }
  if ((m = u.pathname.match(/^\/v1\/accounts\/([^/]+)\/recordings\/([^/]+)\/link$/))) return json({ url: `/v1/public/recordings/${m[2]}/audio?a=${m[1]}&s=x`, expires_at: new Date(Date.now() + 300000).toISOString() });
  if (u.pathname.startsWith('/v1/public/recordings/')) return new Response(new Uint8Array([73, 68, 51]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  if (u.pathname === '/v1/files/session') return json({ ok: true });
  return json({}, 404);
};

/* ---- render helpers ------------------------------------------------------------------------------------------------ */

const root = createRoot(document.getElementById('root'));
const settle = async (ms = 30) => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, ms / 6)); }); };
async function show(messages) {
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ['/account/acc1/conversations'] },
      h(Routes, null, h(Route, { path: '/account/:accountId/conversations', element: h('div', null, messages.map((m) => h(ConversationBubble, { key: m.id, message: m, isIncoming: m.direction === 'inbound', accountId: 'acc1', contactName: 'Asha', currentUser: { uid: 'u1' } }))) }))));
  });
  await settle(60);
}
const inbound = (id, attachments, extra = {}) => ({ id, type: 'sms', direction: 'inbound', sub_account_id: 'acc1', text: '', created_date: new Date().toISOString(), attachments, ...extra });
const kinds = () => [...document.querySelectorAll('[data-attachment-kind]')].map((e) => e.getAttribute('data-attachment-kind'));
let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`  ✓ ${name}`); };

/* ---- tests ------------------------------------------------------------------------------------------------------------ */

await check('picture, video, voice notes and a PDF each get their own control', async () => {
  await show([inbound('msg_all', [
    { url: FILE('photo.jpeg'), path: 'p1', content_type: 'image/jpeg', name: 'photo.jpeg', size: 2048 },
    { url: FILE('clip.mp4'), path: 'p2', content_type: 'video/mp4', name: 'clip.mp4', size: 4096 },
    { url: FILE('voice.mp3'), path: 'p3', content_type: 'audio/mpeg', name: 'voice.mp3' },
    { url: FILE('voice.amr'), path: 'p4', content_type: 'audio/amr', name: 'voice.amr' },
    { url: FILE('menu.pdf'), path: 'p5', content_type: 'application/pdf', name: 'menu.pdf', size: 900 },
  ])]);
  assert.deepEqual(kinds(), ['image', 'video', 'audio', 'audio', 'file']);
  const img = document.querySelector('[data-attachment-kind="image"] img');
  assert.equal(img.getAttribute('src'), FILE('photo.jpeg'));
  const video = document.querySelector('[data-attachment-kind="video"] video');
  assert.equal(video.getAttribute('src'), FILE('clip.mp4'));
  assert.ok(video.hasAttribute('controls'));
  const audios = document.querySelectorAll('[data-attachment-kind="audio"] audio');
  assert.equal(audios.length, 1, 'AMR has no player');
  assert.equal(audios[0].getAttribute('src'), FILE('voice.mp3'));
  assert.match(document.body.textContent, /can't be played in the browser/);
  const amrLink = [...document.querySelectorAll('[data-attachment-kind="audio"] a')].find((a) => a.getAttribute('href') === FILE('voice.amr'));
  assert.ok(amrLink, 'AMR download link');
  const pdf = document.querySelector('[data-attachment-kind="file"] a');
  assert.equal(pdf.getAttribute('href'), FILE('menu.pdf'));
  assert.equal(pdf.getAttribute('download'), 'menu.pdf');
  assert.ok(!requests.some((r) => r.path.endsWith('/media/fetch')), 'stored media needs no copy');
});

await check('a picture opens full size in a lightbox', async () => {
  const btn = document.querySelector('[data-attachment-kind="image"]');
  await act(async () => { btn.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle();
  const box = document.querySelector('[data-attachment-lightbox]');
  assert.ok(box, 'lightbox open');
  assert.equal(box.querySelector('img').getAttribute('src'), FILE('photo.jpeg'));
  assert.ok(box.querySelector('a[download]'));
  await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await settle();
});

await check('media still on Twilio is never put in a tag; the server copies it and the copy is shown', async () => {
  requests.length = 0;
  copies.msg_tw = [{ url: FILE('attachment-1.jpeg'), path: 'accounts/acc1/conversations/inbound/mms/MM1/1_abc_attachment-1.jpeg', content_type: 'image/jpeg', name: 'attachment-1.jpeg', provider_url: TW('ME1') }];
  await show([inbound('msg_tw', [{ url: TW('ME1'), content_type: 'image/jpeg', name: 'attachment-1.jpeg', source: 'twilio' }])]);
  const call = requests.find((r) => r.path === '/v1/accounts/acc1/messages/msg_tw/media/fetch');
  assert.ok(call, 'server asked to copy');
  assert.equal(call.method, 'POST');
  assert.equal(call.auth, 'Bearer test-id-token');
  assert.deepEqual(kinds(), ['image']);
  assert.equal(document.querySelector('[data-attachment-kind="image"] img').getAttribute('src'), FILE('attachment-1.jpeg'));
  assert.ok(![...document.querySelectorAll('img,video,audio')].some((e) => String(e.getAttribute('src')).includes('twilio.com')));
});

await check('a copy that failed (Twilio deleted it) says "Not available", with no broken image', async () => {
  copies.msg_gone = [{ url: TW('ME2'), content_type: 'image/png', name: 'attachment-1.png', fetch_error: 'Twilio no longer has this file.', provider_gone: true }];
  await show([inbound('msg_gone', [{ url: TW('ME2'), content_type: 'image/png', name: 'attachment-1.png' }])]);
  assert.deepEqual(kinds(), ['unavailable']);
  assert.match(document.querySelector('[data-attachment-kind="unavailable"]').textContent, /Not available/);
  assert.equal(document.querySelectorAll('img').length, 0);
});

await check('WhatsApp media saved without a file is fetched again and shown (video)', async () => {
  copies.wa1 = [{ url: FILE('clip.mp4'), path: 'accounts/acc1/conversations/inbound/whatsapp/c1/clip.mp4', content_type: 'video/mp4', name: 'Video.mp4', wa_media_id: 'MEDIA1' }];
  await show([inbound('wa1', [{ name: 'Video.mp4', content_type: 'video/mp4', size: 0, wa_media_id: 'MEDIA1' }], { type: 'whatsapp' })]);
  assert.deepEqual(kinds(), ['video']);
});

await check('outbound attachments (absolute CRM links) render too', async () => {
  await show([{ id: 'out1', type: 'sms', direction: 'outbound', sub_account_id: 'acc1', text: 'menu', status: 'delivered', created_date: new Date().toISOString(),
    attachments: [{ url: 'https://crm.example.test/api/v1/files/accounts/acc1/conversations/c1/pic.png', path: 'accounts/acc1/conversations/c1/pic.png', content_type: 'image/png', name: 'pic.png' }] }]);
  assert.deepEqual(kinds(), ['image']);
});

await check('voicemail plays inline: the audio link is asked from the conversation\'s sub-account', async () => {
  requests.length = 0;
  const vm = { id: `call_CA${'3'.repeat(32)}`, type: 'call', direction: 'inbound', status: 'voicemail', sub_account_id: 'acc1', from_number: '+14808007538', to_number: '+15550001111',
    has_recording: true, recording_kind: 'voicemail', last_recording_sid: `RE${'4'.repeat(32)}`, voicemail_duration_seconds: 32, created_date: new Date().toISOString() };
  await show([vm]);
  assert.match(document.body.textContent, /Voicemail/);
  const play = [...document.querySelectorAll('button')].find((b) => /play/i.test(b.getAttribute('aria-label') || b.textContent));
  assert.ok(play, 'play button');
  await act(async () => { play.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
  await settle(90);
  assert.ok(requests.some((r) => r.path === `/v1/accounts/acc1/recordings/RE${'4'.repeat(32)}/link`), `link asked for acc1: ${JSON.stringify(requests.map((r) => r.path))}`);
  assert.ok(requests.some((r) => r.path.startsWith('/v1/public/recordings/')), 'audio fetched');
  assert.ok(!/could not be found/i.test(document.body.textContent), 'no "open it from the Recordings page" error');
  assert.equal(document.querySelector('audio')?.getAttribute('src'), 'blob:recording-audio');
});

await act(async () => { root.unmount(); });
await server.close();
console.log(`conversations-media: ${passed} checks passed`);
process.exit(0);
