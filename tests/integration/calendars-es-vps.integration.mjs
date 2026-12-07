/**
 * Page test: the Calendars page in Spanish, against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL, fake
 * e-mail / SMS providers). Fails when English interface text is left on the page (spanish-check.mjs); the customer's
 * data (calendar name, the contact who booked) stays as typed.
 * Covered (grows with each i18n/calendars-* batch):
 *   the calendar view: month, week and day, with a booking made on the public booking page
 *   the filter panel
 *   the appointment list (columns, status, search)
 *   the new appointment window
 *   the appointment's details
 * Run: node tests/integration/calendars-es-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/calendars', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, waitFor, mount, api, app, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: AccountCalendars } = await t.server.ssrLoadModule('/src/pages/account/AccountCalendars.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

// a booking calendar open every day, all day (UTC); one booking tomorrow at 10:30
const allDay = Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => [d, { enabled: true, slots: [{ start: '12:00 AM', end: '11:30 PM' }] }]));
await api('POST', `${A}/calendars`, {
  name: 'Consult', slug: 'consult', duration_minutes: 30, min_notice_minutes: 0, max_days_ahead: 120, availability_source: 'custom',
  custom_schedule: { timezone: 'UTC', weekly_hours: allDay }, reminders: { email_enabled: false, sms_enabled: false, offsets: [] },
});
const now = new Date();
const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 30);
const ymd = (d) => d.toISOString().slice(0, 10);
const pub = (method, url, body) => app.inject({ method, url, headers: { 'x-forwarded-for': '10.9.9.9', origin: 'http://localhost' }, ...(body ? { payload: body } : {}) }).then((r) => r.json());
const slots = (await pub('GET', `/v1/public/booking/${ACCOUNT}/consult/slots?from=${ymd(new Date(start.getTime() - 86400000))}&to=${ymd(new Date(start.getTime() + 86400000))}`)).slots || [];
const slot = slots.find((s) => Date.parse(s.start) === start.getTime()) || slots[0];
const booked = await pub('POST', `/v1/public/booking/${ACCOUNT}/consult/book`, { start: slot?.start, consent: true, contact: { name: 'Dragme Demo', email: 'dragme@example.com', phone: '+91 98765 43210' } });
check('booking page: the booking is made on the VPS', Boolean(booked.appointment_id), JSON.stringify(booked).slice(0, 300));
// the title the booking page stored ("<calendar> with <contact>") is the appointment's data, saved once in English
const apptTitle = (await t.db.pool.query('SELECT title FROM appointments WHERE id = $1', [booked.appointment_id])).rows[0]?.title || '';

// The customer's data: may stay as typed.
const DATA = [apptTitle, 'Consult', 'consult', 'Dragme Demo', 'Dragme', 'Demo', 'dragme@example.com', '+91 98765 43210', '+919876543210', 'Test Account', 'Test Owner', 'owner@example.com', 'Team Mate', 'mate@example.com', 'viewer@example.com'];
const noEnglish = (name, extraAllow = []) => {
  const left = englishLeft(document.body, { allow: [...DATA, ...extraAllow] });
  check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 8)));
};
const byText = (sel, s) => [...document.querySelectorAll(sel)].find((el) => el.textContent.trim() === s);
const radio = (label) => byText('[role="radio"]', label);
const tab = (label) => [...document.querySelectorAll('[role="tab"], button, a')].find((el) => el.textContent.trim().startsWith(label));

await act(async () => { await i18n.setLanguage('es'); });
await settle(5);
check('the page is in Spanish', i18n.currentLanguage() === 'es', i18n.currentLanguage());

await mount(h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/calendars`] }, h(Routes, null, h(Route, { path: '/account/:accountId/calendars', element: h(AccountCalendars) }))),
  h(ConfirmHost)));
await waitFor(() => text().includes('Dragme') || text().includes('Consult'));

/* ---- calendar view: month, week, day ---- */
check('month view: Spanish title, tabs, buttons and views', ['Calendarios', 'Vista de calendario', 'Lista de citas', 'Hoy', 'Mes', 'Semana', 'Día', 'Nueva cita'].every((s) => text().includes(s)), text().slice(0, 500));
noEnglish('month view');
if (radio('Semana')) await click(radio('Semana'));
await settle(5);
check('week view: shown', radio('Semana')?.getAttribute('aria-checked') === 'true', String(radio('Semana')?.getAttribute('aria-checked')));
noEnglish('week view');
if (radio('Día')) await click(radio('Día'));
await settle(5);
noEnglish('day view');
if (radio('Mes')) await click(radio('Mes'));
await settle(3);

/* ---- filter panel ---- */
const filterBtn = [...document.querySelectorAll('button[title="Filtrar vista"]')][0];
check('filter: the Spanish "Filtrar vista" button is there', Boolean(filterBtn));
if (filterBtn) {
  await click(filterBtn);
  await settle(3);
  check('filter panel: Spanish options', ['Mostrar', 'Todas', 'Citas', 'Bloqueadas'].every((s) => text().includes(s)), text().slice(0, 500));
  noEnglish('filter panel');
  await click(filterBtn);
  await settle(2);
}

/* ---- the appointment's details ---- */
const chip = [...document.querySelectorAll('button[draggable="true"]')].find((b) => /Consult|Dragme/.test(b.textContent));
check('month view: the booking shows', Boolean(chip), text().slice(0, 400));
if (chip) {
  await click(chip);
  await settle(5);
  noEnglish('appointment details');
  const close = [...document.querySelectorAll('button')].find((b) => ['Cerrar', 'Cancelar'].includes((b.getAttribute('aria-label') || b.textContent).trim()));
  if (close) await click(close);
  else document.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle(3);
}

/* ---- new appointment window ---- */
const newBtn = byText('button', 'Nueva cita');
if (newBtn) {
  await click(newBtn);
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')));
  check('new appointment window: Spanish title and fields', ['Nueva cita', 'Fecha *'].every((s) => text().includes(s)) || text().includes('Título'), text(document.querySelector('[role="dialog"]') || document.body).slice(0, 500));
  noEnglish('new appointment window');
  const cancel = byText('[role="dialog"] button', 'Cancelar');
  if (cancel) await click(cancel);
  else document.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle(3);
}

/* ---- appointment list ---- */
const listTab = tab('Lista de citas');
if (listTab) await click(listTab);
await waitFor(() => text().includes('Contacto'));
check('appointment list: Spanish columns and status, the contact as typed', ['Contacto', 'Estado', 'Hora', 'Calendario', 'Dragme Demo'].every((s) => text().includes(s)), text().slice(0, 600));
check('appointment list: Spanish search box', Boolean(document.querySelector('[aria-label="Buscar citas"]') || [...document.querySelectorAll('input')].some((i) => /Buscar/.test(i.placeholder || ''))));
noEnglish('appointment list');

await act(async () => { await i18n.setLanguage('en'); });
await finish();
