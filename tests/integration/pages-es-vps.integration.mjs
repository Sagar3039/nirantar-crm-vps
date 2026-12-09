/**
 * Page test: the agency pages in Spanish (src/pages/*, namespace "pages"), against the REAL VPS API (vps-harness.mjs:
 * Fastify app + PostgreSQL). Fails when English interface text is left on a translated page (spanish-check.mjs).
 * Pages that embed another module's component (a report body, a settings tab, the suggestions board...) are checked
 * on the part this module owns: the page header and the page's own sections, marked below as `scope`.
 * Covered so far (grows with each i18n/pages-* batch):
 *   Automations, Agency Launchpad, Notifications, Affiliate Portal, Support, Template Library, Reports, Status,
 *   Sub-account Config, Pipelines (picker), Campaigns, Add-Ons, Ideas, Dashboard, Reselling, Platform Agencies,
 *   Account Snapshots, Public Pay, Public Booking (public pages: in the visitor's browser language),
 *   Team (members, sub-account access, roles, the invite and permissions dialogs)
 * Run: node tests/integration/pages-es-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/dashboard', quietErrors: ['not wrapped in act', 'Warning:'] });
const { h, act, check, settle, text, waitFor, mount, unmount, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const load = async (p) => (await t.server.ssrLoadModule(p)).default;
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');

// Brands and the customer's own data may stay as typed.
const DATA = ['Inasuitcase', 'Test Owner', 'owner@example.com', 'GoHighLevel', 'Razorpay'];
const DIAG = process.env.PAGES_ES_DIAG === '1';
// Text that other modules own and still show in English (reported to their owners), allowed here so this test
// checks the pages module only: the automation trigger name (namespace automation), the server's email status note
// (server/src/email/identities.js), the push set-up note (src/lib/push), the platform message topics (server).
const OTHERS = ['Cambió la etapa del pipeline', "Email isn't set up yet. The platform admin has to connect AWS in Platform Settings > Email.",
  /^Push notifications aren't set up on the server yet/, /^New features/];

const show = async (Page, { route = '/x', path = '/x' } = {}) => {
  await unmount();
  await mount(h(t.React.Fragment, null, h(MemoryRouter, { initialEntries: [route] }, h(Routes, null, h(Route, { path, element: h(Page) }))), h(ConfirmHost)));
  await settle(20);
};
const header = () => document.querySelector('header') || document.body;
const noEnglish = (name, root = document.body, extraAllow = []) => {
  const left = (root ? englishLeft(root, { allow: [...DATA, ...extraAllow] }) : [{ text: 'section not found' }])
    .filter((l) => !OTHERS.some((o) => (typeof o === 'string' ? l.text === o : o.test(l.text))));
  if (DIAG) console.log(`-- ${name}`, JSON.stringify(left.slice(0, 30)));
  check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 8)));
};
const has = (name, words) => check(`${name}: shows ${words.join(', ')}`, words.every((w) => text().includes(w)), text().slice(0, 500));

await act(async () => { await i18n.setLanguage('es'); });

/* ---- Automations ---- */
await show(await load('/src/pages/Automations.jsx'));
has('Automations', ['Automatizaciones']);
noEnglish('Automations');

/* ---- Agency Launchpad ---- */
await show(await load('/src/pages/AgencyLaunchpad.jsx'));
noEnglish('Agency Launchpad');

/* ---- Notifications ---- */
await show(await load('/src/pages/Notifications.jsx'));
has('Notifications', ['Notificaciones']);
noEnglish('Notifications');

/* ---- Affiliate Portal ---- */
await show(await load('/src/pages/AffiliatePortal.jsx'));
noEnglish('Affiliate Portal');

/* ---- Support ---- */
await show(await load('/src/pages/SupportPage.jsx'));
has('Support', ['Atención al cliente', 'Enviar un mensaje', 'Mis solicitudes']);
noEnglish('Support (header)', header());

/* ---- Template Library ---- */
await show(await load('/src/pages/TemplateLibrary.jsx'));
has('Template Library', ['Biblioteca de plantillas', 'Plantillas del sector', 'Tus instantáneas', 'Usar plantilla']);
// The templates' names and descriptions are the snapshots' data; the contents list is the snapshots module's.
const library = document.body.cloneNode(true);
library.querySelectorAll('article h3, article p.line-clamp-2, article dl').forEach((el) => el.remove());
noEnglish('Template Library', library);

/* ---- Reports ---- */
await show(await load('/src/pages/Reports.jsx'));
has('Reports', ['Informes', 'Todas las subcuentas']);
noEnglish('Reports (header)', header());

/* ---- Status ---- */
await show(await load('/src/pages/StatusPage.jsx'));
has('Status', ['Estado del sistema', 'Página de inicio', 'Iniciar sesión']);
noEnglish('Status (own parts)', document.querySelector('header'));
noEnglish('Status (links)', document.querySelector('nav'));

/* ---- Sub-account Config ---- */
await show(await load('/src/pages/SubAccountConfig.jsx'), { route: `/sub-accounts/${ACCOUNT}/config`, path: '/sub-accounts/:accountId/config' });
await waitFor(() => text().includes('Datos básicos'));
has('Sub-account Config', ['Datos básicos', 'Funciones y límites', 'Toda la configuración']);
noEnglish('Sub-account Config (header)', header());

