/**
 * Installable app (PWA) and push notifications, browser side:
 *   - the web app manifest is installable, its icons exist at the sizes it claims, the white-label variant too
 *   - the service worker's route rules never cache API / auth / other sites, and the generated dist/sw.js really
 *     behaves that way (run here in a sandbox with fake caches and network)
 *   - push payloads become safe notifications; push settings fail closed without a web push key
 *   - agency store links / app icon validation, device detection for the install steps
 *   - the per-event push switches match the server's (functions/src/push/prefs.js)
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildManifest, brandedManifest, manifestProblems, shortAppName, PWA_ICONS, agencyAppIcon } from '../src/lib/pwa/manifest.js';
import { swRoute, safePushPath, pushNotificationFrom } from '../src/lib/pwa/swRoutes.js';
import { renderServiceWorker } from '../src/lib/pwa/serviceWorkerSource.js';
import { renderOfflinePage } from '../src/lib/pwa/offlinePage.js';
import { checkStoreUrl, checkStoreUrls, storeLinksOf, checkAppIcon, detectDevice, installMethod } from '../src/lib/pwa/mobileApp.js';
import {
  checkVapidKey, pushSupport, parsePushState, urlBase64ToUint8Array, needsRefresh, pushOnFor, deviceLabel, PUSH_GROUPS, PUSH_OTHER, REFRESH_AFTER_MS,
} from '../src/lib/push/pushModel.js';
import { shellAssets } from '../vite-plugin-pwa.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const require = createRequire(import.meta.url);
const ORIGIN = 'https://app.nirantar.example';

/** PNG width / height from the IHDR chunk. */
const pngSize = (file) => {
  const b = fs.readFileSync(file);
  assert.equal(b.toString('hex', 0, 8), '89504e470d0a1a0a', `${file} is not a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe('pwa: manifest', () => {
  const m = buildManifest();

  test('the default manifest is installable (name, standalone, start_url in scope, 192 + 512 + maskable icons)', () => {
    assert.deepEqual(manifestProblems(m, ORIGIN), []);
    assert.equal(m.display, 'standalone');
    assert.equal(m.start_url, '/dashboard');
    assert.equal(m.scope, '/');
    assert.equal(m.theme_color, '#08090a', 'the canvas colour of src/index.css');
    assert.equal(m.background_color, '#08090a');
    assert.ok(m.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
    assert.ok(m.short_name.length <= 12);
  });

  test('every icon file exists in public/ at the size the manifest claims', () => {
    for (const icon of PWA_ICONS) {
      const [w, h] = pngSize(path.join(root, 'public', icon.src));
      assert.equal(`${w}x${h}`, icon.sizes, icon.src);
    }
    assert.deepEqual(pngSize(path.join(root, 'public/icons/badge-96.png')), [96, 96]);
  });

  test('the checker catches what browsers refuse', () => {
    assert.ok(manifestProblems({ ...m, display: 'browser' }, ORIGIN).length);
    assert.ok(manifestProblems({ ...m, icons: m.icons.filter((i) => i.sizes !== '512x512') }, ORIGIN).some((p) => /512/.test(p)));
    assert.ok(manifestProblems({ ...m, start_url: 'https://elsewhere.example/' }, ORIGIN).some((p) => /another site/.test(p)));
    assert.ok(manifestProblems({ ...m, theme_color: 'blue' }, ORIGIN).some((p) => /theme_color/.test(p)));
    assert.ok(manifestProblems({ ...m, short_name: 'A very long app name' }, ORIGIN).some((p) => /12/.test(p)));
  });

  test('white label: name, accent colour and app icon follow the agency; absolute URLs for a blob: manifest', () => {
    assert.equal(brandedManifest({}, ORIGIN), null, 'no branding: the default manifest stays');
    assert.equal(brandedManifest({ company_settings: { white_label: { logo_light_url: 'https://x/logo.png' } } }, ORIGIN), null);
    const agency = {
      company_settings: { white_label: { app_name: 'Brightline Growth Studio', primary_color: '#FF6600' } },
      mobile_app_icon: { url: 'https://cdn.brightline.example/icon-512.png', size: 512 },
    };
    const b = brandedManifest(agency, `${ORIGIN}/account/s1/dashboard`);
    assert.equal(b.name, 'Brightline Growth Studio');
    assert.equal(b.short_name, 'Brightline');
    assert.equal(b.theme_color, '#ff6600');
    assert.equal(b.start_url, `${ORIGIN}/dashboard`);
    assert.equal(b.scope, `${ORIGIN}/`);
    assert.equal(b.id, `${ORIGIN}/`, 'same app identity as the default manifest');
    assert.deepEqual(b.icons, [{ src: 'https://cdn.brightline.example/icon-512.png', sizes: '512x512', purpose: 'any' }]);
    assert.deepEqual(manifestProblems(b, ORIGIN), []);
    // Name only: Nirantar's icons stay (absolute), colour stays default.
    const nameOnly = brandedManifest({ company_settings: { white_label: { app_name: 'Acme' } } }, ORIGIN);
    assert.ok(nameOnly.icons.every((i) => i.src.startsWith(`${ORIGIN}/icons/`)));
    assert.equal(nameOnly.theme_color, '#08090a');
    assert.deepEqual(manifestProblems(nameOnly, ORIGIN), []);
    // An icon that is too small, not https or has no size is ignored.
    for (const bad of [{ url: 'https://x/i.png', size: 192 }, { url: 'http://x/i.png', size: 512 }, { url: 'https://x/i.png' }]) {
      assert.equal(agencyAppIcon({ mobile_app_icon: bad }), null, JSON.stringify(bad));
    }
    assert.equal(brandedManifest({ company_settings: { white_label: { primary_color: 'javascript:1' } } }, ORIGIN), null);
  });

  test('short names keep whole words', () => {
    assert.equal(shortAppName('Nirantar'), 'Nirantar');
    assert.equal(shortAppName('Acme Sales Hub Pro'), 'Acme Sales');
    assert.equal(shortAppName('Supercalifragilistic'), 'Supercalifra');
  });
});

describe('pwa: service worker routes', () => {
  const r = (url, extra = {}) => swRoute({ url: url.startsWith('http') ? url : `${ORIGIN}${url}`, method: 'GET', mode: 'cors', origin: ORIGIN, ...extra });
  const nav = (url) => r(url, { mode: 'navigate' });

  test('never touches other sites: Firestore, Cloud Functions, Firebase Auth, payment providers, Google APIs', () => {
    for (const url of [
      'https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/channel?VER=8',
      'https://us-central1-nirantarcrm.cloudfunctions.net/api/contacts',
      'https://pushdevice-abc-uw.a.run.app/',
      'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=x',
      'https://securetoken.googleapis.com/v1/token',
      'https://fcmregistrations.googleapis.com/v1/projects/x/registrations',
      'https://checkout.razorpay.com/v1/checkout.js',
      'https://js.stripe.com/v3/',
      'https://firebasestorage.googleapis.com/v0/b/x/o/file.png',
    ]) {
      assert.equal(r(url), 'bypass', url);
      assert.equal(swRoute({ url, method: 'GET', mode: 'navigate', origin: ORIGIN }), 'bypass', url);
    }
  });

  test('never caches the app\'s own server endpoints, Firebase reserved URLs, published sites or credentials', () => {
    for (const p of ['/api/contacts', '/api/sitesPublic/x', '/api/submitForm', '/webhooks/sms-inbound', '/auth/otp/send', '/oauth/mailbox/callback',
      '/__/auth/handler?apiKey=x', '/__/firebase/init.json', '/s/acct/site', '/widget/chat.js', '/taste/assets/ui/x.css', '/audio/hold_announcement.wav',
      '/sw.js', '/manifest.webmanifest']) {
      assert.equal(r(p), 'bypass', p);
      assert.equal(nav(p), 'bypass', `navigate ${p}`);
    }
    assert.equal(r('/assets/index-AbCd1234.js', { method: 'POST' }), 'bypass', 'only GET');
    assert.equal(r('/assets/index-AbCd1234.js', { method: 'put' }), 'bypass');
    assert.equal(r('/assets/index-AbCd1234.js', { hasAuthorization: true }), 'bypass', 'anything with credentials');
    assert.equal(r('/assets/audio-AbCd1234.webp', { hasRange: true }), 'bypass', 'range requests');
    assert.equal(swRoute(null), 'bypass');
    assert.equal(swRoute({ url: 'not a url', method: 'GET', origin: ORIGIN }), 'bypass');
  });

  test('app pages are network-first navigations (deep links included); files are not', () => {
    for (const p of ['/dashboard', '/account/s1/contacts/c1', '/account/s1/conversations?contactId=c1', '/login', '/', '/pricing',
      '/pay/invoice/abc', '/book/acct/intro', '/notifications', '/app.html']) {
      assert.equal(nav(p), 'navigate', p);
    }
    for (const p of ['/robots.txt', '/sitemap.xml', '/llms.txt', '/og/nirantar-og.png', '/report.pdf']) assert.equal(nav(p), 'bypass', p);
  });

  test('only content-hashed build files are cached first; the icons are refreshed in the background', () => {
    for (const p of ['/assets/index-B2xK9_aZ.js', '/assets/vendor-firebase-Cq1-2zXy.js', '/assets/index-DdEe12Ff.css', '/assets/manrope-latin-400-normal-AbCdEf12.woff2', '/assets/logo-12345678.svg']) {
      assert.equal(r(p), 'asset', p);
    }
    for (const p of ['/assets/index.js', '/assets/index-short.js', '/assets/index-B2xK9_aZ.js?v=1', '/assets/sub/dir-B2xK9_aZ.js', '/assets/x-B2xK9_aZ.html', '/index.html', '/app.html']) {
      assert.equal(r(p), 'bypass', p);
    }
    for (const p of ['/icons/icon-192.png', '/icons/maskable-512.png', '/favicon.svg', '/favicon-48.png', '/favicon.ico', '/apple-touch-icon.png']) assert.equal(r(p), 'static', p);
    assert.equal(r('/icons/../api/x.png'), 'bypass', 'URL normalisation can\'t smuggle a path in');
  });
});

describe('pwa: push payload -> notification', () => {
  test('in-app links only', () => {
    for (const ok of ['/account/s1/contacts/c1', '/dashboard', '/account/s1/conversations?contactId=c%201']) assert.equal(safePushPath(ok), ok);
    for (const bad of ['//evil.example', '/\\evil.example', '/\t/evil.example', '/a\nb', 'https://evil.example', 'javascript:alert(1)', '', null, undefined, 5, `/${'a'.repeat(600)}`]) {
      assert.equal(safePushPath(bad), '', JSON.stringify(bad));
    }
  });

  test('a data message from functions/src/push becomes the notification; junk still shows something safe', () => {
    const n = pushNotificationFrom({ data: { title: 'New contact: Ann', body: 'Acme · Not assigned', link: '/account/s1/contacts/c1', tag: 'nirantar-n1', nid: 'n1', ts: '1700000000000', icon: 'https://brand.example/i.png' } });
    assert.equal(n.title, 'New contact: Ann');
    assert.equal(n.test, false);
    assert.deepEqual(n.options, {
      body: 'Acme · Not assigned', tag: 'nirantar-n1', icon: 'https://brand.example/i.png', badge: '/icons/badge-96.png', timestamp: 1700000000000,
      data: { link: '/account/s1/contacts/c1', nid: 'n1' },
    });
    const junk = pushNotificationFrom({ data: { link: '//evil.example', tag: '<script>', icon: 'javascript:alert(1)', title: 'x'.repeat(500) } });
    assert.equal(junk.options.data.link, '/dashboard');
    assert.equal(junk.options.tag, 'nirantar-push');
    assert.equal(junk.options.icon, '/icons/icon-192.png');
    assert.ok(junk.title.length <= 120);
    assert.equal(pushNotificationFrom(null).title, 'New notification');
    assert.equal(pushNotificationFrom({ notification: { title: 'From FCM', body: 'b' } }).title, 'From FCM');
    assert.equal(pushNotificationFrom({ data: { test: '1' } }).test, true);
  });
});

/** Runs dist/sw.js source in a sandbox: fake caches, fake network, collected listeners. */
function loadServiceWorker({ precache = [], network = {} } = {}) {
  const source = renderServiceWorker({ buildId: '20261121-1200-abc1234', precache });
  const listeners = {};
  const stores = new Map(); // cache name -> Map(url -> Response)
  const fetched = [];
  const keyOf = (req) => (typeof req === 'string' ? new URL(req, ORIGIN).href : req.url);
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const s = stores.get(name);
    return {
      match: async (req) => s.get(keyOf(req))?.clone(),
      put: async (req, res) => { s.set(keyOf(req), res); },
      keys: async () => [...s.keys()].map((url) => ({ url })),
      delete: async (req) => s.delete(keyOf(req)),
    };
  };
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (req) => {
      for (const s of stores.values()) if (s.has(keyOf(req))) return s.get(keyOf(req)).clone();
      return undefined;
    },
  };
  const fetchFn = async (req) => {
    const url = keyOf(req);
    fetched.push(url);
    const handler = network[new URL(url).pathname];
    if (handler === 'offline' || network['*'] === 'offline') throw new TypeError('Failed to fetch');
    const res = handler ? handler() : new Response('ok', { status: 200 });
    Object.defineProperty(res, 'type', { value: 'basic' });
    return res;
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    registration: { getNotifications: async () => [], showNotification: async () => {} },
    clients: { matchAll: async () => [], claim: async () => {}, openWindow: async () => {} },
    skipWaiting: () => {},
  };
  vm.runInNewContext(source, { self, caches, fetch: fetchFn, Response, Request, Headers, URL, MessageChannel, setTimeout, clearTimeout, console, Promise, Set });
  /** Dispatches a fetch; returns { handled, response }. */
  const dispatch = async (url, { method = 'GET', mode = 'cors', headers = {} } = {}) => {
    const request = { url: new URL(url, ORIGIN).href, method, mode, headers: new Headers(headers) };
    let responded = null;
    const waits = [];
    listeners.fetch({ request, respondWith: (p) => { responded = p; }, waitUntil: (p) => waits.push(p) });
    const response = responded ? await responded : null;
    await Promise.all(waits);
    return { handled: Boolean(responded), response };
  };
  return { source, listeners, stores, fetched, dispatch, caches };
}

describe('pwa: the generated service worker', () => {
  test('is valid JavaScript with the build id and only same-origin precache paths', () => {
    const src = renderServiceWorker({ buildId: '2026<script>', precache: ['/assets/index-AbCd1234.js', 'https://evil.example/x.js', '/assets/a b.js', '//evil.example/y.js'] });
    assert.doesNotThrow(() => new vm.Script(src));
    assert.match(src, /const BUILD_ID = "2026script";/);
    assert.match(src, /const PRECACHE = \["\/offline.html","\/assets\/index-AbCd1234.js"\];/);
  });

  test('API, auth, Firestore and Functions requests are never answered by the worker and never cached', async () => {
    const sw = loadServiceWorker();
    for (const url of ['/api/contacts', '/__/auth/handler', '/auth/otp/verify', 'https://firestore.googleapis.com/v1/x', 'https://us-central1-p.cloudfunctions.net/x']) {
      const { handled } = await sw.dispatch(url);
      assert.equal(handled, false, url);
    }
    const authed = await sw.dispatch('/assets/index-AbCd1234.js', { headers: { Authorization: 'Bearer x' } });
    assert.equal(authed.handled, false);
    const post = await sw.dispatch('/assets/index-AbCd1234.js', { method: 'POST' });
    assert.equal(post.handled, false);
    assert.equal(sw.fetched.length, 0, 'the worker itself fetched nothing');
    assert.equal([...sw.stores.values()].reduce((n, s) => n + s.size, 0), 0, 'nothing cached');
  });

  test('hashed assets: cached after the first download (200 only), served from the cache after that', async () => {
    const sw = loadServiceWorker({ network: { '/assets/gone-AbCd1234.js': () => new Response('missing', { status: 404 }) } });
    const first = await sw.dispatch('/assets/index-AbCd1234.js');
    assert.equal(first.handled, true);
    assert.equal(await first.response.text(), 'ok');
    const second = await sw.dispatch('/assets/index-AbCd1234.js');
    assert.equal(await second.response.text(), 'ok');
    assert.equal(sw.fetched.filter((u) => u.endsWith('/assets/index-AbCd1234.js')).length, 1, 'the second came from the cache');
    const missing = await sw.dispatch('/assets/gone-AbCd1234.js');
    assert.equal(missing.response.status, 404, 'the 404 reaches the page (chunk-load recovery reloads it)');
    assert.ok(![...sw.stores.values()].some((s) => s.has(`${ORIGIN}/assets/gone-AbCd1234.js`)), 'a 404 is never cached');
  });

  test('pages come from the network every time; offline, the offline page', async () => {
    const sw = loadServiceWorker();
    // install: precache the offline page
    let installDone = null;
    sw.listeners.install({ waitUntil: (p) => { installDone = p; } });
    await installDone;
    const online = await sw.dispatch('/account/s1/dashboard', { mode: 'navigate' });
    assert.equal(await online.response.text(), 'ok');
    const before = sw.fetched.length;
    await sw.dispatch('/account/s1/dashboard', { mode: 'navigate' });
    assert.equal(sw.fetched.length, before + 1, 'a page is fetched again, never served from a cache while online');
    const offline = loadServiceWorker({ network: { '/account/s1/dashboard': () => { throw new TypeError('Failed to fetch'); } } });
    let done = null;
    offline.listeners.install({ waitUntil: (p) => { done = p; } });
    await done;
    const res = await offline.dispatch('/account/s1/dashboard', { mode: 'navigate' });
    assert.equal(res.handled, true);
    assert.equal(await res.response.text(), 'ok', 'the precached offline page');
    const shellKeys = [...offline.stores.entries()].find(([k]) => k.startsWith('nirantar-shell-'))[1];
    assert.deepEqual([...shellKeys.keys()], [`${ORIGIN}/offline.html`], 'only the offline page was precached here');
  });

  test('activate drops caches of older builds, keeps the hashed-asset cache', async () => {
    const sw = loadServiceWorker();
    await (await sw.caches.open('nirantar-shell-oldbuild')).put('/offline.html', new Response('old'));
    await (await sw.caches.open('nirantar-assets-v1')).put('/assets/a-AbCd1234.js', new Response('a'));
    await (await sw.caches.open('someone-else')).put('/x', new Response('x'));
    let done = null;
    sw.listeners.activate({ waitUntil: (p) => { done = p; } });
    await done;
    assert.deepEqual([...sw.stores.keys()].sort(), ['nirantar-assets-v1', 'someone-else']);
  });
});

describe('pwa: offline page and build', () => {
  test('the offline page is self-contained and neutral (works from the cache, no brand)', () => {
    const html = renderOfflinePage();
    assert.ok(!/(src|href)="(https?:)?\/\//.test(html), 'no external files');
    assert.ok(!/Nirantar|Inasuitcase/.test(html), 'agencies use the app under their own name');
    assert.match(html, /noindex/);
    assert.match(html, /location\.reload\(\)/);
  });

  test('the build precaches the start-up files referenced by the app shell', () => {
    const html = `<script type="module" crossorigin src="/assets/index-AbCd1234.js"></script>
      <link rel="modulepreload" crossorigin href="/assets/vendor-react-XyZ_1234.js">
      <link rel="stylesheet" crossorigin href="/assets/index-Qq11Ww22.css">
      <link rel="preload" href="/assets/manrope-latin-400-normal-Aa11Bb22.woff2" as="font" type="font/woff2" crossorigin />
      <link rel="icon" href="/favicon.svg" /><script src="https://cdn.example/x.js"></script>`;
    assert.deepEqual(shellAssets(html), ['/assets/index-AbCd1234.js', '/assets/vendor-react-XyZ_1234.js', '/assets/index-Qq11Ww22.css', '/assets/manrope-latin-400-normal-Aa11Bb22.woff2']);
  });

  test('hosting: the service worker and manifest are never cached stale, the strict headers stay', () => {
    const hosting = JSON.parse(read('firebase.json')).hosting;
    const headersFor = (source) => hosting.headers.find((h) => h.source === source)?.headers || [];
    assert.equal(headersFor('/sw.js').find((h) => h.key === 'Cache-Control')?.value, 'no-cache');
    assert.equal(headersFor('/manifest.webmanifest').find((h) => h.key === 'Content-Type')?.value, 'application/manifest+json');
    const all = headersFor('**');
    assert.equal(all.find((h) => h.key === 'X-Content-Type-Options')?.value, 'nosniff');
    assert.ok(all.find((h) => h.key === 'Permissions-Policy'));
    assert.ok(!hosting.rewrites.some((r) => /^\/(sw\.js|manifest\.webmanifest|offline)/.test(r.source)), 'served as files, never rewritten');
  });

  test('the app adds the manifest itself (not the static HTML), and push code loads only on demand', () => {
    assert.ok(!/rel="manifest"/.test(read('index.html')), 'customers\' sites and visitor pages must not be installable as Nirantar');
    assert.match(read('src/App.jsx'), /<PwaHost \/>/);
    assert.match(read('vite.config.js'), /pwaPlugin\(\)/);
    assert.ok(!/firebase\/messaging/.test(read('src/lib/push/pushClient.js')), 'push is Web Push from the VPS, not Firebase Cloud Messaging');
    assert.match(read('src/components/pwa/PwaHost.jsx'), /import\("@\/lib\/push\/pushClient"\)/, 'push code loads only on demand');
    assert.match(read('src/lib/AuthContext.jsx'), /await forgetPushOnSignOut\(\);/, 'signing out stops push on this browser');
  });
});

describe('pwa: agency mobile app settings', () => {
  test('store links: https on the store\'s own host, or empty', () => {
    assert.deepEqual(checkStoreUrl('ios', ''), { ok: true, url: '' });
    assert.equal(checkStoreUrl('ios', ' https://apps.apple.com/us/app/acme/id123 ').url, 'https://apps.apple.com/us/app/acme/id123');
    assert.equal(checkStoreUrl('ios', 'https://testflight.apple.com/join/abc').ok, true);
    assert.equal(checkStoreUrl('android', 'https://play.google.com/store/apps/details?id=com.acme').ok, true);
    for (const [kind, bad] of [['ios', 'http://apps.apple.com/app/x'], ['ios', 'https://play.google.com/store/apps/details?id=x'], ['android', 'https://evil.example/play.google.com'],
      ['android', 'https://play.google.com.evil.example/x'], ['android', 'javascript:alert(1)'], ['ios', 'apps.apple.com/app/x'], ['ios', 'https://apps.apple.com/'],
      ['android', `https://play.google.com/${'a'.repeat(600)}`], ['android', 'https://user:pw@play.google.com/x']]) {
      assert.equal(checkStoreUrl(kind, bad).ok, false, `${kind} ${bad}`);
    }
    const both = checkStoreUrls({ ios: 'https://apps.apple.com/app/x', android: 'nope' });
    assert.equal(both.ok, false);
    assert.ok(both.errors.android && !both.errors.ios);
    assert.deepEqual(storeLinksOf({ mobile_app_urls: { ios: 'https://apps.apple.com/app/x', android: 'http://play.google.com/x' } }), { ios: 'https://apps.apple.com/app/x', android: null });
    assert.deepEqual(storeLinksOf(null), { ios: null, android: null });
  });

  test('app icon: square, at least 512 px, https', () => {
    assert.deepEqual(checkAppIcon({ url: '' }), { ok: true, value: null });
    assert.deepEqual(checkAppIcon({ url: 'https://x.example/i.png', width: 1024, height: 1024 }), { ok: true, value: { url: 'https://x.example/i.png', size: 1024 } });
    assert.match(checkAppIcon({ url: 'https://x.example/i.png', width: 512, height: 256 }).error, /square/);
    assert.match(checkAppIcon({ url: 'https://x.example/i.png', width: 192, height: 192 }).error, /512/);
    assert.match(checkAppIcon({ url: 'https://x.example/i.png', width: 0, height: 0 }).error, /couldn't be loaded/);
    assert.match(checkAppIcon({ url: 'http://x.example/i.png', width: 512, height: 512 }).error, /https/);
  });

  test('firestore.rules check the same store hosts and icon size', () => {
    const rules = read('firestore.rules');
    assert.match(rules, /'https:\/\/\(apps\|itunes\|testflight\)\[\.\]apple\[\.\]com\/\[\^ \]\+'/);
    assert.match(rules, /'https:\/\/play\[\.\]google\[\.\]com\/\[\^ \]\+'/);
    assert.match(rules, /m\.size >= 512/);
    assert.match(rules, /match \/PushDevice\/\{deviceId\} \{\s*allow read: if isSignedIn\(\) && resource\.data\.user_id == request\.auth\.uid;\s*allow write: if false;/);
  });
});

