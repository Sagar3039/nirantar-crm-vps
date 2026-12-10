/**
 * The VPS API calls of the Conversations contact panel, faked for tests/integration/conversation-contact-panel
 * .integration.mjs: one module stands in for @/lib/contactsWrite, @/lib/contactsApi, @/lib/customSchema,
 * @/lib/vpsRecords and the memberships API. `panel` holds the records and logs every write.
 */
export const panel = {
  contact: null,
  fields: [],
  folders: [],
  runs: [],
  workflows: [],
  members: [],
  offers: [],
  calls: [],
  failNext: false,
  reset() {
    this.contact = null; this.fields = []; this.folders = []; this.runs = []; this.workflows = []; this.members = []; this.offers = [];
    this.calls.length = 0; this.failNext = false;
  },
};
const log = (name, ...args) => { panel.calls.push({ name, args: JSON.parse(JSON.stringify(args)) }); };
const maybeFail = () => { if (panel.failNext) { panel.failNext = false; throw new Error('Server said no'); } };

// contactsWrite
export async function updateContact(accountId, id, patch) { log('updateContact', accountId, id, patch); maybeFail(); return { id }; }
export async function changeContactTags(accountId, id, change) { log('changeContactTags', accountId, id, change); maybeFail(); return {}; }
export async function createCompany() { return {}; }
export const deleteContact = async () => {};
// contactsApi
export async function pgGetContact(accountId, id) { log('pgGetContact', accountId, id); return panel.contact ? { ...panel.contact } : null; }
export async function pgContactsByKeys(accountId, keys) { log('pgContactsByKeys', accountId, keys); return []; }
export async function pgVerifyContactEmail(accountId, id) { log('pgVerifyContactEmail', accountId, id); return { verification: { email: panel.contact?.email, status: 'valid' } }; }
export async function pgContactAuditLogs() { return { items: [], nextCursor: null }; }
export const subscribeAccount = () => () => {}; // live record events (the rail panels): none in this test
export async function pgListAssignees() { return [{ id: 'u1', name: 'Agent' }, { id: 'u2', name: 'Sam' }]; }
export async function pgCreateCompany() { return {}; }
export async function pgLinkContacts() { return {}; }
export async function pgUnlinkContacts() { return {}; }
// customSchema
export async function listSchemaRecords(accountId) { log('listSchemaRecords', accountId); return { fields: panel.fields, folders: panel.folders }; }
// vpsRecords
export async function vpsList(accountId, coll, filters) {
  log('vpsList', accountId, coll, filters || {});
  if (coll === 'AutomationRun') return panel.runs.filter((r) => r.contact_id === filters?.contact_id);
  if (coll === 'Automation') return panel.workflows;
  return [];
}
export async function vpsRequest(method, path, opts) {
  log('vpsRequest', method, path, opts?.body || null);
  if (/\/enroll$/.test(path)) return { enrolled: 1 };
  if (/^\/v1\/accounts\/[^/]+$/.test(path)) return { subAccount: { name: 'Testing', country: 'IN' } };
  return {};
}
export const vpsGet = async () => null;
export const vpsAdd = async () => ({});
export const vpsUpdate = async () => ({});
export const vpsDelete = async () => ({});
export const vpsWatch = () => () => {};
// memberships
export async function findMemberByEmail(accountId, email) { log('findMemberByEmail', accountId, email); return panel.members.filter((m) => m.email === String(email).toLowerCase()); }
export async function grantsForMembers() { return []; }
export async function listDocs(coll) { return coll === 'Offer' ? panel.offers : []; }
export async function callFn(name, data) { log('callFn', name, data); return { ok: true }; }
export async function staffCall(accountId, action, payload) { log('staffCall', accountId, action, payload); return {}; }
export const portalUrl = (accountId) => `http://localhost/portal/${accountId}`;
