/**
 * The Conversations right panel like GHL's Contact Details, on the REAL components in jsdom (the VPS API faked by
 * contact-panel-api-mock.js, the pipeline's opportunities list by a stub):
 *   - All fields: Contact, General info and EVERY custom-field folder of the sub-account (empty ones too), search
 *   - inline edit: click a value, it becomes an input; blur / Enter saves only that field, Esc cancels, "Saved" shows;
 *     the contact page's validation; a failed save puts the old value back
 *   - custom fields save as custom_fields.<id>; DND writes only the changed channel; Actions: workflows, client portal
 *   - the right rail: ?view= opens a panel, the icons switch it, the open tab is remembered per user, Spanish texts
 *
 * Part of `npm run test:pages`. Run from the project root: node tests/integration/conversation-contact-panel.integration.mjs
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/acc1/conversations', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.ResizeObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
console.warn = () => {};
globalThis.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const MOCK = here('./firebase-mock.js');
const API = here('./contact-panel-api-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: MOCK })),
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
    ...['lib/contactsWrite', 'lib/contactsApi', 'lib/customSchema', 'lib/vpsRecords', 'components/marketing/memberships/membershipsApi']
      .map((m) => ({ find: new RegExp(`^@/${m.replace(/\//g, '\\/')}$`), replacement: API })),
    { find: /^@\/components\/pipeline\/modal\/ContactOpportunities$/, replacement: here('./contact-panel-opps-stub.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MemoryRouter, Routes, Route, useLocation } = await import('react-router-dom');
const { panel } = await server.ssrLoadModule(API);
const { default: ConversationContextPanel } = await server.ssrLoadModule('/src/components/conversations/ConversationContextPanel.jsx');
const { default: RightRail } = await server.ssrLoadModule('/src/components/contactWorkspace/RightRail.jsx');
const { default: useRailView } = await server.ssrLoadModule('/src/components/contactWorkspace/useRailView.js');
const { default: ContactWorkspace } = await server.ssrLoadModule('/src/components/contactWorkspace/ContactWorkspace.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const i18n = await server.ssrLoadModule('/src/i18n/index.js');
console.log('modules loaded');
const h = React.createElement;

const ME = { uid: 'u1', email: 'agent@example.com', displayName: 'Agent' };
const TEAM = [{ id: 'u1', email: 'agent@example.com', full_name: 'Agent' }, { id: 'u2', email: 'sam@example.com', full_name: 'Sam' }];

const seed = () => {
  panel.reset();
  localStorage.clear();
  panel.contact = {
    id: 'c1', sub_account_id: 'acc1', first_name: 'Alice', last_name: 'Tan', email: 'alice@x.com', phone: '+919800000001',
    company: 'Acme', city: 'Delhi', tags: ['VIP'], assigned_to: 'u1', created_date: '2026-11-02T10:00:00Z', created_by_name: 'Asha',
    custom_fields: { cf_budget: '10L' }, dnd_settings: { sms: true },
  };
  panel.folders = [{ id: 'f1', name: 'Investment', position: 1 }, { id: 'f2', name: 'Franchise', position: 2 }, { id: 'f3', name: 'Empty folder', position: 3 }];
  panel.fields = [
    { id: 'cf_budget', field_name: 'Budget', field_type: 'text', folder: 'Investment' },
    { id: 'cf_city', field_name: 'Preferred city', field_type: 'text', folder: 'Franchise' },
    { id: 'cf_loose', field_name: 'Loose note', field_type: 'text' },
    { id: 'cf_deal', field_name: 'Deal only', field_type: 'text', object_type: 'Opportunity', folder: 'Franchise' },
  ];
  panel.workflows = [{ id: 'w1', name: 'Welcome series', status: 'active' }, { id: 'w2', name: 'Nurture', status: 'active' }];
  panel.runs = [{ id: 'r1', contact_id: 'c1', automation_id: 'w1', status: 'active', created_at: '2026-12-01T00:00:00Z' }];
};

const settle = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const click = async (el) => { await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); await settle(3); };
const setValue = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(2);
};
const key = async (el, k) => { await act(async () => { el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true })); }); await settle(3); };
const blur = async (el) => { await act(async () => { el.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: null })); }); await settle(4); };

function Harness() {
  const [view, setView] = useRailView();
  const [open, setOpen] = React.useState(true);
  const loc = useLocation();
  return h('div', null,
    h('output', { id: 'loc' }, loc.search),
    h(ConversationContextPanel, {
      contact: { id: 'c1', first_name: 'Alice', last_name: 'Tan', sub_account_id: 'acc1' }, accountId: 'acc1', conversationId: 'c1',
      visible: open, view, onViewChange: setView, onClose: () => setOpen(false), teamMembers: TEAM, currentUser: ME,
      contactHref: '/account/acc1/contacts/c1',
    }),
    h(RightRail, { view, open, onPick: (id) => { if (open && id === view) setOpen(false); else { setView(id); setOpen(true); } } }),
    h(ConfirmHost));
}

let root;
const mount = async (url = '/account/acc1/conversations') => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [url] }, h(Routes, null, h(Route, { path: '/account/:accountId/conversations', element: h(Harness) })))); });
  await settle(10);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const results = [];
const check = (name, cond, detail = '') => { results.push([cond ? 'PASS' : 'FAIL', name, cond ? '' : detail]); };

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const field = (k) => $(`[data-field="${k}"]`);
const valueButton = (k) => field(k)?.querySelector('button[data-inline-value]');
const inputOf = (k) => field(k)?.querySelector('input, select, textarea');
const sectionTitles = () => $$('[data-section] h3 button').map((b) => b.textContent.replace(/\d+$/, '').trim());
const updates = () => panel.calls.filter((c) => c.name === 'updateContact').map((c) => c.args[2]);
const tabBtn = (name) => $$('[role="tab"]').find((b) => b.textContent.trim() === name);

/* ------------------------------------------------------------------------------------------------ All fields -- */
seed();
await mount();
check('only this contact is read', panel.calls.some((c) => c.name === 'pgGetContact' && c.args[1] === 'c1'), JSON.stringify(panel.calls.map((c) => c.name)));
check('header: name, open-contact link in a new tab', $('[data-testid="panel-contact-name"]')?.textContent === 'Alice Tan'
  && $('a[href="/account/acc1/contacts/c1"]')?.getAttribute('target') === '_blank');
