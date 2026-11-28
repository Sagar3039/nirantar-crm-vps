// Run with: cd functions && node --test test/recordings.test.js
// Covers call-recording control, the Twilio status webhook (incl. signature, tenant checks, replays),
// the authenticated audio proxy, settings, delete, voicemail, stuck recordings and the retention sweep,
// using an in-memory Firestore and a fake Twilio client (no network).
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { Writable } = require("node:stream");

process.env.GCLOUD_PROJECT = "nirantarcrm";
delete process.env.FUNCTION_TARGET;
delete process.env.K_SERVICE;

// ---------------------------------------------------------------- Firestore
const store = {};
const col = (n) => (store[n] = store[n] || {});
const getPath = (obj, p) => p.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
const DEL = Symbol("delete");
const DOC_ID = { __docId: true };
const isDocId = (f) => f === "__name__" || (f && typeof f === "object" && f.__docId);
const fieldOf = (name, id, f) => (isDocId(f) ? id : getPath(col(name)[id], f));
const snapOf = (name, id) => {
  const data = col(name)[id];
  return {
    id,
    exists: data !== undefined,
    data: () => (data === undefined ? undefined : JSON.parse(JSON.stringify(data))),
    ref: refOf(name, id),
  };
};
function applyUpdate(target, upd) {
  for (const [k, v] of Object.entries(upd)) {
    const parts = k.split(".");
    let t = target;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!t[parts[i]] || typeof t[parts[i]] !== "object") t[parts[i]] = {};
      t = t[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (v && typeof v === "object" && v[DEL]) delete t[last];
    else t[last] = v;
  }
}
function refOf(name, id) {
  return {
    id,
    get: async () => snapOf(name, id),
    set: async (data, opts) => {
      col(name)[id] = opts?.merge ? { ...(col(name)[id] || {}), ...data } : { ...data };
    },
    create: async (data) => {
      if (col(name)[id] !== undefined) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
      col(name)[id] = { ...data };
    },
    update: async (data) => {
      if (col(name)[id] === undefined) {
        const e = new Error("NOT_FOUND: no document to update");
        e.code = 5;
        throw e;
      }
      applyUpdate(col(name)[id], data);
    },
    delete: async () => {
      delete col(name)[id];
    },
  };
}
const cmp = (a, b) => (a === b ? 0 : a === undefined ? -1 : b === undefined ? 1 : a < b ? -1 : 1);
function query(name, st = { filters: [], lim: Infinity, orders: [], after: null }) {
  const q = (o) => query(name, { ...st, ...o });
  return {
    where: (field, op, value) => q({ filters: [...st.filters, { field, op, value }] }),
    limit: (n) => q({ lim: n }),
    orderBy: (field, dir = "asc") => q({ orders: [...st.orders, { field, dir }] }),
    startAfter: (...values) => q({ after: values }),
    get: async () => {
      let ids = Object.keys(col(name)).filter((id) =>
        st.filters.every(({ field, op, value }) => {
          const v = fieldOf(name, id, field);
          if (op === "==") return v === value;
          if (op === ">") return v !== undefined && v > value;
          if (op === "<") return v !== undefined && v < value;
          if (op === ">=") return v !== undefined && v >= value;
          if (op === "in") return value.includes(v);
          if (op === "array-contains") return Array.isArray(v) && v.includes(value);
          throw new Error("op not supported in stub: " + op);
        })
      );
      const order = (a, b) => {
        for (const o of st.orders) {
          const c = cmp(fieldOf(name, a, o.field), fieldOf(name, b, o.field));
          if (c) return o.dir === "desc" ? -c : c;
        }
        return 0;
      };
      if (st.orders.length) ids.sort(order);
      if (st.after) {
        ids = ids.filter((id) => {
          for (let i = 0; i < st.after.length; i++) {
            const o = st.orders[i];
            const c = cmp(fieldOf(name, id, o.field), st.after[i]);
            if (c) return o.dir === "desc" ? c < 0 : c > 0;
          }
          return false;
        });
      }
      const docs = ids.slice(0, st.lim).map((id) => snapOf(name, id));
      return { empty: docs.length === 0, docs, size: docs.length };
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
  getAll: async (...refs) => Promise.all(refs.map((r) => r.get())),
  runTransaction: async (fn) =>
    fn({ get: async (ref) => ref.get(), set: (ref, data, opts) => ref.set(data, opts) }),
};
let verifyIdToken = async () => {
  throw new Error("no token");
};
const stubModule = (abs, exports) => { require.cache[abs] = { id: abs, filename: abs, loaded: true, exports }; };
stubModule(require.resolve(path.join(__dirname, "../src/lib/admin")), {
  db: fakeDb, admin: { auth: () => ({ verifyIdToken: (t) => verifyIdToken(t) }) },
});
stubModule(require.resolve("firebase-admin/firestore"), {
  FieldValue: { delete: () => ({ [DEL]: true }) },
  FieldPath: { documentId: () => DOC_ID },
});
const hooks = { moduleError: null, recordings: [] };
stubModule(require.resolve(path.join(__dirname, "../src/billing/hooks")), {
  checkModule: async (accountId, mod) => { if (hooks.moduleError && mod === "recordings") throw hooks.moduleError; },
  checkCanSend: async () => {},
  recordCallRecording: async (accountId, x) => { hooks.recordings.push({ accountId, ...x }); },
  recordCall: async () => {},
  callGate: async () => ({ allowed: true, time_limit_s: null }),
});

// ------------------------------------------------------------ fake Twilio
const realTwilio = require("twilio");
const tw = { calls: {}, callInfo: {}, recInfo: {}, removed: [], updates: [], created: [], removeError: null, clientArgs: [], onUpdate: null };
const fakeClient = {
  calls: (callSid) => {
    const recordings = (recSid) => ({
      update: async (params) => {
        tw.updates.push({ callSid, recSid, params });
        if (tw.onUpdate) await tw.onUpdate({ callSid, recSid, params }); // e.g. a status webhook landing meanwhile
        const r = (tw.calls[callSid] || []).find((x) => x.sid === recSid);
        if (r) r.status = params.status === "in-progress" ? "in-progress" : params.status;
        return r;
      },
    });
    recordings.list = async () => tw.calls[callSid] || [];
    recordings.create = async (params) => {
      const sid = "RE" + String(tw.created.length + 1).padStart(32, "a");
      tw.created.push({ callSid, params, sid });
      (tw.calls[callSid] = tw.calls[callSid] || []).push({ sid, status: "in-progress", source: "StartCallRecordingAPI" });
      return { sid };
    };
    const update = async (params) => { (tw.callUpdates = tw.callUpdates || []).push({ callSid, params }); return { sid: callSid }; };
    return { recordings, update, fetch: async () => tw.callInfo[callSid] || { sid: callSid } };
  },
  recordings: (sid) => ({
    remove: async () => {
      if (tw.removeError) throw tw.removeError;
      tw.removed.push(sid);
      return true;
    },
    fetch: async () => {
      const r = tw.recInfo[sid];
      if (r instanceof Error) throw r;
      if (!r) throw Object.assign(new Error("not found"), { status: 404 });
      return r;
    },
  }),
};
fakeClient.calls.list = async () => [];
const fakeTwilio = Object.assign((...args) => { tw.clientArgs.push(args); return fakeClient; }, realTwilio);
stubModule(require.resolve("twilio"), fakeTwilio);

const rec = require("../src/lib/callRecording");
const recordings = require("../src/recordings");
const voice = require("../src/twilioVoice");

const REC1 = "RE" + "1".repeat(32);
const REC2 = "RE" + "2".repeat(32);
const REC3 = "RE" + "3".repeat(32);
const CALL = "CA" + "c".repeat(32);
const TW_ACCOUNT = "AC" + "0".repeat(32);
const OLD_ACCOUNT = "AC" + "7".repeat(32);
const audits = (action) => Object.values(store.AuditLog || {}).filter((a) => !action || a.action === action);

test.beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(tw, { calls: {}, callInfo: {}, recInfo: {}, removed: [], updates: [], created: [], removeError: null, clientArgs: [], onUpdate: null, callUpdates: [] });
  Object.assign(hooks, { moduleError: null, recordings: [] });
  store.Users = {
    owner: { role: "agency_owner", status: "active", agency_id: "A", email: "o@x.com" },
    admin1: { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], email: "admin1@x.com" },
    legacyAdmin: { role: "subaccount_admin", status: "active", agency_id: "A", assigned_subaccounts: ["a1"] },
    adminElsewhere: { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["a1", "a2"], subaccount_access: { a1: { role: "staff" } } },
    staffNo: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], permissions: { calling: { make_calls: true, recordings: false } } },
    staffYes: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], email: "s@x.com", permissions: { calling: { make_calls: true, recordings: true } } },
    staffNoCall: { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], permissions: { calling: { make_calls: false } } },
    viewer: { role: "viewer", status: "active", agency_id: "A", assigned_subaccounts: ["a1"] },
    otherOwner: { role: "agency_owner", status: "active", agency_id: "B" },
  };
  store.SubAccount = { a1: { agency_id: "A", settings: {} }, a2: { agency_id: "A" }, b1: { agency_id: "B" } };
  store.TwilioCredentials = {
    c1: { sub_account_id: "a1", account_sid: TW_ACCOUNT, auth_token: "secret-token", assigned_numbers: ["+15550001111"] },
    c2: { sub_account_id: "b1", account_sid: "AC" + "9".repeat(32), auth_token: "other-token" },
  };
  store.Activity = {
    [`call_${CALL}`]: {
      type: "call", sub_account_id: "a1", direction: "outbound",
      from_number: "+15550001111", to_number: "+15552223333",
      contact_id: "ct1", contact_name: "Jane Doe", recording_notice: true,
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
  assert.ok(rec.canAccessRecordings(P({ role: "agency_owner", agency_id: "A" }), "s1", { agency_id: "A" }));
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

test("permissions: an agency owner is an admin of their OWN agency's recordings only", () => {
  const owner = { role: "agency_owner", agency_id: "A", uid: "o1" };
  assert.ok(rec.canAccessRecordings(owner, "s1", { agency_id: "A" }));
  assert.ok(!rec.canAccessRecordings(owner, "s9", { agency_id: "B" }), "another agency's sub-account");
  assert.ok(!rec.canAccessRecordings({ ...owner, subaccount_access: { s9: { role: "viewer" } } }, "s9", { agency_id: "B" }), "invited there as a viewer");
  assert.ok(rec.canAccessRecordings({ ...owner, subaccount_access: { s9: { role: "staff", permissions: { calling: { recordings: true } } } } }, "s9", { agency_id: "B" }), "granted there like any staff member");
  assert.ok(!rec.canAccessRecordings(owner, "s1", null), "no sub-account at hand: not recognised");
  // The sub-account's stamped owner, never a stored id.
  assert.ok(rec.canAccessRecordings({ role: "viewer", uid: "u7" }, "s1", { agency_id: "A", owner_uid: "u7" }));
  assert.ok(!rec.canAccessRecordings({ role: "viewer", id: "u7" }, "s1", { agency_id: "A", owner_uid: "u7" }));
  // Disabled here: nothing, even with the grant.
  assert.ok(!rec.canAccessRecordings({ role: "staff", subaccount_access: { s1: { role: "staff", status: "suspended", permissions: { calling: { recordings: true } } } } }, "s1", { agency_id: "A" }));
});

test("canControlRecording: admins first, then the role and calling.make_calls inside the sub-account", () => {
  const sub = { agency_id: "A", owner_uid: "own" };
  // A stale account-wide switch from an earlier staff role never blocks an admin.
  assert.ok(rec.canControlRecording({ role: "agency_owner", agency_id: "A", permissions: { calling: { make_calls: false } } }, "s1", sub));
  assert.ok(rec.canControlRecording({ role: "platform_admin", permissions: { calling: { make_calls: false } } }, "s1", sub));
  assert.ok(rec.canControlRecording({ role: "staff", uid: "own", permissions: { calling: { make_calls: false } } }, "s1", sub));
  assert.ok(rec.canControlRecording({ role: "viewer", subaccount_access: { s1: { role: "sub_account_admin" } } }, "s1", sub), "admin there despite a viewer account-wide role");
  // The role inside the sub-account wins.
  assert.ok(!rec.canControlRecording({ role: "staff", subaccount_access: { s1: { role: "viewer" } } }, "s1", sub));
  assert.ok(!rec.canControlRecording({ role: "agency_owner", agency_id: "B", subaccount_access: { s1: { role: "viewer" } } }, "s1", sub), "owner of another agency, viewer here");
  assert.ok(!rec.canControlRecording({ role: "staff", subaccount_access: { s1: { role: "staff", permissions: { calling: { make_calls: false } } } } }, "s1", sub));
  assert.ok(rec.canControlRecording({ role: "staff", permissions: { calling: { make_calls: false } }, subaccount_access: { s1: { role: "staff", permissions: { calling: { make_calls: true } } } } }, "s1", sub));
  assert.ok(!rec.canControlRecording({ role: "staff", subaccount_access: { s1: { role: "staff", status: "suspended" } } }, "s1", sub));
});

test("status only moves forward; phone keys are the last 10 digits", () => {
  assert.strictEqual(rec.nextStatus("completed", "in-progress"), "completed");
  assert.strictEqual(rec.nextStatus("completed", "processing"), "completed");
  assert.strictEqual(rec.nextStatus("absent", "completed"), "absent");
  assert.strictEqual(rec.nextStatus("processing", "in-progress"), "processing");
  assert.strictEqual(rec.nextStatus("processing", "paused"), "processing");
  assert.strictEqual(rec.nextStatus("in-progress", "paused"), "paused");
  assert.strictEqual(rec.nextStatus("paused", "in-progress"), "in-progress");
  assert.strictEqual(rec.nextStatus("paused", "stopped"), "processing");
  assert.strictEqual(rec.nextStatus("processing", "completed"), "completed");
  assert.strictEqual(rec.nextStatus(undefined, "absent"), "absent");
  assert.deepStrictEqual(rec.phoneKeys("+1 (555) 000-1111", "+15552223333", "client:abc1234567", null, "+15552223333"), ["5550001111", "5552223333"]);
  assert.strictEqual(rec.phoneKey("+919876543210"), "9876543210");
  assert.strictEqual(rec.phoneKey("123"), null);
});

// ------------------------------------------------------ settings callable
const saveSettings = (uid, settings, accountId = "a1") =>
  recordings.saveRecordingSettings.run({ auth: { uid }, data: { accountId, settings } });

test("saveRecordingSettings: admins save validated settings, with an audit entry", async () => {
  store.SubAccount.a1.settings = { call_recording_mode: "off", other_setting: "keep" };
  const r = await saveSettings("admin1", { mode: "all", notice: false, noticeText: "  We record. ", retentionDays: 90 });
  assert.strictEqual(r.success, true);
  assert.deepStrictEqual(store.SubAccount.a1.settings, {
    call_recording_mode: "all", call_recording_notice: false, call_recording_notice_text: "We record.",
    call_recording_retention_days: 90, other_setting: "keep",
  });
  assert.deepStrictEqual(r.settings, { mode: "all", notice: false, noticeText: "We record.", retentionDays: 90 });
  const [a] = audits("subaccount.recording_settings_changed");
  assert.strictEqual(a.sub_account_id, "a1");
  assert.strictEqual(a.agency_id, "A");
  assert.strictEqual(a.actor_uid, "admin1");
  assert.strictEqual(a.metadata.before.mode, "off");
  assert.strictEqual(a.metadata.after.mode, "all");
  assert.deepStrictEqual(a.metadata.changed.sort(), ["mode", "notice", "noticeText", "retentionDays"].sort());

  // the agency owner and a legacy "subaccount_admin" may too
  await saveSettings("owner", { mode: "off", notice: true, noticeText: "", retentionDays: 0 });
  await saveSettings("legacyAdmin", { mode: "inbound", notice: true, noticeText: "", retentionDays: 30 });
  assert.strictEqual(store.SubAccount.a1.settings.call_recording_mode, "inbound");
});

test("saveRecordingSettings: staff, viewers, other agencies and bad values are refused", async () => {
  const good = { mode: "all", notice: true, noticeText: "", retentionDays: 30 };
  for (const uid of ["staffYes", "viewer", "otherOwner", "adminElsewhere"]) {
    await assert.rejects(saveSettings(uid, good), (e) => e.code === "permission-denied", uid);
  }
  for (const bad of [
    { ...good, mode: "sometimes" }, { ...good, notice: "yes" }, { ...good, retentionDays: 45 },
    { ...good, retentionDays: -1 }, { ...good, noticeText: "x".repeat(301) }, { ...good, noticeText: 5 }, null,
  ]) {
    await assert.rejects(saveSettings("admin1", bad), (e) => e.code === "invalid-argument", JSON.stringify(bad));
  }
  await assert.rejects(saveSettings("owner", good, "agency_default:A"), (e) => e.code === "invalid-argument");
  assert.deepStrictEqual(store.SubAccount.a1.settings, {});
  assert.strictEqual(audits().length, 0);
});

// -------------------------------------------------------- in-call control
const invoke = (uid, data) => voice.invoke.run({ auth: { uid }, data: { accountId: "a1", callSid: CALL, ...data } });

test("start -> pause -> resume -> stop drives Twilio and the CallRecording doc (with audit trail)", async () => {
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
  assert.deepStrictEqual(doc.phone_keys, ["5550001111", "5552223333"]);
  assert.strictEqual(doc.agent_uid, "staffYes");
  assert.strictEqual(doc.agent_email, "s@x.com");
  assert.strictEqual(doc.recording_notice, true);
  assert.strictEqual(doc.twilio_account_sid, TW_ACCOUNT);
  assert.strictEqual(doc.legal_hold, false);
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, true);

  // pressing Record twice never starts a second recording
  r = await invoke("staffYes", { action: "startRecording" });
  assert.strictEqual(r.data.alreadyRecording, true);
  assert.strictEqual(tw.created.length, 1);

  r = await invoke("staffYes", { action: "pauseRecording" });
  assert.strictEqual(r.data.state, "paused");
  assert.strictEqual(tw.updates.at(-1).params.status, "paused");
  assert.strictEqual(store.CallRecording[sid].status, "paused");
  assert.strictEqual(store.CallRecording[sid].paused_by_uid, "staffYes");
  r = await invoke("staffYes", { action: "pauseRecording" }); // idempotent
  assert.strictEqual(r.data.state, "paused");

  r = await invoke("staffYes", { action: "resumeRecording" });
  assert.strictEqual(r.data.state, "recording");
  assert.strictEqual(tw.updates.at(-1).params.status, "in-progress");
  assert.strictEqual(store.CallRecording[sid].resumed_by_uid, "staffYes");

  r = await invoke("staffYes", { action: "stopRecording" }); // a manual recording: the agent may stop it
  assert.strictEqual(r.data.state, "idle");
  assert.strictEqual(tw.updates.at(-1).params.status, "stopped");
  assert.strictEqual(store.CallRecording[sid].status, "processing");
  assert.strictEqual(store.CallRecording[sid].stopped_by_uid, "staffYes");
  assert.ok(store.CallRecording[sid].stopped_at);

  assert.deepStrictEqual(audits().map((a) => a.action), [
    "subaccount.recording_started", "subaccount.recording_paused", "subaccount.recording_resumed", "subaccount.recording_stopped",
  ]);
  assert.ok(audits().every((a) => a.target_id === sid && a.actor_uid === "staffYes" && a.sub_account_id === "a1"));
});

test("Stop never overwrites a recording Twilio already finished", async () => {
  tw.calls[CALL] = [{ sid: REC1, status: "in-progress", source: "StartCallRecordingAPI" }];
  store.CallRecording = { [REC1]: { recording_sid: REC1, sub_account_id: "a1", call_sid: CALL, status: "completed", trigger: "manual", duration_seconds: 9 } };
  await invoke("staffYes", { action: "stopRecording" });
  assert.strictEqual(store.CallRecording[REC1].status, "completed");
});

test("Stop/pause re-read the status after asking Twilio: a 'completed' webhook landing meanwhile is kept", async () => {
  tw.calls[CALL] = [{ sid: REC1, status: "in-progress", source: "StartCallRecordingAPI" }];
  store.CallRecording = { [REC1]: { recording_sid: REC1, sub_account_id: "a1", call_sid: CALL, status: "in-progress", trigger: "manual" } };
  // recordingStatus finishes the recording while the Stop request is with Twilio
  tw.onUpdate = async () => { store.CallRecording[REC1].status = "completed"; };
  const r = await invoke("staffYes", { action: "stopRecording" });
  assert.strictEqual(r.data.state, "idle");
  assert.strictEqual(store.CallRecording[REC1].status, "completed");
  assert.strictEqual(store.CallRecording[REC1].stopped_by_uid, "staffYes"); // who stopped it is still recorded

  tw.calls[CALL] = [{ sid: REC2, status: "in-progress", source: "StartCallRecordingAPI" }];
  store.CallRecording[REC2] = { recording_sid: REC2, sub_account_id: "a1", call_sid: CALL, status: "in-progress", trigger: "manual" };
  tw.onUpdate = async () => { store.CallRecording[REC2].status = "absent"; };
  await invoke("staffYes", { action: "pauseRecording" });
  assert.strictEqual(store.CallRecording[REC2].status, "absent");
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

test("recording needs the call's OWN sub-account - not another agency, not a sibling sub-account", async () => {
  store.Activity[`call_${CALL}`].sub_account_id = "b1"; // belongs to agency B
  await assert.rejects(invoke("staffYes", { action: "startRecording" }), (e) => e.code === "permission-denied");
  store.Activity[`call_${CALL}`].sub_account_id = "a2"; // same agency, shared Twilio account: still not this account's call
  await assert.rejects(invoke("staffYes", { action: "startRecording" }), (e) => e.code === "permission-denied");
  await assert.rejects(invoke("owner", { action: "getRecordingState" }), (e) => e.code === "permission-denied");
  // ...while hold / hang-up keep working across a shared Twilio account
  const r = await invoke("staffYes", { action: "setCallHold", hold: true });
  assert.strictEqual(r.data.success, true);
  await assert.rejects(
    voice.invoke.run({ auth: { uid: "otherOwner" }, data: { accountId: "a1", callSid: CALL, action: "startRecording" } }),
    (e) => e.code === "permission-denied"
  );
  assert.strictEqual(tw.created.length, 0);
});

test("consent: an account that records with the announcement on can't record a call that didn't hear it", async () => {
  store.SubAccount.a1.settings = { call_recording_mode: "inbound" }; // records calls; announcement on by default
  delete store.Activity[`call_${CALL}`].recording_notice; // a call placed before the announcement existed
  await assert.rejects(
    invoke("staffYes", { action: "startRecording" }),
    (e) => e.code === "failed-precondition" && /announcement/i.test(e.message)
  );
  store.Activity[`call_${CALL}`].recording_notice = false;
  await assert.rejects(invoke("staffYes", { action: "startRecording" }), (e) => e.code === "failed-precondition");
  assert.strictEqual(tw.created.length, 0);
  // the sub-account chose not to announce: recording is allowed
  store.SubAccount.a1.settings = { call_recording_mode: "inbound", call_recording_notice: false };
  const r = await invoke("staffYes", { action: "startRecording" });
  assert.strictEqual(r.data.success, true);
  assert.strictEqual(store.CallRecording[r.data.recordingSid].recording_notice, false);
});

test("consent: with recording OFF nothing is announced, and an agent may still record by hand (notice: false)", async () => {
  for (const settings of [{}, { call_recording_mode: "off", call_recording_notice: true }]) {
    for (const k of Object.keys(store.CallRecording || {})) delete store.CallRecording[k];
    tw.calls = {};
    store.SubAccount.a1.settings = settings;
    store.Activity[`call_${CALL}`].recording_notice = false; // what voiceOutbound now stamps for this account
    const r = await invoke("staffYes", { action: "startRecording" });
    assert.strictEqual(r.data.success, true, JSON.stringify(settings));
    assert.strictEqual(store.CallRecording[r.data.recordingSid].recording_notice, false);
  }
  // a legacy call without the flag: still allowed, and recorded as not announced
  delete store.Activity[`call_${CALL}`].recording_notice;
  for (const k of Object.keys(store.CallRecording)) delete store.CallRecording[k];
  tw.calls = {};
  const r = await invoke("staffYes", { action: "startRecording" });
  assert.strictEqual(store.CallRecording[r.data.recordingSid].recording_notice, false);
});

test("inbound call: the browser's child leg finds the auto-recording on the caller's leg; only admins stop it", async () => {
  const PARENT = "CA" + "5".repeat(32);
  const CHILD = "CA" + "6".repeat(32);
  store.Activity[`call_${PARENT}`] = {
    type: "call", sub_account_id: "a1", direction: "inbound", from_number: "+15559990000", to_number: "+15550001111",
    contact_id: "ct9", contact_name: "Caller Carl", recording_notice: true,
  };
  tw.callInfo[CHILD] = { sid: CHILD, parentCallSid: PARENT };
  tw.calls[PARENT] = [{ sid: REC3, status: "in-progress", source: "DialVerb" }];
  store.CallRecording = { [REC3]: { recording_sid: REC3, sub_account_id: "a1", call_sid: PARENT, status: "in-progress", trigger: "auto" } };
  const inv = (uid, action) => voice.invoke.run({ auth: { uid }, data: { accountId: "a1", callSid: CHILD, action } });

  let r = await inv("staffYes", "getRecordingState");
  assert.deepStrictEqual([r.data.state, r.data.recordingSid], ["recording", REC3]);
  r = await inv("staffYes", "startRecording");
  assert.strictEqual(r.data.alreadyRecording, true); // no duplicate recording
  assert.strictEqual(tw.created.length, 0);

  r = await inv("staffYes", "pauseRecording"); // PCI pause is open to agents
  assert.strictEqual(r.data.state, "paused");
  assert.deepStrictEqual([tw.updates.at(-1).callSid, tw.updates.at(-1).recSid], [PARENT, REC3]);
  await inv("staffYes", "resumeRecording");
  await assert.rejects(inv("staffYes", "stopRecording"), (e) => e.code === "permission-denied" && /admin/i.test(e.message));
  r = await inv("admin1", "stopRecording");
  assert.strictEqual(r.data.state, "idle");
  assert.strictEqual(store.CallRecording[REC3].stopped_by_uid, "admin1");
});

test("inbound call: a manual recording is made on the caller's leg and linked to its Activity", async () => {
  const PARENT = "CA" + "5".repeat(32);
  const CHILD = "CA" + "6".repeat(32);
  store.Activity[`call_${PARENT}`] = {
    type: "call", sub_account_id: "a1", direction: "inbound", from_number: "+15559990000", to_number: "+15550001111",
    contact_id: "ct9", contact_name: "Caller Carl", recording_notice: true,
  };
  tw.callInfo[CHILD] = { sid: CHILD, parentCallSid: PARENT };
  const r = await voice.invoke.run({ auth: { uid: "staffYes" }, data: { accountId: "a1", callSid: CHILD, action: "startRecording" } });
  assert.strictEqual(r.data.success, true);
  assert.strictEqual(tw.created[0].callSid, PARENT);
  const d = store.CallRecording[r.data.recordingSid];
  assert.strictEqual(d.call_sid, PARENT);
  assert.strictEqual(d.direction, "inbound");
  assert.strictEqual(d.contact_id, "ct9");
  assert.strictEqual(d.contact_name, "Caller Carl");
  assert.deepStrictEqual(d.phone_keys, ["5559990000", "5550001111"]);
  assert.strictEqual(d.agent_uid, "staffYes"); // the agent who answered is stamped on the call
  assert.strictEqual(store.Activity[`call_${PARENT}`].agent_uid, "staffYes");
  assert.strictEqual(store.Activity[`call_${PARENT}`].has_recording, true);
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
function twilioReq({ url, query, body, authToken = "secret-token", sign = true, headers: extra = {} }) {
  const headers = { host: "us-central1-nirantarcrm.cloudfunctions.net", ...extra };
  if (sign) headers["x-twilio-signature"] = realTwilio.getExpectedTwilioSignature(authToken, url, body);
  return {
    method: "POST", body, query, headers,
    originalUrl: "/?" + new URLSearchParams(query).toString(), // Cloud Run strips the function name
    url: "/?" + new URLSearchParams(query).toString(), baseUrl: "", path: "/",
    get: (h) => headers[h.toLowerCase()],
  };
}
const STATUS_URL = (q) => `https://us-central1-nirantarcrm.cloudfunctions.net/recordingStatus?${new URLSearchParams(q)}`;
async function statusCallback(body, query = { accountId: "a1", trigger: "auto" }, opts = {}) {
  const res = mockRes();
  await recordings.recordingStatus(twilioReq({ url: STATUS_URL(query), query, body, ...opts }), res);
  return res.out;
}

test("recordingStatus: signed callback creates the recording and links the call", async () => {
  const body = {
    AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "completed",
    RecordingDuration: "42", RecordingChannels: "2", RecordingSource: "DialVerb",
    RecordingStartTime: "Fri, 02 Oct 2026 10:00:00 +0000",
  };
  const out = await statusCallback(body);
  assert.strictEqual(out.statusCode, 200);
  const d = store.CallRecording[REC1];
  assert.strictEqual(d.status, "completed");
  assert.strictEqual(d.duration_seconds, 42);
  assert.strictEqual(d.channels, 2);
  assert.strictEqual(d.trigger, "auto");
  assert.strictEqual(d.contact_name, "Jane Doe");
  assert.strictEqual(d.created_date, "2026-10-02T10:00:00.000Z");
  assert.strictEqual(d.twilio_account_sid, TW_ACCOUNT);
  assert.deepStrictEqual(d.phone_keys, ["5550001111", "5552223333"]);
  assert.strictEqual(d.legal_hold, false);
  assert.strictEqual(d.recording_notice, true);
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, true);
  assert.strictEqual(store.Activity[`call_${CALL}`].last_recording_sid, REC1);
  assert.deepStrictEqual(hooks.recordings.map((x) => x.recordingSid), [REC1]);

  // Twilio retries are harmless
  await statusCallback(body);
  assert.strictEqual(Object.keys(store.CallRecording).length, 1);
});

test("recordingStatus: a late or replayed 'in-progress' never reopens a finished recording; legal hold is never touched", async () => {
  const base = { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1 };
  await statusCallback({ ...base, RecordingStatus: "completed", RecordingDuration: "5" });
  store.CallRecording[REC1].legal_hold = true;
  await statusCallback({ ...base, RecordingStatus: "in-progress" });
  assert.strictEqual(store.CallRecording[REC1].status, "completed");
  assert.strictEqual(store.CallRecording[REC1].legal_hold, true);
});

test("recordingStatus: the same delivery (idempotency token) is processed once", async () => {
  const body = { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "completed", RecordingDuration: "5" };
  const headers = { "i-twilio-idempotency-token": "tok-123" };
  let out = await statusCallback(body, undefined, { headers });
  assert.strictEqual(out.body, "ok");
  store.CallRecording[REC1].duration_seconds = 999; // anything a replay would overwrite
  out = await statusCallback(body, undefined, { headers });
  assert.strictEqual(out.body, "duplicate");
  assert.strictEqual(store.CallRecording[REC1].duration_seconds, 999);
  assert.strictEqual(hooks.recordings.length, 1);
});

test("recordingStatus: completed callback updates the manual recording, keeping who started it", async () => {
  await invoke("staffYes", { action: "startRecording" });
  const sid = tw.created[0].sid;
  const body = { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: sid, RecordingStatus: "completed", RecordingDuration: "7", RecordingSource: "StartCallRecordingAPI" };
  const out = await statusCallback(body, { accountId: "a1", trigger: "manual" });
  assert.strictEqual(out.statusCode, 200);
  assert.strictEqual(store.CallRecording[sid].status, "completed");
  assert.strictEqual(store.CallRecording[sid].started_by_uid, "staffYes");
  assert.strictEqual(store.CallRecording[sid].duration_seconds, 7);
});

test("recordingStatus: forged / unsigned / mismatched requests are rejected", async () => {
  const body = { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "completed" };
  let out = await statusCallback(body, undefined, { sign: false });
  assert.strictEqual(out.statusCode, 403);
  out = await statusCallback(body, undefined, { authToken: "wrong-token" });
  assert.strictEqual(out.statusCode, 403);
  // valid signature for account b1's token but claiming to be sub-account a1
  out = await statusCallback({ ...body, AccountSid: "AC" + "9".repeat(32) }, undefined, { authToken: "other-token" });
  assert.strictEqual(out.statusCode, 403);
  assert.deepStrictEqual(Object.keys(store.CallRecording || {}), []);
});

test("recordingStatus: a recording can't be moved to another sub-account, nor attached to another tenant's call", async () => {
  // shared Twilio account: a2 uses the same credentials as a1
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "secret-token" };
  store.CallRecording = { [REC1]: { recording_sid: REC1, sub_account_id: "a1", call_sid: CALL, status: "in-progress" } };
  let out = await statusCallback(
    { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "completed" },
    { accountId: "a2", trigger: "auto" }
  );
  assert.strictEqual(out.statusCode, 403);
  assert.strictEqual(store.CallRecording[REC1].sub_account_id, "a1");
  assert.strictEqual(store.CallRecording[REC1].status, "in-progress");

  // new recording claiming a2, for a call logged under a1
  out = await statusCallback(
    { AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC2, RecordingStatus: "completed" },
    { accountId: "a2", trigger: "auto" }
  );
  assert.strictEqual(out.statusCode, 403);
  assert.strictEqual(store.CallRecording[REC2], undefined);
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, undefined);
});

test("recordingStatus: 'absent' creates nothing", async () => {
  const out = await statusCallback({ AccountSid: TW_ACCOUNT, CallSid: CALL, RecordingSid: REC1, RecordingStatus: "absent" });
  assert.strictEqual(out.statusCode, 200);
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
  await recordings.saveVoicemailRecording({ accountId: "a1", callSid: CALL, recordingSid: REC2, durationSeconds: 12, from: "+15557778888", twilioAccountSid: TW_ACCOUNT });
  const d = store.CallRecording[REC2];
  assert.strictEqual(d.kind, "voicemail");
  assert.strictEqual(d.direction, "inbound");
  assert.strictEqual(d.duration_seconds, 12);
  assert.strictEqual(d.status, "completed");
  assert.strictEqual(d.twilio_account_sid, TW_ACCOUNT);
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
function audioReq(token, recording, extraQuery = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  return { method: "GET", query: { recording, ...extraQuery }, headers, get: (h) => headers[h.toLowerCase()] };
}
function seedRecording(extra = {}) {
  store.CallRecording = {
    [REC1]: { recording_sid: REC1, sub_account_id: "a1", call_sid: CALL, status: "completed", contact_name: "Jane Doe", created_date: "2026-10-02T10:00:00.000Z", ...extra },
  };
}
const mp3Fetch = () => {
  const seen = [];
  global.fetch = async (url, opts) => {
    seen.push({ url, opts });
    return new Response(Buffer.from("FAKE-MP3-BYTES"), { status: 200, headers: { "content-type": "audio/mpeg" } });
  };
  return seen;
};
async function play(token, sid, query) {
  const res = new Sink();
  await recordings.recordingAudio(audioReq(token, sid, query), res);
  await res.finishedP;
  return res;
}

test("recordingAudio: streams Twilio audio to an authorised user using server-side credentials", async () => {
  seedRecording();
  verifyIdToken = async (t) => ({ uid: t });
  const seen = mp3Fetch();
  const res = await play("staffYes", REC1);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(Buffer.concat(res.chunks).toString(), "FAKE-MP3-BYTES");
  assert.strictEqual(res.headers["content-type"], "audio/mpeg");
  assert.strictEqual(res.headers["cache-control"], "private, no-store");
  assert.strictEqual(res.headers["content-disposition"], undefined);
  assert.strictEqual(seen[0].url, `https://api.twilio.com/2010-04-01/Accounts/${TW_ACCOUNT}/Recordings/${REC1}.mp3`);
  assert.strictEqual(seen[0].opts.headers.Authorization, "Basic " + Buffer.from(`${TW_ACCOUNT}:secret-token`).toString("base64"));
});

test("recordingAudio: playback and download are audited once per person, recording and day; ?dl=1 is an attachment", async () => {
  seedRecording();
  verifyIdToken = async (t) => ({ uid: t });
  mp3Fetch();
  await play("staffYes", REC1);
  await play("staffYes", REC1);
  await play("owner", REC1);
  const res = await play("staffYes", REC1, { dl: "1" });
  assert.strictEqual(res.headers["content-disposition"], 'attachment; filename="call-Jane_Doe-2026-10-02-10-00.mp3"');
  const played = audits("subaccount.recording_played");
  assert.deepStrictEqual(played.map((a) => a.actor_uid).sort(), ["owner", "staffYes"]);
  assert.ok(played.every((a) => a.target_id === REC1 && a.sub_account_id === "a1" && a.agency_id === "A"));
  assert.strictEqual(audits("subaccount.recording_downloaded").length, 1);
});

test("recordingAudio: uses the credentials of the Twilio account that holds the recording", async () => {
  store.TwilioCredentials.c4 = { sub_account_id: "agency_default:A", account_sid: OLD_ACCOUNT, auth_token: "old-token" };
  seedRecording({ twilio_account_sid: OLD_ACCOUNT });
  verifyIdToken = async (t) => ({ uid: t });
  const seen = mp3Fetch();
  await play("owner", REC1);
  assert.strictEqual(seen[0].url, `https://api.twilio.com/2010-04-01/Accounts/${OLD_ACCOUNT}/Recordings/${REC1}.mp3`);
});

test("recordingAudio: 401 without a token; 403 without permission; 404 for unknown ids AND other tenants' recordings", async () => {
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
  assert.strictEqual(await run("otherOwner", REC1), 404); // other agency: indistinguishable from "doesn't exist"
  assert.strictEqual(await run("owner", "../etc/passwd"), 400);
  assert.strictEqual(await run("owner", REC2), 404);
  assert.strictEqual(audits().length, 0);
});

test("recordingAudio: locked accounts, plans without recordings and floods are refused", async () => {
  seedRecording();
  verifyIdToken = async (t) => ({ uid: t });
  mp3Fetch();
  store.TenantLock = { a1: { reason: "sub_account" } };
  assert.strictEqual((await play("staffYes", REC1)).statusCode, 403);
  assert.strictEqual((await play("owner", REC1)).statusCode, 200); // the agency still opens a paused sub-account
  store.TenantLock = { a1__all: { reason: "agency" } };
  assert.strictEqual((await play("owner", REC1)).statusCode, 403);
  store.TenantLock = {};

  const { HttpsError } = require("firebase-functions/v2/https");
  hooks.moduleError = new HttpsError("permission-denied", "Call recordings is not included in this account's plan.");
  const res = await play("owner", REC1);
  assert.strictEqual(res.statusCode, 403);
  assert.match(res.body, /not included/);
  hooks.moduleError = null;

  const minute = Math.floor(Date.now() / 60000);
  store.RateLimits = {
    [`recording_audio_user_staffYes_${minute}`]: { count: 60 },
    [`recording_audio_user_staffYes_${minute + 1}`]: { count: 60 },
  };
  assert.strictEqual((await play("staffYes", REC1)).statusCode, 429);
});

test("recordingAudio: only our web app origins get CORS headers", async () => {
  const origins = recordings.audioOrigins();
  assert.ok(origins.includes("https://nirantarcrm.web.app"));
  assert.ok(origins.includes("http://localhost:5173"));
  seedRecording();
  verifyIdToken = async (t) => ({ uid: t });
  mp3Fetch();
  const send = async (origin) => {
    const res = new Sink();
    const headers = { authorization: "Bearer staffYes", origin };
    await recordings.recordingAudio({ method: "GET", query: { recording: REC1 }, headers, get: (h) => headers[h.toLowerCase()] }, res);
    await res.finishedP;
    return res.headers["access-control-allow-origin"];
  };
  assert.strictEqual(await send("https://nirantarcrm.web.app"), "https://nirantarcrm.web.app");
  assert.strictEqual(await send("https://nirantarcrm--pr12-abc.web.app"), "https://nirantarcrm--pr12-abc.web.app");
  assert.strictEqual(await send("https://evil.example"), undefined);
});

// --------------------------------------------------------------- delete
const del = (uid, data) => recordings.deleteCallRecording.run({ auth: { uid }, data: { accountId: "a1", ...data } });

test("delete: admin removes audio at Twilio + the record, clears the call's recording fields, and is audited", async () => {
  seedRecording({ twilio_account_sid: TW_ACCOUNT });
  Object.assign(store.Activity[`call_${CALL}`], { has_recording: true, last_recording_sid: REC1, recording_kind: "voicemail" });
  const r = await del("admin1", { recordingSid: REC1 });
  assert.deepStrictEqual([r.success, r.deleted], [true, 1]);
  assert.deepStrictEqual(tw.removed, [REC1]);
  assert.strictEqual(store.CallRecording[REC1], undefined);
  const act = store.Activity[`call_${CALL}`];
  assert.strictEqual(act.has_recording, false);
  assert.ok(!("last_recording_sid" in act));
  assert.ok(!("recording_kind" in act));
  const [a] = audits("subaccount.recording_deleted");
  assert.deepStrictEqual(a.metadata.deleted_sids, [REC1]);
  assert.strictEqual(a.actor_uid, "admin1");
  assert.strictEqual(a.sub_account_id, "a1");
});

test("delete: keeps the flag while the call still has another recording, pointing at the one left", async () => {
  seedRecording();
  store.CallRecording[REC2] = { recording_sid: REC2, sub_account_id: "a1", call_sid: CALL, status: "completed" };
  Object.assign(store.Activity[`call_${CALL}`], { has_recording: true, last_recording_sid: REC1 });
  await del("owner", { recordingSids: [REC1] });
  assert.strictEqual(store.Activity[`call_${CALL}`].has_recording, true);
  assert.strictEqual(store.Activity[`call_${CALL}`].last_recording_sid, REC2);
});

test("delete: only admins OF this sub-account (scoped role wins); other tenants can't reach it; bad ids rejected", async () => {
  seedRecording();
  await assert.rejects(del("staffYes", { recordingSid: REC1 }), (e) => e.code === "permission-denied");
  await assert.rejects(del("adminElsewhere", { recordingSid: REC1 }), (e) => e.code === "permission-denied");
  await assert.rejects(del("otherOwner", { recordingSid: REC1 }), (e) => e.code === "permission-denied");
  await assert.rejects(del("admin1", { recordingSid: "nope" }), (e) => e.code === "invalid-argument");
  await assert.rejects(del("admin1", {}), (e) => e.code === "invalid-argument");
  assert.ok(store.CallRecording[REC1]);
  assert.deepStrictEqual(tw.removed, []);
  const r = await del("legacyAdmin", { recordingSid: REC1 }); // legacy "subaccount_admin" role
  assert.strictEqual(r.deleted, 1);
});

test("delete: a recording from another sub-account can't be deleted through this one", async () => {
  store.CallRecording = { [REC1]: { recording_sid: REC1, sub_account_id: "a2", call_sid: CALL, status: "completed" } };
  await assert.rejects(del("admin1", { recordingSid: REC1 }), (e) => e.code === "permission-denied");
  assert.ok(store.CallRecording[REC1]);
});

test("delete: 404 from the account that holds it cleans up; real Twilio errors keep the record", async () => {
  seedRecording({ twilio_account_sid: TW_ACCOUNT });
  tw.removeError = Object.assign(new Error("not found"), { status: 404 });
  let r = await del("admin1", { recordingSid: REC1 });
  assert.strictEqual(r.deleted, 1);
  assert.deepStrictEqual(r.unverified, []);
  assert.strictEqual(store.CallRecording[REC1], undefined);

  seedRecording(); // legacy doc (no twilio_account_sid): deleted, but flagged as unverified
  r = await del("admin1", { recordingSid: REC1 });
  assert.deepStrictEqual([r.deleted, r.unverified], [1, [REC1]]);

  seedRecording();
  tw.removeError = Object.assign(new Error("Twilio is down"), { status: 500 });
  r = await del("admin1", { recordingSid: REC1 });
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.failed.length, 1);
  assert.ok(store.CallRecording[REC1], "record must stay so the delete can be retried");
});

test("delete: uses the credentials of the Twilio account that holds the recording; keeps it when they're gone", async () => {
  store.TwilioCredentials.c4 = { sub_account_id: "agency_default:A", account_sid: OLD_ACCOUNT, auth_token: "old-token" };
  seedRecording({ twilio_account_sid: OLD_ACCOUNT });
  tw.clientArgs = [];
  let r = await del("admin1", { recordingSid: REC1 });
  assert.strictEqual(r.deleted, 1);
  assert.deepStrictEqual(tw.clientArgs.map((a) => a[0]), [OLD_ACCOUNT]);

  seedRecording({ twilio_account_sid: "AC" + "8".repeat(32) }); // that Twilio account is no longer connected anywhere
  r = await del("admin1", { recordingSid: REC1 });
  assert.strictEqual(r.deleted, 0);
  assert.match(r.failed[0].error, /no longer connected/);
  assert.ok(store.CallRecording[REC1]);
});

test("delete: recordings on legal hold are refused with a clear message", async () => {
  seedRecording({ legal_hold: true });
  await assert.rejects(del("admin1", { recordingSid: REC1 }), (e) => e.code === "failed-precondition" && /legal hold/i.test(e.message));
  store.CallRecording[REC2] = { recording_sid: REC2, sub_account_id: "a1", status: "completed" };
  const r = await del("admin1", { recordingSids: [REC1, REC2] });
  assert.deepStrictEqual([r.success, r.deleted, r.held], [false, 1, [REC1]]);
  assert.match(r.failed[0].error, /legal hold/i);
  assert.ok(store.CallRecording[REC1]);
  assert.deepStrictEqual(tw.removed, [REC2]);
});

// -------------------------------------------------- lifecycle media purge
test("purgeRecordingMediaDocs deletes audio at Twilio (skipping legal holds), never throws, and lists only docs whose audio is gone", async () => {
  store.CallRecording = {
    [REC1]: { sub_account_id: "a1", status: "completed" },
    [REC2]: { sub_account_id: "a1", status: "completed", legal_hold: true },
    [REC3]: { sub_account_id: "a1", status: "completed", twilio_account_sid: "AC" + "8".repeat(32) }, // its account is gone
  };
  const docs = Object.keys(store.CallRecording).map((id) => ({ id, data: () => store.CallRecording[id] }));
  const out = await rec.purgeRecordingMediaDocs("a1", docs);
  assert.deepStrictEqual(tw.removed, [REC1]);
  assert.deepStrictEqual(out, { media_deleted: 1, already_gone: 0, unverified: 0, failed: 1, held: 1, skipped_time_budget: 0, done: [REC1] });

  // 404s: from the account that holds it = gone; a legacy doc (current credentials) = gone but unverified;
  // a real Twilio error = not done (kept for the next run)
  tw.removeError = Object.assign(new Error("not found"), { status: 404 });
  const R404 = [
    { id: REC1, data: () => ({ sub_account_id: "a1", twilio_account_sid: TW_ACCOUNT }) },
    { id: REC2, data: () => ({ sub_account_id: "a1" }) },
  ];
  let r = await rec.purgeRecordingMediaDocs("a1", R404);
  assert.deepStrictEqual([r.already_gone, r.unverified, r.done], [2, 1, [REC1, REC2]]);
  tw.removeError = Object.assign(new Error("Twilio is down"), { status: 500 });
  r = await rec.purgeRecordingMediaDocs("a1", R404);
  assert.deepStrictEqual([r.failed, r.done], [2, []]);

  // out of time: the rest is skipped, not done
  tw.removeError = null;
  let t = 0;
  r = await rec.purgeRecordingMediaDocs("a1", R404, { budgetMs: 10, clock: () => (t += 20) });
  assert.deepStrictEqual([r.skipped_time_budget, r.done], [2, []]);
});

// ------------------------------------------------------------ retention
const day = 86400000;
const NOW = Date.parse("2026-10-01T00:00:00Z");
const iso = (daysAgo) => new Date(NOW - daysAgo * day).toISOString();
const R = (n) => "RE" + String(n).padStart(32, "0");

test("retention sweep deletes only expired, finished, un-held recordings of opted-in sub-accounts", async () => {
  store.SubAccount.a1.settings = { call_recording_retention_days: 30 };
  store.SubAccount.a2.settings = {};                                   // keep forever
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "t" };
  store.CallRecording = {
    [R(1)]: { sub_account_id: "a1", status: "completed", created_date: iso(31), updated_date: iso(31) },   // expired -> delete
    [R(2)]: { sub_account_id: "a1", status: "completed", created_date: iso(29), updated_date: iso(29) },   // fresh   -> keep
    [R(3)]: { sub_account_id: "a1", status: "in-progress", created_date: iso(40), updated_date: iso(0) }, // live    -> keep
    [R(4)]: { sub_account_id: "a2", status: "completed", created_date: iso(400), updated_date: iso(400) },  // no policy -> keep
    [R(5)]: { sub_account_id: "a1", status: "completed", created_date: iso(90), updated_date: iso(90), kind: "voicemail" }, // expired voicemail -> delete
    [R(6)]: { sub_account_id: "a1", status: "completed", created_date: iso(95), updated_date: iso(95), legal_hold: true }, // held -> keep
  };
  const summary = await recordings.runRetentionSweep({ now: NOW });
  assert.deepStrictEqual(
    { accounts: summary.accounts, deleted: summary.deleted, failed: summary.failed, held: summary.held, active: summary.active, complete: summary.complete },
    { accounts: 1, deleted: 2, failed: 0, held: 1, active: 1, complete: true }
  );
  assert.deepStrictEqual(Object.keys(store.CallRecording).sort(), [R(2), R(3), R(4), R(6)].sort());
  assert.deepStrictEqual(tw.removed.sort(), [R(1), R(5)].sort());
  const [a] = audits("subaccount.recordings_retention_purged");
  assert.strictEqual(a.sub_account_id, "a1");
  assert.strictEqual(a.metadata.deleted, 2);
  assert.strictEqual(a.metadata.held, 1);
});

test("retention sweep pages through a backlog and resumes where it stopped; skipped docs don't block", async () => {
  store.SubAccount.a1.settings = { call_recording_retention_days: 30 };
  store.CallRecording = {};
  // the oldest 150 are on hold: they must not stop the newer expired ones from going
  for (let i = 1; i <= 400; i++) {
    store.CallRecording[R(i)] = { sub_account_id: "a1", status: "completed", created_date: iso(1000 - i), updated_date: iso(1000 - i), ...(i <= 150 ? { legal_hold: true } : {}) };
  }
  let s = await recordings.runRetentionSweep({ now: NOW, perAccountScan: 200 });
  assert.strictEqual(s.deleted, 50); // scanned 200 (150 held + 50 deletable), then stopped
  assert.deepStrictEqual(store.CallRecordingMarker.sweep_retention.positions.a1, { created_date: iso(1000 - 200), id: R(200) });
  s = await recordings.runRetentionSweep({ now: NOW, perAccountScan: 200 });
  assert.strictEqual(s.deleted, 200); // resumed after R(200), not from the held ones again
  assert.strictEqual(Object.keys(store.CallRecording).length, 150);
  s = await recordings.runRetentionSweep({ now: NOW, perAccountScan: 200 });
  assert.strictEqual(s.deleted, 0);
  assert.strictEqual(store.CallRecordingMarker.sweep_retention.positions.a1, undefined); // reached the end: next run starts over
});

test("retention sweep stops inside its time budget and the next run starts with the account it didn't reach", async () => {
  store.SubAccount.a1.settings = { call_recording_retention_days: 30 };
  store.SubAccount.a2.settings = { call_recording_retention_days: 30 };
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "secret-token" };
  store.CallRecording = {
    [R(1)]: { sub_account_id: "a1", status: "completed", created_date: iso(60), updated_date: iso(60) },
    [R(2)]: { sub_account_id: "a2", status: "completed", created_date: iso(60), updated_date: iso(60) },
  };
  let t = 0;
  const clock = () => t;
  const realRemove = fakeClient.recordings;
  fakeClient.recordings = (sid) => ({ ...realRemove(sid), remove: async () => { t += 2000; tw.removed.push(sid); } });
  try {
    let s = await recordings.runRetentionSweep({ now: NOW, budgetMs: 1000, clock });
    assert.deepStrictEqual([s.deleted, s.complete], [1, false]);
    assert.deepStrictEqual(tw.removed, [R(1)]);
    assert.strictEqual(store.CallRecordingMarker.sweep_retention.next_account_id, "a2");
    s = await recordings.runRetentionSweep({ now: NOW, budgetMs: 1000, clock });
    assert.deepStrictEqual(tw.removed, [R(1), R(2)]); // a2 went first this time
  } finally {
    fakeClient.recordings = realRemove;
  }
});

test("recordings stuck 'in progress' for over a day are settled from Twilio's answer", async () => {
  store.CallRecording = {
    [R(1)]: { sub_account_id: "a1", status: "in-progress", call_sid: CALL, created_date: iso(2), updated_date: iso(2) },
    [R(2)]: { sub_account_id: "a1", status: "processing", created_date: iso(2), updated_date: iso(2) },
    [R(3)]: { sub_account_id: "a1", status: "paused", created_date: iso(2), updated_date: iso(2) },
    [R(4)]: { sub_account_id: "a1", status: "in-progress", created_date: iso(5), updated_date: iso(5) },
    [R(5)]: { sub_account_id: "a1", status: "in-progress", created_date: iso(0), updated_date: iso(0) }, // fresh: left alone
    [R(6)]: { sub_account_id: "a1", status: "processing", created_date: iso(2), updated_date: iso(2), twilio_account_sid: "AC" + "8".repeat(32) },
  };
  tw.recInfo[R(1)] = { status: "completed", duration: "33" };
  // R(2): 404 at Twilio -> absent
  tw.recInfo[R(3)] = Object.assign(new Error("Twilio down"), { status: 503 }); // transient, 2 days old: retry later
  tw.recInfo[R(4)] = Object.assign(new Error("Twilio down"), { status: 503 }); // transient but 5 days old: give up
  const out = await recordings.reconcileStuckRecordings({ now: NOW });
  assert.deepStrictEqual(out, { checked: 5, completed: 1, absent: 1, failed: 2, retry_later: 1 });
  assert.deepStrictEqual([store.CallRecording[R(1)].status, store.CallRecording[R(1)].duration_seconds], ["completed", 33]);
  assert.strictEqual(store.CallRecording[R(2)].status, "absent");
  assert.strictEqual(store.CallRecording[R(3)].status, "paused");
  assert.strictEqual(store.CallRecording[R(4)].status, "failed");
  assert.strictEqual(store.CallRecording[R(5)].status, "in-progress");
  assert.strictEqual(store.CallRecording[R(6)].status, "failed"); // its Twilio account is gone
  assert.strictEqual(store.Activity[`call_${CALL}`].last_recording_sid, R(1));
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
  AccountSid: TW_ACCOUNT, CallSid: CALL, To: "+15552223333", From: "+15550001111", Caller: "client:staffYes", ...extra,
});

test("outbound call, recording OFF: no record and NO announcement (the call never depends on recordingNotice)", async () => {
  // unset settings (notice defaults to on) and an explicit notice: true behave the same while the mode is off
  for (const settings of [{}, { call_recording_mode: "off", call_recording_notice: true }]) {
    delete store.Activity[`call_${CALL}`];
    store.SubAccount.a1.settings = settings;
    const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
    assert.strictEqual(out.statusCode, 200);
    assert.doesNotMatch(out.body, /record=/);
    assert.doesNotMatch(out.body, /recordingNotice/);
    assert.match(out.body, /<Number>\+15552223333<\/Number>/);
    const act = store.Activity[`call_${CALL}`];
    assert.strictEqual(act.recording_notice, false);
    assert.deepStrictEqual([act.agent_uid, act.agent_email], ["staffYes", "s@x.com"]);
  }
});

test("outbound call: the billing gate runs on every call - refused -> hang up; a platform-paid call gets a timeLimit", async () => {
  const billingHooks = require("../src/billing/hooks");
  const real = billingHooks.callGate;
  store.SubAccount.a1.settings = {};
  try {
    const seen = [];
    billingHooks.callGate = async (acc, o) => { seen.push([acc, o.account]); return { allowed: true, time_limit_s: 180 }; };
    delete store.Activity[`call_${CALL}`];
    let out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
    assert.match(out.body, /<Dial [^>]*timeLimit="180"/);
    assert.deepStrictEqual(seen, [["a1", "customer"]], "checked for the resolved account, on the customer's own Twilio");
    billingHooks.callGate = async () => ({ allowed: true, time_limit_s: null });
    out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
    assert.doesNotMatch(out.body, /timeLimit/);
    billingHooks.callGate = async () => ({ allowed: false, message: "The wallet balance is too low for a call." });
    out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
    assert.match(out.body, /<Hangup\/>/);
    assert.doesNotMatch(out.body, /<Dial/);
  } finally {
    billingHooks.callGate = real;
  }
});

test("outbound call, account records INBOUND only: no outbound record, but the notice is whispered (an agent may press Record)", async () => {
  store.SubAccount.a1.settings = { call_recording_mode: "inbound" };
  const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.doesNotMatch(out.body, /record=/);
  assert.match(out.body, /<Number url="https:\/\/us-central1-nirantarcrm\.cloudfunctions\.net\/recordingNotice\?accountId=a1">\+15552223333<\/Number>/);
  assert.strictEqual(store.Activity[`call_${CALL}`].recording_notice, true);
});

test("outbound call, auto-record ON: records both sides and whispers the notice to the callee", async () => {
  store.SubAccount.a1.settings = { call_recording_mode: "outbound" };
  const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.match(out.body, /record="record-from-answer-dual"/);
  assert.match(out.body, /recordingStatusCallback="https:\/\/us-central1-nirantarcrm\.cloudfunctions\.net\/recordingStatus\?accountId=a1&amp;trigger=auto"/);
  assert.match(out.body, /recordingStatusCallbackEvent="in-progress completed absent"/);
  assert.match(out.body, /<Number url="https:\/\/us-central1-nirantarcrm\.cloudfunctions\.net\/recordingNotice\?accountId=a1">\+15552223333<\/Number>/);
  assert.strictEqual(store.Activity[`call_${CALL}`].recording_notice, true);
});

test("outbound call, auto-record ON with notice disabled: records silently; inbound-only mode doesn't touch outbound", async () => {
  store.SubAccount.a1.settings = { call_recording_mode: "outbound", call_recording_notice: false };
  let out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.match(out.body, /record="record-from-answer-dual"/);
  assert.doesNotMatch(out.body, /recordingNotice/);
  assert.strictEqual(store.Activity[`call_${CALL}`].recording_notice, false);
  store.SubAccount.a1.settings = { call_recording_mode: "inbound", call_recording_notice: false };
  out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.doesNotMatch(out.body, /record=/);
});

test("outbound: the dialer's accountId is used only when the caller (client:<uid>) may use that sub-account", async () => {
  // a2 shares a1's Twilio account
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "secret-token", assigned_numbers: ["+15550002222"] };
  store.SubAccount.a2.settings = { call_recording_mode: "all" };
  const other = "CA" + "d".repeat(32);
  let out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: other, accountId: "a2", Caller: "client:owner", From: "+15550002222" }));
  assert.match(out.body, /record="record-from-answer-dual"/); // a2's policy applied
  assert.strictEqual(store.Activity[`call_${other}`].sub_account_id, "a2");
  assert.strictEqual(store.Activity[`call_${other}`].agent_uid, "owner");

  // staffYes isn't assigned to a2: the browser parameter is ignored
  const notMine = "CA" + "b".repeat(32);
  out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: notMine, accountId: "a2" }));
  assert.doesNotMatch(out.body, /record=/);
  assert.notStrictEqual(store.Activity[`call_${notMine}`].sub_account_id, "a2");

  // no dialer identity at all: ignored too
  const anon = "CA" + "a".repeat(32);
  await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: anon, accountId: "a2", Caller: "+15550001111" }));
  assert.notStrictEqual(store.Activity[`call_${anon}`].sub_account_id, "a2");

  // b1 uses a DIFFERENT Twilio account -> the param must be ignored
  const spoof = "CA" + "e".repeat(32);
  store.SubAccount.b1.settings = { call_recording_mode: "all" };
  out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: spoof, accountId: "b1", Caller: "client:otherOwner" }));
  assert.doesNotMatch(out.body, /record=/);
  assert.notStrictEqual(store.Activity[`call_${spoof}`].sub_account_id, "b1");
});

