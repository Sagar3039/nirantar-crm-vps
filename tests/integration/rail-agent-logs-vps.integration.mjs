/**
 * Page test: the Conversations right-rail Agent logs panel (railPanels/AgentLogsPanel.jsx), in Spanish, against the
 * REAL VPS API (vps-harness.mjs).
 *   empty: "0 elementos", "No hay actividad del agente de IA"
 *   an AI agent's reply (activity with ai_generated) and its draft (AISuggestion, GET /ai-suggestions?contact_id=);
 *   another contact's never; Refresh reads again
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-agent-logs-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { h, act, check, text, click, btn, waitFor, mount, api, db, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: AgentLogsPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/AgentLogsPanel.jsx');
const A = `/v1/accounts/${ACCOUNT}`;

const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const other = (await api('POST', `${A}/contacts`, { first_name: 'Other', last_name: 'Person' })).contact;
const DATA = ['Front desk bot', 'Yes, we are open on Saturday from 10 to 2.', 'Our clinic opens at 9.'];
const noEnglish = (name) => { const left = englishLeft(document.body, { allow: DATA }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };

await act(async () => { await i18n.setLanguage('es'); });
await mount(h(AgentLogsPanel, { accountId: ACCOUNT, contactId: jane.id, onClose: () => {} }));
await waitFor(() => text().includes('No hay actividad del agente de IA'));
check('empty: "0 elementos", Refresh and the empty text', ['0 elementos', 'No hay actividad del agente de IA'].every((s) => text().includes(s)) && Boolean(btn('Actualizar')), text().slice(0, 300));
noEnglish('empty panel');

// what Conversation AI writes (server/src/aiAgents/vendor/aiAgents.cjs): an outbound reply and a draft for a person
await db.pool.query(`INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, body, data) VALUES
  ('ai1', $1, $2, 'sms', 'outbound', 'sent', 'Yes, we are open on Saturday from 10 to 2.', $3), ('ai2', $1, $4, 'sms', 'outbound', 'sent', 'Reply to someone else', $3)`,
  [ACCOUNT, jane.id, JSON.stringify({ ai_generated: true, automated: true, ai_agent_id: 'ag1', sender_name: 'AI: Front desk bot', owner_name: 'AI: Front desk bot' }), other.id]);
await db.pool.query(`INSERT INTO app_ai_suggestions (id, sub_account_id, doc) VALUES ('sg1', $1, $2), ('sg2', $1, $3)`,
  [ACCOUNT, JSON.stringify({ sub_account_id: ACCOUNT, contact_id: jane.id, agent_name: 'Front desk bot', channel: 'whatsapp', text: 'Our clinic opens at 9.', status: 'pending', created_at: new Date(Date.now() - 60000).toISOString() }),
    JSON.stringify({ sub_account_id: ACCOUNT, contact_id: other.id, agent_name: 'Front desk bot', channel: 'sms', text: 'Draft for someone else', status: 'pending', created_at: new Date().toISOString() })]);
await click(btn('Actualizar'));
await waitFor(() => text().includes('2 elementos'));
check('refresh: the reply and the draft of this contact, "2 elementos"', text().includes('2 elementos') && text().includes('Yes, we are open on Saturday') && text().includes('Our clinic opens at 9.'), text().slice(0, 500));
check('another contact\'s reply and draft are not shown', !text().includes('someone else'));
check('labels: "Respondió por SMS" (Enviada) and "Redactó una respuesta por WhatsApp" (En espera)', ['Respondió por SMS', 'Enviada', 'Redactó una respuesta por WhatsApp', 'En espera', 'Front desk bot'].every((s) => text().includes(s)), text().slice(0, 500));
noEnglish('panel with logs');

await act(async () => { await i18n.setLanguage('en'); });
await finish();
