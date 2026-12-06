/**
 * Page test against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL): Settings > Calendars of a sub-account,
 * the saves a person makes there, read back from the API (what the booking page and the Calendars page then use):
 *   Preferences: week start and the booking widget's time format -> "Save Preferences" -> stored, and shown again
 *     after the page is opened again
 *   Availability: a day switched off, the time zone changed -> "Save Changes" -> the schedule is stored
 *   Calendars: the pencil on a calendar -> rename, new duration -> "Save Changes" -> the calendar is updated
 * Run: node tests/integration/calendar-settings-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/settings?tab=calendars', quietErrors: ['not wrapped in act'] });
const { w, h, act, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, api, finish, toasts, ACCOUNT, UID } = t;
const { default: CalendarSettingsTab } = await t.server.ssrLoadModule('/src/components/settings/CalendarSettingsTab.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const weekly = Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d) => [d, { enabled: true, slots: [{ start: '09:00 AM', end: '05:00 PM' }] }]));
const cal = (await api('POST', `${A}/calendars`, {
  name: 'Consult', slug: 'consult', duration_minutes: 30, availability_source: 'custom',
  custom_schedule: { timezone: 'UTC', weekly_hours: weekly }, team_members: [{ user_id: UID, priority: 'medium' }], status: 'Active',
})).calendar;

const page = () => h(t.React.Fragment, null, h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/settings?tab=calendars`] }, h(Routes, null,
  h(Route, { path: '/account/:accountId/settings', element: h(CalendarSettingsTab, { accountId: ACCOUNT, isAdmin: true }) }))), h(ConfirmHost));
const byLabel = (label, root = document.body) => {
  const l = [...root.querySelectorAll('label')].find((x) => x.textContent.replace(/\s+/g, ' ').replace(/\*$/, '').trim() === label);
  return l ? document.getElementById(l.htmlFor) : null;
};
const select = async (el, value) => {
  if (!el) { check(`select ${value}: field not found`, false); return; }
  await act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
  });
  await settle(3);
};
const tab = (label) => [...document.querySelectorAll('[role="tab"], button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim().startsWith(label) && b.closest('[role="tablist"], nav, header, div'));
const toasted = (re) => toasts.list.some((x) => re.test(x.message));

/* ---- Preferences ---- */
await mount(page());
await waitFor(() => text().includes('Consult'), { tries: 60 });
await click(tab('Preferences'));
await waitFor(() => text().includes('App Preferences'));
const selects = () => [...document.querySelectorAll('select')];
const weekStart = () => selects().find((s) => [...s.options].some((o) => o.value === 'Saturday'));
const timeFormat = () => selects().find((s) => [...s.options].some((o) => o.value === '13:30'));
await select(weekStart(), 'Monday');
await select(timeFormat(), '13:30');
await click(btn('Save Preferences'));
await waitFor(() => toasted(/Preferences saved/));
check('preferences: "Preferences saved"', toasted(/Preferences saved/), JSON.stringify(toasts.list.slice(-2)));
const prefs = (await api('GET', `${A}/calendar-preferences`)).preferences || {};
check('preferences: stored (week starts Monday, 24-hour widget)', prefs.in_app?.week_starts_on === 'Monday' && prefs.widget?.time_format === '13:30', JSON.stringify(prefs));
await unmount();
await mount(page());
await click(tab('Preferences'));
await waitFor(() => timeFormat()?.value === '13:30');
check('preferences: shown again when the page is opened again', weekStart()?.value === 'Monday' && timeFormat()?.value === '13:30', `${weekStart()?.value} ${timeFormat()?.value}`);

/* ---- Availability ---- */
await click(tab('Availability'));
await waitFor(() => text().includes('Weekly') || text().includes('Time zone'), { tries: 60 });
const daySwitch = (day) => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.trim() === day); return l ? document.getElementById(l.htmlFor) : null; };
const fri = daySwitch('Friday') || daySwitch('Fri');
const wasOn = fri?.getAttribute('aria-checked') === 'true';
check('availability: Friday is on before the change', wasOn, fri ? fri.outerHTML.slice(0, 200) : 'no Friday switch');
await click(fri);
await select(byLabel('Time zone'), [...(byLabel('Time zone')?.options || [])].map((o) => o.value).find((v) => /Kolkata|Calcutta/.test(v)) || '');
const zone = byLabel('Time zone')?.value;
await click(btn('Save Changes'));
await waitFor(() => toasted(/Schedule saved/));
check('availability: "Schedule saved"', toasted(/Schedule saved/), JSON.stringify(toasts.list.slice(-2)));
const sched = (await api('GET', `${A}/calendar-schedules/${UID}`)).schedule || (await api('GET', `${A}/calendar-schedules/default`)).schedule || {};
check('availability: Friday off and the new time zone are stored', sched.weekly_hours?.Fri?.enabled === false && Boolean(zone) && sched.timezone === zone, JSON.stringify({ fri: sched.weekly_hours?.Fri, tz: sched.timezone, zone }));
check('availability: the other days are kept', sched.weekly_hours?.Mon?.enabled === true, JSON.stringify(sched.weekly_hours?.Mon));

/* ---- Calendars: edit a calendar ---- */
await click(tab('Calendars'));
await waitFor(() => Boolean(btn('Edit Consult')));
await click(btn('Edit Consult'));
await waitFor(() => Boolean(byLabel('Calendar name')));
await typeInto(byLabel('Calendar name'), 'Consult Call');
await typeInto(byLabel('Duration (minutes)'), '45');
const dialog = document.querySelector('[role="dialog"]');
await click(btn('Save Changes', dialog || document.body));
await waitFor(async () => (await api('GET', `${A}/calendars/${cal.id}`)).calendar?.name === 'Consult Call');
const saved = (await api('GET', `${A}/calendars/${cal.id}`)).calendar || {};
check('calendar: the new name and duration are stored', saved.name === 'Consult Call' && Number(saved.duration_minutes) === 45, JSON.stringify({ n: saved.name, d: saved.duration_minutes }));
check('calendar: the slug is kept (booking links still work)', saved.slug === 'consult', saved.slug);
await waitFor(() => !document.querySelector('[role="dialog"]') && text().includes('Consult Call'));
check('calendar: the dialog closes and the list shows the new name', !document.querySelector('[role="dialog"]') && text().includes('Consult Call'), text().slice(0, 400));
await finish();
