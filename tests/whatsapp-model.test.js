/**
 * WhatsApp Business Platform in the app (src/lib/whatsappModel.js + the workflow builder): the composer's 24-hour
 * window, template previews (same text as the server writes), the "New template" checks (same rules as the server),
 * Embedded Signup popup messages, and the "Send WhatsApp template" workflow step (parity with the backend).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as W from '../src/lib/whatsappModel.js';
import * as M from '../src/components/automation/workflowModel.js';

const require = createRequire(import.meta.url);
const serverTpl = require('../functions/src/conversations/whatsapp/templates.js');
const serverModel = require('../functions/src/conversations/whatsapp/model.js');
const actionTypes = require('../functions/src/automation/actions/types.js');

const H = 3600e3;
const msg = (type, dir, ts) => ({ type, direction: dir, isIncoming: dir === 'inbound', timestamp: ts });

describe('24-hour window in the composer', () => {
  const now = Date.UTC(2026, 10, 21, 12);
  it('opens with the newest inbound WhatsApp message and closes 24 hours later', () => {
    const thread = [msg('whatsapp', 'inbound', now - 30 * H), msg('sms', 'inbound', now - H), msg('whatsapp', 'outbound', now - 2 * H), msg('whatsapp', 'inbound', now - 5 * H)];
    const w = W.whatsappWindow(thread, now);
    assert.equal(w.open, true);
    assert.equal(w.closesAtMs, now + 19 * H);
    assert.equal(W.windowLabel(w, now), 'Reply window open for 19 h 0 min');
  });
  it('is closed with only old, outbound or other-channel messages; the label says to use a template', () => {
    assert.equal(W.whatsappWindow([msg('whatsapp', 'inbound', now - 25 * H)], now).open, false);
    assert.equal(W.whatsappWindow([msg('sms', 'inbound', now - H), msg('whatsapp', 'outbound', now)], now).open, false);
    assert.match(W.windowLabel(W.whatsappWindow([], now), now), /start with an approved template/);
    assert.match(W.windowLabel(W.whatsappWindow([msg('whatsapp', 'inbound', now - 30 * H)], now), now), /closed: send an approved template/);
  });
  it('agrees with the server rule', () => {
    for (const age of [1, 23.9, 24, 30]) {
      assert.equal(W.whatsappWindow([msg('whatsapp', 'inbound', now - age * H)], now).open, serverModel.windowState(now - age * H, now).open, `${age} h`);
    }
  });
});

describe('templates: preview and readiness', () => {
  const raw = {
    id: '1', name: 'order_update', language: 'en', status: 'APPROVED', category: 'UTILITY',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Order {{1}}' },
      { type: 'BODY', text: 'Hi {{1}}, order {{2}} ships {{3}}.' },
      { type: 'FOOTER', text: 'Acme' },
      { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Track', url: 'https://a.in/{{1}}' }] },
    ],
  };
  const stored = serverTpl.normalizeTemplate(raw);
  // what the `whatsapp` callable sends the browser
  const view = { ...stored, id: '1', variables: serverTpl.templateVariables(stored), needs_header_media: false, sendable: true };
  const values = { 'header.1': '#9', 'body.1': 'Asha', 'body.2': '#9', 'body.3': 'today', 'button.0': '9' };

  it('the preview is exactly what the server stores on the Activity', () => {
    assert.equal(W.templatePreview(view, values), serverTpl.renderPreview(stored, values));
    assert.match(W.templatePreview(view, {}), /Hi \{\{1\}\}, order \{\{2\}\}/, 'empty variables stay visible');
  });
  it('missing values are listed by label; ready only when everything is filled in', () => {
    assert.deepEqual(W.missingValues(view, { ...values, 'body.2': ' ' }), ['Body {{2}}']);
    assert.equal(W.templateReady(view, values), true);
    assert.equal(W.templateReady(view, { ...values, 'button.0': '' }), false);
    assert.equal(W.templateReady({ ...view, needs_header_media: true }, values, 'http://x'), false);
    assert.equal(W.templateReady({ ...view, needs_header_media: true }, values, 'https://cdn.a.in/x.jpg'), true);
    assert.equal(W.templateReady({ ...view, sendable: false }, values), false);
    assert.deepEqual(W.sendableTemplates([view, { ...view, id: '2', sendable: false }]).map((t) => t.id), ['1']);
  });
  it('status tones and labels', () => {
    assert.equal(W.templateStatusTone('APPROVED'), 'green');
    assert.equal(W.templateStatusTone('PENDING'), 'amber');
    assert.equal(W.templateStatusTone('REJECTED'), 'red');
    assert.equal(W.statusLabel('INVALID_FORMAT'), 'Invalid format');
    assert.equal(W.categoryLabel('marketing'), 'Marketing');
  });
});

describe('"New template" form: the same rules as the server', () => {
  const ok = { name: 'Order Update', language: 'en_US', category: 'UTILITY', body: 'Hi {{1}}, your order {{2}} shipped.', body_examples: ['Asha', '#9'], buttons: [{ type: 'QUICK_REPLY', text: 'Thanks' }] };
  it('a valid draft has no problems and the server accepts it', () => {
    assert.deepEqual(W.draftProblems(ok), []);
    assert.equal(serverTpl.buildCreatePayload(ok).name, W.slugTemplateName(ok.name));
  });
  const cases = [
    [{ body: '{{1}} hello', body_examples: ['a'] }, /start or end/],
    [{ body: 'Hello {{1}} {{3}} x', body_examples: ['a', 'b', 'c'] }, /without gaps/],
    [{ body: 'Hello {{1}} x', body_examples: [] }, /sample value/],
    [{ category: 'AUTHENTICATION' }, /category/i],
    [{ buttons: [{ type: 'URL', text: 'Go', url: 'http://plain.in' }] }, /https/],
    [{ buttons: [{ type: 'PHONE_NUMBER', text: 'Call', phone_number: '12345' }] }, /country code/],
    [{ header_text: 'Hi {{1}}' }, /sample value for the header/],
  ];
  for (const [patch, re] of cases) {
    it(`refused in the app and on the server: ${re}`, () => {
      const d = { ...ok, ...patch };
      assert.ok(W.draftProblems(d).some((p) => re.test(p)), JSON.stringify(W.draftProblems(d)));
      assert.throws(() => serverTpl.buildCreatePayload(d));
    });
  }
  it('variables and names', () => {
    assert.deepEqual(W.draftVariables('a {{2}} b {{1}} {{2}}'), [1, 2]);
    assert.equal(W.slugTemplateName('Diwali Offer 2026!'), 'diwali_offer_2026');
  });
});

describe('Embedded Signup popup messages', () => {
  const ev = (origin, data) => ({ origin, data: typeof data === 'string' ? data : JSON.stringify(data) });
  it('reads FINISH / CANCEL / ERROR from facebook.com only', () => {
    assert.deepEqual(W.parseEmbeddedSignupMessage(ev('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: 11, waba_id: 22, business_id: 33 } })),
      { kind: 'finish', phone_number_id: '11', waba_id: '22', business_id: '33' });
    assert.equal(W.parseEmbeddedSignupMessage(ev('https://web.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', data: { waba_id: 22 } })).kind, 'finish');
    assert.deepEqual(W.parseEmbeddedSignupMessage(ev('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE_NUMBER_SETUP' } })), { kind: 'cancel', step: 'PHONE_NUMBER_SETUP' });
    assert.equal(W.parseEmbeddedSignupMessage(ev('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: { error_message: 'Boom' } })).message, 'Boom');
    assert.equal(W.parseEmbeddedSignupMessage(ev('https://evil-facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: {} })), null);
    assert.equal(W.parseEmbeddedSignupMessage(ev('https://facebook.com.evil.io', { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: {} })), null);
    assert.equal(W.parseEmbeddedSignupMessage(ev('https://www.facebook.com', 'not json')), null);
    assert.equal(W.parseEmbeddedSignupMessage(ev('https://www.facebook.com', { type: 'OTHER' })), null);
  });
});

describe('workflow step "Send WhatsApp template"', () => {
  const step = (config) => ({ ...M.createStep('send_whatsapp_template'), id: 'stp_wa', config: { ...M.createStep('send_whatsapp_template').config, ...config } });
  const wf = (s) => ({ name: 'W', triggers: [{ id: 'trg1', type: 'contact_created', config: {} }], steps: [s] });
  const msgs = (w) => M.validateWorkflow(w, {}).map((i) => i.message).join(' | ');
  it('is in the catalog and known to the backend', () => {
    assert.ok(M.STEP_BY_TYPE.send_whatsapp_template);
    assert.ok(actionTypes.EXTRA_ACTIONS.has('send_whatsapp_template'));
  });
  it('needs a template, every variable and the header link', () => {
    assert.match(msgs(wf(step({}))), /choose a template/);
    assert.match(msgs(wf(step({ template_id: '1', variable_keys: ['body.1', 'body.2'], values: { 'body.1': '{{first_name}}' } }))), /1 empty/);
    assert.match(msgs(wf(step({ template_id: '1', needs_header_media: true, header_media_url: 'ftp://x' }))), /https link/);
    assert.equal(msgs(wf(step({ template_id: '1', template_name: 'order_update', variable_keys: ['body.1'], values: { 'body.1': '{{first_name}}' }, needs_header_media: true, header_media_url: 'https://cdn.a.in/x.jpg' }))), '');
  });
  it('describes itself on the canvas', () => {
    assert.equal(M.describeStep(step({})), 'Choose a template');
    assert.equal(M.describeStep(step({ template_id: '1', template_name: 'order_update', template_language: 'en' })), 'Template “order_update” · en');
  });
});