test("outbound: the caller ID must be a number assigned to the calling sub-account, not any number of the shared Twilio account", async () => {
  // a2 shares a1's Twilio account (one Account SID, 3 numbers); a1 has +15550001111 assigned, a2 has +15550002222
  store.TwilioCredentials.c1.phone_numbers = [{ phone_number: "+15550001111" }, { phone_number: "+15550002222" }, { phone_number: "+15550003333" }];
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "secret-token", assigned_numbers: ["+15550002222"] };
  const place = async (n, extra) => {
    const sid = "CA" + String(n).repeat(32);
    const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: sid, ...extra }));
    assert.strictEqual(out.statusCode, 200);
    return { body: out.body, activity: store.Activity?.[`call_${sid}`] };
  };

  // its own number: dialled with that caller ID
  let r = await place(1, {});
  assert.match(r.body, /<Dial [^>]*callerId="\+15550001111"/);
  assert.strictEqual(r.activity.from_number, "+15550001111");

  // another number of the same Twilio account (unassigned, or assigned to the sibling a2): refused, nothing logged
  for (const [n, From] of [[2, "+15550003333"], [3, "+15550002222"]]) {
    r = await place(n, { From });
    assert.doesNotMatch(r.body, /<Dial/, From);
    assert.match(r.body, /not assigned to this account/, From);
    assert.match(r.body, /<Hangup\/>/, From);
    assert.strictEqual(r.activity, undefined, From);
  }

  // the dialer of a2 may use a2's number (digits compared, formatting aside), but not a1's
  r = await place(4, { accountId: "a2", Caller: "client:owner", From: "+1 (555) 000-2222" });
  assert.match(r.body, /<Dial [^>]*callerId="\+1 \(555\) 000-2222"/);
  assert.strictEqual(r.activity.sub_account_id, "a2");
  r = await place(5, { accountId: "a2", Caller: "client:owner", From: "+15550001111" });
  assert.doesNotMatch(r.body, /<Dial/);

  // nothing picked (From is the browser identity): the sub-account's default number
  store.TwilioCredentials.c1.default_number = "+15550001111";
  r = await place(6, { From: "client:staffYes" });
  assert.match(r.body, /<Dial [^>]*callerId="\+15550001111"/);
  // ... and no number assigned at all: refused
  store.TwilioCredentials.c1.assigned_numbers = [];
  store.TwilioCredentials.c1.default_number = "";
  r = await place(7, { From: "client:staffYes" });
  assert.doesNotMatch(r.body, /<Dial/);
  assert.match(r.body, /No phone number is assigned/);
});

