/**
 * Integration test: Platform Settings > "Email (AWS SES)" and the Email Services page of a workspace, mounted for real in
 * jsdom against fake callables.
 *   platform: refused for others, not set up, role sign-in (ARN check, trust policy after the first save), keys (write-only:
 *     never in the page, storage or console after saving), status, sandbox and review state, paused, domain + DNS copy,
 *     delivery tracking and reply steps, test email, test connection, disconnect asks first
 *   workspace: what recipients see, the server's problem, own domain (records, copy, check, from address on it), own AWS
 *     (keys cleared, errors, sandbox), SendGrid only when used and a way out, agency's account, read-only, test email
 *   the screens that only report it: Conversation Providers, App Marketplace, Agency Launchpad
 * Run: node tests/integration/email-settings.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/platform/settings', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
const clipboard = [];
let clipboardRefuses = false;
const writeText = async (t) => { if (clipboardRefuses) throw new Error('no'); clipboard.push(t); };
Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText }, configurable: true });
Object.defineProperty(w.navigator, 'clipboard', { value: { writeText }, configurable: true });
const logged = []; // everything any console method got: a secret must never be in it
const errors = [];
for (const m of ['log', 'info', 'warn', 'debug']) { const was = console[m]; console[m] = (...a) => { logged.push(a.map(String).join(' ')); if (m === 'log') was(...a); }; }
console.error = (...a) => { logged.push(a.map(String).join(' ')); errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })).concat({ find: /^@\/lib\/callable$/, replacement: fileURLToPath(new URL('./callable-mock.js', import.meta.url)) }),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { installStoreApi } = await import('./store-api.mjs');
installStoreApi({ mock, auth: (await server.ssrLoadModule('/src/lib/firebase.js')).auth }); // Firebase-zero: contact / tag / phone reads of the VPS
const { toasts } = await server.ssrLoadModule(SONNER);
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
const { default: PlatformEmailSettings } = await server.ssrLoadModule('/src/components/platform/PlatformEmailSettings.jsx');
const { default: EmailServicesSettings } = await server.ssrLoadModule('/src/components/settings/EmailServicesSettings.jsx');
const { default: ConversationProviders } = await server.ssrLoadModule('/src/components/settings/subaccount/ConversationProviders.jsx');
const { default: AccountAppMarketplace } = await server.ssrLoadModule('/src/pages/account/AccountAppMarketplace.jsx');
const { default: AgencyLaunchpad } = await server.ssrLoadModule('/src/pages/AgencyLaunchpad.jsx');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await server.ssrLoadModule('react-router-dom');
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : String(detail).slice(0, 500)]);
const wait = async (ms) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await wait(12); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const click = async (el, what = '') => {
  if (!el) { results.push(['FAIL', `missing control to click ${what}`, (new Error().stack || '').split('\n')[2] || '']); return; }
  await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle();
};
const btn = (label, rootEl = document.body) => [...rootEl.querySelectorAll('button')].find((b) => (label instanceof RegExp ? label.test(text(b)) || label.test(b.getAttribute('aria-label') || '') : text(b) === label || b.getAttribute('aria-label') === label));
const setValue = async (el, value) => {
  const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  await act(async () => { el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  await settle(2);
};
const submit = async (form) => { await act(async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
const field = (label) => { const l = [...document.querySelectorAll('label')].find((x) => x.htmlFor && text(x).replace('*', '') === label); return l ? document.getElementById(l.htmlFor) : null; };
const describedBy = (el) => (el?.getAttribute('aria-describedby') || '').split(' ').map((id) => text(document.getElementById(id))).join(' ');
const radio = (title) => [...document.querySelectorAll('input[type="radio"]')].find((r) => text(r.closest('label')).startsWith(title));
const row = (label) => text([...document.querySelectorAll('dt')].find((d) => text(d) === label)?.nextElementSibling);
const live = () => [...document.querySelectorAll('[role="status"][aria-live="polite"]')].map(text).filter(Boolean).join(' | ');
const fail = (message, code = 'failed-precondition') => { throw Object.assign(new Error(message), { code: `functions/${code}` }); };

// ---------------------------------------------------------------- the fake callables ----
const calls = [];
const last = (name, action) => calls.filter((c) => c.name === name && (!action || c.p.action === action)).at(-1)?.p;
const count = (name, action) => calls.filter((c) => c.name === name && (!action || c.p.action === action)).length;
let on = {};
const fake = (name, pick) => { mock.callables[name] = (p) => { calls.push({ name, p: JSON.parse(JSON.stringify(p)) }); const f = on[pick ? pick(p) : name]; return f ? f(p) : fail(`no fake for ${name} ${p?.action || ''}`, 'unknown'); }; };
fake('platformEmail', (p) => `platform:${p.action}`);
for (const n of ['getEmailStatus', 'saveEmailSettings', 'sendTestEmail', 'validateSesCredentials', 'validateSendGridKey', 'createEmailIdentity', 'getEmailIdentityStatus']) fake(n);

const KEY = 'AKIAIOSFODNN7EXAMPLE';
const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const ARN = 'arn:aws:iam::123456789012:role/nirantar-email';
/** Is a secret anywhere it can be read back: the page, a field, the browser's storage, the console, a toast? */
const leaks = (value) => [
  document.documentElement.outerHTML.includes(value) && 'page',
  [...document.querySelectorAll('input, textarea')].some((i) => i.value.includes(value)) && 'field',
  JSON.stringify({ ...localStorage, ...sessionStorage }).includes(value) && 'storage',
  logged.some((l) => l.includes(value)) && 'console',
  toasts.list.some((t) => t.message.includes(value)) && 'toast',
].filter(Boolean).join(',');

