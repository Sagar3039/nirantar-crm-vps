/**
 * Firebase-zero: the shared contact / tag / phone helpers read the VPS API only (every sub-account is on the VPS). Page
 * tests that seed their fixtures in the in-memory Firebase mock's `store` install this small fake of those VPS reads, so
 * their fixtures and assertions stay as they are. It answers from `mock.store` and `mock.callables`; everything else
 * goes to the fetch that was installed before (or 404).
 *
 *   GET  /v1/accounts/:a                    { subAccount: SubAccount/:a }
 *   GET  /v1/accounts/:a/contacts           Contact docs of :a (sort created_date, direction, limit, tag, source, status, q)
 *   GET  /v1/accounts/:a/contacts/count     { total } (same filters)
 *   GET / PATCH /v1/accounts/:a/contacts/:id   one contact (PATCH merges into the store)
 *   GET  /v1/accounts/:a/contacts/:id/neighbours   { prevId, nextId } newest first (created_date, then id)
 *   GET  /v1/accounts/:a/assignees          active Users docs -> { users }
 *   GET  /v1/accounts/:a/contacts/search    name / email / phone / company contains q
 *   POST /v1/accounts/:a/contacts/lookup    { ids } -> { contacts }
 *   POST /v1/accounts/:a/contacts/by-keys   { emails, phones } -> { contacts }
 *   GET  /v1/accounts/:a/activity-feed      Activity docs of :a, newest first (types, limit)
 *   GET  /v1/accounts/:a/tags               Tag docs of :a -> { tags }
 *   POST /v1/accounts/:a/activities | /records/:Coll, PATCH / DELETE .../:id   writes into the store (ids "auto<n>")
 *   GET  /v1/accounts/:a/contacts/:id/activities, /activities?contact_id=&type=   Activity docs, newest first
 *   GET  /v1/accounts/:a/phone/status       callables.getTwilioStatus({ accountId }) or { connected: false }
 *   POST /v1/accounts/:a/messages/sms       callables.sendSms({ accountId, ...body })
 *   GET  /v1/accounts/:a/phone/numbers      callables.getTwilioNumbers({ accountId }) or { numbers: [] }
 *   POST /v1/accounts/:a/email/test         callables.sendTestEmail({ subAccountId, ...body })
 *   GET  /v1/accounts/:a/recycle-bin/contacts, POST .../restore | .../purge, POST /jobs/recycle-bin   the Recycle Bin,
 *                                           answered by callables.bulkJobs (recycle_bin / recycle_bin_job)
 *   POST /v1/accounts/:a/jobs/imports | /jobs/members-imports, /jobs/:id/rows|commit|cancel   file imports, answered by
 *                                           callables.bulkJobs (<prefix>_start / _rows / _commit) and controlBulkAction
 *   GET /records/:Coll (?where=), /records/:Coll/:id   account records of the store
 *   conversations: GET /messages, /messages/:id, POST /messages/patch (writes logged in mock.log, mock.control.denyUpdates
 *                                           refuses), GET /conversation-states, POST /conversations/:key/read|unread|star,
 *                                           GET /conversations/:c/messages, POST /conversations/:c/notes, DELETE /notes/:id,
 *                                           GET /scheduled-messages, /message-extras, /conversations/stats
 *   GET /social/accounts|posts|categories|feeds   Social* docs -> { items }
 *   Media Storage: GET /media, /media/status (mock.control.mediaStatus), /storage-usage, POST /media/folders,
 *                                           PATCH / DELETE /media/folders|files/:id, GET /media/files/:id/download
 *   /v1/me/quick-notes (GET, POST, PATCH / DELETE :id)   QuickNote docs of the signed-in person
 *   GET /v1/me, PATCH /v1/me/profile         the Users/<uid> doc of the signed-in person
 *   POST /v1/stream-tickets + EventSource   the live stream: every mock store change is a "resync" event (unless
 *                                           vps-fake-api.mjs installed its own stream)
 */