check('header: owner picker (Unassigned + team), followers, tags', $('#panel-owner')?.value === 'u1'
  && [...$('#panel-owner').options].map((o) => o.textContent).join('|') === 'Unassigned|Agent|Sam' && document.body.textContent.includes('VIP'));
check('three tabs: All fields | DND | Actions', $$('[role="tab"]').map((b) => b.textContent.trim()).join('|') === 'All fields|DND|Actions');
check('All fields: Contact, Business and address (GHL General info), then every custom folder (empty one too), then the loose fields',
  sectionTitles().join('|') === 'Contact|Business and address|Investment|Franchise|Empty folder|Other fields', sectionTitles().join('|'));
check('custom folders hold their fields (opportunity fields left out)', field('cf-cf_budget') && field('cf-cf_city') && !field('cf-cf_deal')
  && $('[data-section="folder-f3"]')?.textContent.includes('No fields in this folder yet.'));
check('custom value shows', valueButton('cf-cf_budget')?.textContent.includes('10L'));
check('General info fields shown', ['company', 'address', 'city', 'country', 'state', 'postal_code', 'website', 'timezone', 'linkedin'].every((k) => field(k)), '');
check('email verification row + exclude box', $('[data-testid="email-verification"]')?.textContent.includes('Not verified')
  && $('[data-testid="email-verification"]')?.textContent.includes('Verify here'));
check('no big Save button', !$$('button').some((b) => /Save Details/i.test(b.textContent)));

// inline edit: blur saves only that field
await click(valueButton('city'));
check('click turns the value into an input', inputOf('city')?.tagName === 'INPUT' && document.activeElement === inputOf('city'));
await setValue(inputOf('city'), 'Pune');
await blur(inputOf('city'));
check('blur saves that one field', JSON.stringify(updates().at(-1)) === '{"city":"Pune"}', JSON.stringify(updates()));
check('the new value shows with a Saved tick', valueButton('city')?.textContent.includes('Pune') && field('city')?.querySelector('[data-saved]'));

