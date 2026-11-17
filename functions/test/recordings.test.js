// Run with: cd functions && node --test test/recordings.test.js
// Covers call-recording control, the Twilio status webhook (incl. signature),
// the authenticated audio proxy, delete, voicemail and the retention sweep,
// using an in-memory Firestore and a fake Twilio client (no network).
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { Writable } = require("node:stream");

process.env.GCLOUD_PROJECT = "nirantarcrm";

// ---------------------------------------------------------------- Firestore
const store = {};
const col = (n) => (store[n] = store[n] || {});
const getPath = (obj, p) => p.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
const snapOf = (name, id) => {
  const data = col(name)[id];
  return {
    id,
    exists: data !== undefined,
    data: () => (data === undefined ? undefined : JSON.parse(JSON.stringify(data))),
    ref: refOf(name, id),
  };
};
function refOf(name, id) {
  return {
    id,
    get: async () => snapOf(name, id),
    set: async (data, opts) => {
      col(name)[id] = opts?.merge ? { ...(col(name)[id] || {}), ...data } : { ...data };
    },
    update: async (data) => {
      if (col(name)[id] === undefined) {
        const e = new Error("NOT_FOUND: no document to update");
        e.code = 5;
        throw e;
      }
      Object.assign(col(name)[id], data);
    },
    delete: async () => {
      delete col(name)[id];
    },
  };
}
function query(name, filters = [], lim = Infinity) {
  return {
    where: (field, op, value) => query(name, [...filters, { field, op, value }], lim),
    limit: (n) => query(name, filters, n),
    get: async () => {
      const docs = Object.keys(col(name))
        .filter((id) =>
          filters.every(({ field, op, value }) => {
            const v = getPath(col(name)[id], field);
            if (op === "==") return v === value;
            if (op === ">") return v !== undefined && v > value;
            if (op === "<") return v !== undefined && v < value;
            throw new Error("op not supported in stub: " + op);
          })
        )
        .slice(0, lim)
        .map((id) => snapOf(name, id));
      return { empty: docs.length === 0, docs };
    },
  };
}
const fakeDb = {
  collection: (name) => ({
    doc: (id) => refOf(name, id),
    add: async (data) => {
      const id = "auto_" + Math.random().toString(36).slice(2);
      col(name)[id] = { ...data };
      return { id };
    },
    ...query(name),
  }),
  runTransaction: async (fn) =>
    fn({ get: async (ref) => ref.get(), set: (ref, data, opts) => ref.set(data, opts) }),
};
let verifyIdToken = async () => {
  throw new Error("no token");
};
const adminPath = require.resolve(path.join(__dirname, "../src/lib/admin"));
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: { db: fakeDb, admin: { auth: () => ({ verifyIdToken: (t) => verifyIdToken(t) }) } },
};

// ------------------------------------------------------------ fake Twilio
const realTwilio = require("twilio");
const tw = { calls: {}, removed: [], updates: [], created: [], removeError: null };
const fakeClient = {
  calls: (callSid) => {
    const recordings = (recSid) => ({
      update: async (params) => {
        tw.updates.push({ callSid, recSid, params });
        const r = (tw.calls[callSid] || []).find((x) => x.sid === recSid);
        if (r) r.status = params.status === "in-progress" ? "in-progress" : params.status;
        return r;
      },
    });
    recordings.list = async () => tw.calls[callSid] || [];
    recordings.create = async (params) => {
      const sid = "RE" + String(tw.created.length + 1).padStart(32, "a");
      tw.created.push({ callSid, params, sid });
      (tw.calls[callSid] = tw.calls[callSid] || []).push({ sid, status: "in-progress" });
      return { sid };
    };
    return { recordings };
  },
  recordings: (sid) => ({
    remove: async () => {
      if (tw.removeError) throw tw.removeError;
      tw.removed.push(sid);
      return true;
    },
  }),
};
const fakeTwilio = Object.assign((...args) => fakeClient, realTwilio);
const twilioPath = require.resolve("twilio");
require.cache[twilioPath] = { id: twilioPath, filename: twilioPath, loaded: true, exports: fakeTwilio };

const rec = require("../src/lib/callRecording");
const recordings = require("../src/recordings");
const voice = require("../src/twilioVoice");