test("transfer: a caller ID that is not assigned to the sub-account is refused; its own number is used", async () => {
  store.TwilioCredentials.c1.phone_numbers = [{ phone_number: "+15550001111" }, { phone_number: "+15550003333" }];
  await assert.rejects(
    invoke("staffYes", { action: "blindTransfer", target: "+15557778888", callerId: "+15550003333" }),
    (e) => e.code === "permission-denied" && /not assigned/.test(e.message)
  );
  assert.deepStrictEqual(tw.callUpdates, [], "the call is not touched");
  const ok = await invoke("staffYes", { action: "blindTransfer", target: "+15557778888", callerId: "+15550001111" });
  assert.strictEqual(ok.data.success, true);
  assert.match(tw.callUpdates[0].params.twiml, /<Dial callerId="\+15550001111">\+15557778888<\/Dial>/);
});

test("outbound: a suspended or removed dialer is refused even with a voice token issued before (no Dial, no Activity)", async () => {
  const cases = [
    ["suspended user", () => { store.Users.staffYes.status = "suspended"; }],
    ["deleted profile", () => { delete store.Users.staffYes; }],
    ["suspended in this sub-account", () => { store.Users.staffYes.subaccount_access = { a1: { role: "staff", status: "suspended" } }; }],
  ];
  for (const [label, apply] of cases) {
    store.Users.staffYes = { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], email: "s@x.com" };
    apply();
    const sid = "CA" + String(cases.findIndex((c) => c[0] === label)).repeat(32);
    const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: sid }));
    assert.strictEqual(out.statusCode, 200, label);
    assert.doesNotMatch(out.body, /<Dial/, label);
    assert.match(out.body, /<Hangup\/>/, label);
    assert.strictEqual(store.Activity?.[`call_${sid}`], undefined, label);
  }
  // an active dialer still gets through
  store.Users.staffYes = { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["a1"], email: "s@x.com" };
  const ok = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody());
  assert.match(ok.body, /<Dial/);
});