let root;
const mount = async (el, path = '/x', route = '/x') => {
  calls.length = 0; toasts.list.length = 0; clipboard.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(React.Fragment, null, h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: route, element: el }))), h(ConfirmHost))); });
  await settle(10);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };

// ================================================================ Platform Settings > Email (AWS SES) ====
const RECORDS = ['a', 'b', 'c'].map((t) => ({ type: 'CNAME', name: `${t}._domainkey.nirantar.test`, value: `${t}.dkim.amazonses.com` }));
const CONFIG = {
  configured: true, provider: 'ses', auth_mode: 'keys', role_arn: '', trust: null, from_email: 'no-reply@nirantar.test', sender_name: 'Nirantar', reply_to: 'care@nirantar.test', region: 'ap-southeast-2', has_keys: true, key_hint: 'MPLE',
  events: { configuration_set: 'nirantar', private_configuration_set: 'nirantar-private', topic_arn: 'arn:aws:sns:x', last_event_at: new Date(Date.now() - 5 * 60e3).toISOString() }, inbound: { domain: '', topic_arn: '', last_email_at: null }, updated_at: '',
};
const EMPTY = { configured: false, provider: null, auth_mode: null, role_arn: '', trust: null, from_email: '', sender_name: '', reply_to: '', region: '', has_keys: false, key_hint: '', events: {}, inbound: {} };
const CHECK = { valid: true, error: '', sending_enabled: true, production_access: true, review_status: 'GRANTED', max_24h: 50000, max_rate: 14, sent_24h: 1204, identity: { name: 'nirantar.test', type: 'DOMAIN', verified: true, dkim_status: 'SUCCESS', records: RECORDS }, configuration_sets: { tracking: true, private: true } };
const platform = (config, aws) => ({ 'platform:get': () => config, 'platform:check': () => aws });
const pform = () => document.querySelector('form[aria-label="AWS SES settings"]');

// ---- refused ----
on = { 'platform:get': () => fail('Only platform admins can open the platform email settings.', 'permission-denied') };
await mount(h(PlatformEmailSettings));
check('platform: anyone else is refused, with no form and no keys fields', text(document.querySelector('[role="alert"]')).startsWith('Only platform admins can open') && !pform() && !document.querySelector('input'));
on = platform(EMPTY, CHECK);
await click(btn('Try Again'));
check('platform: try again loads it', Boolean(pform()));
await unmount();

// ---- nothing set up, role sign-in ----
on = platform(EMPTY, CHECK);
await mount(h(PlatformEmailSettings));
check('not set up: said at the top, AWS is not asked', text().includes('Not set up') && text().includes("its emails can't be sent") && !count('platformEmail', 'check'));
check('not set up: nothing that needs AWS is offered', !btn('Set Up Delivery Tracking') && btn('Test Connection').disabled && !btn('Disconnect'));
check('role: the recommended way, chosen first; trust policy comes after the first save', radio('IAM role (no keys, recommended)').checked && text().includes('shown here after you save for the first time') && !text().includes('AssumeRoleWithWebIdentity'));
check('role: no key fields', !field('Secret access key') && !document.querySelector('input[type="password"]'));
check('region: Sydney first, Mumbai second', field('Region').value === 'ap-southeast-2' && field('Region').options[0].value === 'ap-southeast-2' && field('Region').options[1].value === 'ap-south-1');
await submit(pform());
check('form: what is missing is said under the field, nothing is sent', describedBy(field('From address')).includes('Enter the address emails are sent from.') && field('From address').getAttribute('aria-invalid') === 'true' && document.activeElement === field('From address') && !count('platformEmail', 'save'));
await setValue(field('Role ARN'), 'arn:aws:iam::123:role/x');
await setValue(field('From address'), 'no-reply@nirantar.test');
await submit(pform());
check('role: a wrong ARN is refused', describedBy(field('Role ARN')).includes('Paste the whole role ARN') && !count('platformEmail', 'save'));
const TRUST = { audience: 'https://nirantar.test/aws', subject: '100200300' };
await setValue(field('Role ARN'), '');
on['platform:save'] = (p) => ({ ...EMPTY, auth_mode: 'role', from_email: p.from_email, region: p.region, trust: TRUST });
await submit(pform());
check('role: first save without the ARN', JSON.stringify(last('platformEmail', 'save')) === JSON.stringify({ auth_mode: 'role', region: 'ap-southeast-2', from_email: 'no-reply@nirantar.test', sender_name: '', reply_to: '', action: 'save' }) && /paste its ARN here/.test(live()), JSON.stringify(last('platformEmail', 'save')));
const policy = () => JSON.parse(text([...document.querySelectorAll('pre')].find((p) => /Trust policy/.test(p.getAttribute('aria-label')))));
check('role: the trust policy is shown then', policy().Statement[0].Condition.StringEquals['accounts.google.com:oaud'] === TRUST.audience && policy().Statement[0].Condition.StringEquals['accounts.google.com:sub'] === TRUST.subject);
await click(btn('Copy trust policy'));
check('role: the trust policy can be copied', JSON.parse(clipboard[0]).Statement[0].Action === 'sts:AssumeRoleWithWebIdentity' && Boolean(btn('trust policy copied')));
await submit(pform());
check('role: now the ARN is asked for', describedBy(field('Role ARN')).includes('Paste the role ARN.') && count('platformEmail', 'save') === 1);
on['platform:save'] = (p) => ({ ...CONFIG, auth_mode: 'role', role_arn: p.role_arn, trust: TRUST, has_keys: false, key_hint: '' });
await setValue(field('Role ARN'), ARN);
await submit(pform());
check('role: saved, checked with AWS, connected', last('platformEmail', 'save').role_arn === ARN && count('platformEmail', 'check') === 1 && text(document.querySelector('section')).includes('Connected') && row('Signs in with') === 'IAM role' && field('Role ARN').value === ARN);
await unmount();

