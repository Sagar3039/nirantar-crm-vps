/**
 * Integration test: Workflows → Build with AI, mounted in jsdom against the REAL VPS API (vps-harness.mjs: Fastify
 * app + PostgreSQL) with a fake Claude (the official SDK over a fake fetch; no network). What a person sees:
 *   the list has a "Build with AI" button; it opens the dialog with the text box, example chips and Generate
 *   Generate shows the steps in plain language (with what couldn't be added) and saves NOTHING
 *   Create workflow saves a DRAFT with this sub-account's ids and opens it in the builder
 *   in the builder, "Change with AI" returns the changed draft for review; Apply changes updates the draft, which
 *   stays unpublished
 *   errors: a model failure shows the message with Try again; a person without edit rights gets a clear message
 * Run: node tests/integration/workflow-ai-builder.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

process.env.VITE_AI_ASSIST = 'on';
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';

/* ---- a fake Messages API: answers with `answer` as structured JSON ---------------------------------------------- */
let answer = null;
const modelCalls = [];
// The SDK refuses to start where `window` + `navigator` exist (jsdom puts them on globalThis here; the real API runs
// in Node). The fake wallet's authorize hides `navigator` just before the server builds the client; the fake model
// call puts it back.
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const hideWindow = () => Object.defineProperty(globalThis, 'navigator', { get: () => undefined, configurable: true });
const showWindow = () => Object.defineProperty(globalThis, 'navigator', realNavigator);
const aiFetch = async (url, init) => {
  showWindow();
  const body = JSON.parse(init.body);
  modelCalls.push(body);
  if (answer?.status) return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }), { status: answer.status, headers: { 'content-type': 'application/json' } });
  const text = JSON.stringify(answer);
  const ev = [
    ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 50 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return new Response(ev.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
};

const t = await startVpsPage({ path: '/account/acc1/automation', config: { aiFetch, aiMaxRetries: 0, aiDeps: { checkModule: async () => null, checkCanSend: async () => ({}) }, aiAssistMeter: { authorize: async () => { hideWindow(); }, record: async () => { showWindow(); }, void: async () => { showWindow(); } } }, quietErrors: [/overloaded|busy|503|529/i] });
const { h, check, text, click, btn, typeInto, waitFor, mount, unmount, db, settle, finish, signInAs, ACCOUNT, UID } = t;
const { default: AccountAutomation } = await t.server.ssrLoadModule('/src/pages/account/AccountAutomation.jsx');
const { default: AccountWorkflowBuilder } = await t.server.ssrLoadModule('/src/pages/account/AccountWorkflowBuilder.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const rows = async () => (await db.pool.query('SELECT id, name, status, owner_uid, doc FROM automations WHERE sub_account_id = $1 AND deleted_at IS NULL ORDER BY created_at', [ACCOUNT])).rows;

await db.pool.query("INSERT INTO account_tags (sub_account_id, tag_key, name) VALUES ($1, 'lead', 'Lead') ON CONFLICT DO NOTHING", [ACCOUNT]);
await db.pool.query("INSERT INTO forms (id, sub_account_id, name) VALUES ('formContact', $1, 'Contact Us') ON CONFLICT DO NOTHING", [ACCOUNT]);

const at = (path) => h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [path] }, h(Routes, null,
    h(Route, { path: '/account/:accountId/automation', element: h(AccountAutomation) }),
    h(Route, { path: '/account/:accountId/automation/:workflowId', element: h(AccountWorkflowBuilder) }))),
  h(ConfirmHost));
const dialog = () => document.querySelector('[role="dialog"]');
const promptBox = () => document.getElementById('ai-workflow-prompt');

// ---- list: open the dialog ----
await mount(at(`/account/${ACCOUNT}/automation`));
await waitFor(() => Boolean(btn('Build with AI')));
check('list: a Build with AI button is shown', Boolean(btn('Build with AI')), text().slice(0, 400));
await click(btn('Build with AI'));
await waitFor(() => Boolean(promptBox()));
check('dialog: opens with a text box', Boolean(promptBox()));
check('dialog: the example text shows how to describe it', /Describe what should happen, e\.g\. When a new lead fills my form/.test(promptBox()?.getAttribute('placeholder') || ''), promptBox()?.getAttribute('placeholder'));
check('dialog: example chips', Boolean(btn('New lead follow-up', dialog())) && Boolean(btn('Appointment reminder', dialog())));
check('dialog: says what the AI sees', /never sees your contacts or messages/.test(text(dialog())));
check('dialog: Generate is off while the box is empty', btn('Generate', dialog())?.disabled === true);
await click(btn('New lead follow-up', dialog()));
check('chip: fills the box', /tag them Lead, wait 5 minutes/.test(promptBox()?.value || ''), promptBox()?.value);