test("outbound: the dialer check follows the access guard (platform admins and the agency's owners pass the sub-account flag)", async () => {
  const suspendedInA1 = { a1: { role: "staff", status: "suspended" } };
  const place = async (uid, n) => {
    const sid = "CA" + String(n).repeat(32);
    const out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: sid, Caller: `client:${uid}` }));
    assert.strictEqual(out.statusCode, 200, uid);
    return { dialed: /<Dial/.test(out.body), activity: store.Activity?.[`call_${sid}`] };
  };

  // requireAccountAccess lets a platform admin through before the sub-account flag
  store.Users.pa = { role: "platform_admin", status: "active", email: "pa@x.com", subaccount_access: suspendedInA1 };
  let r = await place("pa", 1);
  assert.ok(r.dialed, "platform admin");
  assert.strictEqual(r.activity.agent_uid, "pa");
  // ... but not before requireActiveUser
  store.Users.pa.status = "suspended";
  assert.ok(!(await place("pa", 2)).dialed, "suspended platform admin");

  // the agency owner of a1's agency is managed from the agency Team page, not by the sub-account flag
  store.Users.owner.subaccount_access = suspendedInA1;
  r = await place("owner", 3);
  assert.ok(r.dialed, "agency owner of the sub-account's agency");
  assert.strictEqual(r.activity.sub_account_id, "a1");
  // another agency's owner with (now disabled) access to a1 is held by it, as in requireAccountAccess
  store.Users.otherOwner.subaccount_access = suspendedInA1;
  assert.ok(!(await place("otherOwner", 4)).dialed, "another agency's owner");

  // a profile without a known role is refused, as by requireActiveUser
  store.Users.noRole = { status: "active", agency_id: "A", assigned_subaccounts: ["a1"] };
  assert.ok(!(await place("noRole", 5)).dialed, "no role");
});

