/**
 * Signing in with a password, an emailed code or a texted code, and resetting a password with a code by email or
 * text, end to end: the real pages, the real Cloud Functions and Firebase Auth, inside the emulators. Codes are read
 * from DevOutbox, where the functions put them instead of sending them only inside the emulators (lib/devOutbox.js).
 * The seeded "reset" login (env.mjs) is the only one whose password changes here.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { test, expect, signIn, ACCOUNT_ID } from '../fixtures.js';
import { REPO_ROOT, PROJECT_ID, HOST, PORTS, USERS } from '../env.mjs';

process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${PORTS.firestore}`;
process.env.FIREBASE_AUTH_EMULATOR_HOST = `${HOST}:${PORTS.auth}`;
const admin = createRequire(path.join(REPO_ROOT, 'functions', 'package.json'))('firebase-admin');
const app = admin.apps.find((a) => a.name === 'e2e-reset-spec') || admin.initializeApp({ projectId: PROJECT_ID }, 'e2e-reset-spec');

const USER = USERS.reset;
// e2e-only passwords for the emulator login (never a real one).
const PASSWORDS = ['e2e-only-Reset-1aZ', 'e2e-only-Reset-2bY', 'e2e-only-Reset-3cX'];
let current = USER.password;

test.describe.configure({ mode: 'serial', timeout: 180_000 });

/** The newest message to `to` on `channel` since `since` (ms), from the emulator outbox. */
async function outbox(channel, to, since) {
  let found = null;
  await expect.poll(async () => {
    const snap = await app.firestore().collection('DevOutbox').where('to', '==', to).get();
    found = snap.docs.map((d) => d.data()).filter((m) => m.channel === channel && m.created_ms >= since).sort((a, b) => b.created_ms - a.created_ms)[0] || null;
    return Boolean(found);
  }, { message: `a ${channel} message to ${to}`, timeout: 60_000 }).toBe(true);
  return found;
}
const codeIn = (message) => message.text.match(/\b(\d{6})\b/)[1];
const landedInSubAccount = (page) => expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/dashboard$`), { timeout: 90_000 });

async function enterSignInCode(page, code) {
  await expect(page.getByRole('heading', { name: 'Enter Verification Code' })).toBeVisible();
  await page.locator('#otp-input').fill(code);
  await page.getByRole('button', { name: 'Verify & Continue' }).click();
}

/** The reset dialog from its code step on: code, new password, done (signed in). */
async function finishReset(page, code, password) {
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await dialog.getByLabel('6-digit code').fill(code);
  await dialog.getByRole('button', { name: 'Verify Code' }).click();
  await expect(dialog.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await dialog.getByLabel('New password', { exact: true }).fill(password);
  await dialog.getByLabel('Confirm new password').fill(password);
  await dialog.getByRole('button', { name: 'Change Password' }).click();
}

test('sign in with the password', async ({ page }) => {
  await signIn(page, { email: USER.email, password: current });
  await landedInSubAccount(page);
});

let textedLoginAt = 0;
test('sign in with a texted code', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Text me a code', pressed: false }).click();
  await page.getByLabel('Phone Number').fill(USER.phone.slice(3)); // +91 is the default country
  const since = Date.now();
  textedLoginAt = since;
  await page.getByRole('button', { name: 'Log In with OTP' }).click();
  const text = await outbox('sms', USER.phone, since);
  await enterSignInCode(page, codeIn(text));
  await landedInSubAccount(page);
});

test('sign in with an emailed code', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Email me a code', pressed: false }).click();
  await page.getByLabel('Email Address').fill(USER.email);
  const since = Date.now();
  await page.locator('form').getByRole('button', { name: 'Email me a code' }).click();
  const mail = await outbox('email', USER.email, since);
  expect(mail.category).toBe('login_code');
  await enterSignInCode(page, codeIn(mail));
  await landedInSubAccount(page);
});

test('forgot password: a code by email, a new password, signed in, every other session ended', async ({ page }) => {
  const before = (await app.auth().getUserByEmail(USER.email)).tokensValidAfterTime;
  await page.goto('/login');
  await page.getByLabel('Email Address').fill(USER.email);
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await expect(dialog.getByLabel('Email or phone number')).toHaveValue(USER.email);
  await dialog.getByLabel('Email me a code').check();
  const since = Date.now();
  await dialog.getByRole('button', { name: 'Send Code' }).click();
  await expect(dialog).toContainText(`If an account matches, we sent a 6-digit code to ${USER.email}`);
  const mail = await outbox('email', USER.email, since);
  expect(mail.category).toBe('password_reset_code');
  await finishReset(page, codeIn(mail), PASSWORDS[0]);
  current = PASSWORDS[0];
  await landedInSubAccount(page);

  const login = await app.auth().getUserByEmail(USER.email);
  expect(Date.parse(login.tokensValidAfterTime)).toBeGreaterThan(Date.parse(before));
  const notice = await outbox('email', USER.email, since);
  expect(notice.category).toBe('security_notice');
  expect(notice.subject).toMatch(/password was changed/i);
});

test('the new password signs in', async ({ page }) => {
  await signIn(page, { email: USER.email, password: current });
  await landedInSubAccount(page);
});

test('forgot password for an address without an account: the same answer, nothing sent', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email or phone number').fill('nobody@emu.test');
  await dialog.getByLabel('Email me a code').check();
  const since = Date.now();
  await dialog.getByRole('button', { name: 'Send Code' }).click();
  await expect(dialog).toContainText('If an account matches, we sent a 6-digit code to nobody@emu.test');
  await page.waitForTimeout(1500);
  const snap = await app.firestore().collection('DevOutbox').where('to', '==', 'nobody@emu.test').get();
  expect(snap.docs.filter((d) => d.data().created_ms >= since)).toHaveLength(0);
});

test('forgot password: a code by text to the typed number, only its last 2 digits shown', async ({ page }) => {
  // One text per number per 30 s, whichever flow asks: leave room after the texted sign-in above.
  const left = textedLoginAt + 31_000 - Date.now();
  if (left > 0) await page.waitForTimeout(left);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email or phone number').fill(USER.phone);
  await dialog.getByLabel('Text me a code').check();
  const since = Date.now();
  await dialog.getByRole('button', { name: 'Send Code' }).click();
  await expect(dialog).toContainText(`the phone number ending in ${USER.phone.slice(-2)}`);
  await expect(dialog).not.toContainText(USER.phone.slice(-4));
  const text = await outbox('sms', USER.phone, since);
  await finishReset(page, codeIn(text), PASSWORDS[1]);
  current = PASSWORDS[1];
  await landedInSubAccount(page);
  const notice = await outbox('sms', USER.phone, since + 1);
  expect(notice.category).toBe('security_notice');
  expect(notice.text).toMatch(/password was just changed/);
});

test('signed in, forgot the current password: change it with a code from Settings', async ({ page }) => {
  await signIn(page, { email: USER.email, password: current });
  await landedInSubAccount(page);
  await page.goto(`/account/${ACCOUNT_ID}/settings-account?tab=my-profile`);
  await page.getByRole('button', { name: 'Forgot your current password? Change it with a code instead' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Change password with a code' })).toBeVisible();
  await dialog.getByLabel(/^Email a code to r\*+@emu\.test$/).check();
  await expect(dialog.getByLabel(/^Text a code to •••• ••45$/)).toBeVisible();
  const since = Date.now();
  await dialog.getByRole('button', { name: 'Send Code' }).click();
  const mail = await outbox('email', USER.email, since);
  await finishReset(page, codeIn(mail), PASSWORDS[2]);
  current = PASSWORDS[2];
  await expect(page.getByText('Password changed. Every other device was signed out.')).toBeVisible();
  await expect(dialog).toBeHidden();
  // Still signed in on this device.
  await expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/settings-account`));
});

test('the password changed in Settings signs in', async ({ page }) => {
  await signIn(page, { email: USER.email, password: current });
  await landedInSubAccount(page);
});