describe('pwa: install steps per device', () => {
  const UA = {
    iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/122.0.6261.89 Mobile/15E148 Safari/604.1',
    ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36',
    samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36',
    windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 Edg/122.0.0.0',
    macFirefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.4; rv:124.0) Gecko/20100101 Firefox/124.0',
  };

  test('devices and browsers', () => {
    assert.deepEqual(detectDevice({ userAgent: UA.iphoneSafari }), { os: 'ios', browser: 'safari', installed: false });
    assert.deepEqual(detectDevice({ userAgent: UA.iphoneChrome }), { os: 'ios', browser: 'chrome', installed: false });
    assert.equal(detectDevice({ userAgent: UA.ipadDesktop, maxTouchPoints: 5 }).os, 'ios', 'iPadOS pretends to be a Mac');
    assert.equal(detectDevice({ userAgent: UA.ipadDesktop, maxTouchPoints: 0 }).os, 'desktop');
    assert.deepEqual(detectDevice({ userAgent: UA.androidChrome }), { os: 'android', browser: 'chrome', installed: false });
    assert.equal(detectDevice({ userAgent: UA.samsung }).browser, 'samsung');
    assert.equal(detectDevice({ userAgent: UA.windowsEdge }).browser, 'edge');
    assert.equal(detectDevice({ userAgent: UA.macFirefox }).browser, 'firefox');
    assert.equal(detectDevice({ userAgent: UA.androidChrome, displayStandalone: true }).installed, true);
  });

  test('which steps to show', () => {
    const m = (ua, extra = {}, opts = {}) => installMethod(detectDevice({ userAgent: ua, ...extra }), opts);
    assert.equal(m(UA.androidChrome, {}, { canPrompt: true }), 'prompt');
    assert.equal(m(UA.windowsChrome, {}, { canPrompt: true }), 'prompt');
    assert.equal(m(UA.androidChrome), 'android');
    assert.equal(m(UA.iphoneSafari), 'ios-safari');
    assert.equal(m(UA.iphoneChrome), 'ios-other');
    assert.equal(m(UA.ipadDesktop, { maxTouchPoints: 5 }), 'ios-safari');
    assert.equal(m(UA.ipadDesktop), 'desktop-safari');
    assert.equal(m(UA.windowsChrome), 'desktop');
    assert.equal(m(UA.macFirefox), 'unsupported');
    assert.equal(m(UA.iphoneSafari, { standalone: true }), 'installed');
  });
});

