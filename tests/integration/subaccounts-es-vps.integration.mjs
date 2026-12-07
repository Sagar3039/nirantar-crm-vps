/**
 * Page test: the sub-account screens in Spanish, against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL).
 * Fails when English interface text is left on a translated screen (spanish-check.mjs); the customer's data (the
 * sub-account name, snapshot names, tags, e-mails, phones) and the saved values shown as they are (country names,
 * time zone labels, brand names, plan names) stay as typed.
 * Covered:
 *   the create sub-account wizard: start screen (snapshots, library, what your client gets), the 4 steps with their
 *     validation messages, the review and the "ready" screen
 *   the change-main-contact dialog (email: current value, new value, how to confirm, agency override; phone: value step)
 *   the sub-account form (new and editing)
 * Run: node tests/integration/subaccounts-es-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/sub-accounts', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const load = async (p) => (await t.server.ssrLoadModule(p)).default;
const Wizard = await load('/src/components/subaccounts/CreateSubAccountWizard.jsx');
const ChangeMainContactDialog = await load('/src/components/subaccounts/ChangeMainContactDialog.jsx');
const SubAccountForm = await load('/src/components/subaccounts/SubAccountForm.jsx');
const { COUNTRIES, TIMEZONES, timezoneOptionsWith } = await t.server.ssrLoadModule('/src/utils/countries.js');

// The customer's data and values shown as they are saved.
const DATA = ['Smile Dental', 'Dental funnel', 'Our dental setup', 'Shared franchise kit', 'Dental Starter', 'Healthcare', 'Sydney',
  'hello@smile.example', 'sam@smile.example', 'Sam', 'Smile', 'new.owner@example.com', 'owner@example.com', 'Agency', 'Test Account',
  ...COUNTRIES.map((c) => c.name), ...(TIMEZONES || []).map((z) => z.label || z), ...timezoneOptionsWith('America/Chicago').map((z) => z.label),
  'Facebook', 'LinkedIn', 'Twitter', 'Instagram', 'Pinterest', 'YouTube', 'Google Maps', 'Yelp', 'Starter', 'Pro', 'Enterprise'];
const noEnglish = (name) => {
  const left = englishLeft(document.body, { allow: DATA });
  check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 8)));
};
const show = async (el) => { await unmount(); await mount(el); };
const byId = (id) => document.getElementById(id);

await act(async () => { await i18n.setLanguage('es'); });
await settle(5);
check('the page is in Spanish', i18n.currentLanguage() === 'es', i18n.currentLanguage());

/* ---- the create sub-account wizard ---- */
const snapshots = { loading: false, error: '', items: [
  { id: 'my1', name: 'Dental funnel', description: 'Our dental setup' },
  { id: 'imp1', name: 'Shared franchise kit', imported_from: 'otherAgency' },
  { id: 'dental-starter', name: 'Dental Starter', is_prebuilt: true, category: 'Healthcare' },
] };
let created = null;
await show(h(Wizard, {
  open: true, onOpenChange: () => {}, snapshots, canUseSnapshots: true, defaultTimezone: 'Asia/Kolkata', agencyId: 'ag1',
  onCreate: async (x) => { created = x; return { id: 'NEWSUB00000000000001', name: x.account.name }; }, onAddPhone: () => {}, onSwitch: () => {},
}));
check('start screen in Spanish', ['Crear una subcuenta', 'Empezar desde una instantánea', 'Mi instantánea', 'Instantánea importada', 'Empezar en blanco', 'Qué recibe tu cliente', 'Conversaciones', 'Embudos de venta', 'Creador de sitios web'].every((s) => text().includes(s)), text().slice(0, 600));
check('start screen: blank by default', Boolean(btn('Continuar con una cuenta en blanco')));
noEnglish('wizard start screen');
await click(btn('Explorar todas las instantáneas'));
check('library shown, with a Spanish hide button', text().includes('Dental Starter') && Boolean(btn('Ocultar la biblioteca de instantáneas')));
noEnglish('wizard start screen with the library');
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.includes('Dental funnel')));
check('picking a snapshot: Spanish continue button', Boolean(btn('Continuar con Dental funnel')), text().slice(0, 400));
await click(btn('Continuar con Dental funnel'));