const REC1 = "RE" + "1".repeat(32);
const REC2 = "RE" + "2".repeat(32);
const CALL = "CA" + "c".repeat(32);
const TW_ACCOUNT = "AC" + "0".repeat(32);

test.beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(tw, { calls: {}, removed: [], updates: [], created: [], removeError: null });
  store.Users = {
    owner: { role: "agency_owner", status: "active", agency_id: "A", email: "o@x.com" },
    admin1: { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["a1"] },
    staffNo: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], permissions: { calling: { make_calls: true, recordings: false } } },
    staffYes: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], permissions: { calling: { make_calls: true, recordings: true } } },
    staffNoCall: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], permissions: { calling: { make_calls: false } } },
    viewer: { role: "viewer", status: "active", agency_id: "A", assigned_subaccounts: ["a1"] },
    otherOwner: { role: "agency_owner", status: "active", agency_id: "B" },
  };
  store.SubAccount = { a1: { agency_id: "A", settings: {} }, a2: { agency_id: "A" }, b1: { agency_id: "B" } };
  store.TwilioCredentials = {
    c1: { sub_account_id: "a1", account_sid: TW_ACCOUNT, auth_token: "secret-token" },
    c2: { sub_account_id: "b1", account_sid: "AC" + "9".repeat(32), auth_token: "other-token" },
  };
  store.Activity = {
    [`call_${CALL}`]: {
      type: "call", sub_account_id: "a1", direction: "outbound",
      from_number: "+15550001111", to_number: "+15552223333",
      contact_id: "ct1", contact_name: "Jane Doe",
    },
  };
});

// ----------------------------------------------------------------- settings
test("settings normalise safely and default to OFF with notice ON", () => {
  assert.deepStrictEqual(rec.normalizeRecordingSettings(undefined), {
    mode: "off", notice: true, noticeText: rec.DEFAULT_NOTICE_TEXT, retentionDays: 0,
  });
  const s = rec.normalizeRecordingSettings({
    call_recording_mode: "all", call_recording_notice: false,
    call_recording_notice_text: "  Hi   there ", call_recording_retention_days: "90.7",
  });
  assert.strictEqual(s.mode, "all");
  assert.strictEqual(s.notice, false);
  assert.strictEqual(s.noticeText, "Hi there");
  assert.strictEqual(s.retentionDays, 90);
  assert.strictEqual(rec.normalizeRecordingSettings({ call_recording_mode: "bogus" }).mode, "off");
  assert.strictEqual(rec.normalizeRecordingSettings({ call_recording_retention_days: -5 }).retentionDays, 0);
  assert.strictEqual(rec.normalizeRecordingSettings({ call_recording_retention_days: 99999 }).retentionDays, 3650);
});

test("shouldAutoRecord follows the mode and direction", () => {
  const s = (mode) => ({ mode });
  assert.strictEqual(rec.shouldAutoRecord(s("off"), "outbound"), false);
  assert.strictEqual(rec.shouldAutoRecord(s("all"), "inbound"), true);
  assert.strictEqual(rec.shouldAutoRecord(s("all"), "outbound"), true);
  assert.strictEqual(rec.shouldAutoRecord(s("inbound"), "outbound"), false);
  assert.strictEqual(rec.shouldAutoRecord(s("outbound"), "outbound"), true);
});

test("permissions: staff need an explicit grant to listen; only admins delete", () => {
  const P = (o) => o;
  assert.ok(rec.canAccessRecordings(P({ role: "agency_owner" })));
  assert.ok(rec.canAccessRecordings(P({ role: "sub_account_admin" })));
  assert.ok(!rec.canAccessRecordings(P({ role: "staff" })));
  assert.ok(!rec.canAccessRecordings(P({ role: "staff", permissions: { calling: { recordings: false } } })));
  assert.ok(rec.canAccessRecordings(P({ role: "staff", permissions: { calling: { recordings: true } } })));
  assert.ok(!rec.canAccessRecordings(P({ role: "viewer", permissions: { calling: { recordings: true } } })));
  assert.ok(rec.canDeleteRecordings(P({ role: "platform_admin" })));
  assert.ok(!rec.canDeleteRecordings(P({ role: "staff", permissions: { calling: { recordings: true } } })));
  assert.ok(!rec.canControlRecording(P({ role: "viewer" })));
  assert.ok(!rec.canControlRecording(P({ role: "staff", permissions: { calling: { make_calls: false } } })));
  assert.ok(rec.canControlRecording(P({ role: "staff" })));
});

