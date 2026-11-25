/**
 * Documents & Contracts backend (functions/src/documents): the shared-model mirror, send (tokens hashed, merge tags,
 * sequential delivery), the public endpoint (sanitized view, first view, CORS, generic bad-token errors, rate limit),
 * signing validations (consent, required fields, PNG checks, typed signatures, sequential guard, expiry, voided),
 * completion (final hash, emails, notification, invoice + pay link), decline, remind / signing-link rotation, the daily
 * sweep (expiry, reminders), workflow events and triggers, and the "Send document" workflow action (run + dry run).
 * In-memory Firestore; email / SMS / Storage / invoices / workflow events are stubs.
 * Run: cd functions && node --test test/documents.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const M = require("../src/documents/model");
const { createDocumentsService } = require("../src/documents/service");
const { loadMergeContext } = require("../src/lib/templateRender");
const engine = require("../src/automation/engine");
const docActions = require("../src/automation/actions/documents");
const actionIndex = require("../src/automation/actions");

// ---------------------------------------------------------------- in-memory Firestore
function makeDb() {
  const store = new Map();
  let n = 0;
  const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  function docRef(coll, id) {
    const key = `${coll}/${id}`;
    return {
      id,
      async get() { return { id, exists: store.has(key), data: () => clone(store.get(key)), ref: docRef(coll, id) }; },
      async set(data, opts = {}) { store.set(key, opts.merge ? { ...(store.get(key) || {}), ...clone(data) } : clone(data)); },
      async create(d) { if (store.has(key)) throw Object.assign(new Error("already exists"), { code: 6 }); store.set(key, clone(d)); },
    async update(data) { if (!store.has(key)) throw new Error(`not found: ${key}`); store.set(key, { ...store.get(key), ...clone(data) }); },
      async delete() { store.delete(key); },
    };
  }
  function query(coll, filters, lim) {
    return {
      where: (f, op, v) => query(coll, [...filters, [f, op, v]], lim),
      limit: (k) => query(coll, filters, k),
      async get() {
        const docs = [];
        for (const [key, data] of store) {
          if (!key.startsWith(`${coll}/`)) continue;
          const ok = filters.every(([f, op, v]) => {
            const x = data[f];
            if (op === "==") return x === v;
            if (op === "in") return v.includes(x);
            if (op === "array-contains") return Array.isArray(x) && x.includes(v);
            throw new Error(`op ${op} not supported`);
          });
          if (!ok) continue;
          const id = key.slice(coll.length + 1);
          docs.push({ id, data: () => clone(data), ref: docRef(coll, id) });
        }
        const out = docs.slice(0, lim);
        return { docs: out, empty: !out.length, size: out.length };
      },
    };
  }
  const db = {
    collection: (coll) => ({
      doc: (id) => docRef(coll, id === undefined ? `auto${++n}` : id),
      where: (...a) => query(coll, [], Infinity).where(...a),
      async add(data) { const id = `auto${++n}`; store.set(`${coll}/${id}`, clone(data)); return { id }; },
    }),
    async runTransaction(fn) {
      return fn({ get: (ref) => ref.get(), set: (ref, d) => ref.set(d), update: (ref, d) => ref.update(d) });
    },
  };
  const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...clone(v) }));
  const get = (coll, id) => clone(store.get(`${coll}/${id}`));
  const put = (coll, id, data) => store.set(`${coll}/${id}`, clone(data));
  return { store, db, all, get, put };
}

// ---------------------------------------------------------------- fixtures
const NOW = Date.parse("2026-11-17T12:00:00Z");
const ORIGIN = "https://app.acme-agency.com";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120, 7)]);
const pngUrl = (buf = PNG) => `data:image/png;base64,${buf.toString("base64")}`;

const field = (id, kind, roleId, extra = {}) => ({ id: `blk_${id}`, type: "field", field: { id, kind, label: extra.label || id, required: extra.required !== false, role_id: roleId } });

function draft(over = {}) {
  return {
    sub_account_id: "s1", agency_id: "ag1", name: "Service Agreement for {{contact.first_name}}", kind: "contract", template_id: "t1",
    contact_id: "c1", opportunity_id: null, status: "draft",
    blocks: [
      { id: "b1", type: "heading", text: "Agreement with {{contact.first_name}} {{contact.last_name}}", level: 1 },
      { id: "b2", type: "text", html: '<p style="text-align: center" onclick="steal()">Hello {{contact.first_name}}, from {{location.name}}<script>alert(1)</script></p><a href="javascript:alert(1)">x</a>' },
      { id: "b3", type: "table", header: true, rows: [["Client", "{{contact.first_name}} {{contact.last_name}}"]] },
      {
        id: "b4", type: "pricing", currency: "USD", show_total: true, tax_percent: 10, discount: "",
        items: [{ id: "i1", name: "Setup", quantity: 1, unit_price: 100 }, { id: "i2", name: "Extra", quantity: "2", unit_price: 50, optional: true, selected: false }],
      },
      field("f_sig", "signature", "client"),
      field("f_date", "date_signed", "client"),
      field("f_txt", "text", "client", { label: "Job title" }),
      field("f_chk", "checkbox", "client", { label: "I agree" }),
      field("f_csig", "signature", "company"),
      field("f_cini", "initials", "company", { required: false }),
    ],
    roles: M.clone(M.DEFAULT_ROLES),
    recipients: [
      { id: "r1", role_id: "client", contact_id: "c1", name: "Jane Doe", email: "Jane@Example.com", phone: "+15550001111", order: 1, status: "pending", channel: "email", token_hash: "client-supplied" },
      { id: "r2", role_id: "company", user_id: "u1", name: "Sam Owner", email: "owner@acme.com", phone: "", order: 2, status: "signed", channel: "email" },
    ],
    signing_order: "sequential",
    expires_at: null,
    reminders: { enabled: false, every_days: 3, max: 3 },
    reminder_count: 0,
    message: "Looking forward to working with you, {{contact.first_name}}.",
    payment: { enabled: false, items: [], currency: "USD", collect: "after_signing" },
    created_by: "u1",
    created_at: "2026-11-17T10:00:00.000Z",
    updated_at: "2026-11-17T10:00:00.000Z",
    ...over,
  };
}

function setup({ doc = draft(), rateLimit = null, sendEmail = null } = {}) {
  const f = makeDb();
  let clock = NOW;
  const emails = [];
  const sms = [];
  const images = new Map();
  const invoices = [];
  const emitted = [];
  f.put("SubAccount", "s1", { name: "Acme Co", agency_id: "ag1", logo_url: "https://cdn.acme.com/logo.png", timezone: "UTC" });
  f.put("Contact", "c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Doe", email: "jane@example.com", phone: "+15550001111" });
  f.put("Users", "u1", { email: "owner@acme.com", full_name: "Sam Owner", status: "active", assigned_subaccounts: ["s1"] });
  if (doc) f.put("Document", "d1", doc);
  const svc = createDocumentsService({
    db: f.db,
    now: () => clock,
    sendEmail: async (m) => { emails.push(m); if (sendEmail) return sendEmail(m); return { ok: true }; },
    sendSms: async (m) => { sms.push(m); return { sid: "SM1" }; },
    saveImage: async ({ path: p, buffer }) => { images.set(p, buffer); return `https://firebasestorage.googleapis.com/v0/b/test/o/${encodeURIComponent(p)}?alt=media&token=t`; },
    loadImage: async (p) => images.get(p) || null,
    createInvoice: async (args) => { invoices.push(args); return { id: "inv1", number: "INV-1001", token: "a1b2c3d4e5f6a7b8c9d0e1f2", total_cents: args.draft.total_cents }; },
    emit: async (events, eventId) => { emitted.push({ events, eventId }); return []; },
    mergeContext: (args) => loadMergeContext(args),
    rateLimit: rateLimit || (async () => {}),
    appUrl: () => "https://nirantarcrm.web.app",
  });
  const sender = { uid: "u1", name: "Sam Owner", email: "owner@acme.com", profile: { full_name: "Sam Owner", email: "owner@acme.com" } };
  return {
    ...f, svc, emails, sms, images, invoices, emitted, sender,
    tick: (ms) => { clock += ms; },
    setClock: (ms) => { clock = ms; },
    doc: () => f.get("Document", "d1"),
    events: (type) => f.all("DocumentEvent").filter((e) => !type || e.type === type),
  };
}

const tokenIn = (mail) => {
  const m = /\/sign\/([A-Za-z0-9_-]{43})/.exec(mail.text || mail.message || "");
  assert.ok(m, `no signing link in: ${mail.text || mail.message}`);
  return m[1];
};

/** Calls the public endpoint like Cloud Functions would. */
function http(svc, { method = "GET", path: p = "/doc", query = {}, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const res = {
      headers: {},
      statusCode: 200,
      set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ status: this.statusCode, body: b, headers: this.headers }); },
      send(b) { resolve({ status: this.statusCode, body: b, headers: this.headers }); },
    };
    Promise.resolve(svc.http.handle({ method, path: p, query, body, headers: { "x-forwarded-for": "203.0.113.7", "user-agent": "TestAgent/1.0", ...headers } }, res)).catch(reject);
  });
}
const getDoc = (svc, t, headers) => http(svc, { path: "/doc", query: { t }, headers });
const sign = (svc, t, body) => http(svc, { method: "POST", path: "/sign", body: { t, consent: true, ...body } });
const clientSubmission = (extra = {}) => ({ values: { f_txt: "CEO", f_chk: true, "pricing:b4:i2": true }, signature: { type: "draw", data: pngUrl() }, ...extra });

