/**
 * Pages a signed-out visitor can reach, and the ones they cannot.
 */
import { test, expect, ACCOUNT_ID, SUB_ACCOUNT_NAME } from '../fixtures.js';

test('member portal: the sign-in page renders for a signed-out visitor', async ({ page }) => {
  await page.goto(`/portal/${ACCOUNT_ID}`);
  await expect(page.getByRole('banner')).toContainText('Member Portal');
  await expect(page.getByRole('heading', { name: SUB_ACCOUNT_NAME, level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sign In' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toBeEditable();
  await expect(page.getByRole('button', { name: 'Email Me a Sign-In Link' })).toBeVisible();
  // The seeded free offer is public.
  await expect(page.getByRole('button', { name: /Join Free.*Free Starter/ })).toBeVisible();
});

test('protected routes send a signed-out visitor to the login page', async ({ page }) => {
  for (const path of [`/account/${ACCOUNT_ID}/contacts`, '/dashboard']) {
    await page.goto(path);
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
    await expect(page.getByRole('heading', { name: 'Log In to Account' })).toBeVisible();
  }
});