test("permissions: the recording's sub-account grant (what My Staff writes) wins over the account-wide one", () => {
  const scoped = (perm, role = "staff", global = undefined) => ({
    role: "staff", ...(global ? { permissions: global } : {}),
    subaccount_access: { s1: { role, ...(perm === undefined ? {} : { permissions: { calling: { recordings: perm } } }) } },
  });
  assert.ok(rec.canAccessRecordings(scoped(true), "s1"), "granted in this sub-account");
  assert.ok(!rec.canAccessRecordings(scoped(true), "s2"), "not in another one");
  assert.ok(!rec.canAccessRecordings(scoped(false, "staff", { calling: { recordings: true } }), "s1"), "scoped off beats global on");
  assert.ok(rec.canAccessRecordings(scoped(undefined, "staff", { calling: { recordings: true } }), "s1"), "falls back to the account-wide grant");
  assert.ok(!rec.canAccessRecordings(scoped(true, "viewer"), "s1"), "viewers never");
  assert.ok(rec.canAccessRecordings(scoped(undefined, "sub_account_admin"), "s1"), "admins of that sub-account always");
  assert.ok(!rec.canAccessRecordings({ role: "sub_account_admin", subaccount_access: { s1: { role: "staff" } } }, "s1"), "staff there, whatever the account-wide role");
});

// -------------------------------------------------------- in-call control
const invoke = (uid, data) => voice.invoke.run({ auth: { uid }, data: { accountId: "a1", callSid: CALL, ...data } });

test("start -> pause -> resume -> stop drives Twilio and the CallRecording doc", async () => {
  let r = await invoke("staffYes", { action: "getRecordingState" });
  assert.deepStrictEqual([r.data.state, r.data.recordingSid], ["idle", null]);

  r = await invoke("staffYes", { action: "startRecording" });
  assert.strictEqual(r.data.success, true);
  assert.strictEqual(r.data.state, "recording");
  assert.strictEqual(tw.created.length, 1);
  const p = tw.created[0].params;
  assert.strictEqual(p.recordingChannels, "dual");
  assert.strictEqual(p.recordingTrack, "both");
  assert.strictEqual(
    p.recordingStatusCallback,
    "https://us-central1-nirantarcrm.cloudfunctions.net/recordingStatus?accountId=a1&trigger=manual"
  );
  const sid = r.data.recordingSid;
  const doc = store.CallRecording[sid];
  assert.strictEqual(doc.call_sid, CALL);
  assert.strictEqual(doc.sub_account_id, "a1");
  assert.strictEqual(doc.trigger, "manual");
  assert.strictEqual(doc.contact_name, "Jane Doe"); // hydrated from the call's Activity
  assert.strictEqual(doc.direction, "outbound");
  assert.strictEqual(doc.started_by_uid, "staffYes");
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, true);

  // pressing Record twice never starts a second recording
  r = await invoke("staffYes", { action: "startRecording" });
  assert.strictEqual(r.data.alreadyRecording, true);
  assert.strictEqual(tw.created.length, 1);

  r = await invoke("staffYes", { action: "pauseRecording" });
  assert.strictEqual(r.data.state, "paused");
  assert.strictEqual(tw.updates.at(-1).params.status, "paused");
  r = await invoke("staffYes", { action: "pauseRecording" }); // idempotent
  assert.strictEqual(r.data.state, "paused");

  r = await invoke("staffYes", { action: "resumeRecording" });
  assert.strictEqual(r.data.state, "recording");
  assert.strictEqual(tw.updates.at(-1).params.status, "in-progress");

  r = await invoke("staffYes", { action: "stopRecording" });
  assert.strictEqual(r.data.state, "idle");
  assert.strictEqual(tw.updates.at(-1).params.status, "stopped");
  assert.strictEqual(store.CallRecording[sid].status, "processing");
});

test("stop/pause with nothing recording is a clear error, not a crash", async () => {
  // invoke re-throws HttpsErrors, so the browser sees a rejected callable with this message
  await assert.rejects(
    invoke("staffYes", { action: "stopRecording" }),
    (e) => e.code === "failed-precondition" && /not being recorded/i.test(e.message)
  );
  await assert.rejects(invoke("staffYes", { action: "pauseRecording" }), (e) => e.code === "failed-precondition");
});

