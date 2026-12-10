/**
 * Page test: the full-page invoice / estimate editor (src/pages/account/InvoiceEditorPage.jsx) against the REAL VPS API
 * (vps-harness.mjs). Nothing is charged or sent to anyone.
 *   the New Invoice button of Payments opens it; a contact is found with the server's search and fills in the customer
 *   items typed and from a product, description, reorder, discount, tax rate, coupon: the total shown is the one stored
 *   a wrong coupon or quantity never shows a total; the preview is the customer's page; unsaved changes are asked about
 *   Save Draft stores it, gives it a number and its own address; editing it again loses no field
 *   templates: saved and used; Send opens the existing Send window; a paid invoice is read-only
 *   GST: the account's GST invoice; contact prefilled from ?contact=; estimates; Spanish: no English left
 * Run: node tests/integration/invoice-editor-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/payments', quietErrors: ['not wrapped in act', 'React Router Future Flag', 'Future Flag'] });
const { h, act, w, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, api, db, toasts, finish, openMenu, menuItem, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: AccountPayments } = await t.server.ssrLoadModule('/src/pages/account/AccountPayments.jsx');
const { default: InvoiceEditorPage } = await t.server.ssrLoadModule('/src/pages/account/InvoiceEditorPage.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, useLocation } = await t.server.ssrLoadModule('react-router-dom');

const hub = (action, data = {}) => api('POST', '/v1/callables/paymentsHub', { accountId: ACCOUNT, action, ...data });
const jane = (await api('POST', `/v1/accounts/${ACCOUNT}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com', phone: '+14155550123', address1: '1 Main St', city: 'Austin' })).contact;
await hub('settings_save', { settings: { currency: 'usd', tax_rates: [{ id: 'rate_vat', name: 'VAT', percent: 8.25 }], business: { name: 'Acme Studio', email: 'hi@acme.example', phone: '', address: '9 Road' } } });
await hub('save', { type: 'product', item: { name: 'Care plan', description: 'Monthly visits', price_cents: 4999 } });
await hub('save', { type: 'coupon', item: { code: 'TEN', type: 'percent', value: 10 } });

let where = '';
const Spy = () => { const l = useLocation(); where = l.pathname + l.search; return null; };
const open = async (path) => {
  await unmount();
  toasts.list.length = 0;
  await mount(h(t.React.Fragment, null, h(MemoryRouter, { initialEntries: [path] }, h(Spy), h(Routes, null,
    h(Route, { path: '/account/:accountId/payments', element: h(AccountPayments) }),
    h(Route, { path: '/account/:accountId/payments/:kind/:docId', element: h(InvoiceEditorPage) }),
    h(Route, { path: '*', element: h('p', null, 'elsewhere') }))), h(ConfirmHost)));
};
const byLabel = (label) => {
  const l = [...document.querySelectorAll('label')].find((x) => x.textContent.replace(/\s*\*$/, '').trim() === label);
  return (l && document.getElementById(l.htmlFor)) || document.querySelector(`[aria-label="${label}"]`);
};
const type = async (label, value) => { const el = byLabel(label); if (!el) { check(`field "${label}" exists`, false, text().slice(0, 300)); return; } await typeInto(el, value); };
const choose = async (el, value) => { await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new w.Event('change', { bubbles: true })); }); await settle(3); };
const totalShown = () => { const rows = [...document.querySelectorAll('dl > div')]; const last = rows[rows.length - 1]; return last ? last.textContent.replace(/\s+/g, ' ') : ''; };
const rows = async (kind = 'invoice') => (await db.pool.query(`SELECT id, doc FROM pay_${kind}s WHERE sub_account_id = $1 ORDER BY created_at`, [ACCOUNT])).rows;
const saved = async () => waitFor(() => text().includes('Saved'));

// ---- a new invoice from the Payments page ----
await open(`/account/${ACCOUNT}/payments?tab=invoices`);
await waitFor(() => btn('New Invoice'));
await click(btn('New Invoice'));
await waitFor(() => byLabel('Invoice title'));
check('New Invoice opens the editor page, with the business details from the settings', where.endsWith('/payments/invoices/new') && text().includes('Acme Studio') && text().includes('9 Road'), where + text().slice(0, 300));

await click(btn('Save Draft'));
check('saving without a customer says what is missing and stores nothing', toasts.list.some((x) => /customer's name/.test(x.message)) && (await rows()).length === 0, JSON.stringify(toasts.list));

await typeInto(document.querySelector('input[type="search"]'), 'jan');
await waitFor(() => btn('Jane Doejane@example.com'));
await click(btn('Jane Doejane@example.com'));
check('the contact search fills in the customer', byLabel('Customer name')?.value === 'Jane Doe' && byLabel('Email')?.value === 'jane@example.com' && /1 Main St/.test(byLabel('Billing address')?.value || ''), byLabel('Billing address')?.value);

await type('Item 1 name', 'Consulting');
await type('Item 1 quantity', '3');
await type('Item 1 price', '33.35');
await type('Item 1 description', 'Three sessions');
await choose(byLabel('Add a product…'), (await hub('list', { type: 'product' })).items[0].id);
check('a product is added as a line with its price and description', byLabel('Item 2 name')?.value === 'Care plan' && byLabel('Item 2 price')?.value === '49.99' && byLabel('Item 2 description')?.value === 'Monthly visits');
await click(btn('Move item 2 up'));
check('lines can be reordered', byLabel('Item 1 name')?.value === 'Care plan' && byLabel('Item 2 name')?.value === 'Consulting');

await type('Discount (%)', '7.5');
await choose(byLabel('Tax rate'), 'rate_vat');
await type('Notes', 'Thank you');
await type('Terms and conditions', 'Pay in 7 days');
// 49.99 + 100.05 = 150.04; -7.5% = 11.25 -> 138.79; 8.25% = 11.45 -> 150.24
check('the total is worked out at once', totalShown() === 'Total$150.24', totalShown());
await type('Coupon code', 'ten');
check('a coupon that is not checked yet never shows a wrong total as the total', /before coupon/.test(totalShown()), totalShown());
// coupon 10% of 138.79 = 13.88 -> 124.91; tax 10.31 -> 135.22
await waitFor(() => totalShown() === 'Total$135.22');
check('the coupon is checked by the server and taken off', totalShown() === 'Total$135.22', totalShown());
await type('Coupon code', 'NOPE');
await waitFor(() => /does not exist/.test(text()));
check('an unknown coupon is said', /Coupon "NOPE" does not exist/.test(text()) && /before coupon/.test(totalShown()), totalShown());
await type('Coupon code', 'TEN');
await type('Item 2 quantity', '1.5');
check('a quantity the server would round shows no total', !totalShown() && /whole quantity/.test(text()), totalShown());
await type('Item 2 quantity', '3');
await waitFor(() => totalShown() === 'Total$135.22');

// ---- preview, unsaved changes ----
await click(btn('Preview'));
await waitFor(() => /Billed to/.test(text()));
const pane = () => document.querySelector('[data-device]');
check('the preview is the customer\'s page (customer, lines, total)', /Billed to Jane Doe/.test(text(pane())) && /Three sessions/.test(text(pane())) && /Total\$135\.22/.test(text(pane())) && /Pay in 7 days/.test(text(pane())), text(pane()).slice(0, 600));
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent === 'Mobile'));
check('the preview has a mobile size', pane()?.dataset.device === 'mobile' && /375px/.test(pane().className));
await click(btn('Close Preview'));
await click(btn('Back'));
check('leaving with unsaved changes asks first', text().includes('Leave without saving?') && where.endsWith('/invoices/new'), where);
await click(btn('Keep Editing'));
check('Keep Editing stays, nothing lost', byLabel('Item 2 name')?.value === 'Consulting' && where.endsWith('/invoices/new'));

// ---- save ----
await click(btn('Save Draft'));
await saved();
let [inv] = await rows();
check('Save Draft stores the invoice with the total that was shown', inv?.doc.total_cents === 13522 && inv.doc.status === 'draft' && inv.doc.contact_id === jane.id && inv.doc.items.map((i) => i.name).join() === 'Care plan,Consulting', JSON.stringify(inv?.doc || toasts.list));
check('it gets its number and its own address', where.endsWith(`/invoices/${inv.id}`) && text().includes(inv.doc.number) && (await rows()).length === 1, where);

// ---- edit it again: nothing is lost ----
const before = { ...inv.doc };
await open(`/account/${ACCOUNT}/payments/invoices/${inv.id}`);
await waitFor(() => byLabel('Item 1 name'));
await waitFor(() => totalShown() === 'Total$135.22');
check('the stored invoice opens as it was saved', byLabel('Item 1 name')?.value === 'Care plan' && byLabel('Notes')?.value === 'Thank you' && byLabel('Coupon code')?.value === 'TEN' && byLabel('Save Draft') === null && btn('Save Draft').disabled, totalShown());
await type('Invoice title', 'December work');
await click(btn('Save Draft'));
await saved();
[inv] = await rows();
const lost = Object.keys(before).filter((k) => !['title', 'updated_at'].includes(k) && JSON.stringify(inv.doc[k]) !== JSON.stringify(before[k]));
check('editing one field keeps every other field', inv.doc.title === 'December work' && lost.length === 0, JSON.stringify(lost.map((k) => [k, before[k], inv.doc[k]])));

// ---- templates ----
await openMenu(btn('Templates'));
await click(menuItem('Save as template'));
const prompt = document.querySelector('[role="alertdialog"] input, [role="dialog"] input');
await typeInto(prompt, 'Monthly care');
await click(btn('Save Template'));
await waitFor(() => toasts.list.some((x) => x.message === 'Template saved'));
const tpl = (await db.pool.query("SELECT doc FROM account_records WHERE collection = 'InvoiceTemplate' AND sub_account_id = $1", [ACCOUNT])).rows;
check('a template is stored, without the customer', tpl.length === 1 && tpl[0].doc.name === 'Monthly care' && !JSON.stringify(tpl[0].doc).includes('Jane'), JSON.stringify(tpl));

await open(`/account/${ACCOUNT}/payments/invoices/new?contact=${jane.id}`);
await waitFor(() => byLabel('Customer name')?.value === 'Jane Doe');
check('?contact= fills in the contact', byLabel('Customer name')?.value === 'Jane Doe' && text().includes('Linked to Jane Doe'));
await openMenu(btn('Templates'));
await click(menuItem('Start from a template'));
await waitFor(() => btn('Use Monthly care'));
await click(btn('Use Monthly care'));
check('a template fills in the document and keeps the customer', byLabel('Item 2 name')?.value === 'Consulting' && byLabel('Invoice title')?.value === 'December work' && byLabel('Customer name')?.value === 'Jane Doe', byLabel('Item 2 name')?.value);

// ---- send (the existing Send window; marked sent only, nothing goes out) ----
await click(btn('Send'));
await waitFor(() => btn('Mark Sent Only'));
check('Send saves first, then opens the Send window', (await rows()).length === 2 && Boolean(btn('Mark Sent Only')), text().slice(-300));
await click(btn('Mark Sent Only'));
await waitFor(() => /tab=invoices/.test(where));
const sent = (await rows())[1];
check('the invoice is marked sent and the list is shown again', sent.doc.status === 'sent' && /tab=invoices/.test(where) && t.sent.email.length === 0, `${sent.doc.status} ${where}`);

await hub('invoice_action', { id: sent.id, op: 'record_payment', payload: { method: 'cash' } });
await open(`/account/${ACCOUNT}/payments/invoices/${sent.id}`);
await waitFor(() => text().includes('can no longer be changed'));
check('a paid invoice is shown, not edited', text().includes('can no longer be changed') && !btn('Save Draft') && !byLabel('Item 1 name'));

// ---- estimate ----
await open(`/account/${ACCOUNT}/payments/estimates/new`);
await waitFor(() => byLabel('Estimate title'));
await type('Customer name', 'Ravi');
await type('Item 1 name', 'Roof');
await type('Item 1 price', '1200');
await type('Valid until', '2027-01-31');
await click(btn('Save Draft'));
await saved();
const [est] = await rows('estimate');
check('an estimate is built and saved the same way', est?.doc.total_cents === 120000 && est.doc.expires_on === '2027-01-31' && where.endsWith(`/estimates/${est.id}`), JSON.stringify(est?.doc));

// ---- recurring ----
await open(`/account/${ACCOUNT}/payments/invoices/new`);
await waitFor(() => byLabel('Customer name'));
await type('Customer name', 'Ravi');
await type('Item 1 name', 'Care');
await type('Item 1 price', '50');
await click(document.querySelector('button[role="switch"][aria-label="Repeat this invoice"]'));
await type('Repeat count', '2');
await click(btn('Save Schedule'));
await saved();
const rec = (await rows()).find((r) => r.doc.status === 'recurring');
check('a recurring schedule can be set up', rec?.doc.recurring?.interval_count === 2 && rec.doc.recurring.interval === 'month' && rec.doc.number === 'RECURRING', JSON.stringify(rec?.doc || toasts.list));

// ---- GST, in Spanish ----
await hub('settings_save', { settings: { currency: 'inr', gst: { enabled: true, registration: 'regular', gstin: '27AAPFU0939F1ZV', legal_name: 'Acme Studio', state_code: '27', default_gst_rate: 18, default_sac: '998314', address: { line1: '9 Road', city: 'Pune', postal_code: '411001' } } } });
await act(async () => { await i18n.setLanguage('es'); });
await open(`/account/${ACCOUNT}/payments/invoices/new`);
await waitFor(() => byLabel('Nombre del cliente'));
await type('Nombre del cliente', 'Asha');
await typeInto([...document.querySelectorAll('li input')][0], 'Consultoría');
await typeInto(document.querySelectorAll('li input[type="number"]')[1], '1000.50');
const state = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => /Karnataka/.test(o.textContent)));
await choose(state, '29');
await click(btn('Vista previa'));
await waitFor(() => /IGST/.test(text(pane())) && /Facturado a Asha/.test(text(pane())));
// 1000.50 + 18% IGST (180.09) = 1180.59
check('GST: another state pays IGST, and the preview says so', /IGST/.test(text(pane())) && /1[.,]?180[.,]59/.test(text(pane())), text(pane()).slice(0, 500));
const left = englishLeft(document.body, { allow: ['Acme Studio', 'Asha', 'Consultoría', 'hi@acme.example', '9 Road', 'Karnataka', 'HSN/SAC', 'GSTIN', 'Maharashtra', ...(state ? [...state.options].map((o) => o.textContent.split(' - ')[1]) : [])] })
  .filter((x) => !/Tax Invoice|reverse charge|Rupees|Paise/i.test(x.text)); // the GST words of the document itself, as on the customer's page
check('Spanish: no English interface text left', left.length === 0, JSON.stringify(left.slice(0, 8)));
await click(btn('Guardar borrador'));
await waitFor(async () => (await rows()).some((r) => r.doc.customer_name === 'Asha'));
const g = (await rows()).find((r) => r.doc.customer_name === 'Asha');
check('GST: the draft is stored with the same total, numbered when it is sent', g?.doc.total_cents === 118059 && g.doc.number === null && g.doc.gst.supply.tax === 'igst', JSON.stringify({ ...g?.doc, gst: g?.doc.gst?.totals }));

await act(async () => { await i18n.setLanguage('en'); });
await finish();
