/**
 * Page test: the Conversations right-rail Appointments panel (railPanels/AppointmentsPanel.jsx), in Spanish, against
 * the REAL VPS API (vps-harness.mjs; fake e-mail / SMS providers, nothing real is sent).
 *   empty: "No hay citas próximas"; another contact's appointment never shows
 *   add: book a free time on a booking calendar (the calendar's real availability); stored for this contact
 *   upcoming / past, "Buscar por nombre de calendario", status menu (saved in PostgreSQL)
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-appointments-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { w, h, act, check, settle, unmount, text, click, btn, typeInto, waitFor, mount, api, db, app, toasts, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: AppointmentsPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/AppointmentsPanel.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const A = `/v1/accounts/${ACCOUNT}`;

const allDay = Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => [d, { enabled: true, slots: [{ start: '12:00 AM', end: '11:30 PM' }] }]));
const cal = (await api('POST', `${A}/calendars`, { name: 'Consult', slug: 'consult', duration_minutes: 30, min_notice_minutes: 0, max_days_ahead: 120, availability_source: 'custom',
  custom_schedule: { timezone: 'UTC', weekly_hours: allDay }, reminders: { email_enabled: false, sms_enabled: false, offsets: [] } })).calendar;
const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
// someone else's booking (public booking page)
const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const pub = (method, url, body) => app.inject({ method, url, headers: { 'x-forwarded-for': '10.9.9.9', origin: 'http://localhost' }, ...(body ? { payload: body } : {}) }).then((r) => r.json());
const slots = (await pub('GET', `/v1/public/booking/${ACCOUNT}/consult/slots?from=${tomorrow}&to=${tomorrow}`)).slots || [];
await pub('POST', `${A.replace('/v1/accounts', '/v1/public/booking')}/consult/book`, { start: slots[5]?.start, consent: true, contact: { name: 'Other Person', email: 'other@example.com' } });
const apptsOf = async (id) => (await db.pool.query('SELECT id, status, booking_calendar_id, start_time FROM appointments WHERE sub_account_id = $1 AND contact_id = $2', [ACCOUNT, id])).rows;
const DATA = ['Jane Doe', 'Jane', 'jane@example.com', 'Consult', 'Test Owner', 'Team Mate', 'Follow-up visit', 'Bring the x-rays'];
const noEnglish = (name, extra = []) => { const left = englishLeft(document.body, { allow: [...DATA, ...extra] }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };

await act(async () => { await i18n.setLanguage('es'); });
await mount(h(t.React.Fragment, null, h(AppointmentsPanel, { accountId: ACCOUNT, contactId: jane.id, onClose: () => {} }), h(ConfirmHost)));
await waitFor(() => text().includes('No hay citas próximas'));
check('empty: title, Próximas / Pasadas and "No hay citas próximas"', ['Próximas', 'Pasadas', 'No hay citas próximas', 'Agregar'].every((s) => text().includes(s)), text().slice(0, 300));
check('empty: "Buscar por nombre de calendario"', document.querySelector('input[type="search"]')?.getAttribute('placeholder') === 'Buscar por nombre de calendario');
check('empty: another contact\'s booking is not shown', !text().includes('Other Person'));
noEnglish('empty panel');

await click(btn('Agregar'));
await waitFor(() => text().includes('Reservar una cita'));
const dialog = () => document.querySelector('[role="dialog"]');
const day = dialog().querySelector('input[type="date"]');
await typeInto(day, tomorrow);
const timeSelect = () => [...dialog().querySelectorAll('select')][1];
await waitFor(() => (timeSelect()?.options.length || 0) > 2 && [...timeSelect().options].slice(1).every((o) => o.value.slice(0, 10) >= tomorrow));
check('book: the day picked is tomorrow', day.value === tomorrow, `${day.value} ${timeSelect()?.options[1]?.value}`);
check('book: the calendar\'s free times are offered', (timeSelect()?.options.length || 0) > 2, String(timeSelect()?.options.length));
noEnglish('booking window', [...(timeSelect()?.options || [])].map((o) => o.textContent));
const pickTime = timeSelect().options[3].value;
await act(async () => { timeSelect().value = pickTime; timeSelect().dispatchEvent(new w.Event('change', { bubbles: true })); });
await click(btn('Reservar', dialog()));
await waitFor(async () => (await apptsOf(jane.id)).length === 1);
let rows = await apptsOf(jane.id);
check('book: stored for this contact at the picked time', rows.length === 1 && rows[0].booking_calendar_id === cal.id && new Date(rows[0].start_time).toISOString() === new Date(pickTime).toISOString(), JSON.stringify(rows));
await waitFor(() => text().includes('Consult') && !document.querySelector('[role="dialog"]'));
check('book: listed under Próximas, toast "Cita reservada"', text().includes('Consult') && toasts.list.some((x) => x.message === 'Cita reservada'), JSON.stringify(toasts.list.slice(-2)) + text().slice(0, 300));
noEnglish('panel with an appointment', [document.querySelector('ul li p')?.textContent || '']);

const search = document.querySelector('input[type="search"]');
await typeInto(search, 'zzz');
await settle(3);
check('search: no match', text().includes('Nada coincide con tu búsqueda.'));
await typeInto(search, 'cons');
await settle(3);
check('search: by calendar name', !text().includes('Nada coincide'));

const status = document.querySelector('select[aria-label^="Estado de"]');
check('status: a Spanish status menu', Boolean(status) && [...status.options].some((o) => o.textContent === 'Confirmada'));
await act(async () => { status.value = 'confirmed'; status.dispatchEvent(new w.Event('change', { bubbles: true })); });
await waitFor(async () => (await apptsOf(jane.id))[0]?.status === 'confirmed');
check('status: saved in PostgreSQL', (await apptsOf(jane.id))[0]?.status === 'confirmed');

// "Custom date/time" (GHL): any date and time, no free slot needed; same fields as the contact page's form
await typeInto(document.querySelector('input[type="search"]'), '');
await click(document.querySelector('[data-testid="rail-appointments-add"]'));
await waitFor(() => Boolean(document.querySelector('[data-testid="rail-appointment-dialog"]')));
const radio = (label) => [...document.querySelectorAll('[role="dialog"] [role="radio"]')].find((b) => b.textContent.trim() === label);
check('custom: slot booking is the default when calendars exist', radio('Horario libre')?.getAttribute('aria-checked') === 'true');
await click(radio('Fecha y hora personalizadas'));
const q = (id) => document.querySelector(`[data-testid="${id}"]`);
check('custom: title, date, start/end, optional calendar, assignee and notes', ['rail-appointment-title', 'rail-appointment-date', 'rail-appointment-start', 'rail-appointment-end', 'rail-appointment-calendar', 'rail-appointment-assignee', 'rail-appointment-notes'].every((id) => q(id)));
noEnglish('custom booking window', [document.querySelector('ul li p')?.textContent || '']);
const later = new Date(Date.now() + 2 * 86400000);
await typeInto(q('rail-appointment-date'), `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-${String(later.getDate()).padStart(2, '0')}`);
await typeInto(q('rail-appointment-title'), 'Follow-up visit');
await typeInto(q('rail-appointment-start'), '15:00');
await typeInto(q('rail-appointment-end'), '14:00');
await click(btn('Reservar', document.querySelector('[role="dialog"]')));
await waitFor(() => text().includes('La hora de fin debe ser posterior a la de inicio.'));
check('custom: end before start is refused (Spanish)', text().includes('La hora de fin debe ser posterior a la de inicio.'), JSON.stringify([q('rail-appointment-start')?.value, q('rail-appointment-end')?.value, q('rail-appointment-date')?.value]) + document.querySelector('[role="dialog"]')?.textContent.slice(-300));
await typeInto(q('rail-appointment-end'), '15:45');
await typeInto(q('rail-appointment-notes'), 'Bring the x-rays');
const before = (await apptsOf(jane.id)).length;
await click(btn('Reservar', document.querySelector('[role="dialog"]')));
await waitFor(async () => (await apptsOf(jane.id)).length === before + 1);
const custom = (await db.pool.query("SELECT title, owner_uid, start_time, end_time, booking_calendar_id FROM appointments WHERE sub_account_id = $1 AND contact_id = $2 AND title = 'Follow-up visit'", [ACCOUNT, jane.id])).rows[0];
check('custom: saved with 45 minutes, assigned to me, no calendar', Boolean(custom) && (new Date(custom.end_time) - new Date(custom.start_time)) === 45 * 60000 && custom.owner_uid === t.UID && !custom.booking_calendar_id, JSON.stringify(custom));
await waitFor(() => text().includes('Follow-up visit') && !document.querySelector('[role="dialog"]'));
check('custom: listed under Próximas', text().includes('Follow-up visit'));

// a sub-account without a booking calendar: the window opens on Custom date/time
await api('PATCH', `${A}/calendars/${cal.id}`, { is_active: false });
await unmount();
await mount(h(t.React.Fragment, null, h(AppointmentsPanel, { accountId: ACCOUNT, contactId: jane.id, onClose: () => {} }), h(ConfirmHost)));
await waitFor(() => text().includes('Follow-up visit'));
await click(document.querySelector('[data-testid="rail-appointments-add"]'));
await waitFor(() => Boolean(document.querySelector('[data-testid="rail-appointment-title"]')));
check('no calendar: opens on Custom date/time', radio('Fecha y hora personalizadas')?.getAttribute('aria-checked') === 'true');
await click(btn('Cancelar', document.querySelector('[role="dialog"]')));
await waitFor(() => !document.querySelector('[role="dialog"]'));

await typeInto(document.querySelector('input[type="search"]'), '');
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === 'Pasadas'));
await settle(3);
check('past: none yet', text().includes('No hay citas pasadas'));

await act(async () => { await i18n.setLanguage('en'); });
await finish();
