// Run with: node --test tests/platform-settings.test.js
// Platform Settings: the menu and its search, the forms' checks (in step with the server), the Overview's status words,
// the Change History lines, and the wiring nobody should break (every section opens, secrets stay write-only, the new
// callable has a region).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as M from '../src/lib/platformSettingsModel.js';

const require = createRequire(import.meta.url);
const P = require('../functions/src/agency/platform.js');
const core = require('../functions/src/billing/core.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

describe('menu and search', () => {
  it('every section is in exactly one group, with a label, a summary and keywords', () => {
    const ids = M.SECTIONS.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    const groups = new Set(M.GROUPS.map((g) => g.id));
    for (const s of M.SECTIONS) {
      assert.ok(groups.has(s.group), s.id);
      assert.ok(s.label && s.summary && s.keywords.length, s.id);
    }
    assert.deepEqual(M.groupedSections().flatMap((g) => g.items.map((s) => s.id)), ids);
  });

  it('?section= opens a known section; old names and nonsense fall back sensibly', () => {
    assert.equal(M.sectionFromParam('email'), 'email');
    assert.equal(M.sectionFromParam(' GST '), 'gst');
    assert.equal(M.sectionFromParam('phone'), 'sms');
    assert.equal(M.sectionFromParam('brand'), 'legal');
    assert.equal(M.sectionFromParam('audit'), 'history');
    for (const v of ['', null, 'nope', '<script>']) assert.equal(M.sectionFromParam(v), 'overview');
  });

  it('finds sections by what people type, best match first; every word must match', () => {
    const first = (q) => M.searchSections(q)[0]?.id;
    assert.equal(first('twilio'), 'sms');
    assert.equal(first('gstin'), 'gst');
    assert.equal(first('maintenance'), 'access');
    assert.equal(first('trial'), 'defaults');
    assert.equal(first('refund'), 'legal');
    assert.equal(first('razorpay'), 'payments');
    assert.equal(first('aws'), 'email');
    assert.equal(first('who changed'), 'history');
    assert.equal(first('Email'), 'email', 'label match wins over keyword matches elsewhere');
    assert.ok(M.searchSections('secret').map((s) => s.id).includes('meta'));
    assert.deepEqual(M.searchSections('zzzz'), []);
    assert.deepEqual(M.searchSections('twilio zzzz'), []);
    assert.equal(M.searchSections('').length, M.SECTIONS.length);
  });
});

describe('forms agree with the server', () => {
  it('legal links are checked the same way', () => {
    const urls = ['/terms', '/legal/refunds', 'https://x.test/a?b=1', 'http://x.test', '//x.test', 'javascript:alert(1)', 'https://u:p@x.test', '/a b', ' /privacy ', `https://x.test/${'y'.repeat(400)}`, '', null];
    for (const v of urls) assert.equal(M.cleanLegalUrl(v), P.cleanLegalUrl(v), String(v));
    assert.deepEqual(M.DEFAULT_LEGAL, { ...P.DEFAULT_LEGAL });
    assert.equal(M.LEGAL_URL_MAX, P.URL_MAX);
    for (const raw of [null, {}, { terms_url: 'https://t.test', refund_url: 'nope' }]) assert.deepEqual(M.normalizeLegal(raw), P.normalizeLegal(raw));
  });

  it('legal form: errors say how to fix, empty means the site page, and only clean links are saved', () => {
    const e = M.legalErrors({ terms_url: 'http://t.test', privacy_url: '', refund_url: 'https://r.test' });
    assert.deepEqual(Object.keys(e), ['terms_url']);
    assert.match(e.terms_url, /https:\/\//);
    assert.deepEqual(M.legalToSave({ terms_url: ' /terms ', privacy_url: 'javascript:x', refund_url: 'https://r.test' }), { terms_url: '/terms', privacy_url: '', refund_url: 'https://r.test' });
    assert.deepEqual(M.legalLinks({}).map((l) => l.key), ['terms_url', 'privacy_url'], 'no refund link until one is set');
    assert.equal(M.legalLinks({ refund_url: 'https://r.test' })[2].external, true);
  });

  it('trial and founding checks match billing core', () => {
    assert.deepEqual(M.TRIAL_LIMITS, { min_days: core.MIN_TRIAL_DAYS, max_days: core.MAX_TRIAL_DAYS, max_seats: core.MAX_FOUNDING_SEATS, default_days: core.TRIAL_DAYS, founding_days: core.FOUNDING_DAYS });
    for (const d of ['0', '1', '14', '60', '61', '1.5', '', 'x']) {
      const browserOk = !M.trialErrors({ trial_days: d, founding_seats: '10' }).trial_days;
      assert.equal(browserOk, core.trialDaysOf(Number(d)) === Number(d) && d !== '', d);
    }
    assert.match(M.trialErrors({ trial_days: '14', founding_seats: '3' }, { claimed: 4 }).founding_seats, /at least 4/);
    assert.equal(core.foundingSeatsProblem(3, 4).includes('at least 4'), true);
    assert.deepEqual(M.trialErrors({ trial_days: '14', founding_seats: '4' }, { claimed: 4 }), {});
  });

  it('sign-ups and maintenance: the same defaults as the server', () => {
    assert.deepEqual(M.accessForm({}), { allowSelfRegistration: true, maintenanceMode: false, maintenanceMessage: '' });
    assert.deepEqual(M.accessToSave({ allowSelfRegistration: 0, maintenanceMode: 1, maintenanceMessage: `  ${'m'.repeat(600)} ` }).maintenanceMessage.length, 500);
    const server = P.normalizeConfig({});
    assert.equal(M.accessForm({}).allowSelfRegistration, server.allowSelfRegistration);
    assert.equal(M.accessForm({}).maintenanceMode, server.maintenanceMode);
  });
});

describe('Overview', () => {
  const NOW = Date.parse('2026-11-26T10:00:00.000Z');
  const healthy = {
    checked_at: '2026-11-26T10:00:00.000Z',
    config: { maintenance: false, signups_open: true },
    email: { provider: 'ses', configured: true, sandbox: false, sending_enabled: true, from_domain: 'frannest.com', events_on: true },
    sms: { platform_default: true, verify: true, default_number: true, voice: true, inbound_error: null },
    webhooks: { scanned: 12, failed: 0, last_received_at: '2026-11-26T09:00:00.000Z', last_failure: null },
    reconciliation: { date: '2026-11-25', findings: 0, high: 0, complete: true },
    apps: { meta: { configured: true, lead_ads: true }, whatsapp: { embedded_signup: true }, social: { linkedin: true, meta_publishing: true } },
    gst: { enabled: true, registration: 'regular' },
    trial: { trial_days: 14, founding_enabled: true, founding_left: 5 },
    payments: { provider: 'razorpay', key_mode: 'live', key_set: true },
    ai: { anthropic: true },
  };
  const liveCatalog = { currency: 'INR', trial_days: 14, provider: { name: 'razorpay', mode: 'live', configured: true }, plans: [{ id: 'starter', limits: { media_storage_gb: -1 } }] };

  it('all green when everything works, and nothing needs attention', () => {
    const cards = M.overviewCards({ health: healthy, catalog: liveCatalog, now: NOW });
    const tones = Object.fromEntries(cards.map((c) => [c.id, c.tone]));
    for (const id of ['access', 'email', 'sms', 'payments', 'webhooks', 'meta', 'whatsapp', 'social', 'gst', 'ai']) assert.equal(tones[id], 'green', id);
    assert.equal(cards.find((c) => c.id === 'storage').status, 'Unlimited');
    assert.deepEqual(M.overviewProblems({ health: healthy, cards }), []);
    for (const c of cards) assert.ok(c.label && c.status && c.detail, c.id);
  });

  it('test mode, sandbox and failures are named, worst first, each with a section to fix it', () => {
    const health = {
      ...healthy,
      config: { maintenance: true, signups_open: true },
      email: { ...healthy.email, sandbox: true },
      sms: { ...healthy.sms, inbound_error: 'keys_refused' },
      webhooks: { scanned: 5, failed: 2, last_received_at: '2026-11-26T09:00:00.000Z', last_failure: { type: 'refund.processed', error: 'Account missing', at: '2026-11-26T08:00:00.000Z' } },
      reconciliation: { date: '2026-11-25', findings: 3, high: 1, complete: true },
    };
    const cards = M.overviewCards({ health, catalog: { ...liveCatalog, provider: { name: 'razorpay', mode: 'test', configured: true } }, now: NOW });
    const by = Object.fromEntries(cards.map((c) => [c.id, c]));
    assert.deepEqual([by.email.tone, by.email.status], ['amber', 'Test mode']);
    assert.deepEqual([by.payments.tone, by.payments.status], ['amber', 'Test mode']);
    assert.deepEqual([by.sms.tone, by.sms.status], ['red', 'Keys refused']);
    assert.deepEqual([by.webhooks.tone, by.webhooks.status], ['red', '2 failed']);
    assert.match(by.webhooks.detail, /refund\.processed.*2 hours ago/);
    assert.equal(by.access.tone, 'amber');
    const problems = M.overviewProblems({ health, cards });
    assert.equal(problems[0].tone, 'red');
    assert.ok(problems.every((p) => p.section || p.id === 'ai'));
    assert.ok(problems.some((p) => p.id === 'reconciliation' && /3 differences/.test(p.text) && p.tone === 'red'));
  });

  it('nothing set up, and parts that could not be checked', () => {
    const cards = M.overviewCards({ health: { email: { provider: null }, sms: { platform_default: false }, apps: { error: 'x' }, webhooks: { scanned: 0, failed: 0 }, gst: { enabled: false }, payments: { provider: 'mock' }, ai: { anthropic: false } }, catalog: null, now: NOW });
    const by = Object.fromEntries(cards.map((c) => [c.id, c]));
    assert.deepEqual([by.email.tone, by.email.status], ['red', 'Not set up']);
    assert.equal(by.sms.status, 'Not set up');
    assert.equal(by.meta.status, "Couldn't check");
    assert.equal(by.payments.status, 'Demo mode');
    assert.equal(by.webhooks.status, 'None yet');
    assert.equal(by.ai.tone, 'amber');
    assert.equal(by.access.status, "Couldn't check");
    // An empty answer never throws.
    assert.equal(M.overviewCards().length, cards.length);
    assert.deepEqual(M.overviewProblems(), []);
  });

  it('times read like people say them', () => {
    assert.equal(M.relativeTime('2026-11-26T09:59:40.000Z', NOW), 'just now');
    assert.equal(M.relativeTime('2026-11-26T09:15:00.000Z', NOW), '45 min ago');
    assert.equal(M.relativeTime('2026-11-25T10:00:00.000Z', NOW), '1 day ago');
    assert.equal(M.relativeTime('bad', NOW), '');
  });
});

describe('Change History lines', () => {
  it('names the document and the fields', () => {
    const line = M.historyLine({ action: 'platform.settings_updated', document_id: 'meta', changes: [{ field: 'app_id', label: 'App ID' }, { field: 'app_secret', label: 'App Secret' }] });
    assert.deepEqual(line, { what: 'changed the Meta app', fields: 'App ID · App Secret' });
    assert.equal(M.historyLine({ action: 'platform.settings_updated', document_id: 'platform_config', summary: 'Platform settings: maintenance mode on' }).fields, 'maintenance mode on');
    assert.equal(M.historyLine({ action: 'support.replied', summary: 'Replied to request 4F2A' }).what, 'replied to request 4F2A');
    const many = M.historyLine({ action: 'platform.settings_updated', document_id: 'platform_config', changes: Array.from({ length: 9 }, (_, i) => ({ label: `F${i}` })) });
    assert.match(many.fields, /and 3 more$/);
    assert.deepEqual(M.HISTORY_FILTERS.map((f) => f.id), ['settings', 'social', 'media', 'all']);
    assert.deepEqual(M.historyFilter('media'), { action: 'platform.media_app_saved' });
    assert.deepEqual(M.historyFilter('nope'), { action: 'platform.settings_updated' });
  });
});

describe('wiring', () => {
  const page = read('src/pages/platform/PlatformSettings.jsx');

  it('every section of the menu opens something', () => {
    for (const s of M.SECTIONS) assert.ok(page.includes(`case "${s.id}":`), s.id);
  });

  it('asks before unsaved changes are lost (switching section, leaving the page, closing the tab)', () => {
    assert.match(page, /useAbandonGuard\(/);
    assert.match(page, /registry\.any && !\(await confirmLeave\(\)\)/);
    for (const f of ['src/components/platform/settings/AccessSection.jsx', 'src/components/platform/settings/SupportSection.jsx', 'src/components/platform/settings/LegalSection.jsx',
      'src/components/platform/settings/AgencyDefaultsSection.jsx', 'src/components/settings/integrations/MetaConnectAppSettings.jsx', 'src/components/settings/integrations/WhatsAppPlatformSettings.jsx',
      'src/components/settings/integrations/SocialAppsSettings.jsx', 'src/components/settings/integrations/MediaAppsSettings.jsx', 'src/components/billing/PlatformTaxProfile.jsx', 'src/components/platform/PlatformEmailSettings.jsx']) {
      assert.match(read(f), /useReportDirty\(/, f);
    }
  });

  it('secrets are write-only: never in React state, never pre-filled, cleared after saving', () => {
    const meta = read('src/components/settings/integrations/MetaConnectAppSettings.jsx');
    const social = read('src/components/settings/integrations/SocialAppsSettings.jsx');
    const media = read('src/components/settings/integrations/MediaAppsSettings.jsx');
    for (const src of [meta, social, media]) {
      assert.ok(!/useState\(\s*["']{2}\s*\)[^\n]*secret|\[secret, setSecret\]|app_secret: ""\s*,\s*verify/.test(src), 'no secret state');
      assert.match(src, /<SecretInput/);
      assert.match(src, /secretRef\.current\.value = ""|clearSecret\(\)/);
    }
    const parts = read('src/components/platform/settings/parts.jsx');
    assert.match(parts, /export function SecretInput/);
    assert.ok(!/value=\{[^}]*secret/i.test(parts), 'the secret field is uncontrolled');
    assert.match(parts, /autoComplete: "new-password"/, "Chrome ignores off on password fields");
  });

  it('Media Storage apps: found by search, saved through mediaLibrary, same id / key checks as the server', async () => {
    assert.equal(M.searchSections('canva')[0].id, 'media');
    assert.equal(M.searchSections('google drive')[0].id, 'media');
    const ui = read('src/components/settings/integrations/MediaAppsSettings.jsx');
    assert.match(ui, /mediaPlatformApps\("platform_apps"\)/);
    assert.match(ui, /mediaPlatformApps\("platform_apps_save"/);
    assert.match(ui, /keyRef\.current\.value = ""/, 'the Picker key field is cleared after saving');
    const server = require('../functions/src/media/config.js');
    const src = ui;
    const re = (name) => new RegExp(src.match(new RegExp(`export const ${name} = /(.+)/;`))[1]);
    for (const name of ['CANVA_ID_RE', 'PICKER_KEY_RE']) assert.equal(String(re(name)), String(server[name]), name);
    assert.match(read('functions/src/media/api.js'), /PLATFORM_ACTIONS\.has\(action\)\) return platformAction/);
    assert.match(read('functions/src/media/api.js'), /requirePlatformAdmin\(request\)/);
  });

  it('the Overview callable is deployed to a region and the client calls it', () => {
    const regions = JSON.parse(read('functions/src/functionRegions.json'));
    assert.ok(Object.entries(regions).some(([k, v]) => !k.startsWith('_') && Array.isArray(v) && v.includes('platformHealth')));
    assert.match(read('src/lib/agencyApi.js'), /invoke\("platformHealth"\)/);
    const entry = JSON.parse(read('functions/src/entryPoints.json'));
    assert.deepEqual(entry.platformHealth, ['src/wave/agency.js', 'platformHealth']);
    assert.deepEqual(entry.agencyAuditPlatformSecret, ['src/wave/agency.js', 'agencyAuditPlatformSecret']);
  });

  it('legal links are shown where agencies start a trial, pay and ask for support', () => {
    for (const f of ['src/components/billing/StartTrialScreen.jsx', 'src/components/billing/AgencyBilling.jsx', 'src/pages/SupportPage.jsx']) assert.match(read(f), /<LegalLinks/, f);
    assert.match(read('functions/src/wave/agency.js'), /legal: cfg\.legal/);
  });
});

describe('Platform Settings in the person\'s language', () => {
  const fake = (key, o = {}) => `ES:${key}`;
  it('the menu groups and sections take the labels of the translator passed in', () => {
    const sections = M.sectionsList(fake);
    const groups = M.groupedSections(sections, M.groupsList(fake));
    assert.ok(groups.every((g) => g.label.startsWith('ES:') && g.items.every((s) => s.label.startsWith('ES:'))));
    assert.deepEqual(groups.flatMap((g) => g.items.map((s) => s.id)), M.groupedSections().flatMap((g) => g.items.map((s) => s.id)));
  });
  it('the screens pass their settings translator to the model (else the labels stay English)', () => {
    const read = (p) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', p), 'utf8');
    assert.match(read('src/pages/platform/PlatformSettings.jsx'), /sectionsList\(tm\)/);
    assert.match(read('src/pages/platform/PlatformSettings.jsx'), /groupsList\(tm\)/);
    const S = 'src/components/platform/settings/';
    assert.match(read(S + 'LegalSection.jsx'), /legalFieldsList\(tm\)/);
    assert.match(read(S + 'ChangeHistorySection.jsx'), /historyFiltersList\(tm\)/);
    assert.match(read(S + 'ChangeHistorySection.jsx'), /historyLine\(e, tm\)/);
    assert.match(read(S + 'OverviewSection.jsx'), /overviewCards\(\{ health, catalog, t: tm \}\)/);
    assert.match(read(S + 'AgencyDefaultsSection.jsx'), /t: tm \}\)/);
    assert.match(read(S + 'PaymentsSection.jsx'), /overviewCards\(\{ \.\.\.data, t: tm \}\)/);
  });
});