// Esc cancels
const before = updates().length;
await click(valueButton('last_name'));
await setValue(inputOf('last_name'), 'Zed');
await key(inputOf('last_name'), 'Escape');
check('Esc cancels: nothing saved, the old value back, focus on the value again', updates().length === before
  && valueButton('last_name')?.textContent.includes('Tan') && document.activeElement === valueButton('last_name'));

// Enter saves
await click(valueButton('first_name'));
await setValue(inputOf('first_name'), 'Alicia');
await key(inputOf('first_name'), 'Enter');
check('Enter saves', JSON.stringify(updates().at(-1)) === '{"first_name":"Alicia"}' && $('[data-testid="panel-contact-name"]')?.textContent === 'Alicia Tan');

// validation (the contact page's rules)
const beforeBad = updates().length;
await click(valueButton('email'));
await setValue(inputOf('email'), 'not-an-email');
await blur(inputOf('email'));
check('a bad email is refused with the reason, not saved', updates().length === beforeBad && field('email')?.querySelector('[role="alert"]')?.textContent.includes('valid email'));
await key(inputOf('email'), 'Escape');
await click(valueButton('first_name'));
await setValue(inputOf('first_name'), '  ');
await blur(inputOf('first_name'));
check('first name is required', field('first_name')?.querySelector('[role="alert"]') && updates().length === beforeBad);
await key(inputOf('first_name'), 'Escape');

// "+" adds another email (saved as additional_emails, secondary_email kept in step)
await click($('button[aria-label="Add another email"]'));
const extra = $('[data-testid="new-email"] input');
await setValue(extra, 'alice.work@x.com');
await key(extra, 'Enter');
check('"+" adds an additional email', JSON.stringify(updates().at(-1)) === '{"additional_emails":["alice.work@x.com"],"secondary_email":"alice.work@x.com"}', JSON.stringify(updates().at(-1)));
check('the additional email shows with make-default and remove', $('[data-testid="additional-email"]')?.textContent.includes('alice.work@x.com')
  && $('button[aria-label="Make this the default email"]') && $('button[aria-label="Remove this email"]'));
await click($('button[aria-label="Make this the default email"]'));
check('make default swaps it with the primary email', JSON.stringify(updates().at(-1)) === '{"email":"alice.work@x.com","additional_emails":["alice@x.com"],"secondary_email":"alice@x.com"}', JSON.stringify(updates().at(-1)));

// phone: the country-flag phone box, saved on leaving it
await click(valueButton('phone'));
const phoneBox = field('phone').querySelector('input[type="tel"], input');
check('phone edits in the phone box (country flag)', Boolean(phoneBox) && Boolean(field('phone').querySelector('button, select')));
await setValue(phoneBox, '9800000009');
await blur(phoneBox);
const phoneSave = updates().at(-1);
check('phone saves on leaving the box', typeof phoneSave?.phone === 'string' && phoneSave.phone.endsWith('9800000009'), JSON.stringify(phoneSave));

// select field (contact type) saves with its alias
await click(valueButton('status'));
await setValue(inputOf('status'), 'customer');
check('contact type saves with contact_type kept in step', JSON.stringify(updates().at(-1)) === '{"status":"customer","contact_type":"customer"}', JSON.stringify(updates().at(-1)));

// custom field
await click(valueButton('cf-cf_budget'));
await setValue(field('cf-cf_budget').querySelector('input'), '25L');
await blur(field('cf-cf_budget').querySelector('input'));
check('custom field saves as custom_fields.<id> only', JSON.stringify(updates().at(-1)) === '{"custom_fields.cf_budget":"25L"}', JSON.stringify(updates().at(-1)));
check('custom value shows the new value', valueButton('cf-cf_budget')?.textContent.includes('25L'));

// failed save puts the old value back
panel.failNext = true;
await click(valueButton('state'));
await setValue(inputOf('state'), 'Goa');
await blur(inputOf('state'));
check('a failed save shows the old value again and says why', !valueButton('state')?.textContent.includes('Goa') && field('state')?.querySelector('[role="alert"]'));