// ---- keys ----
on = platform(EMPTY, CHECK);
await mount(h(PlatformEmailSettings));
await click(radio('Access key'));
check('keys: password field, out of autofill', field('Secret access key').type === 'password' && field('Secret access key').autocomplete === 'new-password' && field('Access key ID').autocomplete === 'off' && pform().getAttribute('autocomplete') === 'off');
await setValue(field('From address'), 'no-reply@nirantar.test');
await submit(pform());
check('keys: both are asked for', describedBy(field('Access key ID')).includes('Paste the access key ID') && describedBy(field('Secret access key')).includes('Paste the secret access key') && !count('platformEmail', 'save'));
await setValue(field('Access key ID'), KEY);
await setValue(field('Secret access key'), SECRET);
on['platform:save'] = () => fail('AWS did not accept these keys.');
await submit(pform());
check('keys: the server\'s refusal is shown and read out', live().includes('AWS did not accept these keys.') && field('Access key ID').value === KEY);
on['platform:save'] = () => ({ ...CONFIG, secret_access_key: SECRET, access_key_id: KEY }); // a careless server changes nothing
await submit(pform());
check('keys: sent once', last('platformEmail', 'save').access_key_id === KEY && last('platformEmail', 'save').secret_access_key === SECRET && last('platformEmail', 'save').auth_mode === 'keys');
check('keys: the secret is nowhere after saving (page, field, storage, console, toast)', leaks(SECRET) === '', leaks(SECRET));
check('keys: the key ID is gone too, only its last 4 characters are shown', leaks(KEY) === '' && field('Access key ID').value === '' && field('Secret access key').value === '' && describedBy(field('Access key ID')).includes('ends in MPLE') && row('Signs in with') === 'Access key ending in MPLE', leaks(KEY));
await submit(pform());
check('keys: saving again leaves them as they are', !('secret_access_key' in last('platformEmail', 'save')) && !('access_key_id' in last('platformEmail', 'save')));
await setValue(field('Access key ID'), KEY);
await click(btn('Test Connection'));
check('keys: a test asks to save new keys first', live().includes('Save your changes first'));
await setValue(field('Access key ID'), '');
await click(btn('Test Connection'));
check('test connection', live().includes('Connected. AWS accepted the sign-in.'));
await unmount();

// ---- status ----
on = platform(CONFIG, CHECK);
await mount(h(PlatformEmailSettings));
check('status: connected, from, production, sent of the daily limit, last event', text(document.querySelector('section')).includes('Connected') && row('Sends from') === 'Nirantar <no-reply@nirantar.test>' && row('AWS account') === 'Production' && row('Sent in the last 24 hours') === '1,204 of 50,000' && row('Last delivery event') === '5 min ago', ['Sends from', 'AWS account', 'Sent in the last 24 hours', 'Last delivery event'].map(row).join(' / '));
check('status: no sandbox notice', !text().includes('sandbox'));
check('saved settings are in the form', field('From address').value === 'no-reply@nirantar.test' && field('Sender name').value === 'Nirantar' && field('Reply-to').value === 'care@nirantar.test');
await unmount();