async function sentDoc(over = {}, opts = {}) {
  const h = setup({ doc: draft(over), ...opts });
  const out = await h.svc.send({ accountId: "s1", documentId: "d1", origin: ORIGIN, sender: h.sender });
  return { h, out };
}

// ================================================================= shared model mirror
test("model mirror: same results as src/components/documents/documentModel.js", async () => {
  const shared = await import(pathToFileURL(path.join(__dirname, "../../src/components/documents/documentModel.js")).href);
  assert.deepEqual(M.STATUSES, shared.STATUSES);
  assert.deepEqual(M.RECIPIENT_STATUSES, shared.RECIPIENT_STATUSES);
  assert.deepEqual(M.EVENTS, shared.EVENTS);
  assert.deepEqual(M.BLOCK_TYPES, shared.BLOCK_TYPES);
  assert.deepEqual(M.FIELD_KINDS, shared.FIELD_KINDS.map((k) => k.value));
  assert.deepEqual(M.DOCUMENT_KINDS, shared.DOCUMENT_KINDS.map((k) => k.value));
  assert.deepEqual(M.DEFAULT_ROLES, shared.DEFAULT_ROLES);
  const docs = [
    draft(),
    draft({ recipients: [] }),
    draft({ name: " ", blocks: [] }),
    draft({ recipients: [{ id: "x", role_id: "client", name: "", channel: "sms" }] }),
    { ...draft(), status: "sent", recipients: [{ id: "r1", role_id: "client", status: "signed", order: 1 }, { id: "r2", role_id: "company", status: "viewed", order: 2 }] },
    { ...draft(), status: "sent", recipients: [{ id: "r1", role_id: "client", status: "signed", order: 1 }, { id: "r2", role_id: "company", status: "signed", order: 2 }] },
    { ...draft(), status: "sent", recipients: [{ id: "r1", role_id: "client", status: "declined", order: 1 }, { id: "r2", role_id: "company", status: "sent", order: 2 }] },
    { ...draft(), status: "voided" },
  ];
  for (const d of docs) {
    assert.deepEqual(M.sendIssues(d), shared.sendIssues(d));
    assert.equal(M.statusFromRecipients(d), shared.statusFromRecipients(d));
    for (const r of d.recipients || []) assert.equal(M.canSignNow(d, r.id), shared.canSignNow(d, r.id));
    assert.deepEqual(M.fieldsOf(d.blocks), shared.fieldsOf(d.blocks));
    assert.deepEqual(M.fieldsForRole(d.blocks, "company"), shared.fieldsForRole(d.blocks, "company"));
  }
  const pricing = { items: [{ quantity: 3, unit_price: 9.99 }, { quantity: 1, unit_price: 5, optional: true, selected: true }, { quantity: 1, unit_price: 7, optional: true }], tax_percent: 18, discount: 4 };
  assert.deepEqual(M.pricingTotals(pricing), shared.pricingTotals(pricing));
});