// tags as a change, owner
await click($('button[aria-label="Add tag"]'));
const tagBox = $('input[aria-label="New tag"]');
await setValue(tagBox, 'Hot lead');
await key(tagBox, 'Enter');
const tagCall = panel.calls.filter((c) => c.name === 'changeContactTags').at(-1);
check('a tag is added as a change (add), not by rewriting the list', JSON.stringify(tagCall?.args[2]?.add) === '["Hot lead"]' && !tagCall?.args[2]?.remove?.length, JSON.stringify(tagCall));
await setValue($('#panel-owner'), 'u2');
check('owner saves as the member uid', JSON.stringify(updates().at(-1)) === '{"assigned_to":"u2"}');

// search
const search = $('input[aria-label="Search fields and folders"]');
await setValue(search, 'budget');
check('search: only the matching field and its folder', sectionTitles().join('|') === 'Investment' && field('cf-cf_budget') && !field('city'), sectionTitles().join('|'));
await setValue(search, 'franchise');
check('search by folder name shows the folder with all its fields', sectionTitles().join('|') === 'Franchise' && field('cf-cf_city'));
await setValue(search, 'zzzz');
check('no match says so', document.body.textContent.includes('No field or folder matches'));
await setValue(search, '');

// collapsible
const contactHeader = $('[data-section="contact"] h3 button');
await click(contactHeader);
check('a section collapses (aria-expanded false, fields hidden)', contactHeader.getAttribute('aria-expanded') === 'false' && !field('first_name'));
await click(contactHeader);

/* ---------------------------------------------------------------------------------------------------- DND ---- */
await click(tabBtn('DND'));
check('DND tab: all channels, each channel, inbound', ['all', 'email', 'sms', 'calls', 'whatsapp', 'facebook', 'instagram', 'live_chat', 'inbound'].every((k) => $(`[data-dnd="${k}"]`)));
check('DND shows the saved state', $('#dnd-sms')?.getAttribute('aria-checked') === 'true' && $('#dnd-email')?.getAttribute('aria-checked') === 'false');
await click($('#dnd-email'));
check('one switch writes only that channel', JSON.stringify(updates().at(-1)) === '{"dnd_settings.email":true}', JSON.stringify(updates().at(-1)));
await click($('#dnd-inbound'));
check('"Inbound calls and SMS" is its own switch', JSON.stringify(updates().at(-1)) === '{"dnd_settings.inbound":true}');
await click($('#dnd-all'));
const allPatch = updates().at(-1);
check('"DND all channels" turns every channel on, writing only the ones that change', allPatch['dnd_settings.all'] === true && allPatch['dnd_settings.calls'] === true
  && !('dnd_settings.sms' in allPatch) && !('dnd_settings.email' in allPatch), JSON.stringify(allPatch));

/* ------------------------------------------------------------------------------------------------- Actions ---- */
await click(tabBtn('Actions'));
check('Actions: opportunities of this contact with Add', $('[data-testid="opps-stub"]')?.textContent.includes('Opportunities of c1'));
check('Actions: the workflows the contact is in', $('[data-testid="panel-workflows"]')?.textContent.includes('Welcome series')
  && $('[data-testid="panel-workflows"]')?.textContent.includes('Active'));
await click($$('[data-testid="panel-workflows"] button').find((b) => b.textContent.includes('Add to workflow')));
await setValue($('select[aria-label="Choose a workflow"]'), 'w2');
await click($$('[data-testid="panel-workflows"] button').find((b) => b.textContent.trim() === 'Add'));
const enroll = panel.calls.filter((c) => c.name === 'vpsRequest' && /\/enroll$/.test(c.args[1])).at(-1);
check('add to a workflow enrolls this contact', enroll?.args[1] === '/v1/accounts/acc1/workflows/w2/enroll' && JSON.stringify(enroll?.args[2]) === '{"contactIds":["c1"],"source":"conversations"}', JSON.stringify(enroll));
await click($('button[aria-label="Remove from Welcome series"]'));
const confirmBtn = $$('[role="alertdialog"] button').find((b) => b.textContent.trim() === 'Remove');
if (confirmBtn) await click(confirmBtn);
const stop = panel.calls.filter((c) => c.name === 'vpsRequest' && /\/stop$/.test(c.args[1])).at(-1);
check('remove from a workflow asks first, then stops the run', Boolean(confirmBtn) && stop?.args[1] === '/v1/accounts/acc1/workflow-runs/r1/stop', JSON.stringify(stop));
check('client portal: status and invite', $('[data-portal-status="none"]')?.textContent === 'No access' && $('[data-testid="panel-portal"]')?.textContent.includes('Invite'));

