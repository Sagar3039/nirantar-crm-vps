/**
 * Signs in through the real login form, once per seeded user, and keeps the signed-in browser state for the other
 * specs (Firebase Auth stores its session in IndexedDB). If sign-in is broken, this fails and the rest is skipped.
 */
import { test, expect, signIn, subAccountNav, USERS, ACCOUNT_ID, SUB_ACCOUNT_NAME } from '../fixtures.js';

// The first calls after the emulators start are cold: each Cloud Function loads the whole functions/ codebase.
test.describe.configure({ timeout: 180_000 });

test('owner signs in and lands on the agency view', async ({ page }) => {
  await signIn(page, USERS.owner);

  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible({ timeout: 90_000 });
  const agencyNav = page.getByRole('navigation', { name: 'Agency' });
  await expect(agencyNav.getByRole('link', { name: 'Agency Dashboard' })).toBeVisible();
  await expect(agencyNav.getByRole('link', { name: 'Sub-Accounts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account menu' })).toContainText(USERS.owner.name);
  // One seeded sub-account, counted from Firestore through the real security rules.
  await expect(page.getByRole('link', { name: /^Sub-Accounts 1 / })).toBeVisible();

  await page.context().storageState({ path: USERS.owner.state, indexedDB: true });
});

test('staff signs in and lands in their sub-account, not the agency view', async ({ page }) => {
  await signIn(page, USERS.staff);

  await expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/dashboard$`), { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole('main').getByText(SUB_ACCOUNT_NAME, { exact: true })).toBeVisible();
  await expect(subAccountNav(page).getByRole('link', { name: 'Contacts' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account menu' })).toContainText(USERS.staff.name);

  await page.context().storageState({ path: USERS.staff.state, indexedDB: true });
});