test("model: origins, sanitizer, PNG checks, typed signatures, invoice lines, hash", () => {
  assert.equal(M.cleanOrigin("https://app.example.com"), "https://app.example.com");
  assert.equal(M.cleanOrigin("https://app.example.com/"), "https://app.example.com");
  assert.equal(M.cleanOrigin("http://localhost:5173"), "http://localhost:5173");
  assert.equal(M.cleanOrigin("http://127.0.0.1:5000"), "http://127.0.0.1:5000");
  for (const bad of ["http://evil.com", "https://evil.com/path", "https://user:pw@x.com", "javascript:alert(1)", "", "ftp://x.com", "https://x.com?q=1"]) assert.equal(M.cleanOrigin(bad), null, bad);

  const html = M.sanitizeHtml('<p style="text-align: center; position: fixed" class="ql-align-center evil">Hi<script>alert(1)</script><img src=x onerror=alert(1)><a href="jav&#x61;script:alert(1)">l</a><iframe src="//x"></iframe> 1 < 2</p>');
  assert.ok(!/script|onerror|iframe|javascript|position/i.test(html), html);
  assert.match(html, /style="text-align: center"/);
  assert.match(html, /class="ql-align-center"/);
  assert.match(html, /1 &lt; 2/);

  assert.ok(M.parseDrawnPng(pngUrl()).buffer);
  assert.match(M.parseDrawnPng("data:image/jpeg;base64,AAAA").error, /Draw/);
  assert.match(M.parseDrawnPng(pngUrl(Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(100)]))).error, /Draw/);
  assert.match(M.parseDrawnPng(pngUrl(Buffer.concat([PNG, Buffer.alloc(151 * 1024)]))).error, /too large/);
  assert.deepEqual(M.readSignature({ type: "type", text: "  Jane   Doe ", font: "brush" }, "signature").typed, { type: "type", text: "Jane Doe", font: "brush" });
  assert.equal(M.readSignature({ type: "type", text: "Jane" }, "signature").typed.font, "flowing");
  assert.match(M.readSignature({ type: "type", text: "x".repeat(81) }, "signature").error, /80/);
  assert.match(M.readSignature({ type: "type", text: "Jane", font: "comic-sans" }, "signature").error, /style/);

  // one pricing block: lines, discount and tax reproduce the document total exactly
  const one = { blocks: [{ id: "p", type: "pricing", tax_percent: 18, discount: 10, items: [{ id: "a", name: "A", quantity: 3, unit_price: 33.33 }, { id: "b", name: "B", quantity: 1.5, unit_price: 20 }] }] };
  const inv = M.invoiceDraftFor(one);
  assert.equal(inv.total_cents, Math.round(M.pricingTotals(one.blocks[0]).total * 100));
  assert.equal(inv.items[1].qty, 1, "fractional quantity becomes one line");
  // several blocks: one line per block
  const two = { name: "Deal", blocks: [one.blocks[0], { id: "q", type: "pricing", items: [{ id: "c", name: "C", quantity: 1, unit_price: 50 }] }] };
  assert.equal(M.invoiceDraftFor(two).items.length, 2);
  assert.equal(M.invoiceDraftFor({ blocks: [{ id: "z", type: "pricing", items: [] }] }), null);

  const a = { name: "X", blocks: [{ id: "1", type: "divider" }], recipients: [{ id: "r", name: "A", signed_at: "t", order: 1 }], field_values: { f: { value: "v", recipient_id: "r", at: "t" } } };
  assert.equal(M.finalHashOf(a, "d"), M.finalHashOf(JSON.parse(JSON.stringify(a)), "d"));
  assert.notEqual(M.finalHashOf(a, "d"), M.finalHashOf({ ...a, field_values: { f: { value: "w", recipient_id: "r", at: "t" } } }, "d"));
});

// ================================================================= send
test("send: links hashed, merge tags resolved, content sanitized, sequential delivery, events", async () => {
  const { h, out } = await sentDoc();
  assert.deepEqual(out, { status: "sent", sent: 1 });
  const d = h.doc();
  assert.equal(d.status, "sent");
  assert.equal(d.sent_at, new Date(NOW).toISOString());
  assert.equal(d.signing_origin, ORIGIN);
  assert.equal(d.sent_by, "u1");
  // merge tags
  assert.equal(d.name, "Service Agreement for Jane");
  assert.equal(d.blocks[0].text, "Agreement with Jane Doe");
  assert.match(d.blocks[1].html, /Hello Jane, from Acme Co/);
  assert.match(d.blocks[1].html, /text-align: center/);
  assert.ok(!/script|onclick|javascript/i.test(d.blocks[1].html), d.blocks[1].html);
  assert.equal(d.blocks[2].rows[0].cells[1], "Jane Doe");
  assert.equal(d.message, "Looking forward to working with you, Jane.");
  assert.equal(d.blocks[3].items[1].quantity, 2, "pricing numbers are numbers");
  assert.equal(d.blocks[3].discount, undefined, "an empty discount is dropped");
  // sequential: only the first signer now; the client-supplied status / hash were replaced
  const [r1, r2] = d.recipients;
  assert.equal(r1.status, "sent");
  assert.equal(r1.email, "jane@example.com");
  assert.equal(r2.status, "pending");
  assert.equal(r2.token_hash, null);
  assert.equal(h.emails.length, 1);
  const mail = h.emails[0];
  assert.equal(mail.to, "jane@example.com");
  assert.equal(mail.subject, "Acme Co sent you Service Agreement for Jane to sign");
  assert.equal(mail.replyTo, "owner@acme.com");
  const token = tokenIn(mail);
  assert.ok(mail.html.includes(`${ORIGIN}/sign/${token}`));
  assert.equal(r1.token_hash, M.hashToken(token));
  assert.deepEqual(d.token_hashes, [M.hashToken(token)]);
  assert.ok(!JSON.stringify(h.store.get("Document/d1")).includes(token), "the raw token is never stored");
  assert.equal(h.events("sent").length, 1);
  assert.equal(h.emitted.length, 1);
  const ev = h.emitted[0].events[0];
  assert.equal(ev.type, "document_sent");
  assert.equal(ev.contactId, "c1");
  assert.equal(ev.payload.template_id, "t1");
  assert.equal(ev.payload.kind, "contract");
  assert.equal(h.emitted[0].eventId, "document_sent_d1");
});