/* ---------------------------------------------------------------------------------------- footer and prefs ---- */
check('footer: Created by and Created on, audit logs', $('[data-testid="panel-footer"]')?.textContent.includes('Created by: Asha')
  && $('[data-testid="panel-footer"]')?.textContent.includes('Created on:') && $('[data-testid="panel-footer"]')?.textContent.includes('Audit logs'));
check('the open tab is remembered for this user', JSON.parse(localStorage.getItem('nirantar:conv-panel:u1') || '{}').tab === 'actions');
await unmount();
await mount();
check('remounted, the panel opens on the remembered tab', tabBtn('Actions')?.getAttribute('aria-selected') === 'true');

/* ------------------------------------------------------------------------------------------------- the rail ---- */
check('the rail: nine icons, Contact pressed', $$('[data-rail]').length === 9 && $('[data-rail="contact"]')?.getAttribute('aria-pressed') === 'true');
await click($('[data-rail="tasks"]'));
check('an icon opens its panel and puts it in the URL', $('#loc')?.textContent === '?view=tasks' && $('[data-rail-view="tasks"]') && !$('[data-testid="rail-placeholder"]'));
await click($('[data-rail="notes"]'));
check('Notes opens railPanels/NotesPanel.jsx', $('[data-rail-view="notes"]') && !$('[data-testid="rail-placeholder"]') && $('#loc')?.textContent === '?view=notes');
await click($('[data-rail="notes"]'));
check('the open icon closes the panel', !$('#conversation-side-panel') && $('[data-rail="notes"]')?.getAttribute('aria-pressed') === 'false');
await click($('[data-rail="contact"]'));
check('Contact clears ?view=', $('#loc')?.textContent === '' && $('[data-testid="contact-panel"]'));
const rail = $('[data-testid="right-rail"]');
$('[data-rail="contact"]').focus();
await key(rail, 'ArrowDown');
check('arrow keys move along the rail (one tab stop)', document.activeElement === $('[data-rail="associations"]')
  && $$('[data-rail]').filter((b) => b.tabIndex === 0).length === 1);
await unmount();
await mount('/account/acc1/conversations?view=business');
check('an old ?view=business link opens Associations', $('[data-rail-view="associations"]') && !$('[data-testid="rail-placeholder"]'));
await unmount();

/* ------------------------------------------------------------- contact page: the same workspace (3 panes) ---- */
w.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
globalThis.ResizeObserver ??= w.ResizeObserver;
function PageHarness() {
  const [view, setView] = React.useState(null);
  return h(ContactWorkspace, {
    accountId: 'acc1', contactId: 'c1', autoSaveId: 'contact-workspace:u1',
    views: ['associations', 'notes', 'payments'], view, onViewChange: setView,
    fallbackFor: (v) => h('div', { 'data-testid': `page-${v}` }, `page ${v}`),
    left: h('div', { 'data-testid': 'ws-left' }, 'details'),
    centre: h('div', { 'data-testid': 'ws-centre' }, 'centre'),
  });
}
document.body.innerHTML = '<div id="root"></div>';
root = createRoot(document.getElementById('root'));
await act(async () => { root.render(h(MemoryRouter, null, h(PageHarness))); });
await settle(10);
check('contact page workspace: details left, centre, rail on the right (no "contact" icon there)',
  $('[data-workspace="wide"]') && $('[data-testid="ws-left"]') && $('[data-testid="ws-centre"]')
  && $$('[data-rail]').map((b) => b.dataset.rail).join('|') === 'associations|notes|payments', $$('[data-rail]').map((b) => b.dataset.rail).join('|'));
await act(async () => { $('[data-rail="notes"]').click(); });
await settle(10);
check('contact page workspace: a rail icon opens its railPanels/* panel, not the page fallback', $('#contact-rail-panel [data-rail-view="notes"]') && !$('#contact-rail-panel [data-testid="page-notes"]'), document.body.innerHTML.slice(0, 300));
await act(async () => { $('[data-rail="notes"]').click(); });
await settle(5);
check('contact page workspace: the same icon closes it again', !$('#contact-rail-panel'));
await unmount();

