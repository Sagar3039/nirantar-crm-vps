/**
 * Integration test: the Calendars page (src/pages/account/AccountCalendars.jsx) mounted for real in jsdom against the
 * REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL; Firebase is sign-in only). docs/audit/CALENDARS_SWEEP_2026-11-22.md:
 *   the Upcoming rail leaves out cancelled bookings (it counted them as "scheduled")
 *   a booking made elsewhere (public page, sync, a teammate) appears after the live event, without reloading
 *   dragging an appointment to another day moves it (same time of day), resets its reminders and records the move
 *   Calendly / Cal.com imports have no Edit button in the list (they are read-only, as in the details dialog)
 *   "Write this appointment to your connected calendar" shows only when the user has a calendar connected
 *   the page never touches Firestore
 * Run: node tests/integration/calendars.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/calendars' });
const { w, h, act, check, settle, text, click, btn, waitFor, mount, api, db, toasts, mock, finish, ACCOUNT } = t;
const { default: AccountCalendars } = await t.server.ssrLoadModule('/src/pages/account/AccountCalendars.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const now = new Date();
const dayA = now.getDate() <= 20 ? now.getDate() + 2 : now.getDate() - 3;
const dayB = dayA + 1;
const at = (d, hh, mm) => new Date(now.getFullYear(), now.getMonth(), d, hh, mm).toISOString();
const future = (days, hh = 11) => { const d = new Date(now.getTime() + days * 86400000); d.setHours(hh, 0, 0, 0); return d.toISOString(); };
const appt = (fields) => api('POST', `${A}/appointments`, fields).then((r) => r.appointment);
const drag1 = await appt({ title: 'Dragme Demo', start_time: at(dayA, 10, 30), end_time: at(dayA, 11, 15), status: 'scheduled', type: 'meeting' });
await db.pool.query(`UPDATE appointments SET reminders_sent = '{"1440":"x"}'::jsonb WHERE id = $1`, [drag1.id]);
await appt({ title: 'Upcoming Consult', start_time: future(3), end_time: future(3, 12), status: 'scheduled' });
await appt({ title: 'Cancelled Consult', start_time: future(4), end_time: future(4, 12), status: 'cancelled' });
await appt({ title: 'Calendly Import', start_time: future(5), end_time: future(5, 12), status: 'scheduled', source: 'calendly' });
const firestoreBefore = mock.log.length;

await mount(h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/calendars`] }, h(Routes, null, h(Route, { path: '/account/:accountId/calendars', element: h(AccountCalendars) }))),
  h(ConfirmHost)));
const upcomingSection = () => [...document.querySelectorAll('section, div')].find((el) => el.querySelector('h2, h3') && /^Upcoming/.test(text(el.querySelector('h2, h3')).trim()) && el.querySelector('ul'));
await waitFor(() => Boolean(upcomingSection() && text(upcomingSection()).includes('Upcoming Consult')));
const rail = upcomingSection();
check('upcoming: lists scheduled future bookings', rail && text(rail).includes('Upcoming Consult'), text(rail || document.body).slice(0, 400));
check('upcoming: leaves out cancelled bookings', rail && !text(rail).includes('Cancelled Consult'), text(rail || document.body).slice(0, 400));

// live: an appointment written elsewhere shows up after the live event, without reloading
await appt({ title: 'Booked Online Just Now', start_time: future(6), end_time: future(6, 12), status: 'scheduled', source: 'public_booking' });
t.stream.emit({ entity_type: 'appointment', op: 'insert' });
await waitFor(() => text(upcomingSection() || document.body).includes('Booked Online Just Now'));
check('live: a booking made on the booking page appears without reloading', text(upcomingSection()).includes('Booked Online Just Now'), text(upcomingSection() || document.body).slice(0, 400));

// drag to reschedule (month grid): same time of day on the new date, reminders start over
const chip = [...document.querySelectorAll('button[draggable="true"]')].find((b) => text(b).includes('Dragme Demo'));
check('drag: the appointment chip is draggable', Boolean(chip));
const target = new Date(now.getFullYear(), now.getMonth(), dayB);
const label = `Add appointment on ${target.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`;
const cell = document.querySelector(`[aria-label="${label}"]`);
check('drag: the target day cell exists', Boolean(cell), label);
if (chip && cell) {
  const d = {};
  const dt = { setData: (k, v) => { d[k] = v; }, getData: (k) => d[k] || '', effectAllowed: 'all', dropEffect: 'none' };
  const fire = async (el, type) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'dataTransfer', { value: dt }); await act(async () => { el.dispatchEvent(ev); }); };
  await fire(chip, 'dragstart');
  await fire(cell, 'dragover');
  await fire(cell, 'drop');
  await settle(6);
}
const row = async () => (await db.pool.query('SELECT * FROM appointments WHERE id = $1', [drag1.id])).rows[0];
await waitFor(async () => new Date((await row()).start_time).getDate() === dayB);
const moved = await row();
const movedStart = new Date(moved.start_time);
check('drag: moved to the dropped day', movedStart.getDate() === dayB, String(moved.start_time));
check('drag: keeps its time of day and length', movedStart.getHours() === 10 && movedStart.getMinutes() === 30 && new Date(moved.end_time) - movedStart === 45 * 60000, `${moved.start_time} ${moved.end_time}`);
check('drag: reminders start over and the move is recorded', JSON.stringify(moved.reminders_sent) === '{}' && new Date(moved.extra.previous_start_time).toISOString() === at(dayA, 10, 30) && Boolean(moved.extra.rescheduled_at), JSON.stringify({ r: moved.reminders_sent, e: moved.extra }));
check('drag: says where it moved', toasts.list.some((x) => x.type === 'success' && x.message.startsWith('Moved to')), JSON.stringify(toasts.list));
const calendlyChip = [...document.querySelectorAll('button')].find((b) => text(b).includes('Calendly Import') && b.closest('[role="button"]'));
check('drag: read-only imports are not draggable', !calendlyChip || calendlyChip.getAttribute('draggable') !== 'true');

// no connected calendar: the "write to your calendar" choice is not offered
await click(btn('New Appointment'));
check('new appointment: no connected calendar, so no "write to your calendar" choice', !text().includes('Write this appointment to your connected calendar'), text().slice(0, 300));
await click(btn('Cancel'));

// appointment list: Calendly / Cal.com rows have no Edit (read-only, like the details dialog)
const listTab = [...document.querySelectorAll('button, a')].find((b) => text(b).trim().startsWith('Appointment List'));
check('list: the Appointment List tab exists', Boolean(listTab));
if (listTab) await click(listTab);
if (btn('All')) await click(btn('All'));
check('list: a CRM appointment can be edited', Boolean(btn('Edit Upcoming Consult')));
check('list: a Calendly import has no Edit button', !btn('Edit Calendly Import') && text().includes('Calendly Import'));

check('the page never reads or writes Firestore', mock.log.length === firestoreBefore && ![...mock.store.keys()].some((k) => /^(Appointment|BookingCalendar|CalendarPreferences)\//.test(k)));
await finish();
