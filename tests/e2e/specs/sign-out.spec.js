/**
 * Signing out ends the session for real: the same browser can no longer open protected pages.
 */
import { test, expect, USERS, ACCOUNT_ID } from '../fixtures.js';

test.use({ storageState: USERS.owner.state });

test('sign out returns to the login page and locks the app again', async ({ page, health }) => {
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();

  await health.idle();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Log Out' }).click();

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Log In to Account' })).toBeVisible();

  const protectedPath = `/account/${ACCOUNT_ID}/dashboard`;
  await page.goto(protectedPath);
  await expect(page).toHaveURL(`/login?next=${encodeURIComponent(protectedPath)}`);
  await expect(page.getByRole('heading', { name: 'Log In to Account' })).toBeVisible();
});
