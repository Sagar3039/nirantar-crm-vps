/**
 * A fake VPS API for the page tests of the bulk messaging area (every sub-account is on the VPS; Firebase is sign-in
 * only). It answers from the in-memory Firebase mock's `store` (the documents the tests seed) and its `callables`
 * (the handlers the tests install), so a test keeps its fixtures and its assertions:
 *
 *   GET  /v1/accounts/:a/phone/numbers                 callables.getTwilioNumbers({ accountId })
 *   GET  /v1/accounts/:a/records/:Coll                 store docs of Coll in the sub-account  { records }
 *   GET  /custom-values | /trigger-links | /email-templates     { values } | { links } | { templates }
 *   GET  /v1/accounts/:a/jobs                          store BulkAction docs whose id starts with job_  { jobs }
 *   GET  /v1/jobs/:id                                  { job }
 *   GET  /v1/accounts/:a/messaging/bulk/:id/batches    store BulkActionBatch docs  { batches }
 *   GET  /v1/accounts/:a/messaging/bulk/:id/error-codes  none: { codes: [] }
 *   GET  /v1/accounts/:a/(messaging|email)/bulk/:id/recipients   store CampaignRecipient docs  { recipients, counts }
 *   POST /v1/accounts/:a/(messaging|email)/bulk        callables.startBulkMessage({ accountId, ...body })
 *   POST /v1/accounts/:a/email/bulk/test               callables.sendBulkTestEmail({ accountId, ...body })
 *   POST /v1/accounts/:a/messaging/bulk/test           callables.sendBulkTestSms({ accountId, ...body })
 *   POST /v1/accounts/:a/(messaging|email)/bulk/preview   counts of the selection, callables.bulkPreview if set
 *   POST /v1/accounts/:a/(messaging|email)/bulk/:id/control   callables.controlBulkAction({ accountId, actionId, ...body })
 *   POST /v1/accounts/:a/jobs/contacts | /jobs/tags | /jobs/:id/cancel   callables.bulkJobs / controlBulkAction
 *   GET  /v1/me/running-bulk-actions                   { actions: [] }
 *   GET  /v1/accounts/:a (sub-account)                 store SubAccount/:a
 *   PATCH /v1/accounts/:a/settings                     merged into store SubAccount/:a (__remove deletes)
 * Anything else: 404 (recorded in `unknown`).
 */
