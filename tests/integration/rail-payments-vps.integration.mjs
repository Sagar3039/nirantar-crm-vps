/**
 * Page test: the Conversations right-rail Payments panel (railPanels/PaymentsPanel.jsx), in Spanish, against the REAL
 * VPS API (vps-harness.mjs). Nothing is charged or sent.
 *   empty: "No hay facturas", total paid 0
 *   the contact's payment and subscription (GET /contacts/:id/payments, now with subscriptions); another contact's never
 *   total paid adds up the contact's successful payments
 *   add: the invoice editor for this contact; its invoices are listed under Facturas and open in the editor
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-payments-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, waitFor, mount, unmount, api, db, finish, openMenu, menuItem, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: PaymentsPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/PaymentsPanel.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, useLocation } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const other = (await api('POST', `${A}/contacts`, { first_name: 'Other', last_name: 'Person', email: 'other@example.com' })).contact;
const DATA = ['Jane Doe', 'Jane', 'jane@example.com', 'Implant consult', 'Monthly care plan', 'Whitening', 'INV-', 'Test Owner'];
const noEnglish = (name) => { const left = englishLeft(document.body, { allow: DATA }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };
let where = null;
const Spy = () => { where = useLocation(); return null; };
const show = async () => { await unmount(); await mount(h(t.React.Fragment, null, h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/conversations`] }, h(Spy), h(PaymentsPanel, { accountId: ACCOUNT, contactId: jane.id, onClose: () => {} })), h(ConfirmHost))); };

await act(async () => { await i18n.setLanguage('es'); });
await show();
await waitFor(() => text().includes('No hay facturas'));
check('empty: title, total paid, tabs and "No hay facturas"', ['Total pagado', 'Facturas (0)', 'Pagos (0)', 'Suscripciones (0)', 'No hay facturas', 'Agregar'].every((s) => text().includes(s)), text().slice(0, 400));
noEnglish('empty panel');

// a payment and a subscription of Jane, and a payment of someone else (as the Payments module stores them)
const now = new Date().toISOString();
await db.pool.query(`INSERT INTO pay_transactions (id, sub_account_id, status, contact_id, amount_cents, doc) VALUES ('tx1', $1, 'succeeded', $2, 250000, $3), ('tx2', $1, 'succeeded', $4, 99900, $5)`,
  [ACCOUNT, jane.id, JSON.stringify({ description: 'Implant consult', currency: 'inr', amount_cents: 250000, created_at: now, method: 'upi' }), other.id, JSON.stringify({ description: 'Whitening', currency: 'inr', amount_cents: 99900, created_at: now })]);
await db.pool.query(`INSERT INTO pay_subscriptions (id, sub_account_id, status, contact_id, doc) VALUES ('sub1', $1, 'active', $2, $3)`,
  [ACCOUNT, jane.id, JSON.stringify({ product_name: 'Monthly care plan', price_cents: 150000, currency: 'inr', interval: 'month', interval_count: 1, next_billing_at: new Date(Date.now() + 20 * 86400000).toISOString(), created_at: now })]);
await show();
await waitFor(() => text().includes('Pagos (1)'));
check('payments: one payment, one subscription, the other contact\'s not counted', text().includes('Pagos (1)') && text().includes('Suscripciones (1)'), text().slice(0, 400));
check('total paid: the contact\'s successful payment', /2[.,]500/.test(text()) && !/3[.,]499/.test(text()), text().slice(0, 300));
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.startsWith('Pagos')));
check('payments tab: listed with Spanish status', text().includes('Implant consult') && text().includes('Completado') && !text().includes('Whitening'), text().slice(0, 500));
noEnglish('payments tab');
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.startsWith('Suscripciones')));
check('subscriptions tab: plan, price per month, next charge', text().includes('Monthly care plan') && text().includes('/ mes') && text().includes('Próximo cobro'), text().slice(0, 500));
noEnglish('subscriptions tab');

await openMenu(btn('Agregar'));
await click(menuItem('Factura'));
check('add: opens the invoice editor with this contact, and Back returns here', where?.pathname === `/account/${ACCOUNT}/payments/invoices/new` && where.search === `?contact=${jane.id}` && where.state?.from === `/account/${ACCOUNT}/conversations`, JSON.stringify(where));

// what the editor saves for this contact (tests/integration/invoice-editor-vps.integration.mjs) is listed here
const inv = await api('POST', '/v1/callables/paymentsHub', { accountId: ACCOUNT, action: 'save', type: 'invoice', item: { customer_name: 'Jane Doe', contact_id: jane.id, title: 'Implant consult', items: [{ name: 'Implant consult', qty: 1, unit_cents: 120000 }] } });
await show();
await waitFor(() => text().includes('Facturas (1)'));
check('the contact\'s invoice is listed under Facturas', text().includes('Facturas (1)') && text().includes('Implant consult'), text().slice(0, 300));
await click([...document.querySelectorAll('button')].find((b) => b.textContent.includes('Implant consult')));
check('an invoice opens in the editor', where?.pathname === `/account/${ACCOUNT}/payments/invoices/${inv.id}`, JSON.stringify(where));
noEnglish('panel with an invoice');

await act(async () => { await i18n.setLanguage('en'); });
await finish();
