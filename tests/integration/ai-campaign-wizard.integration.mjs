/**
 * Page test: AI campaigns against the REAL VPS API (vps-harness.mjs), with a fake Twilio and a fake Anthropic:
 *   Contacts list: select contacts, "Start AI Campaign" in the bulk bar, its More menu and the page's menu
 *   the wizard: what is missing is said; agent, messages, rules, review (contacts, skips, cost), preview, consent, Start
 *   nothing goes out before Start; then the texts do
 *   AI Agents > AI campaigns: the list, the details, pause / resume / cancel; a draft is saved and continued
 *   in Spanish no English interface text is left (spanish-check.mjs)
 * Run: node tests/integration/ai-campaign-wizard.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
const KEY = '44'.repeat(32);
const MAIN = '+15557770001';
const sends = [];
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const config = {
  credentialsKey: KEY, publicBaseUrl: 'http://localhost', publicApiUrl: 'http://api.test', aiMaxRetries: 0,
  async twilioFetch(url, opts = {}) {
    if (!url.endsWith('/Messages.json') || opts.method !== 'POST') return json(200, { incoming_phone_numbers: [] });
    sends.push(Object.fromEntries(new URLSearchParams(opts.body)));
    return json(201, { sid: `SM${String(sends.length).padStart(32, '0')}`, status: 'queued' });
  },
  // (the Anthropic SDK refuses to run beside a window, which this jsdom test has)
  aiDeps: { createClient: () => ({ beta: { messages: { create: async () => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hello from the AI agent' }], usage: { input_tokens: 1, output_tokens: 1 } }) } } }), checkModule: async () => null, checkCanSend: async () => ({}), authorizeAi: async () => {}, releaseAi: async () => {}, recordAiMessage: async () => {} },
};
const t = await startVpsPage({ path: '/account/acc1/contacts', quietErrors: ['not wrapped in act'], config });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, api, db, finish, ACCOUNT, imp } = t;
const { createSecretBox } = await imp('src/lib/secretBox.js');
const repo = await imp('src/conversations/repo.js');
const { createConversationsContext } = await imp('src/conversations/context.js');
const { messagingJobHandlers } = await imp('src/conversations/messagingRegister.js');
const { createJobRunner } = await imp('src/jobs/runner.js');
const { runAiCampaigns } = await imp('src/aiCampaigns/engine.js');
const { insertAccount, newAccountDoc, agencyKey } = await imp('src/billing/accounts.js');
await repo.upsertTwilioCredDoc(db.pool, createSecretBox(KEY), `tcg${ACCOUNT}`, { sub_account_id: ACCOUNT, agency_id: 'ag1', account_sid: `AC${'b'.repeat(32)}`, auth_token: 'tok', default_number: MAIN, assigned_numbers: [MAIN], default_country_code: '1' });
await insertAccount(db.pool, { ...newAccountDoc(agencyKey('ag1'), { agencyId: 'ag1' }), status: 'active', plan_id: 'unlimited', current_period_end: Date.now() + 20 * 86400000 });
await api('POST', '/v1/callables/aiAgentSave', { accountId: ACCOUNT, agent: { name: 'Front desk bot', status: 'active', channels: ['sms'], mode: 'auto', prompt: 'Be kind.' } });
const A = `/v1/accounts/${ACCOUNT}`;
for (const [first_name, phone, extra] of [['Asha', '+15551230001', { tags: ['lead'] }], ['Ben', '+15551230002', {}], ['Cleo', '+15551230003', { tags: ['lead'], dnd_settings: { sms: true } }]]) await api('POST', `${A}/contacts`, { first_name, phone, ...extra });
const cx = createConversationsContext({ pool: db.pool, config });
let clock = Date.now();
const work = async () => {
  clock += 180000;
  await runAiCampaigns(db.pool, config);
  await db.pool.query("UPDATE jobs SET run_after = now() WHERE status IN ('queued', 'in_progress')");
  await createJobRunner({ pool: db.pool, handlers: messagingJobHandlers(cx, { config, now: () => clock }) }).drain();
  await runAiCampaigns(db.pool, config);
};

const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: AccountContacts } = await t.server.ssrLoadModule('/src/pages/account/AccountContacts.jsx');
const { default: AiCampaignsTab } = await t.server.ssrLoadModule('/src/components/aiCampaigns/AiCampaignsTab.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route, Outlet, useLocation } = await t.server.ssrLoadModule('react-router-dom');
const agents = (await api('GET', `${A}/ai-agents`)).items;
let place = '';
function Where() { const l = useLocation(); place = l.pathname + l.search; return null; }
const at = (path) => h(MemoryRouter, { initialEntries: [path] }, h(Where), h(Routes, null,
  h(Route, { element: h(Outlet, { context: { subAccount: { id: ACCOUNT, timezone: 'UTC' } } }) },
    h(Route, { path: '/account/:accountId/contacts', element: h(AccountContacts) }),
    h(Route, { path: '/account/:accountId/ai-agents', element: h(AiCampaignsTab, { accountId: ACCOUNT, agents }) }))), h(ConfirmHost));
const dialog = () => document.querySelector('[role="dialog"]');
const field = (label) => { const l = [...dialog().querySelectorAll('label')].find((x) => x.textContent.replace('*', '').trim() === label); return l && document.getElementById(l.htmlFor); };
const choose = async (el, value) => { await act(async () => { Object.getOwnPropertyDescriptor(t.w.HTMLSelectElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new t.w.Event('change', { bubbles: true })); }); await settle(3); };
const next = () => click(btn('Next', dialog()));
const campaigns = async () => (await db.pool.query('SELECT * FROM ai_campaigns ORDER BY created_at')).rows;

/* ---- 1. from the Contacts list ---- */
await mount(at(`/account/${ACCOUNT}/contacts`));
await waitFor(() => text().includes('Asha') && text().includes('Cleo'));
await click(btn('More contact actions'));
check('the page menu has "AI campaigns"', [...document.querySelectorAll('[role="menuitem"]')].some((m) => m.textContent.trim() === 'AI campaigns'));
await click(btn('More contact actions'));
await click(document.querySelector('thead input[type="checkbox"]'));
await waitFor(() => Boolean(btn('Start AI Campaign')));
check('the bulk bar has "Start AI Campaign"', Boolean(btn('Start AI Campaign')), text().slice(0, 600));
const bar = document.querySelector('[role="region"][aria-label="Bulk actions for selected contacts"]') || document.body;
await click([...bar.querySelectorAll('button')].find((b) => b.textContent.trim() === 'More'));
const item = [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === 'Start AI Campaign');
check('its More menu too', Boolean(item));
await click(item);
await waitFor(() => Boolean(dialog()));
await waitFor(() => Boolean(field('AI agent')?.value));
check('step 1: the selected contacts and the only usable agent are chosen', text(dialog()).includes('3 selected contacts') && text(dialog()).includes('Step 1 of 4'), text(dialog()).slice(0, 400));
await next();
check('it says what is missing', text(dialog()).includes('Give the campaign a name.'), text(dialog()).slice(-300));
await typeInto(field('Campaign name'), 'Spring check-up');
await next();
await next();
check('step 2: the opening message is needed', text(dialog()).includes('Write the opening message'), text(dialog()).slice(-300));
await typeInto(field('Opening message'), 'Hi {{contact.first_name}}, free for a check-up?');
await click(btn('Add follow-up', dialog()));
await typeInto(field('Follow-up 1'), 'Still interested?');
await next();
check('step 3: schedule, sending hours and stop rules', ['Send from', 'Goal', 'Most messages per contact', 'replies STOP'].every((s) => text(dialog()).includes(s)), text(dialog()).slice(0, 700));
await typeInto(field('Send from'), '');
await next();
check('half a sending window is refused', text(dialog()).includes('The sending hours must end'), text(dialog()).slice(-200));
await typeInto(field('Send until'), '');
await next();
await waitFor(() => text(dialog()).includes('Contacts to text'));
check('step 4: who gets it, who is skipped, what it costs', ['Contacts to text', 'Skipped', 'Most it can cost', '$0.02'].every((s) => text(dialog()).includes(s)), text(dialog()).slice(0, 700));
check('Start is off until the consent is ticked', btn('Start campaign', dialog())?.disabled === true);
await click(btn('Preview for a few contacts', dialog()));
await waitFor(() => text(dialog()).includes('Hi Asha, free for a check-up?'));
check('the preview shows the real texts', text(dialog()).includes('Hi Asha, free for a check-up?') && text(dialog()).includes('Hi Ben,') && !text(dialog()).includes('Hi Cleo'), text(dialog()).slice(-500));
await work();
check('nothing is saved or sent before Start', sends.length === 0 && (await campaigns()).length === 0);
await act(async () => { document.getElementById('ai-campaign-consent').click(); });
await settle(3);
await click(btn('Start campaign', dialog()));
await waitFor(() => place.includes('campaign='));
const [c] = await campaigns();
check('started, and its page opens', c?.status === 'running' && place === `/account/${ACCOUNT}/ai-agents?tab=campaigns&campaign=${c?.id}`, `${place} ${c?.status}`);
await work();
check('the two who can be texted got the opening', sends.map((s) => s.Body).sort().join('|') === 'Hi Asha, free for a check-up?|Hi Ben, free for a check-up?', JSON.stringify(sends));
await unmount();

