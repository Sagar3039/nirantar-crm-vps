/**
 * Client-side pieces of the security hardening: what the System Emails editor tells an agency owner about their
 * template, and when the web app starts Firebase App Check.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATE_PLACEHOLDERS, templateWarnings } from '../src/components/settings/agency/systemEmailsModel.js';
import { appCheckPlan } from '../src/lib/appCheckConfig.js';
import { safeNextPath } from '../src/lib/safeNextPath.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// ---------------------------------------------------------------- System Emails editor

test('system emails: the default-style templates raise no warning', () => {
  assert.deepEqual(templateWarnings('invite', {
    subject: "You're invited to {{sub_account_name}} on {{agency_name}}",
    html: '<p>Hi {{invitee_name}},</p><p><a href="{{link}}" style="color:#06c">Accept</a> or paste {{link}}</p>{{login_details}}<img src="https://cdn.example/logo.png">',
  }), []);
  assert.deepEqual(templateWarnings('password_reset', { subject: 'Reset your {{agency_name}} password', html: "<p><a target='_blank' href='{{ link }}'>Reset</a></p>" }), []);
  assert.deepEqual(templateWarnings('notification', { subject: 'An update', html: '<style>p{}</style><p>Hi {{invitee_name}}</p>' }), []);
});

test('system emails: the editor says what the server will leave out', () => {
  const subject = templateWarnings('invite', { subject: 'Join {{link}}', html: '<p>{{login_details}}</p>' });
  assert.equal(subject.length, 1);
  assert.match(subject[0], /subject cannot contain/);

  for (const html of [
    '<img src="https://t.example/?u={{link}}">',
    '<a href="https://t.example/r?u={{link}}">Reset</a>',
    '<a href="{{link}}" title="{{link}}">Reset</a>',
    '<div title="{{login_details}}">x</div>',
  ]) {
    const notes = templateWarnings('password_reset', { subject: 'Reset', html });
    assert.ok(notes.some((n) => /only works as a link address/.test(n)), html);
  }
  assert.ok(templateWarnings('invite', { subject: 's', html: '<style>a{}</style><a href="{{link}}">x</a>' }).some((n) => /Style blocks/.test(n)));
  assert.ok(templateWarnings('invite', { subject: 's', html: '<!-- x --><a href="{{link}}">x</a>' }).some((n) => /Style blocks/.test(n)));

  const reset = templateWarnings('password_reset', { subject: 's', html: '<p>{{role}} {{login_details}} <a href="{{link}}">x</a></p>' });
  assert.ok(reset.some((n) => n.startsWith('{{role}}, {{login_details}} are not available')), reset.join(' | '));
  assert.deepEqual(templateWarnings('notification', { subject: 's', html: '<p>{{link}}</p>' }), ['{{link}} is not available in this template and will be left blank.']);
  assert.ok(TEMPLATE_PLACEHOLDERS.invite.includes('login_details') && !TEMPLATE_PLACEHOLDERS.password_reset.includes('login_details'));
});

// ---------------------------------------------------------------- Hosting security headers (firebase.json)

const hostingHeaders = () => {
  const hosting = JSON.parse(read('firebase.json')).hosting;
  return (Array.isArray(hosting) ? hosting[0] : hosting).headers;
};

test('headers: every hosting response gets nosniff, a referrer policy and a permissions policy', () => {
  const all = hostingHeaders().find((h) => h.source === '**');
  const value = (key) => all.headers.find((h) => h.key === key)?.value;
  assert.equal(value('X-Content-Type-Options'), 'nosniff');
  assert.equal(value('Referrer-Policy'), 'strict-origin-when-cross-origin', 'YouTube embeds need at least the origin');
  const policy = value('Permissions-Policy');
  assert.match(policy, /(^|, )microphone=\(self\)(,|$)/, 'the browser dialer needs the microphone');
  // Stripe Elements and Razorpay Checkout (its iframe uses the Payment Request API for UPI intent / Google Pay).
  assert.match(policy, /(^|, )payment=\(self "https:\/\/js\.stripe\.com" "https:\/\/api\.razorpay\.com" "https:\/\/checkout\.razorpay\.com"\)(,|$)/);
  for (const off of ['camera', 'geolocation', 'usb', 'display-capture']) assert.match(policy, new RegExp(`(^|, )${off}=\\(\\)(,|$)`), off);
  // Used by the app or by the video / chat embeds: left at the browser default.
  for (const used of ['fullscreen', 'autoplay', 'clipboard-write', 'picture-in-picture', 'encrypted-media', 'speaker-selection']) assert.ok(!policy.includes(`${used}=`), used);
});

test('headers: embeddable pages stay frameable and there is no site-wide script CSP', () => {
  const framing = hostingHeaders().filter((h) => h.headers.some((x) => /^(x-frame-options|content-security-policy)$/i.test(x.key)));
  for (const block of framing) {
    assert.notEqual(block.source, '**');
    assert.doesNotMatch(block.source, /^\/(book|booking|f|widget|s|pay|appointment|sign)\b/, block.source);
    for (const h of block.headers.filter((x) => /content-security-policy/i.test(x.key))) assert.equal(h.value, "frame-ancestors 'self'", block.source);
  }
  assert.deepEqual(framing.map((b) => b.source).sort(), ['/', '/@(pricing|holiday-offer|integrations|faq|privacy|terms|features|compare)', '/portal/**', '/product/*'].sort());
});

// ---------------------------------------------------------------- After sign-in: ?next= stays inside the app

test('login ?next=: in-app paths only (react-router 6 backslash advisory GHSA-wrjc-x8rr-h8h6)', () => {
  for (const ok of ['/dashboard', '/join/abc123', '/account/S1/contacts?tab=all&q=a b', '/invite/x#top']) assert.equal(safeNextPath(ok), ok);
  for (const bad of ['//evil.example', '/\\evil.example', '/\\/evil.example', '/\t/evil.example', '/\n/evil.example', '/a\\b',
    'https://evil.example', 'evil.example', 'javascript:alert(1)', '', undefined, null, { pathname: '/x' }]) {
    assert.equal(safeNextPath(bad), '', JSON.stringify(bad));
  }
  // What the browser makes of each accepted value never leaves the app's origin.
  for (const ok of ['/dashboard', '/a b?x=1']) assert.equal(new URL(safeNextPath(ok), 'https://nirantarcrm.web.app/login').origin, 'https://nirantarcrm.web.app');
  assert.equal(new URL('/\\evil.example', 'https://nirantarcrm.web.app/login').origin, 'https://evil.example', 'why backslashes are refused');
  assert.match(read('src/pages/Login.jsx'), /const safeNext = safeNextPath\(next\);/);
});

// ---------------------------------------------------------------- App Check (client)

const env = (o = {}) => ({ DEV: false, ...o });
const KEY = '6Lc-site-key';

test('app check: no site key means the app does not start it (today\'s behaviour)', () => {
  assert.equal(appCheckPlan(env(), { hostname: 'nirantarcrm.web.app' }), null);
  assert.equal(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: '   ' }), { hostname: 'nirantarcrm.web.app' }), null);
  assert.equal(appCheckPlan(undefined, { hostname: 'nirantarcrm.web.app' }), null);
  // A debug token alone starts nothing either: it only matters together with a site key.
  assert.equal(appCheckPlan(env({ DEV: true, VITE_APPCHECK_DEBUG_TOKEN: 'true' }), { hostname: 'localhost' }), null);
});

test('app check: with a site key it starts on the app\'s own hosts, reCAPTCHA Enterprise unless v3 is asked for', () => {
  assert.deepEqual(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: ` ${KEY} ` }), { hostname: 'nirantarcrm.web.app' }), { siteKey: KEY, provider: 'enterprise', debugToken: null });
  assert.equal(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY, VITE_APPCHECK_PROVIDER: 'recaptcha-v3' }), { hostname: 'nirantarcrm.firebaseapp.com' }).provider, 'v3');
  assert.equal(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY, VITE_APPCHECK_PROVIDER: 'V3' }), { hostname: 'app.agency.com', appHosts: 'app.agency.com' }).provider, 'v3');
  assert.equal(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY, VITE_APPCHECK_PROVIDER: 'something-else' }), { hostname: 'localhost' }).provider, 'enterprise');
});

test('app check: a customer\'s own domain gets no reCAPTCHA unless the deployer opts in', () => {
  assert.equal(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY }), { hostname: 'www.customer.com' }), null);
  assert.equal(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY }), { hostname: 'www.customer.com', appHosts: 'app.agency.com' }), null);
  assert.ok(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY, VITE_APPCHECK_CUSTOM_DOMAINS: 'true' }), { hostname: 'www.customer.com' }));
});

test('app check: the debug token only applies in the dev server, never in a build', () => {
  const withToken = (extra, hostname) => appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY, VITE_APPCHECK_DEBUG_TOKEN: 'abc-123', ...extra }), { hostname });
  assert.equal(withToken({ DEV: true }, 'localhost').debugToken, 'abc-123');
  assert.equal(withToken({ DEV: true }, '192.168.1.20').debugToken, 'abc-123', 'dev server opened from another device');
  assert.equal(withToken({}, 'localhost').debugToken, null, 'a built bundle never uses a debug token');
  assert.equal(withToken({}, 'nirantarcrm.web.app').debugToken, null);
  assert.equal(appCheckPlan(env({ DEV: true, VITE_APPCHECK_SITE_KEY: KEY, VITE_APPCHECK_DEBUG_TOKEN: 'true' }), { hostname: 'localhost' }).debugToken, true, '"true": the SDK prints a new token to register');
  assert.equal(appCheckPlan(env({ DEV: true, VITE_APPCHECK_SITE_KEY: KEY }), { hostname: 'localhost' }).debugToken, null);
  assert.match(read('src/lib/appCheck.js'), /VITE_APPCHECK_DEBUG_TOKEN: import\.meta\.env\.DEV \? import\.meta\.env\.VITE_APPCHECK_DEBUG_TOKEN : undefined/);
  // Vite still copies every VITE_ value into chunks that read import.meta.env as a whole, so a build must not run
  // with the token set at all.
  assert.match(read('vite.config.js'), /if \(command === 'build' && env\.VITE_APPCHECK_DEBUG_TOKEN\) \{\s*throw new Error/);
});

test('app check: never started against the emulators', () => {
  assert.equal(appCheckPlan(env({ VITE_APPCHECK_SITE_KEY: KEY, VITE_USE_FIREBASE_EMULATOR: 'true' }), { hostname: 'localhost' }), null);
});

test('app check: both Firebase apps start it, before anything else uses them', () => {
  // the default app is made in src/lib/firebaseApp.js; src/lib/firebase.js (Auth) only gets it from there
  const main = read('src/lib/firebaseApp.js');
  const portal = read('src/lib/portalFirebase.js');
  assert.match(main, /const app = initializeApp\(firebaseConfig\);\s*\nstartAppCheck\(app\);/);
  assert.match(read('src/lib/firebase.js'), /import app, \{[^}]*\} from '\.\/firebaseApp\.js';/);
  assert.ok(!/getAuth\(/.test(main), 'nothing uses the app before App Check starts');
  assert.match(portal, /startAppCheck\(app\);/);
  assert.ok(portal.indexOf('startAppCheck(app)') < portal.indexOf('getAuth(app)'));
});
