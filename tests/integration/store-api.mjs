/**
 * Firebase-zero: the shared contact / tag / phone helpers read the VPS API only (every sub-account is on the VPS). Page
 * tests that seed their fixtures in the in-memory Firebase mock's `store` install this small fake of those VPS reads, so
 * their fixtures and assertions stay as they are. It answers from `mock.store` and `mock.callables`; everything else
 * goes to the fetch that was installed before (or 404).
 *
 *   GET  /v1/accounts/:a                    { subAccount: SubAccount/:a }
 *   GET  /v1/accounts/:a/contacts           Contact docs of :a (sort created_date, direction, limit, tag, source, status)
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
 */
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
    && (!q.get("status") || lower(c.status || "lead") === lower(q.get("status")))
    && (!q.get("created_after") || String(c.created_date || "") > q.get("created_after"))
    && (!q.get("created_before") || String(c.created_date || "") < q.get("created_before")));
  const fail = (err) => json({ error: { code: String(err?.code || "internal").replace(/^functions\//, ""), message: err?.message || "failed" } }, err?.status || 400);
  const fake = async (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url, "http://localhost");
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : {};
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