/* ------------------------------------------------------------------------------------------------- Spanish ---- */
await act(async () => { await i18n.setLanguage('es'); });
seed();
await mount();
check('Spanish: tabs', $$('[role="tab"]').map((b) => b.textContent.trim()).join('|') === 'Todos los campos|No molestar|Acciones', $$('[role="tab"]').map((b) => b.textContent.trim()).join('|'));
check('Spanish: sections and search', sectionTitles().slice(0, 2).join('|') === 'Contacto|Empresa y dirección' && $('input[aria-label="Buscar campos y carpetas"]'));
check('Spanish: footer and rail', $('[data-testid="panel-footer"]')?.textContent.includes('Creado por:') && $('[data-rail="appointments"]')?.getAttribute('aria-label') === 'Citas');
await unmount();
await act(async () => { await i18n.setLanguage('en'); });

/* ------------------------------------------------------------------------- contact photo and contact views -- */
seed();
panel.contact.photo_url = 'https://example.com/alice.jpg';
await mount();
check('photo: shown in the panel, with change and remove', $('[data-contact-photo]')?.getAttribute('src') === 'https://example.com/alice.jpg' && $('button[aria-label="Change photo"]') && $('button[aria-label="Remove photo"]'));
await click($('button[aria-label="Remove photo"]'));
check('photo: Remove saves an empty photo', updates().some((u) => u.photo_url === '' && Object.keys(u).length === 1), JSON.stringify(updates()));
check('photo: then the initials and Add photo', !$('[data-contact-photo]') && $('button[aria-label="Add photo"]'));
await unmount();

const { default: ContactPanel } = await server.ssrLoadModule('/src/components/contactWorkspace/ContactPanel.jsx');
const { default: ContactViews } = await server.ssrLoadModule('/src/components/settings/ContactViews.jsx');
const show = async (el) => {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, null, el, h(ConfirmHost))); });
  await settle(8);
};
seed();
await show(h(ContactPanel, { accountId: 'acc1', contact: { id: 'c1', first_name: 'Alice', sub_account_id: 'acc1' }, members: TEAM, uid: 'u1', sections: [{ id: 'folder-f2', visible: true }, { id: 'contact', visible: true }, { id: 'general', visible: false }] }));
check('view: folders hidden and ordered, others after', sectionTitles().join('|') === 'Franchise|Contact|Investment|Empty folder|Other fields', sectionTitles().join('|'));
await unmount();

seed();
await show(h(ContactViews, { accountId: 'acc1', subAccount: { contact_settings: {} }, customFields: panel.fields, folders: panel.folders }));
const btn = (text) => $$('button').find((b) => b.textContent.trim() === text);
await click(btn('New view'));
check('editor: folders, centre and side panels', ['Investment', 'Conversation', 'Notes'].every((x) => document.body.textContent.includes(x)));
check('editor: Conversation cannot be hidden', $('input[aria-label="Show Conversation"]').disabled);
await click($('input[aria-label="Show Investment"]'));
check('editor: hides a folder', !$('input[aria-label="Show Investment"]').checked);
await click($('button[aria-label="Undo"]'));
check('editor: undo shows it again', $('input[aria-label="Show Investment"]').checked);
await click($('button[aria-label="Redo"]'));
check('editor: redo hides it', !$('input[aria-label="Show Investment"]').checked);
await click(btn('2 columns'));
await click($$('label').find((l) => l.textContent.trim() === 'Sam').querySelector('input'));
panel.calls.length = 0;
await click(btn('Save'));
await settle(6);
const patch = panel.calls.find((c) => c.name === 'vpsRequest' && c.args[0] === 'PATCH');
const saved = JSON.stringify(patch?.args[2] || '');
check('editor: saved on the sub-account', saved.includes('"columns":2') && saved.includes('"users":["u2"]') && saved.includes('"folder-f1","visible":false'), JSON.stringify(panel.calls));
check('editor: back to the list, given to Sam', document.body.textContent.includes('View 1') && document.body.textContent.includes('Sam') && !btn('2 columns'));
await unmount();

const failed = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(`${s}  ${n}${d ? `  -> ${d}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await server.close();
process.exit(failed.length ? 1 : 0);
