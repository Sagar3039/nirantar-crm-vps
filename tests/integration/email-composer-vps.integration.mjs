/**
 * Integration test: the Conversations email composer's From picker (src/components/conversations/EmailFromPicker.jsx)
 * and rich-text box (EmailRichEditor.jsx), mounted in jsdom against the REAL VPS API (vps-harness.mjs: Fastify app +
 * PostgreSQL) with a fake email transport (nothing is sent). What a person sees:
 *   the From list offers the platform default and any address on the sub-account's verified domain
 *   picking an address on that domain and a From name is remembered for the next visit
 *   bold text + a link go out as cleaned HTML with a plain-text alternative, from the chosen address and name
 *   a From on a domain that is not verified is refused by the server
 *   in Spanish the texts are Spanish
 * Run: node tests/integration/email-composer-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const sent = [];
const transport = {
  defaultFrom: 'no-reply@inasuitcase.test',
  async send(m) { sent.push(m); return { id: `fake-${sent.length}`, provider: 'fake' }; },
};
const t = await startVpsPage({ path: '/account/acc1/conversations', config: { emailTransport: transport } });
const { h, click, btn, typeInto, waitFor, mount, unmount, db, settle, finish, act, w, check, ACCOUNT, UID } = t;
await db.pool.query("INSERT INTO email_domains (domain, owner_key, sub_account_id, agency_id, token, verified, ses_verified, ownership_ok, dkim_status, verified_at) VALUES ('brand-page.test', $1, $1, 'ag1', 'manual', true, true, true, 'SUCCESS', now()) ON CONFLICT DO NOTHING", [ACCOUNT]);

const { React } = t;
const { default: EmailFromPicker } = await t.server.ssrLoadModule('/src/components/conversations/EmailFromPicker.jsx');
const { default: EmailRichEditor } = await t.server.ssrLoadModule('/src/components/conversations/EmailRichEditor.jsx');
const { fromPayload } = await t.server.ssrLoadModule('/src/lib/emailComposerModel.js');
const { sendConversationEmail } = await t.server.ssrLoadModule('/src/lib/conversationMessaging.js');
const { setLanguage } = await t.server.ssrLoadModule('/src/i18n/index.js');

// jsdom has no editing commands: bold wraps the box's text, the way the browser would for a full selection
w.document.execCommand = (cmd) => {
  const box = document.querySelector('[data-email-editor] [role="textbox"]');
  if (cmd === 'bold' && box) box.innerHTML = `<b>${box.innerHTML}</b>`;
  return true;
};

const state = { from: null, html: '', text: '', error: '' };
function Composer() {
  const [from, setFrom] = React.useState(null);
  const [body, setBody] = React.useState({ html: '', text: '' });
  const [message, setMessage] = React.useState('');
  state.from = from; state.html = body.html; state.text = body.text;
  return h('div', null,
    h(EmailFromPicker, { accountId: ACCOUNT, uid: UID, mailboxes: [], value: from, onChange: setFrom }),
    h(EmailRichEditor, { value: message, onChange: (v) => { setBody(v); setMessage(v.text); }, accountId: ACCOUNT, contactId: null }),
  );
}
const typeInBox = async (html) => {
  const box = document.querySelector('[data-email-editor] [role="textbox"]');
  await act(async () => { box.innerHTML = html; box.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await settle(2);
};
const fromButton = () => document.querySelector('[data-email-from]');

// ---- the From list ----
await mount(h(Composer));
await waitFor(() => fromButton() && /@/.test(fromButton().textContent));
check('the default From is shown once the options load', fromButton()?.textContent === 'no-reply@inasuitcase.test', fromButton()?.textContent);
await click(fromButton().closest('button'));
const otherOn = document.querySelector('input[aria-label="Another address on brand-page.test"]');
check('the verified domain is offered', Boolean(otherOn));
check('the platform default is listed', [...document.querySelectorAll('[role="menuitemradio"]')].some((b) => b.textContent.includes('no-reply@inasuitcase.test')));
await typeInto(otherOn, 'bad name');
await click(btn('Use'));
check('an unusable address is explained', /part before @/.test(document.querySelector('[role="alert"]')?.textContent || ''));
await typeInto(document.querySelector('input[aria-label="Another address on brand-page.test"]'), 'Sales');
await click(btn('Use'));
check('an address on the verified domain becomes the From', state.from?.email === 'sales@brand-page.test', JSON.stringify(state.from));
await typeInto(document.querySelector('input[aria-label="From name"]'), 'Sales Team');
check('the From name is kept', state.from?.name === 'Sales Team');

// ---- rich text goes out cleaned, with a plain-text alternative ----
await typeInBox('Hello <a href="https://example.test/offer" onclick="x()">offer</a><script>bad()</script>');
await click(btn('Bold'));
await settle(2);
check('bold reaches the HTML', /^<b>/.test(state.html), state.html);
const r = await sendConversationEmail({ to: 'eva@example.test', subject: 'Hi', text: state.text, html: state.html, subAccountId: ACCOUNT, ...fromPayload(state.from) });
const mail = sent.at(-1);
check('the send is accepted', Boolean(r && mail), JSON.stringify(r));
check('sent from the chosen address and name', mail?.from === 'sales@brand-page.test' && mail?.fromName === 'Sales Team', `${mail?.from} / ${mail?.fromName}`);
check('the HTML keeps bold and the link, loses script and handlers', /<b>/.test(mail?.html || '') && /href="https:\/\/example.test\/offer"/.test(mail?.html || '') && !/script|onclick|bad\(\)/.test(mail?.html || ''), mail?.html);
check('a plain-text alternative goes with it', /Hello offer/.test(mail?.text || ''), mail?.text);

// ---- the choice is remembered ----
await unmount();
await mount(h(Composer));
await waitFor(() => state.from?.email);
check('the last From and name come back next time', state.from?.email === 'sales@brand-page.test' && state.from?.name === 'Sales Team', JSON.stringify(state.from));

// ---- the server refuses a From that is not on a verified domain ----
let refused = '';
try { await sendConversationEmail({ to: 'eva@example.test', subject: 'Hi', text: 'x', subAccountId: ACCOUNT, transport: 'workspace', from: 'boss@not-verified.test' }); } catch (e) { refused = e.message; }
check('a From on another domain is refused', /verified domain/i.test(refused), refused);
check('nothing extra was sent', sent.length === 1, String(sent.length));

// ---- Spanish ----
await unmount();
await act(async () => { await setLanguage('es'); });
await mount(h(Composer));
await waitFor(() => fromButton() && /@/.test(fromButton().textContent));
check('Spanish toolbar', Boolean(btn('Negrita')) && Boolean(btn('Insertar enlace')) && Boolean(btn('Quitar formato')));
await click(fromButton().closest('button'));
check('Spanish From list', Boolean(document.querySelector('input[aria-label="Otra dirección en brand-page.test"]')) && Boolean(btn('Usar')));
await act(async () => { await setLanguage('en'); });
await unmount();

await finish();