describe('push: browser side', () => {
  const VAPID = `B${'A'.repeat(86)}`;

  test('the web push key: present and shaped like a P-256 public key, or push stays off', () => {
    assert.deepEqual(checkVapidKey(VAPID), { ok: true, key: VAPID });
    assert.equal(checkVapidKey(`${VAPID}=`).ok, true, 'padding is tolerated');
    assert.deepEqual(checkVapidKey(''), { ok: false, reason: 'missing' });
    assert.deepEqual(checkVapidKey(undefined), { ok: false, reason: 'missing' });
    assert.equal(checkVapidKey('your-vapid-key-here').reason, 'invalid');
    assert.equal(checkVapidKey(`A${'A'.repeat(86)}`).reason, 'invalid');
    assert.equal(checkVapidKey(`B${'A'.repeat(85)}+`).reason, 'invalid');
  });

  test('support: fails closed with a plain reason, in the order that matters', () => {
    const ok = { vapidKey: VAPID, hostAllowed: true, secure: true, serviceWorker: true, pushManager: true, notification: true, os: 'android', installed: false, permission: 'default' };
    assert.equal(pushSupport(ok).state, 'ok');
    const missing = pushSupport({ ...ok, vapidKey: '' });
    assert.equal(missing.state, 'not-configured');
    assert.match(missing.message, /VAPID_PUBLIC_KEY/);
    assert.equal(pushSupport({ ...ok, vapidKey: undefined }).state, 'ok', 'not loaded from the server yet: not judged');
    assert.equal(pushSupport({ ...ok, vapidKey: 'bad' }).state, 'not-configured');
    assert.equal(pushSupport({ ...ok, hostAllowed: false }).state, 'host');
    assert.equal(pushSupport({ ...ok, secure: false }).state, 'insecure');
    assert.equal(pushSupport({ ...ok, os: 'ios' }).state, 'ios-install-first');
    assert.equal(pushSupport({ ...ok, os: 'ios', installed: true }).state, 'ok');
    assert.equal(pushSupport({ ...ok, pushManager: false }).state, 'unsupported');
    assert.equal(pushSupport({ ...ok, permission: 'denied' }).state, 'denied');
    assert.equal(pushSupport({ ...ok, permission: 'granted' }).state, 'ok');
  });

  test('device state: parsed defensively, tied to one person, refreshed every few days', () => {
    const s = parsePushState(JSON.stringify({ uid: 'u1', token: 't', id: 'd1', at: 1000 }));
    assert.deepEqual(s, { uid: 'u1', token: 't', id: 'd1', at: 1000, kind: 'fcm' }, 'a state written before Web Push is a Firebase Cloud Messaging token');
    assert.equal(parsePushState(JSON.stringify({ uid: 'u1', token: 'https://fcm.googleapis.com/fcm/send/x', at: 1, kind: 'webpush' })).kind, 'webpush');
    assert.deepEqual([...urlBase64ToUint8Array('BAEC_w')], [4, 1, 2, 255]);
    for (const raw of ['', 'not json', '[]', '{"uid":"u1"}', '{"token":"t"}', 'null']) assert.equal(parsePushState(raw), null, raw);
    assert.equal(pushOnFor(s, 'u1'), true);
    assert.equal(pushOnFor(s, 'u2'), false, 'someone else signed in on this browser');
    assert.equal(pushOnFor(null, 'u1'), false);
    assert.equal(needsRefresh(s, 1000 + REFRESH_AFTER_MS - 1), false);
    assert.equal(needsRefresh(s, 1000 + REFRESH_AFTER_MS + 1), true);
    assert.equal(needsRefresh({ ...s, at: 0 }), true);
  });

  test('device labels', () => {
    assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36'), 'Chrome on Android');
    assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
    assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 Edg/122.0.0.0'), 'Edge on Windows');
    assert.equal(deviceLabel(''), 'Browser on this device');
  });

  test('per-event push switches match the server\'s groups', () => {
    const server = require('../functions/src/push/prefs.js');
    assert.deepEqual(PUSH_GROUPS, server.PUSH_GROUPS);
    assert.equal(PUSH_OTHER, server.PUSH_OTHER);
    const settings = read('src/components/notifications/NotificationPreferences.jsx');
    for (const key of [...Object.keys(PUSH_GROUPS), PUSH_OTHER, 'push']) assert.match(settings, new RegExp(`key: "${key}"`), `${key} has a switch`);
  });
});