check('step 1: Spanish title, steps and snapshot badge', ['Nueva subcuenta', 'Nombre y categoría', 'Datos del negocio', 'Propietario del negocio', 'Revisión', 'Instantánea: Dental funnel'].every((s) => text().includes(s)), text().slice(0, 500));
await click(btn('Siguiente'));
check('step 1: the name error in Spanish', text().includes('Escribe el nombre del negocio.'), text().slice(0, 500));
noEnglish('wizard step 1 (error)');
await typeInto(byId('cw-name'), 'Smile Dental');
await typeInto(byId('cw-tags'), 'Sydney');
await act(async () => { byId('cw-tags').dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
await settle(3);
check('tags: Spanish remove label', Boolean(btn('Quitar la etiqueta Sydney')));
noEnglish('wizard step 1');
await click(btn('Siguiente'));

check('step 2: Spanish labels', ['Dirección', 'Ciudad', 'Código postal', 'País', 'Zona horaria', 'Teléfono del negocio', 'Sitio web'].every((s) => text().includes(s)), text().slice(0, 500));
await act(async () => { const s = byId('cw-country'); s.value = 'United States'; s.dispatchEvent(new t.w.Event('change', { bubbles: true })); });
await settle(3);
await act(async () => { const s = byId('cw-timezone'); s.value = 'America/Chicago'; s.dispatchEvent(new t.w.Event('change', { bubbles: true })); });
await settle(3);
check('step 2: the time zone hint in Spanish', /Define el número de teléfono predeterminado: US, código de área 312/.test(text()), text().slice(0, 700));
await typeInto(byId('cw-bemail'), 'not-an-email');
await click(btn('Siguiente'));
check('step 2: the e-mail error in Spanish', text().includes('Esa dirección de correo no parece válida.'), text().slice(0, 600));
noEnglish('wizard step 2');
await typeInto(byId('cw-bemail'), 'hello@smile.example');
await click(btn('Siguiente'));

check('step 3: Spanish labels and invite', ['Nombre', 'Apellido', 'Correo electrónico', 'Invitarlo como administrador de la subcuenta'].every((s) => text().includes(s)), text().slice(0, 500));
await click(btn('Siguiente'));
check('step 3: the owner e-mail error in Spanish', text().includes('Escribe el correo electrónico del propietario.'), text().slice(0, 500));
noEnglish('wizard step 3');
await typeInto(byId('cw-first'), 'Sam');
await typeInto(byId('cw-last'), 'Smile');
await typeInto(byId('cw-email'), 'sam@smile.example');
await click(btn('Siguiente'));

check('step 4: the review in Spanish, the data as typed', ['Nombre', 'Etiquetas', 'Zona horaria', 'Propietario', 'Invitar al propietario', 'Sí, como administrador de la subcuenta', 'Empieza desde', 'Instantánea: Dental funnel', 'Smile Dental', 'sam@smile.example'].every((s) => text().includes(s)), text().slice(0, 800));
noEnglish('wizard step 4 (review)');
await click(btn('Crear'));
await waitFor(() => text().includes('está lista'));
check('create sends the data unchanged', created?.account?.name === 'Smile Dental' && created?.account?.timezone === 'America/Chicago' && created?.account?.country === 'United States', JSON.stringify(created?.account));
check('ready screen in Spanish', ['Smile Dental está lista', 'Agregar un número de teléfono', 'La búsqueda empieza en', 'código de área 312', 'Cambiar a la subcuenta', 'Listo'].every((s) => text().includes(s)), text().slice(0, 600));
noEnglish('wizard ready screen');

/* ---- the change-main-contact dialog ---- */
await show(h(ChangeMainContactDialog, { accountId: ACCOUNT, field: 'email', open: true, onOpenChange: () => {}, onChanged: () => {} }));
await waitFor(() => text().includes('Correo principal actual'));
check('email dialog: Spanish title, intro and value step', ['Cambiar el correo principal', 'Para proteger la cuenta', 'Correo principal actual', 'Nuevo correo principal', 'Continuar', 'Cancelar'].every((s) => text().includes(s)), text().slice(0, 600));
noEnglish('change email: value step');
await typeInto(document.querySelector('input[type="email"]'), 'new.owner@example.com');
await click(btn('Continuar'));
await waitFor(() => text().includes('Confirma con un código'));
check('email dialog: how to confirm in Spanish', ['Confirma con un código enviado al contacto actual', 'Enviar un código por correo a', 'Enviar un código por SMS a'].every((s) => text().includes(s)), text().slice(0, 600));
const override = document.querySelector('[role="group"] input[type="checkbox"]');
if (override) {
  await click(override);
  check('email dialog: the agency override in Spanish', ['no puede recibir un código', 'Motivo', 'Cambiar sin código'].every((s) => text().includes(s)), text().slice(0, 700));
}
noEnglish('change email: how step');

await show(h(ChangeMainContactDialog, { accountId: ACCOUNT, field: 'phone', open: true, onOpenChange: () => {}, onChanged: () => {} }));
await waitFor(() => text().includes('Teléfono principal actual'));
check('phone dialog: Spanish title and value step', ['Cambiar el teléfono principal', 'Teléfono principal actual', 'Nuevo teléfono principal', 'Incluye el código de país.'].every((s) => text().includes(s)), text().slice(0, 600));
noEnglish('change phone: value step');

/* ---- the sub-account form ---- */
const base = { name: 'Smile Dental', status: 'active', plan: 'starter', email: '', phone: '', social_links: {} };
await show(h(SubAccountForm, { form: base, setForm: () => {}, agencies: [{ id: 'ag1', name: 'Agency' }] }));
check('form (new): Spanish sections and labels', ['Cuenta', 'Agencia *', 'Nombre de la cuenta *', 'Tipo de empresa', 'Estado', 'Activa', 'Propietario', 'Correo del propietario *', 'Dirección', 'Zona horaria', 'Redes sociales', 'Creamos un inicio de sesión'].every((s) => text().includes(s)), text().slice(0, 800));
noEnglish('sub-account form (new)');
await show(h(SubAccountForm, { form: { ...base, email: 'owner@example.com' }, setForm: () => {}, agencies: [], editingId: ACCOUNT }));
check('form (editing): Spanish change buttons and hint', Boolean(btn('Cambiar')) && text().includes('El correo del propietario es el administrador de la subcuenta.'), text().slice(0, 800));
noEnglish('sub-account form (editing)');

await act(async () => { await i18n.setLanguage('en'); });
await finish();
