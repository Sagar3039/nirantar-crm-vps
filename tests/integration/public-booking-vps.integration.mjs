/**
 * Integration test: the public booking page (/book/:accountId/:slug), mounted in jsdom against the REAL VPS API
 * (vps-harness.mjs: Fastify app + PostgreSQL, fake e-mail / SMS providers). No one is signed in on this page.
 *   the page shows the calendar and only open dates are clickable
 *   picking a date and a time leads to the details form
 *   submitting without a name / email shows the errors and books nothing
 *   a complete form books the time: "You're booked", one appointment row with the contact, a confirmation e-mail
 *   the booked time is no longer offered
 * Run: node tests/integration/public-booking-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/book/acc1/consult' });
const { h, check, text, click, btn, typeInto, waitFor, mount, unmount, api, db, sent, settle, finish, ACCOUNT } = t;
const { default: PublicBooking } = await t.server.ssrLoadModule('/src/pages/PublicBooking.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

// A calendar open every day, all day (UTC), no minimum notice.
const allDay = Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => [d, { enabled: true, slots: [{ start: '12:00 AM', end: '11:30 PM' }] }]));
await api('POST', `${A}/calendars`, {
  name: 'Consult', slug: 'consult', duration_minutes: 30, min_notice_minutes: 60, max_days_ahead: 60, availability_source: 'custom',
  custom_schedule: { timezone: 'UTC', weekly_hours: allDay }, reminders: { email_enabled: true, sms_enabled: false, offsets: [60] },
});
const appts = async () => (await db.pool.query('SELECT * FROM appointments WHERE sub_account_id = $1', [ACCOUNT])).rows;

const page = () => h(MemoryRouter, { initialEntries: [`/book/${ACCOUNT}/consult`] }, h(Routes, null,
  h(Route, { path: '/book/:accountId/:slug', element: h(PublicBooking) })));
const openDays = () => [...document.querySelectorAll('[role="gridcell"]')].filter((b) => !b.disabled && /times available/.test(b.getAttribute('aria-label') || ''));
const timeButtons = () => [...document.querySelectorAll('li > button[aria-pressed]')];

await mount(page());
await waitFor(() => text().includes('Select a Date & Time'));
check('page: shows the calendar name', text().includes('Consult'), text().slice(0, 300));
await waitFor(() => openDays().length > 0 || Boolean(btn('Next month')));
if (!openDays().length && btn('Next month')) { await click(btn('Next month')); await waitFor(() => openDays().length > 0); }
check('page: open dates are offered', openDays().length > 0, text().slice(0, 500));
const closedPast = [...document.querySelectorAll('[role="gridcell"]')].filter((b) => b.disabled);
check('page: dates without times cannot be picked', closedPast.every((b) => /no times/.test(b.getAttribute('aria-label') || '')));

// pick the first open date with at least two free times (late at night today may have only one left, and booking
// it would rightly take the day off the list) and its first time
const timesOn = (d) => Number(/(\d+) times? available/.exec(d.getAttribute('aria-label') || '')?.[1] || 0);
const day = openDays().find((d) => timesOn(d) >= 2) || openDays()[0];
await click(day);
await waitFor(() => timeButtons().length > 0);
const firstTime = timeButtons()[0];
const firstLabel = firstTime?.textContent.trim();
await click(firstTime);
await click(btn('Next'));
await waitFor(() => text().includes('Enter Your Details'));
check('form: picking a time opens the details form', text().includes('Enter Your Details'), text().slice(0, 400));

// empty submit
await click(btn('Confirm Booking'));
await settle(5);
check('form: an empty name / email is refused with a message', document.querySelectorAll('[role="alert"], .text-red-400').length > 0 && !text().includes("You're booked"), text().slice(0, 600));
check('form: nothing is booked on an empty submit', (await appts()).length === 0);

// full submit
await typeInto(document.querySelector('input[autocomplete="name"]'), 'Booking Tester');
await typeInto(document.querySelector('input[autocomplete="email"]'), 'booking.tester@example.com');
const consent = document.querySelector('form input[type="checkbox"]');
if (consent) await click(consent);
await click(btn('Confirm Booking'));
await waitFor(() => text().includes("You're booked"), { tries: 120 });
check('book: the page says "You\'re booked"', text().includes("You're booked"), text().slice(0, 600));
const rows = await appts();
check('book: one appointment is saved', rows.length === 1, JSON.stringify(rows.map((r) => r.id)));
const contact = rows[0] ? (await db.pool.query('SELECT * FROM contacts WHERE id = $1', [rows[0].contact_id])).rows[0] : null;
check('book: the appointment is linked to a contact with the email given', contact?.email === 'booking.tester@example.com', JSON.stringify(contact && { email: contact.email, id: contact.id }));
check('book: a confirmation e-mail goes to the visitor (fake provider)', sent.email.some((m) => m.to === 'booking.tester@example.com'), JSON.stringify(sent.email.map((m) => m.to)));
await unmount();

// the booked time is gone from the page
await mount(page());
await waitFor(() => openDays().length > 0 || Boolean(btn('Next month')));
if (!openDays().length && btn('Next month')) { await click(btn('Next month')); await waitFor(() => openDays().length > 0); }
const sameDay = openDays().find((b) => b.getAttribute('aria-label').split(',').slice(0, 2).join(',') === day.getAttribute('aria-label').split(',').slice(0, 2).join(','));
if (sameDay) {
  await click(sameDay);
  await waitFor(() => timeButtons().length > 0);
  check('after booking: the booked time is not offered again', !timeButtons().some((b) => b.textContent.trim() === firstLabel), `${firstLabel} | ${timeButtons().slice(0, 3).map((b) => b.textContent.trim())}`);
} else {
  check('after booking: the day is still listed (other times open)', false, day.getAttribute('aria-label'));
}
await finish();