test("viewers and staff without calling permission cannot record", async () => {
  await assert.rejects(invoke("viewer", { action: "startRecording" }), (e) => e.code === "permission-denied");
  await assert.rejects(invoke("staffNoCall", { action: "startRecording" }), (e) => e.code === "permission-denied");
  assert.strictEqual(tw.created.length, 0);
});

test("cannot record another agency's call, or a sub-account you can't access", async () => {
  store.Activity[`call_${CALL}`].sub_account_id = "b1"; // belongs to agency B
  await assert.rejects(invoke("staffYes", { action: "startRecording" }), (e) => e.code === "permission-denied");
  store.Activity[`call_${CALL}`].sub_account_id = "a2"; // same agency, shared Twilio account: allowed
  const r = await invoke("staffYes", { action: "startRecording" });
  assert.strictEqual(r.data.success, true);
  await assert.rejects(
    voice.invoke.run({ auth: { uid: "otherOwner" }, data: { accountId: "a1", callSid: CALL, action: "startRecording" } }),
    (e) => e.code === "permission-denied"
  );
});

// ------------------------------------------------------ status webhook
function mockRes() {
  const out = { statusCode: 200, headers: {}, body: "" };
  return {
    out,
    status(c) { out.statusCode = c; return this; },
    set(k, v) { out.headers[k.toLowerCase()] = v; return this; },
    type(t) { out.headers["content-type"] = t; return this; },
    send(b) { out.body = b; return this; },
    json(b) { out.body = JSON.stringify(b); return this; },
    end() { return this; },
    get headersSent() { return false; },
  };
}
function twilioReq({ url, query, body, authToken = "secret-token", sign = true }) {
  const headers = { host: "us-central1-nirantarcrm.cloudfunctions.net" };
  if (sign) headers["x-twilio-signature"] = realTwilio.getExpectedTwilioSignature(authToken, url, body);
  return {
    method: "POST", body, query, headers,
    originalUrl: "/?" + new URLSearchParams(query).toString(), // Cloud Run strips the function name
    url: "/?" + new URLSearchParams(query).toString(), baseUrl: "", path: "/",
    get: (h) => headers[h.toLowerCase()],
  };
}

test("recordingStatus: signed callback creates the recording and links the call", async () => {
  const query = { accountId: "a1", trigger: "auto" };
  const body = {
    AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "completed",
    RecordingDuration: "42", RecordingChannels: "2", RecordingSource: "DialVerb",
    RecordingStartTime: "Fri, 02 Oct 2026 10:00:00 +0000",
  };
  const url = "https://us-central1-nirantarcrm.cloudfunctions.net/recordingStatus?accountId=a1&trigger=auto";
  const res = mockRes();
  await recordings.recordingStatus(twilioReq({ url, query, body }), res);
  assert.strictEqual(res.out.statusCode, 200);
  const d = store.CallRecording[REC1];
  assert.strictEqual(d.status, "completed");
  assert.strictEqual(d.duration_seconds, 42);
  assert.strictEqual(d.channels, 2);
  assert.strictEqual(d.trigger, "auto");
  assert.strictEqual(d.contact_name, "Jane Doe");
  assert.strictEqual(d.created_date, "2026-10-02T10:00:00.000Z");
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, true);

  // Twilio retries are harmless
  await recordings.recordingStatus(twilioReq({ url, query, body }), mockRes());
  assert.strictEqual(Object.keys(store.CallRecording).length, 1);
});

test("recordingStatus: completed callback updates the manual recording, keeping who started it", async () => {
  await invoke("staffYes", { action: "startRecording" });
  const sid = tw.created[0].sid;
  const query = { accountId: "a1", trigger: "manual" };
  const body = { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: sid, RecordingStatus: "completed", RecordingDuration: "7", RecordingSource: "StartCallRecordingAPI" };
  const url = "https://us-central1-nirantarcrm.cloudfunctions.net/recordingStatus?accountId=a1&trigger=manual";
  const res = mockRes();
  await recordings.recordingStatus(twilioReq({ url, query, body }), res);
  assert.strictEqual(res.out.statusCode, 200);
  assert.strictEqual(store.CallRecording[sid].status, "completed");
  assert.strictEqual(store.CallRecording[sid].started_by_uid, "staffYes");
  assert.strictEqual(store.CallRecording[sid].duration_seconds, 7);
});