export function installVpsFakeApi({ mock, backendEnv, effectiveEnv, accounts = ["acc1"] }) {
  Object.assign(backendEnv, effectiveEnv({ VITE_CRM_API_URL: "http://api.test" }, { pgAccounts: accounts, frozenAccounts: [], platformBilling: false }));
  const requests = [];
  const unknown = [];
  const noRecipients = new Set(); // bulk messages whose recipient list is not on the server
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const docsOf = (coll, accountId) => {
    const out = [];
    for (const [k, v] of mock.store.entries()) {
      const [c, id] = k.split("/");
      if (c === coll && id && !k.slice(c.length + 1).includes("/") && (!accountId || v?.sub_account_id === accountId)) out.push({ id, ...v });
    }
    return out;
  };
  const call = async (name, data) => {
    const fn = mock.callables[name];
    if (!fn) throw Object.assign(new Error(`${name} not faked`), { status: 404 });
    return fn(data);
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || "GET";
    const body = init.body && typeof init.body === "string" ? (() => { try { return JSON.parse(init.body); } catch { return null; } })() : null;
    requests.push({ path: u.pathname, search: u.search, method, body });
    const p = u.pathname;
    try {
      if (p === "/v1/me/running-bulk-actions") return json({ actions: [] });
      if (p === "/v1/files/session") return json({ ok: true });
      if (p === "/v1/stream-tickets") return json({ ticket: `t-${body?.accountId || ""}` }); // the live stream: FakeEventSource below
      const callable = /^\/v1\/callables\/([^/]+)$/.exec(p); // VPS-hosted callables (e.g. smsSettings)
      if (callable) return json(await call(decodeURIComponent(callable[1]), body || {}));
      const jobOne = /^\/v1\/jobs\/([^/]+)$/.exec(p);
      if (jobOne) { const d = docsOf("BulkAction").find((x) => x.id === decodeURIComponent(jobOne[1])); return d ? json({ job: d }) : json({ error: { message: "not found" } }, 404); }
      const m = /^\/v1\/accounts\/([^/]+)(\/.*)?$/.exec(p);
      if (!m) { unknown.push(`${method} ${p}`); return json({ error: { message: "not faked" } }, 404); }
      const a = decodeURIComponent(m[1]);
      const rest = m[2] || "";
      if (rest === "" && method === "GET") return json({ subAccount: { id: a, ...(mock.store.get(`SubAccount/${a}`) || {}) }, ...(mock.store.get(`SubAccount/${a}`) || {}) });
      if (rest === "/settings" && method === "PATCH") { // writeSubAccount (tenancy on the VPS): the fields, __remove deletes
        const key = `SubAccount/${a}`;
        const next = { ...(mock.store.get(key) || {}) };
        for (const [k, v] of Object.entries(body || {})) if (k !== "__remove") next[k] = v;
        for (const k of body?.__remove || []) delete next[k];
        mock.store.set(key, next);
        mock.notifyListeners?.();
        return json({ subAccount: { id: a, ...next } });
      }
      if (rest === "/contacts/ids") {
        // "Select All N": every live contact of the sub-account, newest first (the list filter is not applied here)
        const ids = docsOf("Contact", a).filter((c) => !c.deleted_at).sort((x, y) => String(y.created_date || y.created_at || "").localeCompare(String(x.created_date || x.created_at || ""))).map((c) => c.id);
        return json({ ids, total: ids.length, complete: true });
      }
      if (rest === "/phone/numbers") return json(await call("getTwilioNumbers", { accountId: a }));
      const one = /^\/records\/([^/]+)\/([^/]+)$/.exec(rest);
      if (one && method === "GET") {
        const d = mock.store.get(`${decodeURIComponent(one[1])}/${decodeURIComponent(one[2])}`);
        return d && d.sub_account_id === a ? json({ record: { id: decodeURIComponent(one[2]), ...d } }) : json({ error: { message: "not found" } }, 404);
      }
      const rec = /^\/records\/([^/]+)$/.exec(rest);
      if (rec) {
        const coll = decodeURIComponent(rec[1]);
        const list = docsOf(coll, a).filter((d) => !(coll === "BulkAction" && String(d.id).startsWith("job_")));
        return json({ records: list });
      }
      if (rest === "/media") return json({ files: docsOf("MediaFile", a), folders: docsOf("MediaFolder", a), usedBytes: docsOf("MediaFile", a).reduce((n, f) => n + (Number(f.size) || 0), 0) });
      if (rest === "/media/status") return json({ limitBytes: null });
      if (rest === "/custom-values") return json({ values: docsOf("CustomValue", a) });
      if (rest === "/custom-schema") return json({ fields: docsOf("CustomField", a) });
      if (rest === "/trigger-links") return json({ links: docsOf("TriggerLink", a) });
      if (rest === "/email-templates") return json({ templates: docsOf("EmailTemplate", a) });
      if (rest === "/jobs" && method === "GET") return json({ jobs: docsOf("BulkAction", a).filter((d) => String(d.id).startsWith("job_")) });
      const batches = /^\/messaging\/bulk\/([^/]+)\/batches$/.exec(rest);
      if (batches) return json({ batches: docsOf("BulkActionBatch", a).filter((b) => b.bulk_action_id === decodeURIComponent(batches[1])) });
      // the job drawer's "Undelivered by reason" (server/src/conversations/bulkErrorCodes.js): none in these fakes
      const codes = /^\/messaging\/bulk\/([^/]+)\/error-codes$/.exec(rest);
      if (codes) return json({ job_id: decodeURIComponent(codes[1]), total: 0, sent: 0, problems: 0, codes: [] });
      const recips = /^\/(messaging|email)\/bulk\/([^/]+)\/recipients$/.exec(rest);
      if (recips) {
        if (noRecipients.has(decodeURIComponent(recips[2]))) return json({ error: { code: "not-found", message: "Bulk action not found." } }, 404);
        const all = docsOf("CampaignRecipient", a).filter((r) => r.campaign_id === decodeURIComponent(recips[2]));
        const status = u.searchParams.get("status");
        const rows = status ? all.filter((r) => (status === "failed" ? r.status === "failed" || r.delivery_status === "undelivered" : r.status === status)) : all;
        const count = (f) => all.filter(f).length;
        return json({ recipients: rows, next: null, counts: { total: all.length, sent: count((r) => r.status === "sent"), failed: count((r) => r.status === "failed"), skipped: count((r) => r.status === "skipped"), pending: count((r) => r.status === "pending") } });
      }
      const ctl = /^\/(messaging|email)\/bulk\/([^/]+)\/control$/.exec(rest);
      if (ctl) {
        const res = await call("controlBulkAction", { accountId: a, actionId: decodeURIComponent(ctl[2]), ...(body || {}) });
        return json(res || { success: true });
      }
      const kind = /^\/(messaging|email)\/bulk(\/preview|\/test)?$/.exec(rest);
      if (kind && method === "POST") {
        const channel = kind[1] === "email" ? "email" : body?.channel;
        if (kind[2] === "/preview") {
          if (mock.callables.bulkPreview) return json(await mock.callables.bulkPreview({ accountId: a, channel, ...(body || {}) }));
          const n = Array.isArray(body?.contactIds) ? body.contactIds.length : 0;
          return json({ total: n, eligible: n, skipped: 0, skippedBy: {}, problem: null, max: 250000, too_many: false });
        }
        if (kind[2] === "/test") return json(await call(channel === "email" ? "sendBulkTestEmail" : "sendBulkTestSms", { accountId: a, ...(body || {}) }));
        return json(await call("startBulkMessage", { accountId: a, ...(body || {}), channel }), 201);
      }
      if (rest === "/jobs/contacts" && method === "POST") return json(await call("bulkJobs", { action: "start", accountId: a, op: body?.op, contactIds: body?.ids, params: body?.params, origin: body?.origin, ...(body?.schedule ? { schedule: body.schedule } : {}) }), 201);
      if (rest === "/jobs/tags" && method === "POST") return json(await call("bulkJobs", { action: "tag_job", accountId: a, ...(body || {}) }), 201);
      if (rest === "/jobs/pipelines" && method === "POST") return json(await call("bulkJobs", { action: "pipeline_job", accountId: a, ...(body || {}) }), 201);
      if (rest === "/jobs/conversations-delete" && method === "POST") return json(await call("bulkJobs", { action: "conversation_delete_job", accountId: a, conversations: body?.conversations || [] }), 201);
      if (rest === "/jobs/opportunities" && method === "POST") {
        // the API body (opportunitiesApiModel.dealsJobBody) back to the callable's start payload
        const b = body || {};
        const start = b.op === "create_from_contacts" ? { op: "create_opportunities", contactIds: b.contactIds, params: b.params || null }
          : b.op === "delete" ? { op: "deals_delete", dealIds: b.ids }
          : (() => { const { kind, ...rest2 } = b.params || {}; return { op: "deals_update", dealIds: b.ids, params: { ...rest2, operation: kind } }; })();
        return json(await call("bulkJobs", { action: "start", accountId: a, ...start }), 201);
      }
      const cancel = /^\/jobs\/([^/]+)\/cancel$/.exec(rest);
      if (cancel) return json(await call("controlBulkAction", { accountId: a, actionId: decodeURIComponent(cancel[1]), op: "cancel" }));
      unknown.push(`${method} ${p}`);
      return json({ error: { message: "not faked" } }, 404);
    } catch (err) {
      return json({ error: { message: err.message } }, err.status || 500);
    }
  };
  // Uploads (marketingApi sendBlob uses XMLHttpRequest): POST /v1/accounts/:a/media/files?name&folder -> a MediaFile in
  // the store and an entry in mock.uploads ({ path, contentType }), like the Storage mock did; /uploads -> a file area.
  let n = 0;
  class FakeXhr {
    constructor() { this.upload = {}; this.status = 0; this.responseText = ""; this.headers = {}; }
    open(method, url) { this.method = method; this.url = new URL(String(url)); }
    setRequestHeader(k, v) { this.headers[k.toLowerCase()] = v; }
    send(blob) {
      const u = this.url;
      requests.push({ path: u.pathname, search: u.search, method: this.method, body: null });
      const m = /^\/v1\/accounts\/([^/]+)\/(media\/files|uploads)$/.exec(u.pathname);
      setTimeout(() => {
        if (!m) { unknown.push(`${this.method} ${u.pathname}`); this.status = 404; this.responseText = "{}"; this.onload?.(); return; }
        const a = decodeURIComponent(m[1]);
        const name = u.searchParams.get("name") || "file";
        const contentType = this.headers["content-type"] || "application/octet-stream";
        n += 1;
        if (m[2] === "uploads") {
          const path = `accounts/${a}/${u.searchParams.get("area") || "files"}/${Date.now()}_${name}`;
          mock.uploads?.push({ path, contentType });
          this.status = 200;
          this.responseText = JSON.stringify({ path, url: `http://api.test/v1/files/${path}`, name, content_type: contentType, size: blob?.size || 0 });
        } else {
          const folder = u.searchParams.get("folder") || "root";
          const path = `accounts/${a}/media/${folder}/${Date.now()}_${name}`;
          const id = `mf_up${n}`;
          const doc = { sub_account_id: a, name, content_type: contentType, size: blob?.size || 0, folder, storage_path: path, url: `http://api.test/v1/files/${path}`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), tags: [] };
          mock.store.set(`MediaFile/${id}`, doc);
          mock.uploads?.push({ path, contentType });
          this.status = 201;
          this.responseText = JSON.stringify({ file: { id, ...doc } });
        }
        this.onload?.();
      }, 0);
    }
  }
  globalThis.XMLHttpRequest = FakeXhr;
  if (globalThis.window) globalThis.window.XMLHttpRequest = FakeXhr;

  // The sub-account's live stream (GET /v1/accounts/:a/stream): emit(accountId, event) reaches every open stream, as
  // the server's outbox events do (a job changed: { entity_type: "job" }; a record: { entity_type: "record", entity_id }).
  const sources = new Set();
  class FakeEventSource {
    constructor(url) { this.url = new URL(String(url)); this.listeners = {}; sources.add(this); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    close() { sources.delete(this); }
  }
  globalThis.EventSource = FakeEventSource;
  if (globalThis.window) globalThis.window.EventSource = FakeEventSource;
  let eventId = 0;
  const emit = (accountId, ev) => {
    for (const s of sources) {
      if (!s.url.pathname.includes(`/accounts/${encodeURIComponent(accountId)}/`)) continue;
      for (const fn of s.listeners.change || []) fn({ data: JSON.stringify(ev), lastEventId: String(++eventId) });
    }
  };
  // A bulk action written to the store (by a test, or by the mock's simulated server) reaches the open pages as the
  // server's outbox event would: { entity_type: "job" } for a server job, a record event for a browser-run record.
  const pending = new Map();
  const notify = (key, v) => {
    const [coll, id] = String(key).split("/");
    if (coll !== "BulkAction" || !id) return;
    const accountId = v?.sub_account_id;
    if (!accountId) return;
    clearTimeout(pending.get(id));
    pending.set(id, setTimeout(() => {
      pending.delete(id);
      emit(accountId, id.startsWith("job_") ? { entity_type: "job", entity_id: id } : { entity_type: "record", entity_id: `BulkAction:${id}` });
    }, 0));
  };
  const store = mock.store;
  const baseSet = store.set.bind(store);
  const baseDelete = store.delete.bind(store);
  store.set = (k, v) => { const r = baseSet(k, v); notify(k, v); return r; };
  store.delete = (k) => { const v = store.get(k); const r = baseDelete(k); notify(k, v); return r; };
  return { requests, unknown, emit, noRecipients };
}