test("outbound: a Firestore error while checking the dialer lets the call through (only a successful read can refuse)", async () => {
  const realCollection = fakeDb.collection;
  const failing = new Set(["Users"]);
  fakeDb.collection = (name) => {
    const c = realCollection(name);
    if (!failing.has(name)) return c;
    return { ...c, doc: (id) => ({ ...c.doc(id), get: async () => { throw new Error("14 UNAVAILABLE: deadline exceeded"); } }) };
  };
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    // the stored profile would be refused: the call goes through because it could not be read
    store.Users.staffYes.status = "suspended";
    const sid = "CA" + "7".repeat(32);
    let out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: sid }));
    assert.match(out.body, /<Dial/);
    assert.deepStrictEqual([store.Activity[`call_${sid}`].agent_uid, store.Activity[`call_${sid}`].agent_email], ["staffYes", null]);
    assert.ok(warnings.some((w) => /Could not read the profile of staffYes/.test(w)), "the skipped check is logged");

    // an agency owner disabled in a1: the sub-account read that decides the exemption fails -> through as well
    failing.clear();
    failing.add("SubAccount");
    store.Users.owner.subaccount_access = { a1: { role: "staff", status: "suspended" } };
    const sid2 = "CA" + "8".repeat(32);
    out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: sid2, Caller: "client:owner" }));
    assert.match(out.body, /<Dial/);
    assert.ok(warnings.some((w) => /Could not read sub-account a1/.test(w)));

    // a successful read still refuses
    failing.clear();
    const sid3 = "CA" + "9".repeat(32);
    out = await callWebhook(webhooks.voiceOutbound, "voiceOutbound", outboundBody({ CallSid: sid3 }));
    assert.doesNotMatch(out.body, /<Dial/);
  } finally {
    fakeDb.collection = realCollection;
    console.warn = warn;
  }
});