test("recordingStatus: forged / unsigned / mismatched requests are rejected", async () => {
  const query = { accountId: "a1", trigger: "auto" };
  const body = { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "completed" };
  const url = "https://us-central1-nirantarcrm.cloudfunctions.net/recordingStatus?accountId=a1&trigger=auto";

  let res = mockRes();
  await recordings.recordingStatus(twilioReq({ url, query, body, sign: false }), res);
  assert.strictEqual(res.out.statusCode, 403);

  res = mockRes();
  await recordings.recordingStatus(twilioReq({ url, query, body, authToken: "wrong-token" }), res);
  assert.strictEqual(res.out.statusCode, 403);

  // valid signature for account b1's token but claiming to be sub-account a1
  res = mockRes();
  await recordings.recordingStatus(
    twilioReq({ url, query, body: { ...body, AccountSid: "AC" + "9".repeat(32) }, authToken: "other-token" }), res);
  assert.strictEqual(res.out.statusCode, 403);
  assert.deepStrictEqual(Object.keys(store.CallRecording || {}), []);
});

test("recordingStatus: 'absent' creates nothing", async () => {
  const query = { accountId: "a1", trigger: "auto" };
  const body = { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "absent" };
  const url = "https://us-central1-nirantarcrm.cloudfunctions.net/recordingStatus?accountId=a1&trigger=auto";
  const res = mockRes();
  await recordings.recordingStatus(twilioReq({ url, query, body }), res);
  assert.strictEqual(res.out.statusCode, 200);
  assert.deepStrictEqual(Object.keys(store.CallRecording || {}), []);
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, undefined);
});

test("recordingNotice returns valid TwiML with the sub-account's wording, or the default", async () => {
  let res = mockRes();
  await recordings.recordingNotice({ query: { accountId: "a1" } }, res);
  assert.match(res.out.body, /<Say>This call may be recorded for quality and training purposes\.<\/Say>/);
  store.SubAccount.a1.settings = { call_recording_notice_text: "Heads up: we record calls & save them." };
  res = mockRes();
  await recordings.recordingNotice({ query: { accountId: "a1" } }, res);
  assert.match(res.out.body, /Heads up: we record calls &amp; save them\./);
  res = mockRes();
  await recordings.recordingNotice({ query: {} }, res);
  assert.match(res.out.headers["content-type"], /xml/);
});

// ------------------------------------------------------------ voicemail
test("voicemails are stored as playable recordings", async () => {
  await recordings.saveVoicemailRecording({ accountId: "a1", callSid: CALL, recordingSid: REC2, durationSeconds: 12, from: "+15557778888" });
  const d = store.CallRecording[REC2];
  assert.strictEqual(d.kind, "voicemail");
  assert.strictEqual(d.direction, "inbound");
  assert.strictEqual(d.duration_seconds, 12);
  assert.strictEqual(d.status, "completed");
  assert.strictEqual(await recordings.saveVoicemailRecording({ accountId: "a1", recordingSid: "nope" }), null);
});

// ---------------------------------------------------------- audio proxy
class Sink extends Writable {
  constructor() { super(); this.chunks = []; this.statusCode = 200; this.headers = {}; this.headersSent = false; this.finishedP = new Promise((r) => this.on("finish", r)); }
  _write(c, _e, cb) { this.chunks.push(c); cb(); }
  status(c) { this.statusCode = c; return this; }
  set(k, v) { this.headers[k.toLowerCase()] = v; return this; }
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
  getHeader(k) { return this.headers[k.toLowerCase()]; }
  json(b) { this.body = JSON.stringify(b); this.end(); return this; }
  send(b) { this.body = b; this.end(); return this; }
}
function audioReq(token, recording) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  return { method: "GET", query: { recording }, headers, get: (h) => headers[h.toLowerCase()] };
}
function seedRecording() {
  store.CallRecording = { [REC1]: { recording_sid: REC1, sub_account_id: "a1", call_sid: CALL, status: "completed" } };
}