/* ---- 2. AI Agents > AI campaigns ---- */
await mount(at(`/account/${ACCOUNT}/ai-agents?tab=campaigns`));
await waitFor(() => text().includes('Spring check-up'));
check('the list: name, agent, status', ['Spring check-up', 'Front desk bot', 'Running'].every((s) => text().includes(s)), text().slice(0, 600));
await click(btn('Spring check-up'));
await waitFor(() => text().includes('Do Not Disturb is on'));
check('the details: contacts and their state', ['Asha', 'Texted', 'Cleo', 'Skipped', 'Do Not Disturb is on'].every((s) => text().includes(s)), text().slice(0, 900));
await click(btn('Pause'));
await waitFor(() => Boolean(btn('Resume')));
check('pause', (await campaigns())[0].status === 'paused');
await click(btn('Resume'));
await waitFor(() => Boolean(btn('Pause')));
check('resume', (await campaigns())[0].status === 'running');
await click(btn('Cancel campaign'));
await waitFor(() => Boolean(document.querySelector('[role="alertdialog"], [role="dialog"]')));
await click(btn('Cancel campaign', document.querySelector('[role="alertdialog"], [role="dialog"]')));
await waitFor(async () => (await campaigns())[0].status === 'cancelled');
check('cancel, after a confirmation', (await campaigns())[0].status === 'cancelled');
await click(btn('All AI campaigns'));
await waitFor(() => text().includes('New AI campaign'));