import { INBOX_MESSAGE_TYPES } from "../../src/lib/conversationChannels.js";

const INBOX_TYPES = [...INBOX_MESSAGE_TYPES, "voicemail", "message"];

export function installStoreApi({ mock, auth, window: w = globalThis.window }) {
  // `auth`: the app's own (src/lib/firebase.js) - its currentUser needs an ID token for the API calls
  const user = auth?.currentUser;
  if (user && typeof user.getIdToken !== "function") user.getIdToken = async () => "test-id-token";
  const before = globalThis.fetch;
  let auto = 0;
  const importKinds = new Map(); // import job id -> its bulkJobs action prefix
  const requests = [];
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  // the reads the page made, counted like the mock counts Firestore reads (tests assert bounded reads)
  const counted = (coll, list) => {
    if (mock.reads) {
      mock.reads.docs += list.length;
      mock.reads.byColl[coll] = (mock.reads.byColl[coll] || 0) + list.length;
      mock.reads.largest = Math.max(mock.reads.largest, list.length);
    }
    return list;
  };
  const docs = (coll, accountId) => {
    const out = [];
    for (const [k, v] of mock.store.entries()) {
      const i = k.indexOf("/");
      if (k.slice(0, i) === coll && !k.slice(i + 1).includes("/") && (!accountId || v?.sub_account_id === accountId)) out.push({ id: k.slice(i + 1), ...v });
    }
    return out;
  };
  const lower = (v) => String(v ?? "").toLowerCase();
  const filterContacts = (list, q) => list.filter((c) =>
    (!q.get("tag") || q.get("tag").split(",").some((t) => (c.tags || []).map(lower).includes(lower(t))))
    && (!q.get("source") || c.source === q.get("source"))
    && (!q.get("q") || [c.first_name, c.last_name, `${c.first_name || ""} ${c.last_name || ""}`, c.email, c.phone, c.company, c.business_name].some((v) => lower(v).includes(lower(q.get("q")))))
    && (!q.get("status") || lower(c.status || "lead") === lower(q.get("status")))
    && (!q.get("created_after") || String(c.created_date || "") > q.get("created_after"))
    && (!q.get("created_before") || String(c.created_date || "") < q.get("created_before")));
  // The live stream (contactsApi.subscribeAccount): every change to the mock store reaches the open pages as a
  // "resync" event, like the server's outbox events. When vps-fake-api.mjs installed its own stream first, its streams
  // get these events too (it emits job / record events itself).
  const streamSources = new Set();
  const Base = /^FakeEventSource$/.test(globalThis.EventSource?.name || "") ? globalThis.EventSource : null;
  const ownStream = !Base;
  if (!/^StoreEventSource$/.test(globalThis.EventSource?.name || "")) {
    class StoreEventSource extends (Base || Object) {
      constructor(url) {
        super(url);
        if (!Base) { this.url = String(url); this.listeners = {}; }
        streamSources.add(this);
      }
      addEventListener(type, fn) { if (Base) super.addEventListener(type, fn); else (this.listeners[type] ||= []).push(fn); }
      close() { if (Base) super.close(); streamSources.delete(this); }
    }
    globalThis.EventSource = StoreEventSource;
    if (w) w.EventSource = StoreEventSource;
    let pending = null;
    mock.onSnapshot?.(mock.collection({}, "__store_api_stream__"), () => {
      clearTimeout(pending);
      pending = setTimeout(() => { for (const s of streamSources) for (const fn of s.listeners?.resync || []) fn({}); }, 30);
    });
  }
  const fail = (err) => json({ error: { code: String(err?.code || "internal").replace(/^functions\//, ""), message: err?.message || "failed" } }, err?.status || 400);
  const fake = async (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url, "http://localhost");
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : {};
    // the person's own Quick Notes (src/lib/firestoreCrud.js QuickNote -> /v1/me/quick-notes): QuickNote docs of the store
    const qn = /\/v1\/me\/quick-notes(?:\/([^/]+))?$/.exec(u.pathname);
    if (qn) {
      const uid = auth?.currentUser?.uid || "u1";
      const id = qn[1] ? decodeURIComponent(qn[1]) : null;
      if (method === "GET" && !id) {
        const notes = [...mock.store.entries()].filter(([k, v]) => k.startsWith("QuickNote/") && v?.owner_uid === uid).map(([k, v]) => ({ id: k.slice(10), ...v }));
        return json({ notes: notes.sort((x, y) => String(y.created_date || "").localeCompare(String(x.created_date || ""))) });
      }
      if (method === "POST" && !id) {
        const nid = `auto${++auto}`;
        const now = new Date().toISOString();
        const doc = { text: body.text || "", owner_uid: uid, created_date: now, updated_date: now };
        mock.store.set(`QuickNote/${nid}`, doc);
        mock.notifyListeners?.();
        return json({ id: nid, ...doc });
      }
      const key = `QuickNote/${id}`;
      if (!mock.store.has(key) || mock.store.get(key).owner_uid !== uid) return json({ error: { message: "not found" } }, 404);
      if (method === "DELETE") { mock.store.delete(key); mock.notifyListeners?.(); return json({ ok: true }); }
      if (method === "PATCH") {
        const next = { ...mock.store.get(key), text: body.text ?? mock.store.get(key).text, updated_date: new Date().toISOString() };
        mock.store.set(key, next);
        mock.notifyListeners?.();
        return json({ id, ...next });
      }
    }
    // the signed-in person's own profile (tenancyApi getMe / patchOwnProfile): the mock's Users/<uid> document
    if (u.pathname.endsWith("/v1/me") && method === "GET") {
      const uid = auth?.currentUser?.uid || "u1";
      return json({ profile: { id: uid, ...(mock.store.get(`Users/${uid}`) || {}) } });
    }
    if (u.pathname.endsWith("/v1/me/profile") && method === "PATCH") {
      const uid = auth?.currentUser?.uid || "u1";
      const next = { ...(mock.store.get(`Users/${uid}`) || {}), ...body };
      mock.store.set(`Users/${uid}`, next);
      mock.notifyListeners?.();
      return json({ profile: { id: uid, ...next } });
    }
    if (u.pathname.endsWith("/v1/files/session") && method === "POST") return json({ ok: true });
    if (u.pathname.endsWith("/v1/stream-tickets") && method === "POST" && ownStream) return json({ ticket: `t-${body?.accountId || ""}` });
    const m = /^(?:\/[^/]+)*?\/v1\/accounts\/([^/]+)(\/.*)?$/.exec(u.pathname); // any API base (/api, /__fake-vps, ...)
    if (!m) return null;
    const a = decodeURIComponent(m[1]);
    const rest = m[2] || "";
    requests.push({ method, path: u.pathname, body });
    if (method === "GET" && rest === "") return mock.store.has(`SubAccount/${a}`) ? json({ subAccount: { id: a, ...mock.store.get(`SubAccount/${a}`) } }) : json({ error: { message: "not found" } }, 404);
    if (method === "GET" && (rest === "/contacts" || rest === "/contacts/count")) {
      const dir = u.searchParams.get("direction") === "asc" ? 1 : -1;
      const list = filterContacts(docs("Contact", a), u.searchParams).sort((x, y) => dir * (String(x.created_date || "").localeCompare(String(y.created_date || "")) || x.id.localeCompare(y.id)));
      if (rest === "/contacts/count") return json({ total: list.length });
      const n = Number(u.searchParams.get("limit")) || 50;
      const from = Number(u.searchParams.get("cursor")) || 0; // the cursor is an offset here
      const page = list.slice(from, from + n);
      return json({ contacts: counted("Contact", page), nextCursor: from + n < list.length ? String(from + n) : null });
    }
    if (method === "GET" && rest === "/contacts/search") {
      const t = lower(u.searchParams.get("q"));
      const hit = (c) => [c.first_name, c.last_name, `${c.first_name || ""} ${c.last_name || ""}`, c.email, c.phone, c.company].some((v) => lower(v).includes(t));
      return json({ contacts: counted("Contact", docs("Contact", a).filter(hit).slice(0, Number(u.searchParams.get("limit")) || 20)) });
    }
    if (method === "POST" && rest === "/contacts/lookup") return json({ contacts: counted("Contact", docs("Contact", a).filter((c) => (body.ids || []).includes(c.id))) });
    if (method === "POST" && rest === "/contacts/by-keys") {
      const emails = (body.emails || []).map(lower);
      const tail = (p) => String(p || "").replace(/\D/g, "").slice(-10);
      const phones = (body.phones || []).map(tail).filter(Boolean);
      return json({ contacts: docs("Contact", a).filter((c) => emails.includes(lower(c.email)) || (tail(c.phone) && phones.includes(tail(c.phone)))) });
    }
    if (method === "GET" && rest === "/activity-feed") {
      const types = (u.searchParams.get("types") || "").split(",").filter(Boolean);
      const list = docs("Activity", a).filter((x) => !types.length || types.includes(x.type)).sort((x, y) => String(y.created_date || "").localeCompare(String(x.created_date || "")));
      return json({ activities: counted("Activity", list.slice(0, Number(u.searchParams.get("limit")) || 500)) });
    }
    const act = /^\/contacts\/([^/]+)\/activities$/.exec(rest);
    if (method === "GET" && (act || rest === "/activities")) {
      const contactId = act ? decodeURIComponent(act[1]) : u.searchParams.get("contact_id");
      const types = (u.searchParams.get("type") || "").split(",").filter(Boolean);
      const list = docs("Activity", a).filter((x) => (!contactId || x.contact_id === contactId) && (!types.length || types.includes(x.type)))
        .sort((x, y) => String(y.created_date || "").localeCompare(String(x.created_date || "")));
      return json({ activities: list.slice(0, Number(u.searchParams.get("limit")) || 1000) });
    }
    // the conversations callables the page tests fake (src/lib/conversationsApiModel.js routes)
    const viaCallable = { "GET /phone/status": "getTwilioStatus", "POST /messages/sms": "sendSms" }[`${method} ${rest}`];
    if (viaCallable) {
      try {
        if (!mock.callables[viaCallable]) return json(viaCallable === "getTwilioStatus" ? { connected: false } : { error: { message: "not faked" } }, viaCallable === "getTwilioStatus" ? 200 : 404);
        return json((await mock.callables[viaCallable]({ accountId: a, ...body })) ?? {});
      } catch (err) { return fail(err); }
    }
    const nb = /^\/contacts\/([^/]+)\/neighbours$/.exec(rest);
    if (method === "GET" && nb) {
      const id = decodeURIComponent(nb[1]);
      const key = (c) => `${c.created_date || ""}|${c.id}`;
      const list = docs("Contact", a).sort((x, y) => key(y).localeCompare(key(x))); // newest first
      counted("Contact", list.length ? [list[0]] : []);
      const i = list.findIndex((c) => c.id === id);
      if (i < 0) return json({ error: { message: "Contact not found." } }, 404);
      return json({ prevId: list[i - 1]?.id || null, nextId: list[i + 1]?.id || null });
    }
    const one = /^\/contacts\/([^/]+)$/.exec(rest);
    if (one && ["search", "count", "lookup", "by-keys"].indexOf(one[1]) < 0) {
      const key = `Contact/${decodeURIComponent(one[1])}`;
      const cur = mock.store.get(key);
      if (!cur || cur.sub_account_id !== a) return json({ error: { message: "Contact not found." } }, 404);
      if (method === "GET") return json({ contact: { id: decodeURIComponent(one[1]), ...cur } });
      if (method === "PATCH") {
        mock.store.set(key, { ...cur, ...body });
        mock.notifyListeners?.();
        return json({ contact: { id: decodeURIComponent(one[1]), ...mock.store.get(key) } });
      }
    }
    if (method === "GET" && rest === "/assignees") {
      const users = docs("Users").filter((x) => (x.status || "active") === "active");
      return json({ users: users.map((x) => ({ id: x.id, name: x.full_name || x.display_name || x.email || "Team member", email: x.email || null })) });
    }
    // generic records reads (src/lib/vpsRecords.js vpsList / vpsGet): GET /records/:Coll?where={...}, /records/:Coll/:id
    const recGet = /^\/records\/([A-Za-z]+)(?:\/([^/]+))?$/.exec(rest);
    if (method === "GET" && recGet) {
      if (recGet[2]) {
        const d = mock.store.get(`${recGet[1]}/${decodeURIComponent(recGet[2])}`);
        return d && d.sub_account_id === a ? json({ record: { id: decodeURIComponent(recGet[2]), ...d } }) : json({ error: { message: "not found" } }, 404);
      }
      let where = {};
      try { where = JSON.parse(u.searchParams.get("where") || "{}"); } catch { /* none */ }
      return json({ records: docs(recGet[1], a).filter((d) => Object.entries(where).every(([k, v]) => (d[k] ?? null) === v)) });
    }
    // generic records (src/lib/vpsRecords.js): POST /activities | /records/:Coll, PATCH .../:id, DELETE .../:id
    const rec = /^\/(?:records\/([A-Za-z]+)|(activities))(?:\/([^/]+))?$/.exec(rest);
    if (rec && method !== "GET") {
      const coll = rec[1] || "Activity";
      const wrap = (d) => (coll === "Activity" ? { activity: d } : { record: d });
      if (method === "POST" && !rec[3]) {
        const id = body.id || `auto${++auto}`;
        const doc = { ...(body.activity || body.record || {}), sub_account_id: a };
        mock.store.set(`${coll}/${id}`, doc);
        mock.notifyListeners?.();
        return json(wrap({ id, ...doc }));
      }
      const key = `${coll}/${decodeURIComponent(rec[3] || "")}`;
      if (!mock.store.has(key)) return json({ error: { message: "not found" } }, 404);
      if (method === "DELETE") { mock.store.delete(key); mock.notifyListeners?.(); return json({ ok: true }); }
      if (method === "PATCH") {
        const next = { ...mock.store.get(key), ...(body.patch || {}) };
        for (const k of body.remove || []) delete next[k];
        mock.store.set(key, next);
        mock.notifyListeners?.();
        return json(wrap({ id: rec[3], ...next }));
      }
    }
    // file imports (contactsWriteModel importTransport, sitesApi membersImportTransport): the VPS job routes, answered by
    // the job engine the page tests run in-process (callables.bulkJobs / controlBulkAction, server-jobs-bridge.mjs)
    const importStart = { "/jobs/imports": (b) => (b.kind === "companies" ? "company_import" : "import"), "/jobs/members-imports": () => "members_import" }[rest];
    const jobStep = /^\/jobs\/([^/]+)\/(rows|commit|cancel)$/.exec(rest);
    if (method === "POST" && (importStart || (jobStep && importKinds.has(decodeURIComponent(jobStep[1]))))) {
      try {
        if (importStart) {
          const prefix = importStart(body);
          const { kind: _k, ...start } = body;
          const r = await mock.callables.bulkJobs({ action: `${prefix}_start`, accountId: a, ...start });
          if (r?.actionId) importKinds.set(r.actionId, prefix);
          return json(r ?? {});
        }
        const id = decodeURIComponent(jobStep[1]);
        if (jobStep[2] === "cancel") return json((await mock.callables.controlBulkAction?.({ accountId: a, actionId: id, op: "cancel" })) ?? {});
        const prefix = importKinds.get(id);
        const r = await mock.callables.bulkJobs({ action: `${prefix}_${jobStep[2]}`, accountId: a, actionId: id, ...body });
        return json(r ?? {});
      } catch (err) { return fail(err); }
    }
    // Recycle Bin (contactsWriteModel pgWriter): the VPS routes, answered by the bulkJobs recycle_bin engine in the tests
    if (rest.startsWith("/recycle-bin/contacts") || (method === "POST" && rest === "/jobs/recycle-bin")) {
      const bin = (data) => mock.callables.bulkJobs({ accountId: a, ...data });
      try {
        if (method === "GET" && rest === "/recycle-bin/contacts") {
          const r = await bin({ action: "recycle_bin", op: "list", q: u.searchParams.get("q") || "", cursor: u.searchParams.get("cursor") || "", limit: Number(u.searchParams.get("limit")) || 50, bulkActionId: u.searchParams.get("bulk_action_id") || "" });
          const contacts = (r?.items || []).map((x) => ({ id: x.id, first_name: x.name, email: x.email || "", phone: x.phone || "", company: x.company || "", deleted_at: x.deleted_at, deleted_by_name: x.deleted_by || "", deleted_via: x.via, delete_action_id: x.bulk_action_id }));
          return json({ contacts, nextCursor: r?.more ? r.cursor || null : null, total: r?.total ?? contacts.length });
        }
        if (method === "POST" && (rest === "/recycle-bin/contacts/restore" || rest === "/recycle-bin/contacts/purge")) {
          const restore = rest.endsWith("/restore");
          const ids = body.ids || [];
          const r = await bin({ action: "recycle_bin", op: restore ? "restore" : "purge", ids });
          const n = restore ? Number(r?.restored) || 0 : Number(r?.deleted) || 0;
          return json(restore ? { restored: ids.slice(0, n) } : { purged: ids.slice(0, n) });
        }
        if (method === "POST" && rest === "/jobs/recycle-bin") {
          return json((await bin({ action: "recycle_bin_job", op: body.op, ...(body.ids ? { ids: body.ids } : {}), ...(body.bulkActionId ? { bulkActionId: body.bulkActionId } : {}) })) ?? {});
        }
      } catch (err) { return fail(err); }
    }
    if (method === "GET" && rest === "/tags") return json({ tags: docs("Tag", a) });
    if (method === "GET" && rest === "/phone/numbers") {
      try {
        return json(mock.callables.getTwilioNumbers ? await mock.callables.getTwilioNumbers({ accountId: a }) : { numbers: [] });
      } catch (err) { return fail(err); }
    }
    if (method === "POST" && rest === "/email/test") {
      try {
        if (!mock.callables.sendTestEmail) return json({ error: { message: "not faked" } }, 404);
        return json(await mock.callables.sendTestEmail({ subAccountId: a, ...body }));
      } catch (err) { return fail(err); }
    }
    // ---- conversations (src/lib/conversationsApi.js), answered from the mock's Activity / ConversationState docs ----
    const tail10 = (p) => String(p || "").replace(/\D/g, "").slice(-10);
    const newest = (x, y) => String(y.created_date || "").localeCompare(String(x.created_date || "")) || String(y.id).localeCompare(String(x.id));
    const denied = () => json({ error: { code: "permission-denied", message: "Missing or insufficient permissions." } }, 403);
    if (method === "GET" && rest === "/messages") {
      const q = u.searchParams;
      const types = (q.get("types") || "").split(",").filter(Boolean);
      const nums = (q.get("numbers") || "").split(",").map(tail10).filter(Boolean);
      const list = docs("Activity", a).filter((x) => (types.length ? types.includes(x.type) : INBOX_TYPES.includes(x.type))
        && (!q.get("contact_id") || x.contact_id === q.get("contact_id"))
        && (!q.get("direction") || x.direction === q.get("direction"))
        && (q.get("unassigned") !== "1" || !x.contact_id)
        && (!nums.length || nums.includes(tail10(x.from_number)) || nums.includes(tail10(x.to_number)))).sort(newest);
      const n = Number(q.get("limit")) || 200;
      const from = Number(q.get("cursor")) || 0;
      return json({ messages: counted("Activity", list.slice(from, from + n)), nextCursor: from + n < list.length ? String(from + n) : null });
    }
    const msgOne = /^\/messages\/([^/]+)$/.exec(rest);
    if (method === "GET" && msgOne && msgOne[1] !== "patch") {
      const id = decodeURIComponent(msgOne[1]);
      const d = mock.store.get(`Activity/${id}`);
      return d && d.sub_account_id === a ? json({ message: { id, ...d } }) : json({ error: { message: "not found" } }, 404);
    }
    if (method === "POST" && rest === "/messages/patch") {
      const failed = [];
      for (const w of body.writes || []) {
        const key = `Activity/${w.id}`;
        mock.log?.push({ key, data: JSON.parse(JSON.stringify(w.patch || {})) });
        if (mock.control?.denyUpdates || !mock.store.has(key)) { failed.push(w.id); continue; }
        mock.store.set(key, { ...mock.store.get(key), ...w.patch });
      }
      mock.notifyListeners?.();
      return json({ failed });
    }
    if (method === "GET" && rest === "/conversation-states") {
      const keys = (u.searchParams.get("keys") || "").split(",").filter(Boolean);
      return json({ states: docs("ConversationState", a).filter((s) => !keys.length || keys.includes(s.contact_id)) });
    }
    const stateVerb = /^\/conversations\/([^/]+)\/(read|unread|star)$/.exec(rest);
    if (method === "POST" && stateVerb) {
      if (mock.control?.denyUpdates) return denied();
      const key = decodeURIComponent(stateVerb[1]);
      const sk = `ConversationState/${a}_${key}`;
      const uid = auth?.currentUser?.uid || "u1";
      const cur = { sub_account_id: a, contact_id: key, read_by: {}, last_read_at: 0, starred_by: [], ...(mock.store.get(sk) || {}) };
      if (stateVerb[2] === "read") {
        const upTo = Number(body.seenUpTo ?? Date.now()) || 0;
        cur.read_by = { ...cur.read_by, [uid]: Math.max(Number(cur.read_by[uid]) || 0, upTo) };
        if (upTo > cur.last_read_at) { cur.last_read_at = upTo; cur.last_read_by = uid; }
        delete cur.manual_unread_at;
      } else if (stateVerb[2] === "unread") {
        const now = Date.now();
        cur.read_by = Object.fromEntries(Object.keys(cur.read_by).map((k) => [k, 0]));
        cur.last_read_at = 0;
        cur.manual_unread_at = now;
        const last = docs("Activity", a).filter((x) => x.contact_id === key && INBOX_TYPES.includes(x.type) && x.type !== "note").sort(newest)[0];
        if (last) mock.store.set(`Activity/${last.id}`, { ...mock.store.get(`Activity/${last.id}`), manual_unread_at: now });
      } else {
        const set = new Set(cur.starred_by);
        if (body.starred) set.add(uid); else set.delete(uid);
        cur.starred_by = [...set];
      }
      cur.updated_at = new Date().toISOString();
      mock.store.set(sk, cur);
      mock.notifyListeners?.();
      return json({ state: { id: `${a}_${key}`, ...cur } });
    }
    const convMsgs = /^\/conversations\/([^/]+)\/messages$/.exec(rest);
    if (method === "GET" && convMsgs) {
      const cid = decodeURIComponent(convMsgs[1]);
      return json({ messages: docs("Activity", a).filter((x) => x.contact_id === cid).sort(newest).slice(0, Number(u.searchParams.get("limit")) || 200) });
    }
    const convNote = /^\/conversations\/([^/]+)\/notes$/.exec(rest);
    if (method === "POST" && convNote) {
      const id = `auto${++auto}`;
      const doc = { sub_account_id: a, contact_id: decodeURIComponent(convNote[1]), type: "note", title: "Note", description: body.body || "", body: body.body || "", created_date: new Date().toISOString(), ...(body.mentions ? { mentions: body.mentions } : {}) };
      mock.store.set(`Activity/${id}`, doc);
      mock.notifyListeners?.();
      return json({ message: { id, ...doc } });
    }
    const noteOne = /^\/notes\/([^/]+)$/.exec(rest);
    if (method === "DELETE" && noteOne) { mock.store.delete(`Activity/${decodeURIComponent(noteOne[1])}`); mock.notifyListeners?.(); return json({ ok: true }); }
    if (method === "GET" && rest === "/scheduled-messages") {
      const cid = u.searchParams.get("contact_id");
      return json({ scheduled: docs("ScheduledMessage", a).filter((x) => !cid || x.contact_id === cid) });
    }
    if (method === "GET" && rest === "/conversations/stats") {
      const CUSTOMER = INBOX_TYPES.filter((t) => t !== "note");
      const all = docs("Activity", a).filter((x) => INBOX_TYPES.includes(x.type));
      const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
      return json({
        sent: all.filter((x) => CUSTOMER.includes(x.type) && x.direction === "outbound").length,
        received: all.filter((x) => CUSTOMER.includes(x.type) && x.direction === "inbound").length,
        last7: all.filter((x) => String(x.created_date || "") > weekAgo).length,
      });
    }
    if (method === "GET" && rest === "/message-extras") return json({ recipient: null, origin: null });
    // Social Planner lists (src/components/marketing/social/socialApi.js): the mock's Social* documents
    const social = /^\/social\/(accounts|posts|categories|feeds)$/.exec(rest);
    if (method === "GET" && social) {
      const coll = { accounts: "SocialAccount", posts: "SocialPost", categories: "SocialCategory", feeds: "SocialRssFeed" }[social[1]];
      return json({ items: docs(coll, a) });
    }
    // Media Storage (src/lib/marketingApi.js pgMediaLibrary / folders / files): the mock's MediaFile / MediaFolder docs.
    // GET /media/status answers mock.control?.mediaStatus (a test sets it) or "nothing set up".
    if (method === "GET" && rest === "/media") {
      const files = docs("MediaFile", a);
      return json({ files, folders: docs("MediaFolder", a), usedBytes: files.reduce((n, f) => n + (Number(f.size) || 0), 0) });
    }
    if (method === "GET" && rest === "/media/status") return json(mock.control?.mediaStatus || { limitBytes: null });
    if (method === "GET" && rest === "/storage-usage") {
      const files = docs("MediaFile", a);
      return json({ usedBytes: files.reduce((n, f) => n + (Number(f.size) || 0), 0), files: files.length, limitBytes: mock.control?.mediaStatus?.limitBytes ?? null });
    }
    if (method === "POST" && rest === "/media/folders") {
      const id = `auto${++auto}`;
      const doc = { sub_account_id: a, name: body.name, parent: body.parent || "root", created_at: new Date().toISOString() };
      mock.store.set(`MediaFolder/${id}`, doc);
      mock.notifyListeners?.();
      return json({ folder: { id, ...doc } });
    }
    const media = /^\/media\/(folders|files)\/([^/]+)(\/download)?$/.exec(rest);
    if (media) {
      const key = `${media[1] === "folders" ? "MediaFolder" : "MediaFile"}/${decodeURIComponent(media[2])}`;
      const cur = mock.store.get(key);
      if (!cur || cur.sub_account_id !== a) return json({ error: { message: "not found" } }, 404);
      if (method === "GET" && media[3]) return json({ url: cur.url || "", name: cur.name });
      if (method === "DELETE") { mock.store.delete(key); mock.notifyListeners?.(); return json({ ok: true }); }
      if (method === "PATCH") {
        const next = { ...cur, ...body, updated_at: new Date().toISOString() };
        mock.store.set(key, next);
        mock.notifyListeners?.();
        return json({ [media[1] === "folders" ? "folder" : "file"]: { id: decodeURIComponent(media[2]), ...next } });
      }
    }
    return null;
  };
  const handler = async (input, init) => {
    const r = await fake(input, init);
    if (r) return r;
    if (typeof before === "function") return before(input, init);
    return json({ error: { message: "not faked" } }, 404);
  };
  globalThis.fetch = handler;
  if (w) w.fetch = handler;
  return { requests };
}
