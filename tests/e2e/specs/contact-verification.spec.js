/**
 * An older login with an unconfirmed email and no phone can't reset its password with a code. End to end inside the
 * emulators: the reminder banner after sign-in, verifying the email with an emailed code, adding a phone with a texted
 * code (codes read from the emulator-only DevOutbox), a reset code then reaching that phone, and the owner seeing the
 * verified status on the Team page.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { test, expect, signIn, ACCOUNT_ID } from '../fixtures.js';
import { REPO_ROOT, PROJECT_ID, HOST, PORTS, USERS } from '../env.mjs';

process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${PORTS.firestore}`;
process.env.FIREBASE_AUTH_EMULATOR_HOST = `${HOST}:${PORTS.auth}`;
const admin = createRequire(path.join(REPO_ROOT, 'functions', 'package.json'))('firebase-admin');
const app = admin.apps.find((a) => a.name === 'e2e-verify-spec') || admin.initializeApp({ projectId: PROJECT_ID }, 'e2e-verify-spec');

const USER = USERS.unverified;
test.describe.configure({ mode: 'serial', timeout: 180_000 });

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
const banner = (page) => page.getByRole('region', { name: 'Verify your email or phone' });

let textedAt = 0;

test('after sign-in: a reminder, then the email verified with a code', async ({ page }) => {
  await signIn(page, USER);
  await expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/dashboard$`), { timeout: 90_000 });
  await expect(banner(page)).toContainText('Verify your email or phone so you can reset your password with a code.');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible(); // never blocks the app

  await banner(page).getByRole('button', { name: 'Verify Email' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`We'll email a 6-digit code to ${USER.email}`);
  const since = Date.now();
  await dialog.getByRole('button', { name: 'Send Code' }).click();
  const mail = await outbox('email', USER.email, since);
  expect(mail.category).toBe('verify_email_code');
  await dialog.getByLabel('6-digit code').fill(codeIn(mail));
  await dialog.getByRole('button', { name: 'Verify Email' }).click();
  await expect(page.getByText(`${USER.email} is verified.`)).toBeVisible();
  await expect(banner(page)).toBeHidden();
  expect((await app.auth().getUserByEmail(USER.email)).emailVerified).toBe(true);
});

test('Profile & Password: email Verified; a phone added with a texted code is Verified', async ({ page }) => {
  await signIn(page, USER);
  await expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/dashboard$`), { timeout: 90_000 });
  await page.goto(`/account/${ACCOUNT_ID}/settings-account?tab=my-profile`);
  await expect(page.getByTestId('email-verification')).toContainText('Verified');
  const phone = page.getByTestId('phone-verification');
  await phone.getByRole('button', { name: 'Add Phone' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Phone number').fill(USER.newPhone);
  const since = Date.now();
  textedAt = since;
  await dialog.getByRole('button', { name: 'Send Code' }).click();
  const text = await outbox('sms', USER.newPhone, since);
  await dialog.getByLabel('6-digit code').fill(codeIn(text));
  await dialog.getByRole('button', { name: 'Verify Phone' }).click();
  await expect(dialog).toBeHidden();
  await expect(phone).toContainText('Verified');
  await expect(phone.getByRole('button', { name: 'Change' })).toBeVisible();
  const login = await app.auth().getUserByEmail(USER.email);
  expect(login.phoneNumber).toBe(USER.newPhone);
  expect((await app.firestore().doc(`Users/${login.uid}`).get()).data().phone_verified).toBe(USER.newPhone);
});

test('now a reset code reaches the verified phone', async ({ page }) => {
  // One text per number per 30 s, whichever flow asks.
  const left = textedAt + 31_000 - Date.now();
  if (left > 0) await page.waitForTimeout(left);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email or phone number').fill(USER.newPhone);
  await dialog.getByLabel('Text me a code').check();
  const since = Date.now();
  await dialog.getByRole('button', { name: 'Send Code' }).click();
  const text = await outbox('sms', USER.newPhone, since);
  await dialog.getByLabel('6-digit code').fill(codeIn(text));
  await dialog.getByRole('button', { name: 'Verify Code' }).click();
  await expect(dialog.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
});

test.describe('the owner', () => {
  test.use({ storageState: USERS.owner.state });
  test('sees who has a verified email or phone on the Team page', async ({ page }) => {
    await page.goto('/settings?tab=team');
    const row = page.getByRole('row').filter({ hasText: USER.name });
    await expect(row).toContainText('Email verified', { timeout: 60_000 });
    await expect(row).toContainText('Phone verified');
    const staff = page.getByRole('row').filter({ hasText: USERS.staff.name });
    await expect(staff).toContainText('Email verified');
    await expect(staff).toContainText('No phone');
  });
});