on = platform(CONFIG, { ...CHECK, production_access: false, review_status: 'DENIED', max_24h: 200, sent_24h: 3 });
await mount(h(PlatformEmailSettings));
const again = () => [...document.querySelectorAll('a')].find((a) => text(a).startsWith('Request production access again'));
check('sandbox: one plain sentence, where the request stands, the link for the region', text().includes('only delivers to addresses you have verified in AWS') && text().includes('AWS turned down the last request') && again()?.href === 'https://ap-southeast-2.console.aws.amazon.com/ses/home?region=ap-southeast-2#/account' && again().rel === 'noopener noreferrer' && row('AWS account') === 'Sandbox' && row('Sent in the last 24 hours') === '3 of 200');
on['platform:send_test'] = () => fail('Email address is not verified.');
await submit(btn('Send Test Email').closest('form'));
check('test email: an error is shown', live().includes('Email address is not verified.'));
on['platform:send_test'] = (p) => ({ sent: true, id: 'm1', to: p.to || 'owner@example.com', provider: 'ses', from: 'no-reply@nirantar.test' });
await submit(btn('Send Test Email').closest('form'));
check('test email: to me', JSON.stringify(last('platformEmail', 'send_test')) === '{"action":"send_test"}' && live().includes('Sent to owner@example.com from no-reply@nirantar.test.'));
await setValue(field('Send it to'), 'nope');
await submit(btn('Send Test Email').closest('form'));
check('test email: a wrong address is refused', describedBy(field('Send it to')).includes('Enter a full email address') && count('platformEmail', 'send_test') === 2);
await setValue(field('Send it to'), 'friend@else.test');
await submit(btn('Send Test Email').closest('form'));
check('test email: to another address', last('platformEmail', 'send_test').to === 'friend@else.test');
await unmount();

for (const [name, aws, want] of [
  ['paused', { ...CHECK, sending_enabled: false }, 'AWS has paused sending for this account'],
  ['keys refused', { valid: false, error: 'The security token is invalid.' }, 'The security token is invalid.'],
  ['domain not verified', { ...CHECK, identity: { ...CHECK.identity, verified: false, dkim_status: 'PENDING' } }, 'nirantar.test is not verified yet'],
]) {
  on = platform(CONFIG, aws);
  await mount(h(PlatformEmailSettings));
  check(`status: ${name} is a problem, said at the top`, text(document.querySelector('section')).includes('Problem') && text().includes(want), text().slice(0, 300));
  await unmount();
}
on = { 'platform:get': () => CONFIG, 'platform:check': () => fail('internal', 'internal') };
await mount(h(PlatformEmailSettings));
check('status: AWS not reachable', text().includes('AWS could not be reached. Try again.') && Boolean(pform()));
await unmount();
on = platform({ ...EMPTY, configured: true, provider: 'sendgrid', from_email: 'old@example.com' }, CHECK);
await mount(h(PlatformEmailSettings));
check('old service: said without naming it', text().includes('the old email service') && !/sendgrid/i.test(text()) && field('From address').value === '');
await unmount();

