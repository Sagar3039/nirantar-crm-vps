/**
 * A staff member whose role leaves Payments out (seed.mjs). The app keeps locked features visible and offers a
 * way to ask for them, rather than hiding them.
 */
import { test, expect, subAccountNav, USERS, ACCOUNT_ID } from '../fixtures.js';

test.use({ storageState: USERS.staff.state });

test('a feature outside the staff role is shown locked, with a working "Request access"', async ({ page }) => {
  await page.goto(`/account/${ACCOUNT_ID}/dashboard`);
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();

  const nav = subAccountNav(page);
  await expect(nav.getByRole('link', { name: 'Contacts', exact: true })).toBeVisible();
  await nav.getByRole('link', { name: 'Payments (locked)' }).click();
  await expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/payments$`));

  const wall = page.getByRole('region', { name: 'Payments is locked' });
  await expect(wall.getByRole('heading', { level: 1 })).toContainText('have access to Payments');
  await expect(wall.getByRole('link', { name: 'Go back' })).toBeVisible();
  // The rest of the workspace is still there: this is a locked page, not a blank one.
  await expect(nav.getByRole('link', { name: 'Dashboard', exact: true })).toBeVisible();

  await wall.getByRole('button', { name: 'Request access' }).click();
  await expect(wall.getByRole('button', { name: 'Request sent' })).toBeDisabled();
});

test('staff cannot open the agency view', async ({ page }) => {
  await page.goto('/sub-accounts');
  await expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/dashboard$`));
  await expect(subAccountNav(page)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Agency' })).toHaveCount(0);
});