test("inbound call: the announcement plays when it is on and the account records calls; record only for inbound/all", async () => {
  store.TwilioCredentials.c1.assigned_numbers = ["+15550001111"];
  const IN = "CA" + "f".repeat(32);
  const body = { AccountSid: TW_ACCOUNT, CallSid: IN, From: "+15559990000", To: "+15550001111" };

  // recording off (the default): no recording, no announcement - whatever the notice setting says
  let out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /record=/);
  assert.doesNotMatch(out.body, /<Say>/);
  assert.match(out.body, /^<\?xml[^>]*\?><Response><Dial /);
  assert.strictEqual(store.Activity[`call_${IN}`].recording_notice, false);
  store.SubAccount.a1.settings = { call_recording_mode: "off", call_recording_notice: true };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /<Say>/);

  // the account records outbound calls only: inbound calls are not recorded, but announced (Record may be pressed)
  store.SubAccount.a1.settings = { call_recording_mode: "outbound" };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /record=/);
  assert.match(out.body, /<Say>This call may be recorded for quality and training purposes\.<\/Say><Dial /);
  assert.strictEqual(store.Activity[`call_${IN}`].recording_notice, true);

  store.SubAccount.a1.settings = { call_recording_mode: "inbound" };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.match(out.body, /<Say>This call may be recorded for quality and training purposes\.<\/Say><Dial /);
  assert.match(out.body, /record="record-from-answer-dual"/);
  assert.match(out.body, /recordingStatusCallback="[^"]*accountId=a1&amp;trigger=auto"/);

  store.SubAccount.a1.settings = { call_recording_mode: "inbound", call_recording_notice: false };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /<Say>/);
  assert.match(out.body, /record=/);
  assert.strictEqual(store.Activity[`call_${IN}`].recording_notice, false);

  store.SubAccount.a1.settings = { call_recording_mode: "outbound", call_recording_notice: false };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.doesNotMatch(out.body, /record=/);

  // nobody to ring: straight to voicemail, no announcement
  for (const u of Object.values(store.Users)) u.status = "disabled";
  store.SubAccount.a1.settings = { call_recording_mode: "all" };
  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", body);
  assert.match(out.body, /<Redirect>/);
  assert.doesNotMatch(out.body, /<Say>/);
  assert.strictEqual(store.Activity[`call_${IN}`].recording_notice, false);
});