// ---- domain, events, replies, disconnect ----
on = platform(CONFIG, { ...CHECK, identity: { name: 'nirantar.test', type: 'DOMAIN', verified: false, dkim_status: null, records: [] } });
await mount(h(PlatformEmailSettings));
check('domain: not in AWS yet', text().includes('nirantar.test is not added in AWS yet') && text().includes('Not added') && Boolean(btn('Get DNS Records')) && !btn('Check Again'));
on['platform:verify_domain'] = () => fail('AWS refused to add this domain.');
await click(btn('Get DNS Records'));
check('domain: an error is shown', live().includes('AWS refused to add this domain.'));
on['platform:verify_domain'] = (p) => ({ domain: p.domain, verified: false, dkim_status: 'PENDING', records: RECORDS });
await click(btn('Get DNS Records'));
const dns = () => document.querySelector('ul[aria-label="DNS records"]');
check('domain: records with type, name and value', last('platformEmail', 'verify_domain').domain === 'nirantar.test' && dns().children.length === 3 && ['CNAME', 'a._domainkey.nirantar.test', 'a.dkim.amazonses.com'].every((t) => text(dns().children[0]).includes(t)));
await click(btn('Copy name of record 2'));
await click(btn('Copy value of record 2'));
await click(btn('Copy type of record 2'));
check('domain: each can be copied', clipboard.join(' ') === 'b._domainkey.nirantar.test b.dkim.amazonses.com CNAME', clipboard.join(' '));
clipboardRefuses = true;
await click(btn('Copy name of record 1'));
clipboardRefuses = false;
check('domain: a refused copy says so', toasts.list.some((t) => /Couldn't copy/.test(t.message)));
on['platform:check'] = () => ({ ...CHECK, identity: { ...CHECK.identity, verified: false, dkim_status: 'PENDING' } });
await click(btn('Check Again'));
check('domain: not yet', live().includes('Not verified yet') && Boolean(dns()));
on['platform:check'] = () => CHECK;
await click(btn('Check Again'));
check('domain: verified', live().includes('nirantar.test is verified.') && text().includes('Show the DNS records'));
on['platform:setup_events'] = () => ({ ok: false, steps: [{ key: 'set', label: 'Create the tracking set', ok: true, error: null }, { key: 'sub', label: 'Connect the topic', ok: false, error: 'The AWS user may not use SNS.' }] });
await click(btn('Set Up Delivery Tracking'));
const steps = (label) => [...(document.querySelector(`ol[aria-label="${label}"]`)?.children || [])].map(text);
check('delivery tracking: each step with a tick or the plain error', steps('Delivery tracking steps').join(' | ') === 'Done: Create the tracking set | Failed: Connect the topicThe AWS user may not use SNS.' && live().includes('Some steps did not work'), steps('Delivery tracking steps').join(' | '));
on['platform:setup_events'] = () => ({ ok: true, steps: [{ key: 'set', label: 'Create the tracking set', ok: true }, { key: 'sub', label: 'Connect the topic', ok: true }] });
await click(btn('Set Up Delivery Tracking'));
check('delivery tracking: on', live().includes('Delivery tracking is on.') && steps('Delivery tracking steps').every((s) => s.startsWith('Done')));
check('replies: a subdomain is suggested', field('Domain for replies').value === 'reply.nirantar.test');
await setValue(field('Domain for replies'), 'https://nirantar.test/');
check('replies: warned when all mail of the domain would come here', text().includes('All mail to nirantar.test would come here'));
await setValue(field('Domain for replies'), 'not a domain');
await submit(field('Domain for replies').closest('form'));
check('replies: a wrong domain is refused', describedBy(field('Domain for replies')).includes('Enter a domain') && !count('platformEmail', 'setup_inbound'));
on['platform:setup_inbound'] = () => ({ ok: true, steps: [{ key: 'bucket', label: 'Create the storage', ok: true }], records: [{ type: 'MX', name: 'reply.nirantar.test', value: '10 inbound-smtp.ap-southeast-2.amazonaws.com' }] });
await setValue(field('Domain for replies'), 'Reply.Nirantar.test');
await submit(field('Domain for replies').closest('form'));
check('replies: steps and the MX record to add', last('platformEmail', 'setup_inbound').domain === 'reply.nirantar.test' && steps('Replies steps').join() === 'Done: Create the storage' && text(document.querySelector('ul[aria-label="DNS records for replies"]')).includes('10 inbound-smtp.ap-southeast-2.amazonaws.com'));
const guide = [...document.querySelectorAll('details')].find((d) => text(d).startsWith('What to do in AWS'));
check('guide: the steps for keys, with the permissions', text(guide).includes('Create access key') && text(guide).includes('nirantar-*inbound-*') && Boolean(btn('Copy permissions', guide)));
await click(radio('IAM role'));
check('guide: the steps for a role', text(guide).includes('Custom trust policy') && !text(guide).includes('Create access key'));
on['platform:disconnect'] = () => EMPTY;
await click(btn('Disconnect'));
check('disconnect: asks first', Boolean(document.querySelector('[role="alertdialog"]')) && !count('platformEmail', 'disconnect'));
await click(btn('Cancel', document.querySelector('[role="alertdialog"]')));
check('disconnect: cancelled', !count('platformEmail', 'disconnect'));
await click(btn('Disconnect'));
await click(btn('Disconnect', document.querySelector('[role="alertdialog"]')));
check('disconnect: done', count('platformEmail', 'disconnect') === 1 && text().includes('Not set up') && !btn('Set Up Delivery Tracking'));
await unmount();

// ================================================================ a workspace's Email Services ====
const STATUS = { provider: 'ses', connected: true, inherited: true, from_email: '', sender_name: 'Acme Gym', reply_to: '', ses: null, mode: 'platform', platform_available: true, effective_from: 'no-reply@nirantar.test', effective_name: 'Acme Gym', effective_reply_to: 'front@acme.test', problem: null, has_sendgrid_key: false, domain: null };
const services = (props = {}) => h(EmailServicesSettings, { subAccountId: 'acc1', canEdit: true, ...props });
const eform = () => document.querySelector('form[aria-label="Email settings"]');
const option = (t) => radio(t);
let status = STATUS;
const workspace = () => ({ getEmailStatus: () => status, saveEmailSettings: () => ({ success: true }) });

on = { getEmailStatus: () => fail('You have no access to this sub-account.', 'permission-denied') };
await mount(services());
check('workspace: refused, with a way to try again', text(document.querySelector('[role="alert"]')).startsWith('You have no access') && !eform() && Boolean(btn('Try Again')));
await unmount();

on = workspace();
await mount(services());
check('workspace: asked for this sub-account', last('getEmailStatus').subAccountId === 'acc1');
check('platform email: what recipients see', row('From') === 'Acme Gym <no-reply@nirantar.test>' && row('Replies go to') === 'front@acme.test' && row('Sent through') === 'Platform email', [row('From'), row('Replies go to'), row('Sent through')].join(' / '));
check('platform email: chosen, in use', option('Platform email').checked && text(option('Platform email').closest('label')).includes('In use') && text().includes('Connected'));
check('three choices, SendGrid is not one of them', document.querySelectorAll('[role="radiogroup"] input').length === 3 && !/sendgrid/i.test(text()));
await setValue(field('Reply-to'), 'nope');
await submit(eform());
check('form: a wrong reply-to is refused', describedBy(field('Reply-to')).includes('Enter a full email address') && !count('saveEmailSettings'));
await setValue(field('Reply-to'), 'owner@acme.test');
await submit(eform());
check('saved: only what was changed', JSON.stringify(last('saveEmailSettings')) === '{"reply_to":"owner@acme.test","mode":"platform","subAccountId":"acc1"}' && live().includes('Saved.') && count('getEmailStatus') === 2, JSON.stringify(last('saveEmailSettings')));
on.saveEmailSettings = () => fail('Only admins of this sub-account can change this.', 'permission-denied');
await submit(eform());
check('a refused save is shown', live().includes('Only admins of this sub-account can change this.'));
on.sendTestEmail = (p) => ({ sent: true, id: 'm', to: p.to || 'owner@example.com', provider: 'ses', from: 'no-reply@nirantar.test' });
await submit(btn('Send Test Email').closest('form'));
check('test email: to me', JSON.stringify(last('sendTestEmail')) === '{"subAccountId":"acc1"}' && live().includes('Sent to owner@example.com from no-reply@nirantar.test through AWS SES.'));
on.sendTestEmail = () => fail('The wallet is empty.');
await setValue(field('Send it to'), 'friend@else.test');
await submit(btn('Send Test Email').closest('form'));
check('test email: an error is shown', last('sendTestEmail').to === 'friend@else.test' && live().includes('The wallet is empty.'));
await unmount();

// ---- the server's problem ----
status = { ...STATUS, mode: 'none', connected: false, effective_from: null, effective_reply_to: null, from_email: 'no-reply@example.com', platform_available: false, problem: 'Emails can\'t be sent: the platform has no email service yet.' };
await mount(services());
check('problem: shown at the top', text(document.querySelector('[role="alert"]')) === status.problem && text().includes('Not set up') && row('From') === 'Nothing is sent yet' && !text().includes('example.com'));
check('problem: the platform has none yet, only platform admins get the link', text().includes("The platform's email is not set up yet") && !document.querySelector('a[href^="/platform/settings"]'));
await unmount();
useAuth().user.isPlatformAdmin = true;
await mount(services());
check('problem: a platform admin gets the link', Boolean(document.querySelector('a[href="/platform/settings?section=email"]')));
useAuth().user.isPlatformAdmin = false;
await unmount();

// ---- own domain ----
status = STATUS;
on = workspace();
await mount(services());
await click(option('Your own domain'));
check('domain: the from address waits for it', field('From address').disabled && describedBy(field('From address')).includes('when the domain is verified'));
await submit(eform());
check('domain: not saved before it is verified', !count('saveEmailSettings'));
await setValue(field('Domain'), 'acme');
await click(btn('Get DNS Records'));
check('domain: a wrong one is refused', describedBy(field('Domain')).includes('Enter a domain') && !count('createEmailIdentity'));
on.createEmailIdentity = () => fail('This domain is already used by another workspace.');
await setValue(field('Domain'), 'https://www.Acme.test/');
await click(btn('Get DNS Records'));
check("domain: somebody else's is refused in the server's words", last('createEmailIdentity').domainOrEmail === 'acme.test' && live().includes('already used by another workspace'));
on.createEmailIdentity = (p) => ({ identity: p.domainOrEmail, identityType: 'DOMAIN', verifiedForSendingStatus: false, dkimAttributes: { Status: 'PENDING', Tokens: ['t1', 't2', 't3'] } });
await click(btn('Get DNS Records'));
check('domain: three records', dns().children.length === 3 && text(dns()).includes('t3._domainkey.acme.test') && text().includes('Waiting for DNS'));
await click(btn('Copy value of record 3'));
check('domain: a record can be copied', clipboard.at(-1) === 't3.dkim.amazonses.com');
on.getEmailIdentityStatus = (p) => ({ identity: p.domainOrEmail, verifiedForSendingStatus: false, dkimAttributes: { Status: 'PENDING' } });
await click(btn('Check Again'));
check('domain: not yet, the records stay', live().includes('Not verified yet') && dns().children.length === 3);
const OWN_TXT = { type: 'TXT', name: '_nirantar.acme.test', value: 'nirantar-verify=abc' };
on.getEmailIdentityStatus = (p) => ({ identity: p.domainOrEmail, name: p.domainOrEmail, verified: false, ownership: false, dkim_status: 'SUCCESS', records: [OWN_TXT, { type: 'TXT', name: '_dmarc.acme.test', value: 'v=DMARC1; p=none;', optional: true }] });
await click(btn('Check Again'));
check('domain: which record is still missing; optional ones are marked', live().includes('the TXT record _nirantar.acme.test is still missing') && text(dns()).includes('Optional.') && dns().children.length === 2);
on.getEmailIdentityStatus = (p) => ({ identity: p.domainOrEmail, verifiedForSendingStatus: true, dkimAttributes: { Status: 'SUCCESS', Tokens: ['t1', 't2', 't3'] } });
await click(btn('Check Again'));
check('domain: verified, the from address opens', live().includes('acme.test is verified') && !field('From address').disabled && text(option('Your own domain').closest('label')).includes('Verified'));
await setValue(field('From address'), 'hello@other.test');
await submit(eform());
check('domain: the address must be on it', describedBy(field('From address')).includes('ends with @acme.test') && document.activeElement === field('From address') && !count('saveEmailSettings'));
await setValue(field('From address'), 'Hello@acme.test');
const DOMAIN = { name: 'acme.test', verified: true, dkim_status: 'SUCCESS', records: [{ type: 'CNAME', name: 't1._domainkey.acme.test', value: 't1.dkim.amazonses.com' }] };
status = { ...STATUS, from_email: 'hello@acme.test', effective_from: 'hello@acme.test', domain: DOMAIN };
await submit(eform());
check('domain: saved, in use', JSON.stringify(last('saveEmailSettings')) === '{"mode":"platform","from_email":"hello@acme.test","subAccountId":"acc1"}' && row('From') === 'Acme Gym <hello@acme.test>' && row('Sent through') === 'Platform email, your own domain' && text(option('Your own domain').closest('label')).includes('In use'), JSON.stringify(last('saveEmailSettings')));
await click(option('Platform email'));
await submit(eform());
check('back to the platform address gives the own one up', JSON.stringify(last('saveEmailSettings')) === '{"mode":"platform","from_email":"","subAccountId":"acc1"}', JSON.stringify(last('saveEmailSettings')));
await unmount();

// ---- own AWS ----
status = STATUS;
on = workspace();
await mount(services());
await click(option('Your own AWS account'));
check('aws: password field, out of autofill', field('Secret access key').type === 'password' && field('Secret access key').autocomplete === 'new-password' && field('Region').options[1].value === 'ap-south-1');
await click(btn('Test Connection'));
check('aws: a test needs keys', live().includes('Paste the access key ID and the secret access key first.') && !count('validateSesCredentials'));
await setValue(field('Access key ID'), KEY);
await setValue(field('Secret access key'), SECRET);
on.validateSesCredentials = () => fail('AWS SES validation failed: the signature does not match.');
await click(btn('Test Connection'));
check('aws: refused keys', live().includes('the signature does not match'));
on.validateSesCredentials = () => ({ valid: true, sendingEnabled: true, productionAccess: false, max24HourSend: 200, maxSendRate: 1, sentLast24Hours: 0 });
await click(btn('Test Connection'));
check('aws: typed keys are tested; the sandbox is explained', last('validateSesCredentials').access_key_id === KEY && last('validateSesCredentials').region === 'ap-southeast-2' && live().includes('Connected. AWS accepted the keys.') && text().includes('only delivers to addresses you have verified in AWS'));
await setValue(field('Region'), 'ap-south-1');
await setValue(field('From address'), 'hi@acme.test');
status = { ...STATUS, mode: 'own_ses', from_email: 'hi@acme.test', effective_from: 'hi@acme.test', ses: { auth_mode: 'byo_keys', region: 'ap-south-1', has_custom_keys: true, secret_access_key: SECRET }, domain: DOMAIN };
await submit(eform());
check('aws: saved', JSON.stringify(last('saveEmailSettings')) === JSON.stringify({ mode: 'own_ses', provider: 'ses', from_email: 'hi@acme.test', ses: { auth_mode: 'byo_keys', region: 'ap-south-1', access_key_id: KEY, secret_access_key: SECRET }, subAccountId: 'acc1' }), JSON.stringify(last('saveEmailSettings')));
check('aws: the secret and the key ID are nowhere after saving', leaks(SECRET) === '' && leaks(KEY) === '', `${leaks(SECRET)} ${leaks(KEY)}`);
check('aws: in use, with its own domain block', row('Sent through') === 'Your own AWS account' && option('Your own AWS account').checked && text().includes('Domain in your AWS account') && text().includes('acme.test'));
await submit(eform());
check('aws: blank keys keep the saved ones', JSON.stringify(last('saveEmailSettings').ses) === '{"auth_mode":"byo_keys","region":"ap-south-1"}');
await click(option('Your own domain'));
check('from own AWS to own domain: the platform first', text().includes("Move to the platform's email first") && btn('Save Settings').disabled && !field('Domain'));
status = STATUS;
await click(btn('Use Platform Email'));
check('moved: the domain can be added', JSON.stringify(last('saveEmailSettings')) === '{"mode":"platform","subAccountId":"acc1"}' && option('Your own domain').checked && Boolean(field('Domain')));
await unmount();

// ---- SendGrid, the agency's account, read-only, the agency page ----
status = { ...STATUS, provider: 'sendgrid', mode: 'own_sendgrid', from_email: 'old@acme.test', effective_from: 'old@acme.test' };
on = { ...workspace(), validateSendGridKey: () => ({ valid: true }) };
await mount(services());
check('SendGrid: a choice only because a key is saved; the key is not shown', document.querySelectorAll('[role="radiogroup"] input').length === 4 && option('Your own SendGrid key').checked && field('API key').type === 'password' && field('API key').value === '' && row('Sent through') === 'Your own SendGrid account');
await click(btn('Test Connection'));
check('SendGrid: the saved key is tested', last('validateSendGridKey').subAccountId === 'acc1' && !last('validateSendGridKey').api_key && live().includes('The key works'));
status = STATUS;
await click(btn('Stop Using SendGrid'));
check('SendGrid: a way out, gone after it', JSON.stringify(last('saveEmailSettings')) === '{"mode":"platform","subAccountId":"acc1"}' && !/sendgrid/i.test(text()) && option('Platform email').checked);
await unmount();

status = { ...STATUS, level: 'agency', effective_from: 'mail@agency.test' };
on = workspace();
await mount(services());
check("agency's account: the default, named as such", option("Your agency's email service")?.checked && row('Sent through') === "Your agency's email account" && !text().includes('Charged to your wallet'));
await unmount();

// ---- a domain the settings only name ----
status = { ...STATUS, domain: { name: 'acme.test', verified: false, dkim_status: 'PENDING', records: [] } };
on = { ...workspace(), getEmailIdentityStatus: (p) => ({ name: p.domainOrEmail, verified: false, dkim_status: 'PENDING', records: RECORDS }) };
await mount(services());
check('domain added earlier: AWS is asked when it is opened', !count('getEmailIdentityStatus'));
await click(option('Your own domain'));
check('domain added earlier: its records are shown', count('getEmailIdentityStatus') === 1 && last('getEmailIdentityStatus').domainOrEmail === 'acme.test' && dns().children.length === 3);
await unmount();

status = STATUS;
on = workspace();
await mount(services({ canEdit: false }));
check('read-only: no test email either', field('Send it to').disabled && btn('Send Test Email').disabled);
check('read-only: said, with a way to ask; nothing can be changed', text(document.querySelector('[role="note"]')).includes('Only account admins can change these settings.') && btn('Save Settings').disabled && field('Sender name').disabled && field('Reply-to').disabled && [...document.querySelectorAll('[role="radiogroup"] input')].every((i) => i.disabled));
await submit(eform());
check('read-only: nothing is sent', !count('saveEmailSettings'));
await unmount();

await mount(services({ subAccountId: undefined }));
check('agency page: its own record and words', last('getEmailStatus').subAccountId === 'agency_default' && text().includes('Where your agency\'s emails come from'));
await unmount();

// ---- labels ----
await mount(services());
await click(option('Your own AWS account'));
check('every field has a label', [...document.querySelectorAll('input:not([type="radio"]), select')].every((i) => i.id && document.querySelector(`label[for="${i.id}"]`)));
check('radio buttons are grouped and named', document.querySelector('[role="radiogroup"]').getAttribute('aria-label') === 'How emails are sent' && [...document.querySelectorAll('[role="radiogroup"] input')].every((i) => i.name === 'es-option' && i.closest('label')));
await unmount();

// ================================================================ screens that only report it ====
status = { ...STATUS, effective_from: 'hello@acme.test', from_email: 'hello@acme.test', domain: DOMAIN };
mock.callables.getTwilioStatus = () => ({ connected: false });
mock.callables.listMailboxConnections = () => ({ connections: [], configured: {} });
mock.callables.getSmsSettings = () => ({});
on = workspace();
await mount(h(ConversationProviders, { accountId: 'acc1' }));
check('conversation providers: the real email state', text().includes('Sends from hello@acme.test (Platform email, your own domain)') && text().includes('email service as hello@acme.test') && !/sendgrid/i.test(text()), text().slice(0, 400));
await unmount();
status = { ...STATUS, mode: 'none', effective_from: null, problem: 'No email service yet.' };
await mount(h(ConversationProviders, { accountId: 'acc1' }));
check('conversation providers: not set up, why', text().includes('No email service yet.') && text().includes('Not set up'));
await unmount();
status = { ...STATUS, effective_from: 'hello@acme.test' };
await mount(h(AccountAppMarketplace), '/account/acc1/apps', '/account/:accountId/apps');
check('app marketplace: one email entry', text().includes('Email service') && text().includes('Connected · hello@acme.test') && !/sendgrid/i.test(text()) && Boolean(document.querySelector('a[href="/account/acc1/settings-account?tab=email-services"]')));
await unmount();
await mount(h(AgencyLaunchpad));
const step = () => [...document.querySelectorAll('h4')].find((x) => /Email Services/.test(text(x)))?.closest('.panel');
check('agency launchpad: the email step knows the real state', last('getEmailStatus').subAccountId === 'agency_default' && text(step()).includes('Emails go out from hello@acme.test. Add your own domain') && text(step()).includes('Done') && Boolean(step().querySelector('a[href="/settings?tab=email-services"]')), text(step()));
await unmount();
status = { ...STATUS, mode: 'none', effective_from: null, problem: 'No email service yet.' };
await mount(h(AgencyLaunchpad));
check('agency launchpad: to do, why', text(step()).includes('To Do') && text(step()).includes('No email service yet.') && !/sendgrid/i.test(text()), text(step()));
await unmount();

const unexpected = errors.filter((e) => !/not wrapped in act|Warning: |useLayoutEffect|React Router Future Flag|Missing `Description`/.test(e));
check('no unexpected errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
check('no secret reached the console', !logged.some((l) => l.includes(SECRET) || l.includes(KEY)));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [s, n, d] of results) console.log(s, '-', n, d ? `\n      ${d}` : '');
console.log(`\n${results.length - fails.length}/${results.length} checks passed`);
await server.close();
process.exit(fails.length ? 1 : 0);