test("recordingAudio: streams Twilio audio to an authorised user using server-side credentials", async () => {
  seedRecording();
  verifyIdToken = async (t) => ({ uid: t });
  let seen;
  global.fetch = async (url, opts) => {
    seen = { url, opts };
    return new Response(Buffer.from("FAKE-MP3-BYTES"), { status: 200, headers: { "content-type": "audio/mpeg" } });
  };
  const res = new Sink();
  await recordings.recordingAudio(audioReq("staffYes", REC1), res);
  await res.finishedP;
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(Buffer.concat(res.chunks).toString(), "FAKE-MP3-BYTES");
  assert.strictEqual(res.headers["content-type"], "audio/mpeg");
  assert.strictEqual(res.headers["cache-control"], "private, no-store");
  assert.strictEqual(seen.url, `https://api.twilio.com/2010-04-01/Accounts/${TW_ACCOUNT}/Recordings/${REC1}.mp3`);
  assert.strictEqual(seen.opts.headers.Authorization, "Basic " + Buffer.from(`${TW_ACCOUNT}:secret-token`).toString("base64"));
});

test("recordingAudio: 401 without a token, 403 without permission or across agencies, 404 unknown", async () => {
  seedRecording();
  verifyIdToken = async (t) => ({ uid: t });
  global.fetch = async () => { throw new Error("must not reach Twilio"); };
  const run = async (token, sid) => { const r = new Sink(); await recordings.recordingAudio(audioReq(token, sid), r); return r.statusCode; };
  assert.strictEqual(await run(null, REC1), 401);
  verifyIdToken = async () => { throw new Error("bad"); };
  assert.strictEqual(await run("junk", REC1), 401);
  verifyIdToken = async (t) => ({ uid: t });
  assert.strictEqual(await run("staffNo", REC1), 403);   // staff without "Access Call Recordings"
  assert.strictEqual(await run("viewer", REC1), 403);
  assert.strictEqual(await run("otherOwner", REC1), 403); // other agency
  assert.strictEqual(await run("owner", "../etc/passwd"), 400);
  assert.strictEqual(await run("owner", REC2), 404);
});

// --------------------------------------------------------------- delete
const del = (uid, data) => recordings.deleteCallRecording.run({ auth: { uid }, data: { accountId: "a1", ...data } });

test("delete: admin removes audio at Twilio + the record, and clears the call's flag", async () => {
  seedRecording();
  store.Activity[`call_${CALL}`].has_recording = true;
  const r = await del("admin1", { recordingSid: REC1 });
  assert.deepStrictEqual([r.success, r.deleted], [true, 1]);
  assert.deepStrictEqual(tw.removed, [REC1]);
  assert.strictEqual(store.CallRecording[REC1], undefined);
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, false);
});

test("delete: keeps the flag while the call still has another recording", async () => {
  seedRecording();
  store.CallRecording[REC2] = { recording_sid: REC2, sub_account_id: "a1", call_sid: CALL, status: "completed" };
  store.Activity[`call_${CALL}`].has_recording = true;
  await del("owner", { recordingSids: [REC1] });
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, true);
});

test("delete: staff can never delete; other tenants can't reach it; bad ids rejected", async () => {
  seedRecording();
  await assert.rejects(del("staffYes", { recordingSid: REC1 }), (e) => e.code === "permission-denied");
  await assert.rejects(del("otherOwner", { recordingSid: REC1 }), (e) => e.code === "permission-denied");
  await assert.rejects(del("admin1", { recordingSid: "nope" }), (e) => e.code === "invalid-argument");
  await assert.rejects(del("admin1", {}), (e) => e.code === "invalid-argument");
  assert.ok(store.CallRecording[REC1]);
  assert.deepStrictEqual(tw.removed, []);
});

test("delete: a recording from another sub-account can't be deleted through this one", async () => {
  store.CallRecording = { [REC1]: { recording_sid: REC1, sub_account_id: "a2", call_sid: CALL, status: "completed" } };
  await assert.rejects(del("admin1", { recordingSid: REC1 }), (e) => e.code === "permission-denied");
  assert.ok(store.CallRecording[REC1]);
});

test("delete: already gone at Twilio (404) still cleans up; other Twilio errors keep the record", async () => {
  seedRecording();
  tw.removeError = Object.assign(new Error("not found"), { status: 404 });
  let r = await del("admin1", { recordingSid: REC1 });
  assert.strictEqual(r.deleted, 1);
  assert.strictEqual(store.CallRecording[REC1], undefined);

  seedRecording();
  tw.removeError = Object.assign(new Error("Twilio is down"), { status: 500 });
  r = await del("admin1", { recordingSid: REC1 });
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.failed.length, 1);
  assert.ok(store.CallRecording[REC1], "record must stay so the delete can be retried");
});