test("inbound call: every ringing browser is told which sub-account the call belongs to (for Record, from a sibling view)", async () => {
  // a1 and a2 share one Twilio account; each has its own number
  store.TwilioCredentials.c1.assigned_numbers = ["+15550001111"];
  store.TwilioCredentials.c3 = { sub_account_id: "a2", account_sid: TW_ACCOUNT, auth_token: "secret-token", assigned_numbers: ["+15550002222"] };
  const IN = "CA" + "f".repeat(32);
  let out = await callWebhook(webhooks.voiceInbound, "voiceInbound", { AccountSid: TW_ACCOUNT, CallSid: IN, From: "+15559990000", To: "+15550001111" });
  const clients = out.body.match(/<Client>.*?<\/Client>/g) || [];
  assert.ok(clients.length > 0);
  assert.ok(clients.every((c) => /<Parameter name="accountId" value="a1"\/>/.test(c)), out.body);
  assert.match(out.body, /<Client><Identity>staffYes<\/Identity><Parameter name="accountId" value="a1"\/>/);

  out = await callWebhook(webhooks.voiceInbound, "voiceInbound", { AccountSid: TW_ACCOUNT, CallSid: "CA" + "e".repeat(32), From: "+15559990000", To: "+15550002222" });
  assert.match(out.body, /<Client><Identity>owner<\/Identity><Parameter name="accountId" value="a2"\/>/);
  assert.strictEqual(store.Activity[`call_${"CA" + "e".repeat(32)}`].sub_account_id, "a2");
});

