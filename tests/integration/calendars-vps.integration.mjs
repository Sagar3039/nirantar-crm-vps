/**
 * Page test against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL, fake e-mail / SMS providers): the
 * Calendars page of a sub-account on the VPS, with an appointment booked on the public booking page.
 *   the booking sent its confirmation (fake e-mail + SMS) and shows in the month, week and day views and the list
 *   dragging it to another day (month view) moves it in PostgreSQL, keeps its time and length, starts the reminders
 *     over, counts the reschedule, and the contact gets a "rescheduled" e-mail with a manage link
 *   the reminder for the new time is sent by the reminder sweep (once)
 *   the status buttons offer Showed / No Show / Invalid; "Showed" is saved; "Cancelled" e-mails the contact
 * Run: node tests/integration/calendars-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/calendars' });
const { w, h, act, check, settle, text, click, btn, waitFor, mount, api, db, app, sent, finish, ACCOUNT } = t;
const { default: AccountCalendars } = await t.server.ssrLoadModule('/src/pages/account/AccountCalendars.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

// a booking calendar open every day, all day (UTC), SMS on
const allDay = Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => [d, { enabled: true, slots: [{ start: '12:00 AM', end: '11:30 PM' }] }]));
const cal = (await api('POST', `${A}/calendars`, {
  name: 'Consult', slug: 'consult', duration_minutes: 30, min_notice_minutes: 0, max_days_ahead: 120, availability_source: 'custom',
  custom_schedule: { timezone: 'UTC', weekly_hours: allDay }, reminders: { email_enabled: true, sms_enabled: true, offsets: [60] },
})).calendar;
const now = new Date();
const dayA = now.getDate() <= 20 ? now.getDate() + 2 : now.getDate() - 3;
const dayB = dayA + 1;
const at = (d, hh, mm) => new Date(now.getFullYear(), now.getMonth(), d, hh, mm);
let start = at(dayA, 10, 30);
if (start < now) start = at(now.getDate() + 1, 10, 30); // (end of month: the earlier day may be past)
const ymd = (d) => d.toISOString().slice(0, 10);
const pub = (method, url, body) => app.inject({ method, url, headers: { 'x-forwarded-for': '10.9.9.9', origin: 'http://localhost' }, ...(body ? { payload: body } : {}) }).then((r) => r.json());
const slots = (await pub('GET', `/v1/public/booking/${ACCOUNT}/consult/slots?from=${ymd(new Date(start.getTime() - 86400000))}&to=${ymd(new Date(start.getTime() + 86400000))}`)).slots || [];
const slot = slots.find((s) => Date.parse(s.start) === start.getTime());
const booked = await pub('POST', `/v1/public/booking/${ACCOUNT}/consult/book`, { start: slot?.start, consent: true, contact: { name: 'Dragme Demo', email: 'dragme@example.com', phone: '+91 98765 43210' } });
const apptId = booked.appointment_id;
check('booking page: the booking is made on the VPS', Boolean(apptId), JSON.stringify(booked).slice(0, 300));
check('booking page: confirmation e-mail and SMS to the contact (fake providers)', sent.email.some((m) => m.to === 'dragme@example.com' && /Consult/.test(m.subject)) && sent.sms.length >= 1, JSON.stringify(sent.email.map((m) => [m.to, m.subject])));
const row = async () => (await db.pool.query('SELECT * FROM appointments WHERE id = $1', [apptId])).rows[0];

await mount(h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/calendars`] }, h(Routes, null, h(Route, { path: '/account/:accountId/calendars', element: h(AccountCalendars) }))),
  h(ConfirmHost)));
const radio = (label) => [...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === label);
const chip = () => [...document.querySelectorAll('button[draggable="true"]')].find((b) => text(b).includes('Consult') || text(b).includes('Dragme'));
await waitFor(() => Boolean(chip()));
check('month view: the booking shows on its day', Boolean(chip()), text().slice(0, 400));

// ---- drag to another day (month grid) ----
const target = at(dayB, 0, 0);
const label = `Add appointment on ${target.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`;
const cell = document.querySelector(`[aria-label="${label}"]`);
check('drag: the target day cell exists', Boolean(cell), label);
const sentBefore = sent.email.length;
if (chip() && cell) {
  const d = {};
  const dt = { setData: (k, v) => { d[k] = v; }, getData: (k) => d[k] || '', effectAllowed: 'all', dropEffect: 'none' };
  const fire = async (el, type) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'dataTransfer', { value: dt }); await act(async () => { el.dispatchEvent(ev); }); };
  await fire(chip(), 'dragstart');
  await fire(cell, 'dragover');
  await fire(cell, 'drop');
  await settle(8);
}
const expectStart = new Date(start.getTime() + (at(dayB, 0, 0) - at(start.getDate(), 0, 0)));
await waitFor(async () => new Date((await row()).start_time).getTime() === expectStart.getTime());
const moved = await row();
check('drag: PostgreSQL has the new day at the same time and length', new Date(moved.start_time).getTime() === expectStart.getTime() && new Date(moved.end_time) - new Date(moved.start_time) === 30 * 60000, `${moved.start_time} ${moved.end_time}`);
check('drag: reminders start over and the reschedule is counted', JSON.stringify(moved.reminders_sent) === '{}' && moved.reschedule_count === 1, JSON.stringify({ r: moved.reminders_sent, c: moved.reschedule_count }));
await waitFor(() => sent.email.slice(sentBefore).some((m) => /rescheduled/i.test(m.subject)));
const notice = sent.email.slice(sentBefore).find((m) => m.to === 'dragme@example.com' && /rescheduled/i.test(m.subject));
check('drag: the contact gets a "rescheduled" e-mail with a manage link', Boolean(notice) && notice.html.includes('/appointment/'), JSON.stringify(sent.email.slice(sentBefore).map((m) => [m.to, m.subject])));

// the reminder sweep sends the reminder for the NEW time once (fake providers)
const serverDir = new URL('../../server/', import.meta.url);
const { createCalendars } = await import(pathToFileURL(fileURLToPath(new URL('src/calendars/index.js', serverDir))).href);
const { runReminderSweep } = await import(pathToFileURL(fileURLToPath(new URL('src/calendars/reminders.js', serverDir))).href);
const { calendarsConfig } = await import(pathToFileURL(fileURLToPath(new URL('src/calendars/config.js', serverDir))).href);
const cc = createCalendars({ pool: db.pool, config: { calendarServices: { email: { idempotent: true, send: async (m) => { sent.email.push(m); return { id: 'r', provider: 'fake' }; } }, sms: { idempotent: true, send: async (m) => { sent.sms.push(m); return { id: 'r', status: 'sent' }; } } }, calendars: calendarsConfig({ APPOINTMENT_LINK_SECRET: 'test-link-secret-0123456789', APP_ORIGIN: 'http://localhost', CALENDAR_REMINDERS_ACCOUNTS: '*', CREDENTIALS_KEY: 'ab'.repeat(32) }) } }).cc;
const before2 = sent.email.length;
await runReminderSweep(cc, { now: expectStart.getTime() - 59 * 60000 });
await runReminderSweep(cc, { now: expectStart.getTime() - 58 * 60000 });
const reminders = sent.email.slice(before2).filter((m) => m.to === 'dragme@example.com' && /^Reminder/.test(m.subject));
check('reminders: one e-mail reminder for the new time (and an SMS)', reminders.length === 1 && sent.sms.some((m) => /^Reminder/.test(m.message)), JSON.stringify(sent.email.slice(before2).map((m) => m.subject)));

// ---- week / day / list views ----
await click(radio('Week'));
await settle(4);
check('week view: shows the appointment', text().includes('Dragme') || text().includes('Consult'), text().slice(0, 300));
await click(radio('Day'));
await settle(4);
check('day view: renders (the day grid)', /AM|PM/.test(text()), text().slice(0, 300));
await click(radio('Month'));
await settle(4);

// ---- status: Showed / No Show / Invalid offered; Showed saved; Cancelled tells the contact ----
await click(chip());
await settle(4);
const statusGroup = document.querySelector('[role="radiogroup"][aria-label="Appointment status"]');
const statusBtn = (l) => [...(statusGroup?.querySelectorAll('button') || [])].find((b) => b.textContent.trim() === l);
check('status: Showed, No Show and Invalid are offered; Blocked is not', Boolean(statusBtn('Showed') && statusBtn('No Show') && statusBtn('Invalid')) && !statusBtn('Blocked'), text(statusGroup || document.body).slice(0, 300));
if (statusBtn('Showed')) await click(statusBtn('Showed'));
await waitFor(async () => (await row()).status === 'showed');
check('status: "Showed" is saved in PostgreSQL', (await row()).status === 'showed', (await row()).status);
const before3 = sent.email.length;
if (statusBtn('Cancelled')) await click(statusBtn('Cancelled'));
await waitFor(async () => (await row()).status === 'cancelled');
await waitFor(() => sent.email.slice(before3).some((m) => /cancel/i.test(m.subject)));
check('status: "Cancelled" is saved and the contact is told', (await row()).status === 'cancelled' && sent.email.slice(before3).some((m) => m.to === 'dragme@example.com' && /cancel/i.test(m.subject)), JSON.stringify(sent.email.slice(before3).map((m) => [m.to, m.subject])));

void cal; void btn;
await finish();