test("send: parallel documents go to every signer; sms channel texts the link", async () => {
  const { h, out } = await sentDoc({
    signing_order: "parallel",
    recipients: [
      { id: "r1", role_id: "client", contact_id: "c1", name: "Jane Doe", email: "jane@example.com", phone: "+15550001111", order: 1, channel: "both" },
      { id: "r2", role_id: "company", name: "Sam Owner", email: "owner@acme.com", order: 2, channel: "email" },
    ],
  });
  assert.equal(out.sent, 2);
  assert.equal(h.emails.length, 2);
  assert.equal(h.sms.length, 1);
  assert.match(h.sms[0].message, /Acme Co sent you "Service Agreement for Jane" to sign: https:\/\/app\.acme-agency\.com\/sign\//);
  assert.ok(h.doc().recipients.every((r) => r.status === "sent" && r.token_hash));
});

test("send: refuses bad origins, sent documents, incomplete drafts, other accounts and contact files", async () => {
  const h = setup();
  await assert.rejects(h.svc.send({ accountId: "s1", documentId: "d1", origin: "http://evil.com", sender: h.sender }), /app address/);
  await assert.rejects(h.svc.send({ accountId: "s2", documentId: "d1", origin: ORIGIN, sender: h.sender }), /not found/);
  h.put("Document", "file1", { sub_account_id: "s1", title: "Contract.pdf", url: "https://x" });
  await assert.rejects(h.svc.send({ accountId: "s1", documentId: "file1", origin: ORIGIN, sender: h.sender }), /not found/);
  h.put("Document", "d2", draft({ recipients: [draft().recipients[0]] }));
  await assert.rejects(h.svc.send({ accountId: "s1", documentId: "d2", origin: ORIGIN, sender: h.sender }), /Add a recipient for "Company"/);
  h.put("Document", "d3", draft({ expires_at: "2026-11-01T00:00:00.000Z" }));
  await assert.rejects(h.svc.send({ accountId: "s1", documentId: "d3", origin: ORIGIN, sender: h.sender }), /expiry date in the future/);
  await h.svc.send({ accountId: "s1", documentId: "d1", origin: ORIGIN, sender: h.sender });
  await assert.rejects(h.svc.send({ accountId: "s1", documentId: "d1", origin: ORIGIN, sender: h.sender }), (err) => err.code === "failed-precondition" && /already sent/.test(err.message));
});

// ================================================================= public view
test("GET /doc: sanitized view, first view recorded once, CORS, generic errors", async () => {
  const { h } = await sentDoc();
  const t = tokenIn(h.emails[0]);
  const res = await getDoc(h.svc, t, { origin: "https://app.acme-agency.com" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["access-control-allow-origin"], "https://app.acme-agency.com");
  assert.equal(res.headers["access-control-allow-credentials"], undefined);
  assert.equal(res.headers["cache-control"], "no-store");
  const json = JSON.stringify(res.body);
  for (const secret of ["token_hash", "token_hashes", M.hashToken(t), "owner@acme.com", "jane@example.com", "+1555", "signing_origin", "created_by", "sent_by", "sub_account_id", "agency_id", "user_id"]) {
    assert.ok(!json.includes(secret), `the public view leaks ${secret}`);
  }
  assert.equal(res.body.document.id, "d1");
  assert.equal(res.body.document.status, "viewed");
  assert.equal(res.body.document.message, "Looking forward to working with you, Jane.");
  assert.deepEqual(res.body.company, { name: "Acme Co", logo_url: "https://cdn.acme.com/logo.png" });
  assert.deepEqual(res.body.me, { recipient_id: "r1", role_id: "client", name: "Jane Doe", status: "viewed" });
  assert.deepEqual(res.body.recipients.map((r) => Object.keys(r).sort()), [["id", "name", "role_id", "signed_at", "status"], ["id", "name", "role_id", "signed_at", "status"]]);
  assert.equal(res.body.canSign, true);
  assert.equal(res.body.reason, undefined);
  // recorded once, with IP and browser
  const views = h.events("viewed");
  assert.equal(views.length, 1);
  assert.equal(views[0].ip, "203.0.113.7");
  assert.equal(views[0].user_agent, "TestAgent/1.0");
  assert.equal(h.doc().recipients[0].status, "viewed");
  assert.equal(h.doc().status, "viewed");
  await getDoc(h.svc, t);
  assert.equal(h.events("viewed").length, 1);
  assert.deepEqual(h.emitted.filter((e) => e.events[0].type === "document_viewed").map((e) => e.eventId), ["document_viewed_d1_r1"]);
  // CORS only for https / localhost origins
  const evil = await getDoc(h.svc, t, { origin: "http://evil.example" });
  assert.equal(evil.headers["access-control-allow-origin"], undefined);
  const pre = await http(h.svc, { method: "OPTIONS", path: "/sign", headers: { origin: "https://client.example.org" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers["access-control-allow-origin"], "https://client.example.org");
  // bad / unknown tokens: one generic answer
  for (const bad of ["", "short", "x".repeat(43), M.newToken()]) {
    const r = await getDoc(h.svc, bad);
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, { error: "This link is no longer valid.", code: "invalid" });
  }
  // hosting rewrite prefix
  assert.equal((await http(h.svc, { path: "/documentsPublic/doc", query: { t } })).status, 200);
});

test("GET /doc: the next sequential signer sees they must wait; observers have nothing to sign", async () => {
  const { h } = await sentDoc();
  const { url } = await h.svc.signingLink({ accountId: "s1", documentId: "d1", recipientId: "r2", origin: ORIGIN, actor: { uid: "u1" } });
  const t2 = url.split("/sign/")[1];
  const res = await getDoc(h.svc, t2);
  assert.equal(res.body.canSign, false);
  assert.equal(res.body.reason, "waiting_for_turn");
  const r = await sign(h.svc, t2, { signature: { type: "type", text: "Sam Owner" } });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "waiting_for_turn");
  assert.equal(h.events("resent")[0].detail.via, "link");
});

// ================================================================= signing
test("POST /sign validations: consent, required fields, field values, PNG, typed signature, other roles", async () => {
  const { h } = await sentDoc();
  const t = tokenIn(h.emails[0]);
  const cases = [
    [{ consent: false }, 400, "consent"],
    [{ values: { f_chk: true }, signature: { type: "draw", data: pngUrl() } }, 400, "field:f_txt"],
    [{ values: { f_txt: "x".repeat(501), f_chk: true }, signature: { type: "draw", data: pngUrl() } }, 400, "field:f_txt"],
    [{ values: { f_txt: "CEO", f_chk: false }, signature: { type: "draw", data: pngUrl() } }, 400, "field:f_chk"],
    [{ values: { f_txt: "CEO", f_chk: "yes" }, signature: { type: "draw", data: pngUrl() } }, 400, "field:f_chk"],
    [{ values: { f_txt: "CEO", f_chk: true } }, 400, "field:f_sig"],
    [{ values: { f_txt: "CEO", f_chk: true }, signature: { type: "draw", data: "data:image/jpeg;base64,/9j/4AAQ" } }, 400, "field:f_sig"],
    [{ values: { f_txt: "CEO", f_chk: true }, signature: { type: "draw", data: pngUrl(Buffer.concat([Buffer.from("not a png at all"), Buffer.alloc(100)])) } }, 400, "field:f_sig"],
    [{ values: { f_txt: "CEO", f_chk: true }, signature: { type: "draw", data: pngUrl(Buffer.concat([PNG, Buffer.alloc(160 * 1024)])) } }, 400, "field:f_sig"],
    [{ values: { f_txt: "CEO", f_chk: true }, signature: { type: "type", text: "J".repeat(81) } }, 400, "field:f_sig"],
    [{ values: { f_txt: "CEO", f_chk: true }, signature: { type: "type", text: "Jane", font: "papyrus" } }, 400, "field:f_sig"],
    [{ values: { f_txt: "CEO", f_chk: true, f_csig: "x" }, signature: { type: "type", text: "Jane" } }, 400, "invalid_value"],
    [{ values: { f_txt: "CEO", f_chk: true, "pricing:b4:i1": true }, signature: { type: "type", text: "Jane" } }, 400, "invalid_value"],
    [{ values: { f_txt: "CEO", f_chk: true, "pricing:b4:i2": "yes" }, signature: { type: "type", text: "Jane" } }, 400, "invalid_value"],
  ];
  for (const [body, status, code] of cases) {
    const r = await http(h.svc, { method: "POST", path: "/sign", body: { t, consent: true, ...body } });
    assert.equal(r.status, status, JSON.stringify(body).slice(0, 120));
    assert.equal(r.body.code, code, JSON.stringify(r.body));
  }
  assert.equal(h.doc().recipients[0].status, "sent", "nothing was signed");
  assert.deepEqual(h.doc().field_values, {});
  assert.equal(h.images.size, 0);
  const bad = await http(h.svc, { method: "POST", path: "/sign", body: "{not json" });
  assert.equal(bad.status, 400);
});

test("POST /sign: sequential signing to completion - values, images, hash, emails, events, notification", async () => {
  const { h } = await sentDoc();
  const t1 = tokenIn(h.emails[0]);
  h.tick(60 * 1000);
  const r1 = await sign(h.svc, t1, clientSubmission());
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.deepEqual(r1.body, { status: "partially_signed", completed: false });
  let d = h.doc();
  const path1 = "accounts/s1/documents/d1/r1_f_sig.png";
  assert.ok(h.images.get(path1).equals(PNG), "drawn signature stored in Storage");
  assert.match(d.field_values.f_sig.value, /^https:\/\/firebasestorage\.googleapis\.com\/.*r1_f_sig\.png/);
  assert.equal(d.field_values.f_date.value, "2026-11-17", "date signed is the server's date");
  assert.equal(d.field_values.f_txt.value, "CEO");
  assert.equal(d.field_values.f_chk.value, true);
  assert.equal(d.field_values["pricing:b4:i2"].value, true);
  assert.equal(d.field_values.f_txt.recipient_id, "r1");
  assert.equal(d.recipients[0].status, "signed");
  assert.equal(d.recipients[0].signed_ip, "203.0.113.7");
  assert.equal(d.status, "partially_signed");
  // the company signer's turn: their link goes out now
  assert.equal(d.recipients[1].status, "sent");
  assert.equal(h.emails.length, 2);
  assert.equal(h.emails[1].to, "owner@acme.com");
  const t2 = tokenIn(h.emails[1]);
  assert.equal((await sign(h.svc, t1, clientSubmission())).body.code, "signed", "no second signature");
  assert.equal((await getDoc(h.svc, t1)).body.reason, "signed");

  const r2 = await sign(h.svc, t2, { signature: { type: "type", text: "Sam Owner", font: "casual" }, initials: { type: "type", text: "SO" } });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.deepEqual(r2.body, { status: "completed", completed: true });
  d = h.doc();
  assert.equal(d.status, "completed");
  assert.equal(d.completed_at, new Date(NOW + 60000).toISOString());
  assert.deepEqual(d.field_values.f_csig.value, { type: "type", text: "Sam Owner", font: "casual" });
  assert.deepEqual(d.field_values.f_cini.value, { type: "type", text: "SO", font: "flowing" });
  assert.equal(d.final_hash, M.finalHashOf(d, "d1"));
  assert.match(d.final_hash, /^[0-9a-f]{64}$/);
  assert.equal(d.payment_pending, false);
  // completion notices: both recipients (with a link to the signed copy) + the sender (app link)
  const done = h.emails.slice(2);
  assert.deepEqual(done.map((m) => m.to).sort(), ["jane@example.com", "owner@acme.com", "owner@acme.com"]);
  assert.ok(done.every((m) => /complete/i.test(m.subject)));
  assert.ok(done.some((m) => m.text.includes(`${ORIGIN}/account/s1/documents/d1`)));
  const finalLink = tokenIn(done.find((m) => m.to === "jane@example.com"));
  const finalView = await getDoc(h.svc, finalLink);
  assert.equal(finalView.body.document.status, "completed");
  assert.equal(finalView.body.reason, "completed");
  // audit + workflow events + bell
  assert.deepEqual(h.events().map((e) => e.type).sort(), ["completed", "sent", "signed", "signed"]);
  assert.equal(h.events("signed")[0].ip, "203.0.113.7");
  const types = h.emitted.map((e) => e.events[0].type);
  assert.deepEqual(types, ["document_sent", "document_signed", "document_signed", "document_completed"]);
  assert.equal(h.emitted[1].events[0].contactId, "c1");
  assert.equal(h.emitted[2].events[0].payload.role_id, "company");
  const bell = h.all("Notification");
  assert.equal(bell.length, 1);
  assert.equal(bell[0].user_id, "u1");
  assert.equal(bell[0].link, "/account/s1/documents/d1");

  // GET /final: everything, images inlined as data URLs, masked emails, audit trail
  const fin = await http(h.svc, { path: "/final", query: { t: finalLink } });
  assert.equal(fin.status, 200);
  assert.equal(fin.body.values.f_sig, `data:image/png;base64,${PNG.toString("base64")}`);
  assert.deepEqual(fin.body.values.f_csig, { type: "type", text: "Sam Owner", font: "casual" });
  assert.equal(fin.body.document.final_hash, d.final_hash);
  assert.deepEqual(fin.body.recipients.map((r) => r.email), ["j***e@example.com", "o***r@acme.com"]);
  assert.equal(fin.body.recipients[0].ip, "203.0.113.7");
  assert.ok(fin.body.events.some((e) => e.type === "completed"));
  assert.ok(!JSON.stringify(fin.body).includes("token_hash"));
});

test("POST /sign: final step creates the invoice and returns the pay link (payment after signing)", async () => {
  const { h } = await sentDoc({
    signing_order: "parallel",
    blocks: [...draft().blocks.filter((b) => b.field?.role_id !== "company")],
    recipients: [draft().recipients[0]],
    payment: { enabled: true, items: [], currency: "USD", collect: "after_signing", invoice_id: "forged", invoice_token: "forged" },
  });
  assert.equal(h.doc().payment.invoice_token, null, "invoice fields are cleared at send");
  const t = tokenIn(h.emails[0]);
  const r = await sign(h.svc, t, clientSubmission());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.completed, true);
  assert.equal(r.body.payUrl, `${ORIGIN}/pay/invoice/a1b2c3d4e5f6a7b8c9d0e1f2`);
  assert.equal(h.invoices.length, 1);
  const inv = h.invoices[0];
  // Setup 1 x 100 + the optional Extra 2 x 50 the signer picked, plus 10% tax
  assert.equal(inv.draft.total_cents, 22000);
  assert.deepEqual(inv.draft.items.map((i) => [i.name, i.qty, i.unit_cents]), [["Setup", 1, 10000], ["Extra", 2, 5000]]);
  assert.equal(inv.draft.tax_percent, 10);
  assert.deepEqual(inv.customer, { name: "Jane Doe", email: "jane@example.com", phone: "+15550001111", contact_id: "c1" });
  const d = h.doc();
  assert.equal(d.payment.invoice_id, "inv1");
  assert.equal(d.payment.invoice_token, "a1b2c3d4e5f6a7b8c9d0e1f2");
  assert.equal(d.payment_pending, false);
  assert.equal((await getDoc(h.svc, t)).body.payUrl, r.body.payUrl);
  assert.equal((await h.svc.ctx.settlePayment("d1")), r.body.payUrl, "never a second invoice");
  assert.equal(h.invoices.length, 1);
});

test("expired and voided documents can't be signed; voiding kills every link", async () => {
  const { h } = await sentDoc({ expires_at: "2026-11-20T00:00:00.000Z" });
  const t = tokenIn(h.emails[0]);
  h.setClock(Date.parse("2026-11-21T00:00:00Z"));
  const r = await sign(h.svc, t, clientSubmission());
  assert.equal(r.status, 410);
  assert.equal(r.body.code, "expired");
  assert.equal(h.doc().status, "expired");
  assert.equal(h.events("expired").length, 1);
  assert.equal((await getDoc(h.svc, t)).body.reason, "expired");

  const { h: h2 } = await sentDoc();
  const t2 = tokenIn(h2.emails[0]);
  assert.deepEqual(await h2.svc.voidDocument({ accountId: "s1", documentId: "d1", reason: "Wrong price", actor: { uid: "u1" }, notify: true }), { status: "voided", notified: 1 });
  const d = h2.doc();
  assert.equal(d.status, "voided");
  assert.equal(d.void_reason, "Wrong price");
  assert.deepEqual(d.token_hashes, []);
  assert.ok(d.recipients.every((x) => !x.token_hash && !x.prior_token_hashes.length));
  assert.match(h2.emails[1].subject, /was cancelled/);
  for (const res of [await getDoc(h2.svc, t2), await sign(h2.svc, t2, clientSubmission())]) {
    assert.equal(res.status, 404);
    assert.equal(res.body.code, "invalid");
  }
  await assert.rejects(h2.svc.signingLink({ accountId: "s1", documentId: "d1", recipientId: "r1", origin: ORIGIN }), /voided/);
});

test("POST /decline: reason checked, document declined, team notified, signing closed", async () => {
  const { h } = await sentDoc();
  const t = tokenIn(h.emails[0]);
  const long = await http(h.svc, { method: "POST", path: "/decline", body: { t, reason: "x".repeat(501) } });
  assert.equal(long.status, 400);
  const r = await http(h.svc, { method: "POST", path: "/decline", body: { t, reason: "Price is too high" } });
  assert.deepEqual(r.body, { status: "declined" });
  const d = h.doc();
  assert.equal(d.status, "declined");
  assert.equal(d.decline_reason, "Price is too high");
  assert.equal(d.recipients[0].status, "declined");
  assert.equal(h.events("declined")[0].detail.reason, "Price is too high");
  const ev = h.emitted.find((e) => e.events[0].type === "document_declined").events[0];
  assert.equal(ev.payload.decline_reason, "Price is too high");
  assert.equal(ev.contactId, "c1");
  assert.match(h.all("Notification")[0].title, /^Declined/);
  assert.equal((await sign(h.svc, t, clientSubmission())).body.code, "declined");
  assert.equal((await getDoc(h.svc, t)).body.reason, "declined");
});

test("remind and signing links: reminders keep older links working, a copied link replaces them", async () => {
  const { h } = await sentDoc();
  const first = tokenIn(h.emails[0]);
  assert.deepEqual(await h.svc.remind({ accountId: "s1", documentId: "d1", actor: { uid: "u1" } }), { reminded: 1 });
  assert.match(h.emails[1].subject, /^Reminder: Acme Co is waiting for your signature/);
  const second = tokenIn(h.emails[1]);
  assert.notEqual(first, second);
  assert.equal(h.doc().reminder_count, 1);
  assert.equal(h.events("reminder").length, 1);
  assert.equal((await getDoc(h.svc, first)).status, 200, "the first email's link still works");
  assert.equal((await getDoc(h.svc, second)).status, 200);
  await assert.rejects(h.svc.remind({ accountId: "s1", documentId: "d1", recipientId: "r2" }), /nothing to sign right now/);
  const { url } = await h.svc.signingLink({ accountId: "s1", documentId: "d1", recipientId: "r1", origin: "http://localhost:5173" });
  assert.match(url, /^http:\/\/localhost:5173\/sign\/[A-Za-z0-9_-]{43}$/);
  assert.equal((await getDoc(h.svc, first)).status, 404, "rotation invalidates older links");
  assert.equal((await getDoc(h.svc, second)).status, 404);
  assert.equal((await getDoc(h.svc, url.split("/sign/")[1])).status, 200);
});

test("daily sweep: expires overdue documents and sends due automatic reminders (max respected)", async () => {
  const { h } = await sentDoc({ reminders: { enabled: true, every_days: 2, max: 1 } });
  h.put("Document", "old", { ...draft(), status: "sent", sent_at: "2026-11-01T00:00:00.000Z", expires_at: "2026-11-10T00:00:00.000Z", token_hashes: [] });
  h.put("Document", "file", { sub_account_id: "s1", title: "Scan.pdf", status: "sent" });
  let out = await h.svc.sweep({});
  assert.deepEqual([out.expired, out.reminded, out.errors.length], [1, 0, 0]);
  assert.equal(h.get("Document", "old").status, "expired");
  assert.equal(h.get("Document", "file").status, "sent", "contact files are never touched");
  h.tick(2 * M.DAY_MS);
  out = await h.svc.sweep({});
  assert.equal(out.reminded, 1);
  assert.equal(h.doc().reminder_count, 1);
  assert.equal(h.events("reminder")[0].detail.auto, true);
  h.tick(3 * M.DAY_MS);
  out = await h.svc.sweep({});
  assert.equal(out.reminded, 0, "max reminders reached");
});

test("public endpoint rate limits per IP and per link", async () => {
  let calls = 0;
  const limiter = async (bucket) => {
    calls += 1;
    if (bucket === "docpub_sign") { const e = new Error("Too many"); e.code = "resource-exhausted"; throw e; }
  };
  const { h } = await sentDoc({}, { rateLimit: limiter });
  const t = tokenIn(h.emails[0]);
  const r = await sign(h.svc, t, clientSubmission());
  assert.equal(r.status, 429);
  assert.equal(r.body.code, "rate_limited");
  assert.ok(calls >= 2);
});

// ================================================================= workflows
test("engine: document triggers are backend triggers filtered by template and type", () => {
  for (const t of ["document_sent", "document_viewed", "document_signed", "document_completed", "document_declined"]) assert.ok(engine.VALID_TRIGGERS.has(t), t);
  const ev = { type: "document_signed", payload: { template_id: "t1", kind: "contract" } };
  assert.ok(engine.triggerMatches({ type: "document_signed", config: {} }, ev));
  assert.ok(engine.triggerMatches({ type: "document_signed", config: { template_id: "t1", kind: "contract" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "document_signed", config: { template_id: "t2" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "document_signed", config: { kind: "proposal" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "document_completed", config: {} }, ev));
});

test("events go through automation/emit.js (contact, record, own-workflow guard)", async () => {
  const emit = require("../src/automation/emit");
  const seen = [];
  emit.setSink((events, id) => { seen.push({ events, id }); return []; });
  try {
    const h = setup({ doc: { ...draft(), automation_id: "wf9" } });
    const svc = createDocumentsService({
      db: h.db, now: () => NOW, sendEmail: async () => ({}), sendSms: async () => ({}), mergeContext: (a) => loadMergeContext(a), rateLimit: async () => {},
      emit: (e, id) => emit.emitEvents(e, id),
    });
    await svc.send({ accountId: "s1", documentId: "d1", origin: ORIGIN, sender: h.sender });
    assert.equal(seen.length, 1);
    const e = seen[0].events[0];
    assert.deepEqual([e.type, e.subAccountId, e.contactId, e.collection, e.recordId, e.sourceAutomationId], ["document_sent", "s1", "c1", "Document", "d1", "wf9"]);
    assert.equal(seen[0].id, "document_sent_d1");
  } finally {
    emit.setSink(null);
  }
});

function workflowRun(h) {
  const H = {
    failStep: (m, o = {}) => { const e = new Error(m); e.isStepFailure = true; e.retryable = Boolean(o.retryable); throw e; },
    activeTeamMember: async (v) => (v === "u1" ? { id: "u1", email: "owner@acme.com", full_name: "Sam Owner", status: "active" } : null),
    memberName: (p) => p.full_name || p.email,
    loadDoc: async (coll, id) => { const d = h.get(coll, id); return d ? { id, ...d } : null; },
    userCanAccessSubAccount: () => true,
    displayName: (p) => p.full_name || p.email,
    contactName: (c) => `${c.first_name} ${c.last_name}`,
  };
  const run = {
    automation: { id: "wf1", sub_account_id: "s1", owner_uid: "u1" },
    contact: { id: "c1", ...h.get("Contact", "c1") },
    subAccount: { id: "s1", ...h.get("SubAccount", "s1") },
    runId: "run1",
    jumps: 0,
  };
  return { H, run };
}

test("workflow action Send document: dry run, create + send from a template, idempotent retry", async () => {
  const h = setup({ doc: null });
  h.put("DocumentTemplate", "t1", {
    sub_account_id: "s1", name: "NDA for {{contact.first_name}}", kind: "agreement",
    blocks: [{ id: "h", type: "heading", text: "NDA", level: 1 }, field("c_sig", "signature", "client"), field("k_sig", "signature", "company")],
    roles: M.clone(M.DEFAULT_ROLES), settings: { signing_order: "sequential", reminders: { enabled: true, every_days: 2, max: 2 } },
  });
  const saved = docActions.deps.service;
  docActions.deps.service = () => h.svc;
  try {
    assert.equal(actionIndex.handlerFor("send_document").run, docActions.runSendDocument);
    const { H, run } = workflowRun(h);
    const cfg = { template_id: "t1", channel: "email", company_signer: "u1", expires_days: 14 };
    // dry run writes nothing
    const preview = await docActions.previewSendDocument(cfg, run, H);
    assert.equal(preview.outcome, "would_run", preview.detail);
    assert.match(preview.detail, /Would send "NDA for \{\{contact.first_name\}\}" for signature to Jane Doe and Sam Owner by email, expiring in 14 days/);
    assert.equal(h.all("Document").length, 0);
    assert.equal(h.emails.length, 0);
    assert.equal((await docActions.previewSendDocument({ ...cfg, template_id: "gone" }, run, H)).outcome, "would_fail");
    assert.match((await docActions.previewSendDocument({ template_id: "t1" }, run, H)).detail, /Add a recipient for "Company"/);
    assert.match((await docActions.previewSendDocument({ ...cfg, company_signer: "u9" }, run, H)).detail, /no longer has access/);
    assert.match((await docActions.previewSendDocument({ ...cfg, channel: "sms" }, { ...run, contact: { ...run.contact, phone: "" } }, H)).detail, /phone number/);

    const msg = await docActions.runSendDocument(cfg, run, H, {}, { id: "step1" });
    assert.match(msg, /^Document "NDA for Jane" sent for signature to Jane Doe by email, countersigned by Sam Owner\./);
    const docs = h.all("Document");
    assert.equal(docs.length, 1);
    const d = docs[0];
    assert.equal(d.status, "sent");
    assert.equal(d.template_id, "t1");
    assert.equal(d.contact_id, "c1");
    assert.equal(d.automation_id, "wf1");
    assert.equal(d.automation_key, "wf_run1_step1_0");
    assert.equal(d.signing_order, "sequential");
    assert.equal(d.expires_at, new Date(NOW + 14 * M.DAY_MS).toISOString());
    assert.equal(d.signing_origin, "https://nirantarcrm.web.app");
    assert.deepEqual(d.recipients.map((r) => [r.role_id, r.name, r.status]), [["client", "Jane Doe", "sent"], ["company", "Sam Owner", "pending"]]);
    assert.equal(h.emails.length, 1);
    assert.match(h.emails[0].text, /https:\/\/nirantarcrm\.web\.app\/sign\//);
    assert.ok(h.events("created").length === 1 && h.events("sent").length === 1);
    assert.equal(h.emitted[0].events[0].sourceAutomationId, "wf1", "the workflow is not re-triggered by its own document");
    // retried step: no second document
    assert.match(await docActions.runSendDocument(cfg, run, H, {}, { id: "step1" }), /already sent/);
    assert.equal(h.all("Document").length, 1);
    // failures are step failures
    await assert.rejects(docActions.runSendDocument({ ...cfg, template_id: "gone" }, { ...run, runId: "run2" }, H, {}, { id: "step1" }), (e) => e.isStepFailure && /template no longer exists/.test(e.message) && !e.retryable);
    await assert.rejects(docActions.runSendDocument({ template_id: "" }, run, H, {}, { id: "s" }), /choose a template/);
  } finally {
    docActions.deps.service = saved;
  }
});

// ================================================================= delivery outcome (live audit: "Sent" though the email failed)
test("delivery: a refused email is recorded on the recipient as not delivered, with a plain reason; a later reminder that works clears it", async () => {
  let refuse = true;
  const sendEmail = async () => {
    if (!refuse) return { ok: true };
    // What email.js sendEmailInternal throws when the platform's SendGrid account is out of credits.
    const err = new Error("SendGrid: Maximum credits exceeded");
    err.status = 400;
    err.providerUnavailable = true;
    err.keyOwner = "platform";
    err.userMessage = "This email couldn't be sent because the email service isn't available right now. The platform team has been alerted.";
    throw err;
  };
  const { h, out } = await sentDoc({}, { sendEmail });
  assert.equal(out.sent, 0);
  assert.equal(out.failed.length, 1);
  assert.match(out.failed[0].error, /^Email: This email couldn't be sent because the email service isn't available/);
  assert.ok(!/SendGrid|credits/i.test(out.failed[0].error), "the provider's raw answer is not shown");
  const r1 = h.doc().recipients[0];
  assert.equal(r1.status, "sent", "the link is live: the recipient can still be reminded or sent the link another way");
  assert.equal(r1.delivery.status, "failed");
  assert.equal(r1.delivery.kind, "request");
  assert.deepEqual(r1.delivery.channels, { email: "failed" });
  assert.match(r1.delivery.reason, /^Email: This email couldn't be sent/);
  assert.equal(h.doc().recipients[1].delivery, undefined, "only the people who were messaged get an outcome");

  // A reminder while it still fails says so instead of "reminded".
  const again = await h.svc.remind({ accountId: "s1", documentId: "d1", actor: { uid: "u1" } });
  assert.equal(again.reminded, 0);
  assert.equal(again.failed.length, 1);
  assert.equal(h.doc().recipients[0].delivery.kind, "reminder");

  refuse = false;
  assert.deepEqual(await h.svc.remind({ accountId: "s1", documentId: "d1", actor: { uid: "u1" } }), { reminded: 1 });
  const fixed = h.doc().recipients[0].delivery;
  assert.equal(fixed.status, "sent");
  assert.equal(fixed.reason, null);
});

test("delivery: the shared plain-words reasons for email and text failures", () => {
  const { emailFailureReason, smsFailureReason } = require("../src/lib/deliveryReason");
  assert.equal(emailFailureReason(new Error("No SendGrid API key configured. Add one in Email Settings.")), "Email isn't set up for this account yet. Add a sender in Settings > Email Services.");
  assert.equal(emailFailureReason(new Error("Invalid recipient email address: x")), "The email address isn't valid.");
  assert.equal(emailFailureReason(new Error("SendGrid: The from address does not match a verified Sender Identity.")), "The sender address isn't verified with the email service. Verify it in Settings > Email Services.");
  assert.match(emailFailureReason(Object.assign(new Error("SendGrid: Maximum credits exceeded"), { userMessage: "Your SendGrid account refused this email." })), /^Your SendGrid account refused/);
  assert.equal(smsFailureReason(21610), "The person replied STOP, so they can't be texted.");
  assert.equal(smsFailureReason({ details: { code: 30006 } }), "The number is a landline or can't receive texts.");
  assert.equal(smsFailureReason(99999), "The phone carrier couldn't deliver it (error 99999).");
});

// ================================================================= the emails
test("emails: the business's name and logo, dates in its time zone, escaped, links kept as they are", async () => {
  const h = setup({ doc: draft({ expires_at: "2026-11-30T20:00:00.000Z", message: "Two lines\n<b>not bold</b>" }) });
  h.put("SubAccount", "s1", { ...h.get("SubAccount", "s1"), timezone: "Asia/Kolkata" });
  await h.svc.send({ accountId: "s1", documentId: "d1", origin: ORIGIN, sender: h.sender });
  const [m] = h.emails;
  assert.equal(m.senderName, "Acme Co");
  assert.ok(m.html.includes("https://cdn.acme.com/logo.png"));
  assert.ok(m.text.includes("Please sign by 1 Dec 2026."), "20:00 UTC is the next day in India");
  assert.ok(m.html.includes("Two lines<br>&lt;b&gt;not bold&lt;/b&gt;") && m.text.includes("Two lines\n<b>not bold</b>"));
  assert.ok(m.html.split(tokenIn(m)).length > 2, "the button and the copy of the link");
  assert.ok(!/Nirantar/i.test(m.html + m.text));

  // The default sender: no click tracking on a signing link, sent by the workspace, under a category.
  const sent = [];
  const emailPath = require.resolve("../src/email.js");
  const adminPath = require.resolve("../src/lib/admin.js");
  const before = [require.cache[emailPath], require.cache[adminPath]];
  require.cache[emailPath] = { id: emailPath, filename: emailPath, loaded: true, exports: { sendEmailInternal: async (x) => { sent.push(x); } } };
  require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { admin: {}, db: {} } };
  try {
    await require("../src/documents/context").defaultDeps().sendEmail({ accountId: "s1", to: "a@b.test", subject: "S", html: "H", text: "T", senderName: "Acme Co" });
  } finally {
    require.cache[emailPath] = before[0];
    require.cache[adminPath] = before[1];
  }
  assert.deepEqual(sent, [{ to: "a@b.test", subject: "S", html: "H", text: "T", subAccountId: "s1", category: "document", disableTracking: true, senderName: "Acme Co" }]);
});

test("emails: an unsubscribe does not stop a document, Do Not Disturb on all channels does, the signed copy always goes", async () => {
  const { contactRefuses } = require("../src/lib/transactionalEmail");
  assert.deepEqual([{ dnd_settings: { email: true } }, { email_dnd: true }, { dnd_settings: { all: true } }, { dnd: { all: true } }, null].map((c) => contactRefuses(c)), [false, false, true, true, false]);
  assert.equal(contactRefuses({ dnd_settings: { all: true } }, { asked: true }), false);
  for (const [dnd, delivered] of [[{ email: true }, 1], [{ all: true }, 0]]) {
    const h = setup();
    h.put("Contact", "c1", { ...h.get("Contact", "c1"), dnd_settings: dnd });
    const out = await h.svc.send({ accountId: "s1", documentId: "d1", origin: ORIGIN, sender: h.sender });
    assert.equal(h.emails.length, delivered);
    if (!delivered) assert.match(out.failed[0].error, /Do Not Disturb/);
  }
});

test("emails to the team: declined documents through the notification emails, completed ones once, and only while on the team", async () => {
  const { h } = await sentDoc();
  await http(h.svc, { method: "POST", path: "/decline", body: { t: tokenIn(h.emails[0]), reason: "Too expensive" } });
  const queued = () => h.all("NotificationEmail").filter((q) => q.type === "document");
  assert.deepEqual(queued().map((q) => [q.user_id, q.sub_account_id, q.title]), [["u1", "s1", "Declined: Service Agreement for Jane"]]);

  async function complete(user) {
    const x = setup({ doc: draft({ signing_order: "parallel" }) });
    x.put("Users", "u1", { ...x.get("Users", "u1"), ...user });
    await x.svc.send({ accountId: "s1", documentId: "d1", origin: ORIGIN, sender: x.sender });
    const [jane, sam] = [x.emails.find((m) => m.to === "jane@example.com"), x.emails.find((m) => m.to === "owner@acme.com")].map(tokenIn);
    x.emails.length = 0;
    await sign(x.svc, jane, clientSubmission());
    await sign(x.svc, sam, { signature: { type: "type", text: "Sam Owner" }, initials: { type: "type", text: "SO" } });
    return { x, appMails: x.emails.filter((m) => m.text.includes("/account/s1/documents/d1")) };
  }
  const on = await complete({});
  assert.equal(on.appMails.length, 1);
  assert.equal(on.x.all("NotificationEmail").length, 0, "the sender's own email is the only one");
  assert.equal(on.x.all("Notification").length, 1);
  const left = await complete({ assigned_subaccounts: [] });
  assert.equal(left.appMails.length, 0, "no longer on the team");
  const off = await complete({ notifications: { email: false } });
  assert.equal(off.appMails.length, 0, "emails switched off");
  assert.equal(off.x.all("Notification").length, 1, "the bell stays");
});