// ------------------------------------------------------------ retention
test("retention sweep deletes only expired, finished recordings of opted-in sub-accounts", async () => {
  const now = Date.parse("2026-10-01T00:00:00Z");
  const day = 86400000;
  const iso = (daysAgo) => new Date(now - daysAgo * day).toISOString();
  store.SubAccount.a1.settings = { call_recording_retention_days: 30 };
  store.SubAccount.a2.settings = {};                                   // keep forever
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "t" };
  const R = (n) => "RE" + String(n).repeat(32);
  store.CallRecording = {
    [R(1)]: { sub_account_id: "a1", status: "completed", created_date: iso(31) },   // expired -> delete
    [R(2)]: { sub_account_id: "a1", status: "completed", created_date: iso(29) },   // fresh   -> keep
    [R(3)]: { sub_account_id: "a1", status: "in-progress", created_date: iso(40) }, // live    -> keep
    [R(4)]: { sub_account_id: "a2", status: "completed", created_date: iso(400) },  // no policy -> keep
    [R(5)]: { sub_account_id: "a1", status: "completed", created_date: iso(90), kind: "voicemail" }, // expired voicemail -> delete
  };
  const summary = await recordings.runRetentionSweep({ now });
  assert.deepStrictEqual(summary, { accounts: 1, deleted: 2, failed: 0 });
  assert.deepStrictEqual(Object.keys(store.CallRecording).sort(), [R(2), R(3), R(4)].sort());
  assert.deepStrictEqual(tw.removed.sort(), [R(1), R(5)].sort());
});

// ------------------------------------------------- voice webhooks (TwiML)
const webhooks = require("../src/voiceWebhooks");
const HOST = "https://us-central1-nirantarcrm.cloudfunctions.net";

async function callWebhook(fn, name, body, query = {}, token = "secret-token") {
  const qs = new URLSearchParams(query).toString();
  const url = `${HOST}/${name}${qs ? "?" + qs : ""}`;
  const res = mockRes();
  await fn(twilioReq({ url, query, body, authToken: token }), res);
  return res.out;
}
const outboundBody = (extra = {}) => ({
  AccountSid: TW_ACCOUNT, CallSid: CALL, To: "+15552223333", From: "+15550001111", ...extra,
});

test("outbound call, recording OFF: plain <Dial>, no record, no whisper", async () => {
  const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.strictEqual(out.statusCode, 200);
  assert.doesNotMatch(out.body, /record=/);
  assert.doesNotMatch(out.body, /recordingNotice/);
  assert.match(out.body, /<Number>\+15552223333<\/Number>/);
});

test("outbound call, auto-record ON: records both sides and whispers the notice to the callee", async () => {
  store.SubAccount.a1.settings = { call_recording_mode: "outbound" };
  const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.match(out.body, /record="record-from-answer-dual"/);
  assert.match(out.body, /recordingStatusCallback="https:\/\/us-central1-nirantarcrm\.cloudfunctions\.net\/recordingStatus\?accountId=a1&amp;trigger=auto"/);
  assert.match(out.body, /recordingStatusCallbackEvent="in-progress completed absent"/);
  assert.match(out.body, /<Number url="https:\/\/us-central1-nirantarcrm\.cloudfunctions\.net\/recordingNotice\?accountId=a1">\+15552223333<\/Number>/);
});

test("outbound call, auto-record ON with notice disabled: records silently; inbound-only mode doesn't touch outbound", async () => {
  store.SubAccount.a1.settings = { call_recording_mode: "outbound", call_recording_notice: false };
  let out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.match(out.body, /record="record-from-answer-dual"/);
  assert.doesNotMatch(out.body, /recordingNotice/);
  store.SubAccount.a1.settings = { call_recording_mode: "inbound" };
  out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.doesNotMatch(out.body, /record=/);
});

