/**
 * The live server takes no payments online yet (connection mode "manual"): invoices are paid straight to the business and
 * recorded by hand. The screens must say so: no "Test mode", no dead Stripe button, no promise to pay online.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { documentEmail, payOfflineNote } from '../server/src/payments/model.js';
import { createManualProvider } from '../server/src/payments/providers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const text = (l, f) => JSON.parse(read(`src/i18n/resources/${l}/${f}.json`));

const business = { name: 'Alpha Dental', phone: '', email: '' };
const invoice = { number: 'INV-7', currency: 'inr', total_cents: 118000, customer: { name: 'Asha' }, items: [], due_date: null };

describe('invoice wording without online payments', () => {
  it('how to pay: UPI only for rupees, a payment link is named instead of "this invoice"', () => {
    assert.equal(payOfflineNote({ business, doc: invoice }), 'Pay Alpha Dental directly (bank transfer, UPI or cash) and mention INV-7.');
    assert.equal(payOfflineNote({ business, doc: { currency: 'usd' } }), 'Pay Alpha Dental directly (bank transfer, check or cash) and mention this invoice.');
    assert.match(payOfflineNote({ business, doc: { currency: 'usd', name: 'Cleaning' }, type: 'link' }), /^Pay Alpha Dental directly .* and mention Cleaning\.$/);
  });

  it('the e-mail and the text say "view", and "pay" only when the customer can pay on the page', () => {
    const url = 'https://crm.example.test/pay/invoice/t';
    const m = documentEmail({ kind: 'invoice', business, doc: invoice, url });
    assert.match(m.html, /View Invoice/);
    assert.doesNotMatch(m.html, /Pay Invoice/);
    assert.match(m.sms, /View it here: /);
    const online = documentEmail({ kind: 'invoice', business, doc: invoice, url, online: true });
    assert.match(online.html, /Pay Invoice/);
    assert.match(online.sms, /Pay here: /);
    assert.match(documentEmail({ kind: 'estimate', business, doc: invoice, url }).sms, /Review here: /);
  });

  it('the send dialog does not promise paying online', () => {
    for (const l of ['en', 'es']) {
      const { send } = text(l, 'payments/shared');
      for (const s of [send.desc_invoice, send.desc_invoice_issue, text(l, 'payments/invoices').desc]) assert.doesNotMatch(s, /online|en línea/i);
    }
  });
});

describe('screens without online payments', () => {
  it('the manual provider is what the pages treat as "recorded by hand"', async () => {
    assert.equal(createManualProvider().name, 'manual');
    assert.match(read('src/pages/account/AccountPayments.jsx'), /const recordsByHand = \(connection\) => connection\?\.mode === "manual"/);
  });

  it('the public page: "Test mode" only for a test provider, "How to pay" otherwise', () => {
    const src = read('src/pages/PublicPay.jsx');
    assert.match(src, /const testMode = d\?\.mode === "test" \|\| d\?\.mode === "mock";/);
    assert.match(src, /payDirectly \? \(\s*<PayDirectly /);
    assert.match(src, /payOnline && !d\.payments_ready \? t\("publicPay\.banner\.not_ready"\)/);
  });

  it('Stripe is not offered anywhere it cannot work', () => {
    assert.doesNotMatch(read('src/components/settings/IntegrationsView.jsx'), /stripe/i);
    assert.match(read('src/pages/Settings.jsx'), /id !== "stripe" \|\| onStripe/);
    assert.match(read('src/pages/Reselling.jsx'), /selling && allowed && !connected && <ConnectCard/);
  });

  it('the integration tiles open a page that exists', () => {
    const src = read('src/components/settings/IntegrationsView.jsx');
    const paths = [...src.matchAll(/to: \(a\) => `\/account\/\$\{a\}\/([a-z-]+)/g)].map((m) => m[1]);
    assert.ok(paths.length >= 3);
    for (const p of paths) assert.match(read('src/App.jsx'), new RegExp(`<Route path="${p}"`));
  });

  it('the agency Launchpad never ticks a step from a guess', () => {
    const src = read('src/pages/AgencyLaunchpad.jsx');
    assert.doesNotMatch(src, /agencyData\?\.phone\b|hasSnapshot = true/);
    assert.match(src, /snapshotsInPlan && \{/);
  });
});
