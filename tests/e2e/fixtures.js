/**
 * `test` for the browser smoke suite. Every test gets two guards for free:
 *
 *  - Page health: an uncaught exception (`pageerror`) or an unexpected `console.error` fails the test, even when
 *    every assertion passed. Expected console errors are listed, with the reason, in EXPECTED_CONSOLE_ERRORS.
 *  - Network fence: the page may only talk to the app itself and the three e2e emulators. Anything else is blocked
 *    and fails the test: the Firebase default emulator ports (other work on the machine may be using them), the
 *    live Firebase project, or any other host on the internet.
 */
import { test as base, expect } from '@playwright/test';
import { APP_URL, HOST, PORTS, ACCOUNT_ID, USERS } from './env.mjs';

export { expect, ACCOUNT_ID, USERS };
export { SUB_ACCOUNT_NAME } from './env.mjs';

const ALLOWED_ORIGINS = new Set([
  APP_URL,
  ...[PORTS.auth, PORTS.firestore, PORTS.functions].map((port) => `http://${HOST}:${port}`),
]);
const functionsOrigin = `http://${HOST}:${PORTS.functions}`;

/**
 * console.error output that is correct behaviour for the seeded data. Keep this list short and specific: an entry
 * needs the reason it is not a bug. `url` is matched against the resource the browser reported, when it gives one.
 */
const EXPECTED_CONSOLE_ERRORS = [
  {
    // The seeded sub-account has no Twilio credentials, so the server refuses the dialer's voice token with
    // failed-precondition (HTTP 400) and the app keeps the dialer offline. Chrome logs every non-2xx response.
    text: /^Failed to load resource: the server responded with a status of 400/,
    url: /\/getTwilioVoiceToken$/,
  },
];

const isExpected = (text, url) => EXPECTED_CONSOLE_ERRORS.some((e) => e.text.test(text) && (!e.url || e.url.test(url || '')));

/**
 * Requests outside the sandbox that are still blocked, but are not a problem. The Firestore SDK's WebChannel
 * transport probes connectivity with this image when a listen stream drops (signing out closes them all).
 */
const EXPECTED_BLOCKED = [/^https:\/\/www\.google\.com\/images\/cleardot\.gif(\?|$)/];

export const test = base.extend({
  /** Problems seen so far; the test fails at the end if any are left. `health.idle()` waits for the server calls in flight. */
  health: [async ({ context, page }, use) => {
    const problems = [];
    const callsInFlight = new Set();

    await context.route((url) => /^https?:$/.test(url.protocol) && !ALLOWED_ORIGINS.has(url.origin), (route) => {
      const url = route.request().url();
      if (!EXPECTED_BLOCKED.some((pattern) => pattern.test(url))) problems.push(`request outside the e2e sandbox blocked: ${url}`);
      return route.abort();
    });

    page.on('pageerror', (error) => problems.push(`uncaught page error: ${error.stack || error.message}`));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      const { url } = message.location();
      if (!isExpected(text, url)) problems.push(`console.error: ${text}${url ? ` (${url})` : ''}`);
    });
    page.on('request', (request) => { if (request.url().startsWith(functionsOrigin)) callsInFlight.add(request); });
    page.on('requestfinished', (request) => callsInFlight.delete(request));
    page.on('requestfailed', (request) => callsInFlight.delete(request));

    await use({
      problems,
      /**
       * Resolves once no Cloud Function call is in flight. Use it before leaving the page for good (a full
       * navigation, signing out): the browser cancels calls that are still running, and the app reports each
       * cancelled call as an error that no real failure caused.
       */
      idle: () => expect.poll(() => callsInFlight.size, { message: 'Cloud Function calls still in flight', timeout: 30_000 }).toBe(0),
    });

    expect(problems, 'the page reported errors during this test').toEqual([]);
  }, { auto: true }],
});

/** The sidebar of a sub-account (SubAccountLayout). */
export const subAccountNav = (page) => page.getByRole('navigation', { name: 'Sub-account' });

/** Signs in through the real login form. */
export async function signIn(page, { email, password }) {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Log In to Account' })).toBeVisible();
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign In with Password' }).click();
}