test("outbound: the dialer's accountId picks the sub-account (settings + Activity); spoofing another Twilio account is ignored", async () => {
  // a2 has no creds of its own -> falls back... give it the SAME Twilio account as a1 (shared account)
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "secret-token" };
  store.SubAccount.a2.settings = { call_recording_mode: "all" };
  const other = "CA" + "d".repeat(32);
  let out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: other, accountId: "a2" }));
  assert.match(out.body, /record="record-from-answer-dual"/); // a2's policy applied
  assert.strictEqual(store.Activity[`call_${other}`].sub_account_id, "a2");

  // b1 uses a DIFFERENT Twilio account -> the param must be ignored
  const spoof = "CA" + "e".repeat(32);
  store.SubAccount.b1.settings = { call_recording_mode: "all" };
  out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: spoof, accountId: "b1" }));
  assert.doesNotMatch(out.body, /record=/);
  assert.notStrictEqual(store.Activity[`call_${spoof}`].sub_account_id, "b1");
});

test("inbound call: announcement + record only when the policy says inbound/all", async () => {
  store.TwilioCredentials.c1.assigned_numbers = ["+15550001111"];
  store.Users.staffYes.status = "active";
  const body = { AccountSid: TW_ACCOUNT, CallSid: "CA" + "f".repeat(32), From: "+15559990000", To: "+15550001111" };

  let out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /record=/);
  assert.doesNotMatch(out.body, /<Say>/);

  store.SubAccount.a1.settings = { call_recording_mode: "inbound" };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.match(out.body, /<Say>This call may be recorded for quality and training purposes\.<\/Say><Dial /);
  assert.match(out.body, /record="record-from-answer-dual"/);
  assert.match(out.body, /recordingStatusCallback="[^"]*accountId=a1&amp;trigger=auto"/);

  store.SubAccount.a1.settings = { call_recording_mode: "inbound", call_recording_notice: false };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /<Say>/);
  assert.match(out.body, /record=/);

  store.SubAccount.a1.settings = { call_recording_mode: "outbound" };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /record=/);
});

test("voicemailRecorded: signed request stores a playable voicemail; forged request is rejected", async () => {
  const vmCall = "CA" + "9".repeat(32);
  store.Activity[`call_${vmCall}`] = { type: "call", sub_account_id: "a1", direction: "inbound", from_number: "+15559990000", contact_name: "Sam" };
  const body = { AccountSid: TW_ACCOUNT, CallSid: vmCall, From: "+15559990000", RecordingSid: REC2, RecordingUrl: "https://api.twilio.com/x/" + REC2, RecordingDuration: "14" };
  const query = { accountId: "a1", callSid: vmCall };

  // forged (bad signature)
  let out = await callWebhook(webhooks.voicemailRecorded, "voicemailRecorded", body, query, "wrong-token");
  assert.strictEqual(out.statusCode, 403);
  assert.deepStrictEqual(Object.keys(store.CallRecording || {}), []);
  assert.strictEqual(store.Activity[`call_${vmCall}`].status, undefined);

  // genuine
  out = await callWebhook(webhooks.voicemailRecorded, "voicemailRecorded", body, query);
  assert.strictEqual(out.statusCode, 200);
  const d = store.CallRecording[REC2];
  assert.strictEqual(d.kind, "voicemail");
  assert.strictEqual(d.contact_name, "Sam");
  assert.strictEqual(d.duration_seconds, 14);
  assert.strictEqual(store.Activity[`call_${vmCall}`].has_recording, true);
});

test("inbound ringing follows each person's Call & Voicemail settings", () => {
  const { ringTargets } = require("../src/voiceWebhooks");
  const users = [
    { uid: "a", data: {} }, // defaults: browser only
    { uid: "b", data: { phone_number: "+15550001111", call_settings: { forward_calls_to: ["web_app", "my_phone"] } } },
    { uid: "c", data: { phone_number: "+15550002222", call_settings: { forward_calls_to: ["my_phone"], inbound_number: "+1 (555) 999-0000" } } },
    { uid: "d", data: { call_settings: { forward_calls_to: ["my_phone"] } } }, // no phone on file: falls back to the browser
  ];
  assert.deepStrictEqual(ringTargets(users, "+15551230000"), { clients: ["a", "b", "d"], numbers: ["+15550001111", "+15550002222"] });
  // c's dedicated number rings only c, on c's phone.
  assert.deepStrictEqual(ringTargets(users, "+15559990000"), { clients: [], numbers: ["+15550002222"] });
  // ...unless it is the sub-account's main number, which always rings everyone.
  assert.deepStrictEqual(ringTargets(users, "+15559990000", "+15559990000").clients, ["a", "b", "d"]);
});