/* ---- Pipelines (agency picker) ---- */
await show(await load('/src/pages/Pipelines.jsx'));
has('Pipelines', ['Embudos de venta', 'Subcuenta', 'No hay subcuentas']);
// The board under the picker is the pipeline module's (pipeline-es-vps covers it).
noEnglish('Pipelines (picker)', document.querySelector('label'));

/* ---- Campaigns ---- */
await show(await load('/src/pages/Campaigns.jsx'));
has('Campaigns', ['Campañas', 'Enviadas', 'Programadas']);
noEnglish('Campaigns (header)', header());

/* ---- Add-Ons ---- */
await show(await load('/src/pages/AddOns.jsx'));
has('Add-Ons', ['Complementos', 'Administrar facturación']);
noEnglish('Add-Ons (header)', header());

/* ---- Ideas ---- */
await show(await load('/src/pages/Ideas.jsx'));
has('Ideas', ['Ideas']);

/* ---- Reselling ---- */
await show(await load('/src/pages/Reselling.jsx'));
await waitFor(() => text().includes('Reventa') && !document.querySelector('[aria-busy="true"]'));
has('Reselling', ['Reventa']);
noEnglish('Reselling');
const tab = (label) => [...document.querySelectorAll('[role="tab"], button')].find((b) => b.textContent.replace(/\d+$/, '').trim() === label);
await t.click(tab('Planes'));
has('Reselling plans tab', ['Aún no hay planes']);
noEnglish('Reselling plans tab');
await t.click(tab('Clientes'));
has('Reselling clients tab', ['Ciclo de vida del cliente', 'Aún no hay clientes']);
noEnglish('Reselling clients tab');

/* ---- Team ---- */
await show(await load('/src/pages/Team.jsx'));
await waitFor(() => text().includes('Equipo') && !document.querySelector('[aria-busy="true"]'));
has('Team', ['Equipo', 'Miembros', 'Propietario de la agencia']);
noEnglish('Team');
const teamTab = (label) => [...document.querySelectorAll('[role="tab"], button')].find((b) => b.textContent.replace(/\d+$/, '').trim() === label);
await t.click(teamTab('Acceso a subcuentas'));
has('Team access tab', ['Test Account']);
noEnglish('Team access tab', document.body, ['Test Account']);
await t.click(teamTab('Roles y permisos'));
has('Team roles tab', ['Administrador de la plataforma', 'Lector']);
noEnglish('Team roles tab');
await t.click(teamTab('Miembros'));
await t.click([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Invitar miembro'));
await waitFor(() => Boolean(document.querySelector('[role="dialog"]')));
await t.click([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes('Permisos de funciones')));
noEnglish('Team invite dialog', document.querySelector('[role="dialog"]'));
await unmount();

/* ---- Dashboard ---- */
await show(await load('/src/pages/Dashboard.jsx'));
await waitFor(() => text().includes('Actividad reciente'));
has('Dashboard', ['Panel', 'Embudo abierto', 'Ingresos ganados', 'Actividad reciente', 'Cronómetro']);
noEnglish('Dashboard');

/* ---- Platform Agencies ---- */
await show(await load('/src/pages/PlatformAgencies.jsx'), { route: '/platform/agencies', path: '/platform/agencies' });
await waitFor(() => text().includes('Agencias') && !document.querySelector('[aria-busy="true"]'));
has('Platform Agencies', ['Agencias', 'Crear agencia']);
noEnglish('Platform Agencies (heading)', document.querySelector('h1')?.parentElement);

/* ---- Account Snapshots ---- */
await show(await load('/src/pages/AccountSnapshots.jsx'));
await waitFor(() => text().includes('Crear snapshot'));
has('Account Snapshots', ['Crear snapshot', 'Importar snapshot', 'Plantillas del sector', 'Tus snapshots']);
noEnglish('Account Snapshots (heading)', document.querySelector('h1')?.parentElement);

/* ---- Public pages: the language is the VISITOR's (browser), not the CRM user's ---- */
Object.defineProperty(globalThis.navigator, 'languages', { value: ['es-ES', 'es'], configurable: true });

/* ---- Public Pay (a link that is not valid: the page's own hint is in Spanish) ---- */
await show(await load('/src/pages/PublicPay.jsx'), { route: '/pay/invoice/not-a-token', path: '/pay/:type/:token' });
await waitFor(() => text().includes('Revisa el enlace'));
has('Public Pay (bad link)', ['Revisa el enlace que recibiste']);

/* ---- Public Booking ---- */
{
  const allDay = Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => [d, { enabled: true, slots: [{ start: '12:00 AM', end: '11:30 PM' }] }]));
  await t.api('POST', `/v1/accounts/${ACCOUNT}/calendars`, { name: 'Consulta', slug: 'consulta-es', duration_minutes: 30, availability_source: 'custom', custom_schedule: { timezone: 'UTC', weekly_hours: allDay } });
  await show(await load('/src/pages/PublicBooking.jsx'), { route: `/book/${ACCOUNT}/consulta-es`, path: '/book/:accountId/:slug' });
  await waitFor(() => text().includes('Selecciona fecha y hora'));
  has('Public Booking', ['Selecciona fecha y hora', 'Consulta']);
  noEnglish('Public Booking (heading)', [...document.querySelectorAll('h1, h2')].find((el) => el.textContent.includes('Selecciona'))?.parentElement, ['Consulta']);
}

await finish();
