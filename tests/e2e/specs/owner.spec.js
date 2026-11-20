/**
 * The agency owner walks the main screens of the seeded sub-account. Data comes from tests/e2e/seed.mjs.
 */
import { test, expect, subAccountNav, USERS, ACCOUNT_ID, SUB_ACCOUNT_NAME } from '../fixtures.js';

test.use({ storageState: USERS.owner.state });

const account = (page) => `/account/${ACCOUNT_ID}/${page}`;
const pageHeading = (page, name) => page.getByRole('heading', { name, level: 1 });

test('agency view opens the seeded sub-account with its sidebar and dashboard', async ({ page }) => {
  await page.goto('/dashboard');
  await page.getByRole('navigation', { name: 'Agency' }).getByRole('link', { name: 'Sub-Accounts' }).click();
  await expect(pageHeading(page, 'Sub-Accounts')).toBeVisible();

  await page.getByRole('link', { name: SUB_ACCOUNT_NAME, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/account/${ACCOUNT_ID}/`));

  const nav = subAccountNav(page);
  for (const name of ['Dashboard', 'Conversations', 'Call Recordings', 'Calendars', 'Contacts', 'Opportunities', 'Payments', 'Memberships']) {
    await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  }

  await nav.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(account('dashboard') + '$'));
  await expect(pageHeading(page, 'Dashboard')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByText(SUB_ACCOUNT_NAME, { exact: true })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Pipeline by Stage' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Recent Activity' })).toBeVisible();
});

test('contacts: the list loads, a new contact is saved, listed and opens', async ({ page, health }) => {
  const stamp = Date.now().toString(36);
  const contact = { first: 'Zoe', last: `Smoke-${stamp}`, email: `zoe.smoke.${stamp}@example.com` };
  const fullName = `${contact.first} ${contact.last}`;

  await page.goto(account('contacts'));
  await expect(pageHeading(page, 'Contacts')).toBeVisible();
  const table = page.getByRole('region', { name: 'Contacts table' });
  await expect(table.getByRole('columnheader', { name: 'Email' })).toBeVisible();

  await page.getByRole('main').getByRole('button', { name: 'Add Contact' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add Contact' });
  await dialog.getByLabel('First Name').fill(contact.first);
  await dialog.getByLabel('Last Name').fill(contact.last);
  await dialog.getByLabel('Email').fill(contact.email);
  await dialog.getByRole('button', { name: 'Save Contact' }).click();

  // Saving opens the new contact.
  await expect(page).toHaveURL(new RegExp(account('contacts/') + '[^/]+$'));
  await expect(pageHeading(page, fullName)).toBeVisible();
  const contactUrl = page.url();

  // Back in the list it is there, and opening it from the row lands on the same contact.
  await subAccountNav(page).getByRole('link', { name: 'Contacts', exact: true }).click();
  const row = table.getByRole('row', { name: new RegExp(fullName) });
  await expect(row).toBeVisible();
  await expect(row).toContainText(contact.email);
  await row.getByText(fullName).click();
  await expect(page).toHaveURL(contactUrl);
  await expect(pageHeading(page, fullName)).toBeVisible();

  // A fresh load reads it back from Firestore through the security rules.
  await health.idle();
  await page.reload();
  await expect(pageHeading(page, fullName)).toBeVisible();
  await expect(page.getByRole('main').getByText(contact.email).first()).toBeVisible();
});

test('opportunities: the pipeline board loads', async ({ page }) => {
  await page.goto(account('opportunities'));
  await expect(pageHeading(page, 'Opportunities')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('button', { name: /^Pipeline: / })).toBeVisible();
  await expect(main.getByRole('radio', { name: 'Board' })).toBeChecked();
  await expect(main.getByRole('button', { name: 'Add Opportunity' }).first()).toBeEnabled();
});

test('conversations: the inbox loads', async ({ page }) => {
  await page.goto(account('conversations'));
  await expect(pageHeading(page, 'Conversations')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('tab', { name: 'Inbox' })).toHaveAttribute('aria-selected', 'true');
  await expect(main.getByRole('navigation', { name: 'Inbox filters' })).toBeVisible();
  await expect(main.getByRole('searchbox', { name: 'Search conversations' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'New Conversation' })).toBeEnabled();
});

test('calendars: the calendar loads', async ({ page }) => {
  await page.goto(account('calendars'));
  await expect(pageHeading(page, 'Calendars')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('tab', { name: 'Calendar View' })).toHaveAttribute('aria-selected', 'true');
  await expect(main.getByRole('radio', { name: 'Month' })).toBeChecked();
  await expect(main.getByRole('button', { name: /^Add appointment on / }).first()).toBeVisible();
  await expect(main.getByRole('button', { name: 'New Appointment' })).toBeEnabled();
});

test('call recordings: the seeded recordings are listed', async ({ page }) => {
  await page.goto(account('recordings'));
  await expect(pageHeading(page, 'Call Recordings')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('tab', { name: /^Recordings 4$/ })).toBeVisible();
  for (const who of ['Jane Cooper', 'Raj Patel', 'Old Call']) {
    await expect(main.getByRole('checkbox', { name: `Select recording with ${who}` })).toBeVisible();
  }
  await expect(main.getByText('4 recordings shown')).toBeVisible();
});

test('memberships: the seeded course and offer are listed', async ({ page }) => {
  await page.goto(account('memberships'));
  await expect(pageHeading(page, 'Memberships')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('button', { name: /^Getting Started 2 lessons/ })).toBeVisible();
  await main.getByRole('tab', { name: /^Offers 1$/ }).click();
  await expect(main.getByText('Free Starter').first()).toBeVisible();
});