/* ---- 3. a draft, with tags and an AI-written opening ---- */
await click(btn('New AI campaign'));
await waitFor(() => Boolean(field('AI agent')?.value));
await typeInto(field('Campaign name'), 'Second try');
await act(async () => { dialog().querySelector('input[type="radio"][value="tags"]').click(); });
await settle(3);
await typeInto(field('Tag'), 'lead');
await click(btn('Add', dialog()));
await next();
await click([...dialog().querySelectorAll('[role="radio"]')].find((b) => b.textContent === 'Written by AI'));
await typeInto(field('What this conversation is for'), 'Offer a check-up');
await next();
await next();
await waitFor(() => text(dialog()).includes('Contacts to text'));
await click(btn('Preview for a few contacts', dialog()));
await waitFor(() => text(dialog()).includes('Hello from the AI agent'));
check('the AI writes the preview', text(dialog()).includes('Hello from the AI agent'), text(dialog()).slice(-300));
await click(btn('Save draft', dialog()));
await waitFor(() => text().includes('Second try') && !dialog());
const draft = (await campaigns()).find((x) => x.name === 'Second try');
check('the draft is saved, nothing sent', draft?.status === 'draft' && draft.params.audience.kind === 'tags' && sends.length === 2, JSON.stringify(draft?.params?.audience));
await click(btn('Continue: Second try'));
await waitFor(() => field('Campaign name')?.value === 'Second try');
check('it can be continued', text(dialog()).includes('lead') && field('AI agent').value === agents[0].id, text(dialog()).slice(0, 300));
await unmount();
await act(async () => { await i18n.setLanguage('es'); });
await mount(at(`/account/${ACCOUNT}/ai-agents?tab=campaigns`));
await waitFor(() => Boolean(btn('Continuar: Second try')));
check('Spanish list', text().includes('Campañas de IA') && text().includes('Cancelada'), text().slice(0, 300));
await click(btn('Continuar: Second try'));
await waitFor(() => Boolean(dialog()) && text(dialog()).includes('Paso 1 de 4'));
check('Spanish wizard', text(dialog()).includes('Iniciar campaña de IA') && text(dialog()).includes('Paso 1 de 4'), text(dialog()).slice(0, 200));
const left = englishLeft(document.body, { allow: ['Spring check-up', 'Second try', 'Front desk bot', 'lead'] });
check('no English interface text left', left.length === 0, JSON.stringify(left.slice(0, 6)));
await act(async () => { await i18n.setLanguage('en'); });
await finish();
