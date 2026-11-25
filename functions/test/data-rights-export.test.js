// Workspace export: the Cloud Storage job (dataRights/exportService.js) and the exportAccountData callable.
// Run with: cd functions && node --test test/data-rights-export.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.GCLOUD_PROJECT = "demo-data-rights";
delete process.env.FUNCTION_TARGET;
delete process.env.K_SERVICE;

const { makeDb, makeBucket, readZip, ndjson, DOC_ID, FieldValue } = require("./helpers/memoryDb");
const { createExportService, planSteps } = require("../src/dataRights/exportService");
const { REMOVED } = require("../src/dataRights/scrub");

const T0 = Date.UTC(2026, 10, 19, 10, 0, 0);
const HOUR = 3600000;
const STRIPE_KEY = ["sk", "live", "51HxyzABCDEFGHIJKLMN"].join("_");

function seed() {
  const data = {
    "SubAccount/s1": { name: "Acme Dental", agency_id: "A", owner_uid: "u_owner", settings: { api_key: "live-key", call_recording_mode: "all" } },
    "SubAccount/s2": { name: "Other Co", agency_id: "B" },
    "Users/u_admin": { email: "admin@acme.test", display_name: "Ada Admin", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin" } }, mfa_secret: "JBSWY3DP" },
    "Users/u_other": { email: "o@other.test", role: "sub_account_admin", status: "active", agency_id: "B", assigned_subaccounts: ["s2"] },
    "Appointment/a1": { sub_account_id: "s1", title: "Checkup", manage_token_hash: "deadbeef", manage_nonce: "n1" },
    "PaySettings/s1": { stripe: { access_token: STRIPE_KEY, stripe_user_id: "acct_1" }, currency: "usd" }, // no tenant field: found by id
    "PaySettings/s3": { account_id: "s3", currency: "inr" },
    // the Payments module keys its documents by account_id, not sub_account_id
    "PayInvoice/inv1": { account_id: "s1", number: "INV-0001", total_cents: 12000, public_token: "pub-secret-token", customer_email: "pat@x.test" },
    "PayInvoice/inv9": { account_id: "s2", number: "INV-0009", total_cents: 999 },
    "PayTransaction/tx1": { account_id: "s1", amount_cents: 12000, status: "succeeded" },
    "PayTransaction/tx9": { account_id: "s2", amount_cents: 999, status: "succeeded" },
    "PaySettings/s2": { stripe: { access_token: "other" }, currency: "eur" },
    "BrandSettings/s1": { sub_account_id: "s1", color: "#123456" },
    "ReputationSettings/s1": { sub_account_id: "s2", widget_token: "x" }, // claims another workspace: never exported for s1
    "OpportunityView/v1": { sub_account_id: "s1", shared: true, name: "Team view" },
    "OpportunityView/v2": { sub_account_id: "s1", shared: false, name: "Private view", owner_uid: "u_admin" },
    "ChatSession/cs1": { sub_account_id: "s1", visitor: "v1" },
    "ChatSession/cs1/messages/m1": { sub_account_id: "s1", text: "hello" },
    "ChatSession/cs1/messages/m2": { sub_account_id: "s1", text: "anyone there?" },
    "ChatSession/cs9": { sub_account_id: "s2", visitor: "v9" },
    "ChatSession/cs9/messages/m1": { sub_account_id: "s2", text: "other tenant" },
    "TwilioCredentials/s1": { sub_account_id: "s1", account_sid: "AC1", auth_token: "twilio-secret" },
    "OAuthConnections/u_admin_google": { sub_account_id: "s1", uid: "u_admin", refresh_token: "1//refresh" },
    "SubAccountInvitations/i1": { sub_account_id: "s1", token: "invite-token" },
    "Message/m1": { sub_account_id: "s1", body: `card on file, key ${STRIPE_KEY}`, direction: "inbound" },
    "CallRecording/RE1": { sub_account_id: "s1", legal_hold: true, duration_seconds: 30 },
    "AuditLog/l1": { sub_account_id: "s1", action: "team.invite" },
  };
  for (let i = 0; i < 450; i++) data[`Contact/c${String(i).padStart(4, "0")}`] = { sub_account_id: "s1", first_name: `N${i}`, email: `n${i}@x.test`, note: "x".repeat(200) };
  for (let i = 0; i < 3; i++) data[`Contact/zz_other${i}`] = { sub_account_id: "s2", first_name: "Other tenant" };
  return makeDb(data);
}

function seedBucket(bucket) {
  const put = (name, token) => bucket.objects.set(name, { data: Buffer.from("x"), metadata: { size: "1", contentType: "image/png", updated: "2026-11-01T00:00:00Z", metadata: token ? { firebaseStorageDownloadTokens: token } : {} } });
  put("accounts/s1/media/root/1_logo.png", "tok1");
  put("accounts/s1/contacts/c0001/2_id.pdf", "");
  put("accounts/s2/media/root/9_secret.png", "tok9");
}

function setup({ limits = {}, canSign = true, timerStep = 0 } = {}) {
  const db = seed();
  const bucket = makeBucket({ canSign });
  seedBucket(bucket);
  const clock = { t: T0 };
  let ticks = 0;
  let ids = 0;
  const svc = createExportService({
    db, bucket, docIdField: DOC_ID, clock: () => clock.t, timer: () => (ticks += timerStep), newId: () => `exp${++ids}`, limits,
  });
  const who = { uid: "u_admin", email: "admin@acme.test" };
  const sub = { id: "s1", name: "Acme Dental", agency_id: "A" };
  return { db, bucket, clock, svc, who, sub };
}

async function runToEnd(svc, accountId, id, max = 500) {
  let runs = 0;
  for (;;) {
    const { job } = await svc.run(accountId, id);
    runs += 1;
    if (job.status === "ready" || job.status === "failed") return { job, runs };
    assert.ok(runs < max, "the export never finished");
  }
}

function zipOf(bucket, accountId, id) {
  const names = bucket.names(`exports/${accountId}/${id}/`);
  assert.strictEqual(names.length, 1, `only the zip is left: ${names.join(", ")}`);
  assert.match(names[0], /workspace-export-acme-dental-2026-11-19\.zip$/);
  return readZip(bucket.objects.get(names[0]).data);
}

test("the export contains this workspace and nothing else, with secrets removed", async () => {
  const { svc, bucket, who, sub } = setup();
  const started = await svc.start("s1", who, sub);
  assert.strictEqual(started.created, true);
  assert.strictEqual(started.job.status, "running");
  const { job } = await runToEnd(svc, "s1", started.job.id);
  assert.strictEqual(job.status, "ready");
  assert.strictEqual(job.steps_done, job.steps_total);
  assert.ok(job.size_bytes > 0);
  const files = zipOf(bucket, "s1", started.job.id);

  const contacts = ndjson(files["Contact.ndjson"]);
  assert.strictEqual(contacts.length, 450);
  assert.ok(contacts.every((c) => c.sub_account_id === "s1" && /^c\d{4}$/.test(c.id)));
  assert.strictEqual(new Set(contacts.map((c) => c.id)).size, 450);
  const everything = Object.values(files).map((b) => b.toString("utf8")).join("\n");
  for (const leak of ["Other tenant", "other tenant", "zz_other", "twilio-secret", "1//refresh", "invite-token", "deadbeef", STRIPE_KEY, "live-key", "JBSWY3DP", "9_secret", "tok9"]) {
    assert.ok(!everything.includes(leak), `"${leak}" must not be in the export`);
  }
  for (const name of Object.keys(files)) assert.ok(!/TwilioCredentials|OAuthConnections|SubAccountInvitations|EmailSettings|CalendarConnections/.test(name), name);

  assert.deepStrictEqual(ndjson(files["Appointment.ndjson"]), [{ id: "a1", sub_account_id: "s1", title: "Checkup", manage_token_hash: REMOVED, manage_nonce: REMOVED }]);
  assert.deepStrictEqual(ndjson(files["PaySettings.ndjson"]), [{ id: "s1", stripe: { access_token: REMOVED, stripe_user_id: "acct_1" }, currency: "usd" }]);
  assert.deepStrictEqual(ndjson(files["PayInvoice.ndjson"]), [{ id: "inv1", account_id: "s1", number: "INV-0001", total_cents: 12000, public_token: REMOVED, customer_email: "pat@x.test" }]);
  assert.deepStrictEqual(ndjson(files["PayTransaction.ndjson"]).map((t) => t.id), ["tx1"]);
  assert.deepStrictEqual(ndjson(files["BrandSettings.ndjson"]), [{ id: "s1", sub_account_id: "s1", color: "#123456" }], "found once, not twice");
  assert.strictEqual(files["ReputationSettings.ndjson"], undefined, "a settings doc that claims another workspace is not ours");
  assert.deepStrictEqual(ndjson(files["OpportunityView.ndjson"]).map((v) => v.id), ["v1"], "personal views stay with their owner");
  assert.deepStrictEqual(ndjson(files["ChatSession.messages.ndjson"]), [
    { id: "m1", sub_account_id: "s1", text: "hello", ChatSession_id: "cs1" },
    { id: "m2", sub_account_id: "s1", text: "anyone there?", ChatSession_id: "cs1" },
  ]);
  assert.strictEqual(ndjson(files["Message.ndjson"])[0].body, `card on file, key ${REMOVED}`);
  const ws = ndjson(files["_workspace.ndjson"]);
  assert.deepStrictEqual(ws, [{ id: "s1", name: "Acme Dental", agency_id: "A", owner_uid: "u_owner", settings: { api_key: REMOVED, call_recording_mode: "all" } }]);
  assert.deepStrictEqual(ndjson(files["_team.ndjson"]), [{ uid: "u_admin", name: "Ada Admin", email: "admin@acme.test", role: "sub_account_admin", status: "active" }]);
  const listed = ndjson(files["_files.ndjson"]);
  assert.deepStrictEqual(listed.map((f) => f.path), ["accounts/s1/contacts/c0001/2_id.pdf", "accounts/s1/media/root/1_logo.png"]);
  assert.strictEqual(listed[0].download_url, null);
  assert.match(listed[1].download_url, /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/test-bucket\/o\/accounts%2Fs1%2Fmedia%2Froot%2F1_logo\.png\?alt=media&token=tok1$/);

  const manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  assert.strictEqual(manifest.workspace.id, "s1");
  assert.strictEqual(manifest.records.Contact, 450);
  assert.strictEqual(manifest.records.Company, 0, "empty collections are listed with 0, not left out");
  assert.strictEqual(manifest.records.CallRecording, 1);
  assert.ok(manifest.secrets_removed >= 5);
  assert.ok(manifest.not_included.some((x) => x.what === "TwilioCredentials"));
  assert.ok(manifest.not_included.some((x) => /recording and voicemail audio/.test(x.what)));
  assert.ok(manifest.files.includes("Contact.ndjson") && !manifest.files.includes("manifest.json"));
  assert.match(files["README.txt"].toString("utf8"), /one JSON object per line/);
  assert.deepStrictEqual(Object.keys(manifest.records), planSteps(), "every step is accounted for");
});

test("a settings document keyed by account_id is exported once, and one that names another workspace not at all", async () => {
  const { svc, db, bucket, who, sub } = setup();
  db.store.set("PaySettings/s1", { account_id: "s1", currency: "usd" });
  db.store.set("PaySettings/s2", { account_id: "s1", note: "a stray copy that claims s1" });
  db.store.set("BrandSettings/s1", { sub_account_id: "s2", color: "#000" }); // named after s1, but claims s2
  const { job } = await svc.start("s1", who, sub);
  await runToEnd(svc, "s1", job.id);
  const files = zipOf(bucket, "s1", job.id);
  assert.deepStrictEqual(ndjson(files["PaySettings.ndjson"]).map((d) => d.id), ["s1", "s2"], "both claim s1 by account_id, each once");
  assert.strictEqual(files["BrandSettings.ndjson"], undefined);
});

test("a large collection is split into numbered files and survives being done in many short calls", async () => {
  const { svc, bucket, who, sub } = setup({ limits: { pageSize: 40, partBytes: 20000, runBudgetMs: 60, composeFanIn: 4 }, timerStep: 10 });
  const { job: first } = await svc.start("s1", who, sub);
  const { job, runs } = await runToEnd(svc, "s1", first.id);
  assert.strictEqual(job.status, "ready");
  assert.ok(runs > 5, `took several calls (${runs})`);
  assert.strictEqual(job.records > 450, true);
  const files = zipOf(bucket, "s1", first.id);
  const parts = Object.keys(files).filter((n) => n.startsWith("Contact-")).sort();
  assert.ok(parts.length >= 4, `Contact was split (${parts.length} files)`);
  assert.strictEqual(parts[0], "Contact-0001.ndjson");
  assert.strictEqual(files["Contact.ndjson"], undefined);
  const ids = parts.flatMap((p) => ndjson(files[p]).map((c) => c.id));
  assert.strictEqual(ids.length, 450);
  assert.strictEqual(new Set(ids).size, 450, "no contact twice, none missing");
  assert.deepStrictEqual(ids, [...ids].sort(), "in id order across the files");
  assert.ok(bucket.calls.combine > 1, "composed in more than one step");
  assert.strictEqual(JSON.parse(files["manifest.json"].toString("utf8")).records.Contact, 450);
});

test("a call that dies half-way loses nothing: the next call carries on from the last saved file", async () => {
  const { svc, bucket, who, sub } = setup({ limits: { pageSize: 50, partBytes: 15000 } });
  const { job: first } = await svc.start("s1", who, sub);
  const originalFile = bucket.file.bind(bucket);
  let saves = 0;
  bucket.file = (p) => {
    const f = originalFile(p);
    const save = f.save;
    f.save = async (...a) => { saves += 1; if (saves === 4) throw new Error("storage unavailable"); return save(...a); };
    return f;
  };
  await assert.rejects(svc.run("s1", first.id), /storage unavailable/);
  const mid = await svc.status("s1");
  assert.strictEqual(mid.status, "running");
  const { job } = await runToEnd(svc, "s1", first.id);
  assert.strictEqual(job.status, "ready");
  const files = zipOf(bucket, "s1", first.id);
  const ids = Object.keys(files).filter((n) => n.startsWith("Contact")).sort().flatMap((p) => ndjson(files[p]).map((c) => c.id));
  assert.strictEqual(ids.length, 450);
  assert.strictEqual(new Set(ids).size, 450);
});

test("an interrupted finish (compose) runs again and produces the same zip", async () => {
  const { svc, bucket, who, sub } = setup({ limits: { pageSize: 50, partBytes: 15000, composeFanIn: 3 } });
  const { job: first } = await svc.start("s1", who, sub);
  let combines = 0;
  const combine = bucket.combine;
  bucket.combine = async (...a) => { combines += 1; if (combines === 3) throw new Error("compose failed"); return combine(...a); };
  await assert.rejects(svc.run("s1", first.id), /compose failed/);
  assert.strictEqual((await svc.status("s1")).status, "finalizing");
  const { job } = await runToEnd(svc, "s1", first.id);
  assert.strictEqual(job.status, "ready");
  const files = zipOf(bucket, "s1", first.id);
  assert.strictEqual(Object.keys(files).filter((n) => n.startsWith("Contact")).flatMap((p) => ndjson(files[p])).length, 450);
});

test("a finish that died after removing the pieces completes from the zip it already made, instead of looping", async () => {
  const { svc, db, bucket, who, sub, clock } = setup({ limits: { pageSize: 50, partBytes: 15000, composeFanIn: 3 } });
  const { job: first } = await svc.start("s1", who, sub);
  // The call dies right after the pieces were removed: the job record never learns that the export is ready.
  const original = db.collection;
  db.collection = (name) => {
    const c = original(name);
    if (name !== "AccountExport") return c;
    return {
      ...c,
      doc: (id) => {
        const r = c.doc(id);
        return { ...r, set: async (data, opts) => { if (data.status === "ready") throw new Error("instance died"); return r.set(data, opts); } };
      },
    };
  };
  await assert.rejects(runToEnd(svc, "s1", first.id), /instance died/);
  db.collection = original;
  const key = `AccountExport/${first.id}`;
  assert.strictEqual(db.store.get(key).status, "finalizing");
  assert.deepStrictEqual(bucket.names(`exports/s1/${first.id}/parts/`), [], "the pieces are gone");
  assert.deepStrictEqual(bucket.names(`exports/s1/${first.id}/tmp/`), []);
  // Also without the "composed" mark (a job saved by the previous version): the zip itself says it is done.
  const { composed, ...unmarked } = db.store.get(key);
  assert.strictEqual(composed, true);
  db.store.set(key, unmarked);
  clock.t += 140000; // the dead call's lease runs out
  const combines = bucket.calls.combine;
  const { job } = await svc.run("s1", first.id);
  assert.strictEqual(job.status, "ready");
  assert.strictEqual(bucket.calls.combine, combines, "nothing was composed again");
  const files = zipOf(bucket, "s1", first.id);
  assert.strictEqual(Object.keys(files).filter((n) => n.startsWith("Contact")).flatMap((p) => ndjson(files[p])).length, 450);
});

test("an export that keeps failing with an unexpected error is marked failed after a few tries, not retried forever", async () => {
  const { svc, db, bucket, who, sub } = setup({ limits: { pageSize: 50, partBytes: 15000, composeFanIn: 3, maxFailures: 3 } });
  const { job: first } = await svc.start("s1", who, sub);
  bucket.combine = async () => { throw new Error("compose unavailable"); };
  const thrown = [];
  let job = null;
  for (let i = 0; i < 10 && job?.status !== "failed"; i++) {
    try {
      ({ job } = await svc.run("s1", first.id));
    } catch (e) {
      thrown.push(e.message);
    }
  }
  assert.strictEqual(job.status, "failed");
  assert.match(job.error, /could not be finished\. Start it again/);
  assert.deepStrictEqual(thrown, ["compose unavailable", "compose unavailable"], "retried, then reported as failed");
  assert.strictEqual(db.store.get(`AccountExport/${first.id}`).lease_until, null);
  assert.strictEqual((await svc.run("s1", first.id)).job.status, "failed", "and it stays failed");
  assert.strictEqual((await svc.start("s1", who, sub)).created, true, "a new export can be started");
});

test("one failure in between does not count against a job that then works", async () => {
  const { svc, db, bucket, who, sub } = setup({ limits: { pageSize: 50, partBytes: 15000, composeFanIn: 3, maxFailures: 2 } });
  const { job: first } = await svc.start("s1", who, sub);
  bucket.failNext = { method: "save", error: new Error("storage hiccup") };
  await assert.rejects(svc.run("s1", first.id), /storage hiccup/);
  assert.strictEqual(db.store.get(`AccountExport/${first.id}`).failures, 1);
  await svc.run("s1", first.id).catch(() => {});
  const { job } = await runToEnd(svc, "s1", first.id);
  assert.strictEqual(job.status, "ready");
  assert.strictEqual(db.store.get(`AccountExport/${first.id}`).failures, 0);
});

test("only one call works on an export at a time", async () => {
  const { svc, db, who, sub, clock } = setup();
  const { job } = await svc.start("s1", who, sub);
  const doc = db.store.get(`AccountExport/${job.id}`);
  db.store.set(`AccountExport/${job.id}`, { ...doc, lease_until: new Date(clock.t + 60000).toISOString() });
  const before = db.writes.length;
  const res = await svc.run("s1", job.id);
  assert.strictEqual(res.busy, true);
  assert.strictEqual(res.job.status, "running");
  assert.strictEqual(db.writes.length, before, "a busy call writes nothing");
  clock.t += 140000; // the other call died: its lease runs out
  assert.strictEqual((await svc.run("s1", job.id)).busy, false);
});

test("start returns the export that is already running or ready; a fresh one is limited per day", async () => {
  const { svc, who, sub, clock } = setup({ limits: { perDay: 2 } });
  const a = await svc.start("s1", who, sub);
  const again = await svc.start("s1", who, sub);
  assert.strictEqual(again.created, false);
  assert.strictEqual(again.job.id, a.job.id);
  const whileRunning = await svc.start("s1", who, sub, { fresh: true });
  assert.strictEqual(whileRunning.job.id, a.job.id, "fresh does not start a second export next to a running one");
  await runToEnd(svc, "s1", a.job.id);
  assert.strictEqual((await svc.start("s1", who, sub)).job.id, a.job.id, "a ready export is offered again");
  const b = await svc.start("s1", who, sub, { fresh: true });
  assert.strictEqual(b.created, true);
  assert.notStrictEqual(b.job.id, a.job.id);
  await runToEnd(svc, "s1", b.job.id);
  await assert.rejects(svc.start("s1", who, sub, { fresh: true }), (e) => e.code === "resource-exhausted" && /2 times in the last 24 hours/.test(e.message));
  clock.t += 25 * HOUR;
  assert.strictEqual((await svc.start("s1", who, sub, { fresh: true })).created, true, "allowed again the next day");
  await assert.rejects(svc.start("bad/id", who, sub), (e) => e.code === "invalid-argument");
});

test("an export of another workspace cannot be run, read or downloaded", async () => {
  const { svc, who, sub } = setup();
  const { job } = await svc.start("s1", who, sub);
  await runToEnd(svc, "s1", job.id);
  for (const call of [() => svc.run("s2", job.id), () => svc.download("s2", job.id), () => svc.run("s1", "nope"), () => svc.download("s1", "../x")]) {
    await assert.rejects(call(), (e) => ["not-found", "invalid-argument"].includes(e.code) && e.message === "That export was not found.");
  }
  assert.strictEqual(await svc.status("s2"), null);
});

test("download: a signed link for 15 minutes; a rotating token link when signing is not allowed; nothing after 24 hours", async () => {
  const signed = setup();
  const s = await signed.svc.start("s1", signed.who, signed.sub);
  await assert.rejects(signed.svc.download("s1", s.job.id), (e) => e.code === "failed-precondition" && /not ready/.test(e.message));
  await runToEnd(signed.svc, "s1", s.job.id);
  const link = await signed.svc.download("s1", s.job.id);
  assert.match(link.url, /^https:\/\/storage\.example\/signed\//);
  assert.strictEqual(link.link, "signed");
  assert.strictEqual(Date.parse(link.expires_at), T0 + 15 * 60000);
  assert.strictEqual(link.file_name, "workspace-export-acme-dental-2026-11-19.zip");
  assert.strictEqual(signed.bucket.calls.signed[0].version, "v4");
  assert.strictEqual(signed.bucket.calls.signed[0].action, "read");
  signed.clock.t = T0 + 24 * HOUR - 60000;
  assert.strictEqual(Date.parse((await signed.svc.download("s1", s.job.id)).expires_at), T0 + 24 * HOUR, "never past the life of the file");
  signed.clock.t = T0 + 24 * HOUR;
  await assert.rejects(signed.svc.download("s1", s.job.id), (e) => e.code === "failed-precondition" && /expired/.test(e.message));
  await assert.rejects(signed.svc.run("s1", s.job.id), /expired/);
  assert.strictEqual((await signed.svc.status("s1")).status, "expired");

  const unsigned = setup({ canSign: false });
  const u = await unsigned.svc.start("s1", unsigned.who, unsigned.sub);
  await runToEnd(unsigned.svc, "s1", u.job.id);
  const l1 = await unsigned.svc.download("s1", u.job.id);
  const l2 = await unsigned.svc.download("s1", u.job.id);
  assert.strictEqual(l1.link, "token");
  assert.match(l1.url, /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/test-bucket\/o\/exports%2Fs1%2F.+\.zip\?alt=media&token=[0-9a-f-]{36}$/);
  assert.notStrictEqual(l1.url, l2.url, "each link replaces the one before");
  const zipName = unsigned.bucket.names("exports/s1/")[0];
  assert.ok(l2.url.endsWith(unsigned.bucket.objects.get(zipName).metadata.metadata.firebaseStorageDownloadTokens));
});

test("cleanup deletes the files after 24 hours and the record 30 days later", async () => {
  const { svc, db, bucket, who, sub, clock } = setup();
  const done = await svc.start("s1", who, sub);
  await runToEnd(svc, "s1", done.job.id);
  const abandoned = await svc.start("s1", who, sub, { fresh: true });
  await svc.run("s1", abandoned.job.id).catch(() => {});
  assert.deepStrictEqual(await svc.cleanup(), { files_deleted: 0, records_deleted: 0, failed: 0 }, "nothing is due yet");
  assert.ok(bucket.names("exports/").length >= 1);
  clock.t = T0 + 24 * HOUR + 1;
  assert.deepStrictEqual(await svc.cleanup(), { files_deleted: 2, records_deleted: 0, failed: 0 });
  assert.deepStrictEqual(bucket.names("exports/"), []);
  assert.strictEqual(bucket.names("accounts/").length, 3, "uploaded files are not touched");
  assert.strictEqual(db.store.get(`AccountExport/${done.job.id}`).status, "expired");
  assert.strictEqual(db.store.get(`AccountExport/${done.job.id}`).file, null);
  assert.deepStrictEqual(await svc.cleanup(), { files_deleted: 0, records_deleted: 0, failed: 0 });
  clock.t += 30 * 24 * HOUR + 1;
  assert.deepStrictEqual(await svc.cleanup(), { files_deleted: 0, records_deleted: 2, failed: 0 });
  assert.deepStrictEqual(db.ids("AccountExport"), []);
});

test("a workspace too large for one archive fails with a clear message instead of looping", async () => {
  const { svc, who, sub } = setup({ limits: { pageSize: 20, partBytes: 2000, maxParts: 5 } });
  const { job } = await svc.start("s1", who, sub);
  const res = await runToEnd(svc, "s1", job.id);
  assert.strictEqual(res.job.status, "failed");
  assert.match(res.job.error, /too large to export in one file/);
});

// ---------------------------------------------------------------- the callable ----
const cdb = seed();
Object.entries({
  "Users/u_staff": { email: "staff@acme.test", role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] },
  "Users/u_viewer": { email: "viewer@acme.test", role: "viewer", status: "active", agency_id: "A", assigned_subaccounts: ["s1"] },
  // an admin elsewhere, only staff here: the role in THIS workspace decides
  "Users/u_admin_elsewhere": { email: "e@acme.test", role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["s1", "s3"], subaccount_access: { s1: { role: "staff" }, s3: { role: "sub_account_admin" } } },
  "Users/u_disabled_here": { email: "d@acme.test", role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin", status: "suspended" } } },
  "Users/u_suspended": { email: "s@acme.test", role: "sub_account_admin", status: "suspended", agency_id: "A", assigned_subaccounts: ["s1"] },
  "Users/u_pending": { email: "p@acme.test", role: "sub_account_admin", status: "pending", agency_id: "A", assigned_subaccounts: ["s1"] },
  "Users/u_owner_a": { email: "owner@a.test", role: "agency_owner", status: "active", agency_id: "A" },
  "Users/u_owner_b": { email: "owner@b.test", role: "agency_owner", status: "active", agency_id: "B" },
  "Users/u_platform": { email: "root@platform.test", role: "platform_admin", status: "active" },
  "SubAccount/s3": { name: "Third", agency_id: "A" },
}).forEach(([k, v]) => cdb.store.set(k, v));
const cbucket = makeBucket();
const stub = (abs, exports) => { require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; };
stub(require.resolve(path.join(__dirname, "../src/lib/admin")), { db: cdb, admin: { storage: () => ({ bucket: () => cbucket }), auth: () => ({}) } });
stub(require.resolve("firebase-admin/firestore"), { FieldValue, FieldPath: { documentId: () => DOC_ID } });
const exportMail = { sent: [], error: null };
stub(require.resolve(path.join(__dirname, "../src/email")), { sendEmailInternal: async (m) => { if (exportMail.error) throw exportMail.error; exportMail.sent.push(m); } });
const { exportAccountData, accountExportCleanup, mailReady } = require("../src/accountExport");
const call = (uid, data) => exportAccountData.run({ auth: uid ? { uid, token: { email: cdb.store.get(`Users/${uid}`)?.email } } : null, data });
const audits = () => [...cdb.store.entries()].filter(([k]) => k.startsWith("AuditLog/auto")).map(([, v]) => v);

test("callable: only admins of that workspace may export it", async () => {
  await assert.rejects(call(null, { accountId: "s1", action: "start" }), (e) => e.code === "unauthenticated");
  for (const uid of ["u_staff", "u_viewer", "u_admin_elsewhere", "u_disabled_here", "u_suspended", "u_pending", "u_owner_b", "u_other"]) {
    for (const action of ["start", "status", "run", "download"]) {
      await assert.rejects(call(uid, { accountId: "s1", action, exportId: "x" }), (e) => e.code === "permission-denied", `${uid} ${action}`);
    }
  }
  await assert.rejects(call("u_admin", { accountId: "s2", action: "start" }), (e) => e.code === "permission-denied");
  await assert.rejects(call("u_admin", { accountId: "agency_default", action: "start" }), (e) => e.code === "invalid-argument");
  await assert.rejects(call("u_platform", { accountId: "missing", action: "start" }), (e) => e.code === "not-found");
  assert.deepStrictEqual(cdb.ids("AccountExport"), [], "nothing was started");
  assert.strictEqual(audits().length, 0);
});

test("callable: the old page (no action) is told to reload, and never gets documents", async () => {
  await assert.rejects(call("u_admin", { accountId: "s1" }), (e) => e.code === "failed-precondition" && /Reload this page/.test(e.message));
  await assert.rejects(call("u_admin", { accountId: "s1", collection: "Contact" }), (e) => e.code === "failed-precondition");
  await assert.rejects(call("u_admin", { accountId: "s1", action: "dump" }), (e) => e.code === "invalid-argument");
});

test("callable: start, run and download work for a scoped admin and are audited", async () => {
  const started = await call("u_admin", { accountId: "s1", action: "start" });
  assert.strictEqual(started.created, true);
  assert.strictEqual(started.job.requested_by_email, "admin@acme.test");
  assert.strictEqual((await call("u_owner_a", { accountId: "s1", action: "start" })).job.id, started.job.id, "the agency owner sees the same export");
  let job = started.job;
  for (let i = 0; i < 50 && job.status !== "ready"; i++) job = (await call("u_admin", { accountId: "s1", action: "run", exportId: job.id })).job;
  assert.strictEqual(job.status, "ready");
  await call("u_admin", { accountId: "s1", action: "run", exportId: job.id });
  assert.strictEqual(exportMail.sent.length, 1, "whoever asked for it is emailed once");
  const [ready] = exportMail.sent;
  assert.deepStrictEqual([ready.to, ready.platformSender, ready.subAccountId, ready.disableTracking, ready.category], ["admin@acme.test", true, undefined, true, "account_export"]);
  assert.ok(ready.text.includes("/account/s1/settings-account?tab=data") && !/firebasestorage|X-Goog|token=/i.test(ready.text + ready.html), "never a download link");
  assert.strictEqual(await mailReady(job.id, "s3"), false, "another workspace's export is not found");
  assert.strictEqual((await call("u_admin", { accountId: "s1", action: "status" })).job.status, "ready");
  await assert.rejects(call("u_owner_a", { accountId: "s3", action: "download", exportId: job.id }), (e) => e.code === "not-found", "an id from another workspace is not found");
  const link = await call("u_admin", { accountId: "s1", action: "download", exportId: job.id });
  assert.deepStrictEqual(Object.keys(link).sort(), ["expires_at", "file_name", "size_bytes", "url"]);
  const log = audits();
  assert.deepStrictEqual(log.map((a) => a.action), ["subaccount.data_export_started", "subaccount.data_export_downloaded"]);
  assert.ok(log.every((a) => a.sub_account_id === "s1" && a.agency_id === "A" && a.actor_uid === "u_admin" && a.actor_email === "admin@acme.test"));
  assert.strictEqual(log[0].metadata.export_id, job.id);
  assert.ok(!JSON.stringify(started).includes("exports/"), "storage paths never reach the browser");
});

test("callable: the scheduled cleanup is a scheduled function", () => {
  assert.ok(accountExportCleanup.__endpoint.scheduleTrigger);
  assert.strictEqual(exportAccountData.__endpoint.timeoutSeconds, 120);
});