test("voicemailRecorded: signed request stores a playable voicemail, with no media URL on the Activity; forged request is rejected", async () => {
  const vmCall = "CA" + "9".repeat(32);
  store.Activity[`call_${vmCall}`] = { type: "call", sub_account_id: "a1", direction: "inbound", from_number: "+15559990000", contact_name: "Sam" };
  const body = { AccountSid: TW_ACCOUNT, CallSid: vmCall, From: "+15559990000", RecordingSid: REC2, RecordingUrl: "https://api.twilio.com/2010-04-01/Accounts/x/Recordings/" + REC2, RecordingDuration: "14" };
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
  assert.strictEqual(d.twilio_account_sid, TW_ACCOUNT);
  const act = store.Activity[`call_${vmCall}`];
  assert.strictEqual(act.status, "voicemail");
  assert.strictEqual(act.description, "Voicemail (14s)");
  assert.deepStrictEqual([act.has_recording, act.last_recording_sid, act.recording_kind], [true, REC2, "voicemail"]);
  assert.doesNotMatch(JSON.stringify(act), /twilio\.com|\.mp3/);
});

test("voicemailRecorded: a call logged under another sub-account is refused", async () => {
  const vmCall = "CA" + "9".repeat(32);
  store.Activity[`call_${vmCall}`] = { type: "call", sub_account_id: "b1", direction: "inbound" };
  const body = { AccountSid: TW_ACCOUNT, CallSid: vmCall, From: "+15559990000", RecordingSid: REC2, RecordingDuration: "14" };
  const out = await callWebhook(webhooks.voicemailRecorded, "voicemailRecorded", body, { accountId: "a1", callSid: vmCall });
  assert.strictEqual(out.statusCode, 403);
  assert.strictEqual(store.CallRecording, undefined);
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