// ---- generate: plain-language preview, nothing saved ----
answer = {
  name: 'New lead welcome',
  trigger: { type: 'form_submitted', form: 'Contact Us' },
  steps: [
    { kind: 'action', type: 'add_tag', tag: 'lead' },
    { kind: 'wait', amount: 5, unit: 'minutes' },
    { kind: 'action', type: 'send_sms', body: 'Hi {{first_name}}, thanks for reaching out!' },
    { kind: 'action', type: 'create_task', title: 'Call the new lead', user: 'contact owner', due_amount: 1, due_unit: 'days' },
    { kind: 'action', type: 'send_fax', body: 'x' },
  ],
  notes: [],
};
const before = (await rows()).length;
await click(btn('Generate', dialog()));
await waitFor(() => /Create workflow/.test(text(dialog())));
const preview = text(dialog());
check('preview: the trigger in plain words', /When\s*A form is submitted/.test(preview) && /Contact Us/.test(preview), preview.slice(0, 600));
check('preview: each step in order', /Add tag.*Lead.*Wait 5 minutes.*Send SMS.*thanks for reaching out.*Create task.*Call the new lead.*The contact's owner/.test(preview), preview.slice(0, 900));
check("preview: what couldn't be added is listed", /Couldn't add: send_fax/.test(preview), preview.slice(0, 900));
check('preview: marked as a draft', /Draft/.test(preview));
check('preview: nothing is saved yet', (await rows()).length === before);
check('preview: the model got the catalog and the account names, not ids', /form_submitted/.test(JSON.stringify(modelCalls.at(-1))) && /Contact Us/.test(JSON.stringify(modelCalls.at(-1))) && !/formContact/.test(JSON.stringify(modelCalls.at(-1))));

// ---- create: a draft, opened in the builder ----
await click(btn('Create workflow', dialog()));
await waitFor(async () => (await rows()).length === before + 1);
const created = (await rows()).at(-1);
check('create: one workflow is saved', (await rows()).length === before + 1);
check('create: it is a draft (never published)', created?.status === 'draft', JSON.stringify(created?.status));
check('create: the trigger uses this sub-account form id', created?.doc?.triggers?.[0]?.config?.form_id === 'formContact', JSON.stringify(created?.doc?.triggers));
check('create: the steps were saved', (created?.doc?.steps || []).map((s) => s.type || s.kind).join(',') === 'add_tag,wait,send_sms,create_task', JSON.stringify(created?.doc?.steps?.map((s) => s.type || s.kind)));
check('create: owned by the person', created?.owner_uid === UID, created?.owner_uid);
await waitFor(() => Boolean(document.querySelector('nav[aria-label="Workflow sections"]')));
check('create: the builder opens on the new workflow', Boolean(document.querySelector('nav[aria-label="Workflow sections"]')) && text().includes('New lead welcome'), text().slice(0, 400));

if (!created) { await unmount(); await finish(); }

// ---- builder: Change with AI ----
await waitFor(() => Boolean(btn('Change with AI')));
check('builder: a Change with AI button is shown', Boolean(btn('Change with AI')));
await click(btn('Change with AI'));
await waitFor(() => Boolean(promptBox()));
await typeInto(promptBox(), 'also send an email after the SMS');
const steps = created.doc.steps;
answer = {
  name: 'New lead welcome',
  trigger: { type: 'form_submitted', form: 'Contact Us' },
  steps: [
    { kind: 'action', type: 'add_tag', ref: steps[0].id, tag: 'Lead' },
    { kind: 'wait', ref: steps[1].id, amount: 5, unit: 'minutes' },
    { kind: 'action', type: 'send_sms', ref: steps[2].id, body: 'Hi {{first_name}}, thanks for reaching out!' },
    { kind: 'action', type: 'send_email', subject: 'Welcome aboard', body: 'Thanks for your interest.' },
    { kind: 'action', type: 'create_task', ref: steps[3].id, title: 'Call the new lead', user: 'contact owner', due_amount: 1, due_unit: 'days' },
  ],
  notes: [],
};
await click(btn('Generate', dialog()));
await waitFor(() => /Apply changes/.test(text(dialog())));
check('change: the model was sent the current draft', /The current draft/.test(JSON.stringify(modelCalls.at(-1))));
check('change: the new step is in the preview', /Send SMS.*Send email.*Welcome aboard.*Create task/.test(text(dialog())), text(dialog()).slice(0, 800));
await click(btn('Apply changes', dialog()));
await waitFor(() => !dialog());
await waitFor(async () => ((await rows()).find((r) => r.id === created.id)?.doc?.steps || []).some((s) => s.type === 'send_email'), { tries: 120 });
const changed = (await rows()).find((r) => r.id === created.id);
check('change: the draft now sends the email after the SMS', (changed?.doc?.steps || []).map((s) => s.type || s.kind).join(',') === 'add_tag,wait,send_sms,send_email,create_task', JSON.stringify(changed?.doc?.steps?.map((s) => s.type || s.kind)));
check('change: the existing steps keep their ids', changed?.doc?.steps?.[2]?.id === steps[2].id);
check('change: still a draft', changed?.status === 'draft');

// ---- errors ----
await click(btn('Change with AI'));
await waitFor(() => Boolean(promptBox()));
await typeInto(promptBox(), 'add a wait');
answer = { status: 529 };
await click(btn('Generate', dialog()));
await waitFor(() => Boolean(dialog()?.querySelector('[role="alert"]')));
check('error: the message is shown with Try again', Boolean(dialog()?.querySelector('[role="alert"]')) && Boolean(btn('Try again', dialog())), text(dialog()).slice(0, 400));
signInAs('viewer1');
answer = { name: 'x', trigger: { type: 'contact_created' }, steps: [], notes: [] };
await click(btn('Try again', dialog()));
await settle(10);
await waitFor(() => /permission/i.test(text(dialog()?.querySelector('[role="alert"]'))));
check('no permission: a clear message', /You don't have permission to edit workflows/.test(text(dialog())), text(dialog()).slice(0, 400));
signInAs(UID);
await unmount();
await finish();
