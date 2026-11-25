/**
 * Email in volume through the sub-account's email service (AWS SES): campaigns, campaign tests, bulk email, review
 * requests. Pacing and throttling, never twice (retries, restarts), stopping cleanly, one-click unsubscribe headers,
 * the deliverability guard.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const state = { mailbox: null, mailboxError: null, billing: null, released: [], recorded: [], mailboxSent: [], internal: [], internalErrors: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
{
  const hooks = require("../src/billing/hooks.js");
  hooks.checkCanSend = async (accountId, opts) => {
    if (state.billing) await state.billing(opts);
    return opts?.account === "platform" ? { ref: opts.originKey } : null;
  };
  hooks.checkNotLocked = async () => {};
  hooks.releaseUsage = async (ticket) => { state.released.push(ticket.ref); };
  hooks.recordEmail = async (accountId, n, ref, extra) => { state.recorded.push({ accountId, ref, ...extra }); };
}
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getTwilioCredDoc: async () => ({}), getEmailSettingsDoc: async () => ({}) });
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => { if (state.mailboxError) throw state.mailboxError; return state.mailbox; },
  sendFromMailbox: async (mb, m) => { state.mailboxSent.push(m); return { from: "owner@x.com", provider: "google", id: `gm${state.mailboxSent.length}` }; },
});
stub("../src/twilioMessaging.js", { deliverSms: async () => ({ sid: "SM1" }) });
stub("../src/email.js", {
  sendEmailInternal: async (m) => {
    if (state.internalErrors.length) throw state.internalErrors.shift();
    state.internal.push(m);
    return { success: true, id: `int${state.internal.length}`, provider: "ses", from: "team@subone.com" };
  },
});
const service = require("./helpers/fakeSender").fakeSender();

const volume = require("../src/lib/volumeEmail");
const marketing = require("../src/marketing");
const bulk = require("../src/bulkMessaging");
const guard = require("../src/growth/emailGuard");
const events = require("../src/growth/emailEvents");
const reputation = require("../src/growth/reputation");
const { emailSendProblem, emailFailureReason, emailBounceReason } = require("../src/lib/deliveryReason");

const sesError = (message, name) => Object.assign(new Error(message), name ? { name } : {});
const TOO_FAST = () => sesError("Maximum sending rate exceeded.", "TooManyRequestsException");
const PAUSED = () => Object.assign(new Error("AWS SES: Sending paused for this account."), { providerUnavailable: true, userMessage: "Email sending is paused for this account. The platform team has been alerted." });

const owner = { uid: "owner", email: "owner@x.com", name: "Olivia Owner" };
function seed(n = 3) {
  store.clear();
  service.reset();
  Object.assign(state, { mailbox: null, mailboxError: null, billing: null, internalErrors: [] });
  for (const k of ["released", "recorded", "mailboxSent", "internal"]) state[k].length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One" });
  store.set("Users/owner", { email: "owner@x.com", display_name: "Olivia Owner", status: "active", agency_id: "ag1", role: "agency_owner", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin" } } });
  for (let i = 1; i <= n; i++) store.set(`Contact/c${i}`, { sub_account_id: "s1", first_name: `Name${i}`, email: `c${i}@x.com`, tags: [] });
  store.set("Campaign/k1", { sub_account_id: "s1", name: "Promo", type: "email", subject: "Hi {{first_name}}", content: '<p>Hello <a href="https://shop.com">shop</a></p>', status: "draft", target: { mode: "all" }, owner_uid: "owner" });
}
const campaign = () => store.get("Campaign/k1");
const rows = (id = "k1") => [...store.entries()].filter(([k, v]) => k.startsWith("CampaignRecipient/") && v.campaign_id === id).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const count = (status, id) => rows(id).filter((r) => r.status === status).length;
const dispatch = async (opts = {}) => marketing.runCampaign({ campaign: await marketing.claimCampaign("k1", "s1"), accountId: "s1", sender: owner, ...opts });
const to = () => service.sent.map((m) => m.to);
const today = () => new Date().toISOString().slice(0, 10);
const day = (over) => store.set(`EmailDailyStats/s1_${today()}`, { sub_account_id: "s1", day: today(), sent: 0, hard_bounces: 0, complaints: 0, ...over });
const minutesAgo = (n) => new Date(Date.now() - n * 60000).toISOString();

// ---- campaigns ------------------------------------------------------------------------------------------------

test("campaign through the email service: tags, one-click unsubscribe headers, no service tracking, undelivered until reported", async () => {
  seed(2);
  store.set("Campaign/k1", { ...campaign(), from_email: "news@shop.com", from_name: "Shop News" });
  const res = await dispatch();
  assert.deepStrictEqual({ success: res.success, sent: res.sent, failed: res.failed, total: res.total }, { success: true, sent: 2, failed: 0, total: 2 });
  assert.deepStrictEqual(service.asked[0], { subAccountId: "s1", opts: { from: "news@shop.com", senderName: "Shop News" } });
  assert.strictEqual(service.asked.length, 1, "the sending account is looked up once per run, not per recipient");
  const row = rows().find((r) => r.email === "c1@x.com");
  const m = service.sent.find((x) => x.to === "c1@x.com");
  assert.strictEqual(m.subject, "Hi Name1");
  assert.deepStrictEqual(m.tags, { recipient_id: row.id, campaign_id: "k1", sub_account_id: "s1" });
  assert.strictEqual(m.category, "campaign");
  assert.strictEqual(m.disableTracking, true);
  assert.strictEqual(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.match(m.headers["List-Unsubscribe"], new RegExp(`^<https://.+/unsubscribe/${row.unsub_token}>$`));
  assert.match(m.html, new RegExp(`trackClick/${row.id}/0`));
  assert.deepStrictEqual([row.status, row.delivered, row.provider, row.email_account, row.links], ["sent", false, "ses", "platform", ["https://shop.com"]]);
  assert.match(row.provider_message_id, /^ses-message-/);
  assert.strictEqual(campaign().status, "completed");
  assert.strictEqual(campaign().sent_count, 2);
  assert.ok(!campaign().delivered_count, "delivered is what the delivery reports say");
  const act = [...store.values()].find((v) => v.type === "email" && v.contact_id === "c1");
  assert.deepStrictEqual([act.email_provider, act.email_account, act.campaign_recipient_id, act.provider_message_id, act.from_email], ["ses", "platform", row.id, row.provider_message_id, "team@subone.com"]);
  // billed to the platform wallet once per email, with the recipient's own key
  assert.deepStrictEqual(state.recorded.map((r) => r.account), ["platform", "platform"]);
  assert.ok(state.recorded.every((r) => /^cmp:k1:/.test(r.ticket.ref)));
  assert.strictEqual(store.get(`EmailDailyStats/s1_${today()}`).sent, 2);
});

test("a workspace on its own email account is neither billed from the platform wallet nor counted by the guard", async () => {
  seed(1);
  service.set({ account: "customer", managed: false });
  await dispatch();
  assert.strictEqual(state.recorded[0].account, "customer");
  assert.strictEqual(store.get(`EmailDailyStats/s1_${today()}`), undefined);
});

test("a connected mailbox carries the campaign as before (and gets the one-click header); the service is not used", async () => {
  seed(2);
  state.mailbox = { provider: "google", email: "owner@x.com" };
  const res = await dispatch();
  assert.strictEqual(res.sent, 2);
  assert.strictEqual(service.sent.length, 0);
  assert.strictEqual(state.mailboxSent.length, 2);
  assert.strictEqual(state.mailboxSent[0].headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.deepStrictEqual(rows().map((r) => r.delivered), [true, true], "a mailbox reports nothing back: accepted is delivered");
  assert.strictEqual(campaign().delivered_count, 2);
  assert.strictEqual(state.recorded.length, 0, "never metered");
});

test("email not set up, or the chosen mailbox gone: nothing is written and the plain reason comes back", async () => {
  seed(2);
  service.set({ ready: false, problem: "Email isn't set up yet. Ask the platform to connect AWS SES." });
  await assert.rejects(dispatch(), (e) => e.code === "failed-precondition" && /^Email isn't set up yet/.test(e.message));
  assert.strictEqual(rows().length, 0);
  seed(2);
  state.mailboxError = Object.assign(new Error("Gmail is not synchronized for your user."), { code: "failed-precondition" });
  await assert.rejects(dispatch(), /Gmail is not synchronized/);
  assert.strictEqual(rows().length, 0);
});

test("throttling is retried, slower, and fails nobody; nobody gets it twice", async () => {
  seed(25);
  let refused = 0;
  service.onSend = async () => { if (refused < 7) { refused += 1; throw TOO_FAST(); } };
  const res = await dispatch();
  assert.deepStrictEqual({ sent: res.sent, failed: res.failed }, { sent: 25, failed: 0 });
  assert.strictEqual(new Set(to()).size, 25);
  assert.strictEqual(service.sent.length, 25);
  assert.ok(service.waits.some((ms) => ms >= 1000), "it waited");
  assert.strictEqual(state.released.length, 7, "a refused email is not charged");
  assert.strictEqual(count("sent"), 25);
  assert.strictEqual(campaign().status, "completed");
});

test("throttled all the way: the campaign waits for the scheduler with everybody still in line", async () => {
  seed(3);
  service.onSend = async () => { throw TOO_FAST(); };
  const res = await dispatch();
  assert.deepStrictEqual({ continuing: res.continuing, sent: res.sent, failed: res.failed }, { continuing: true, sent: 0, failed: 0 });
  assert.strictEqual(count("pending"), 3);
  assert.strictEqual(campaign().status, "sending");
  assert.strictEqual(campaign().lease_until, null);
  // the scheduler continues it
  service.onSend = null;
  await marketing.handlers.campaignScheduler();
  assert.strictEqual(campaign().status, "completed");
  assert.deepStrictEqual(to().sort(), ["c1@x.com", "c2@x.com", "c3@x.com"]);
});

test("the account is paused before anything went out: one plain message, the campaign is handed back, nobody failed", async () => {
  seed(30);
  service.onSend = async () => { throw PAUSED(); };
  await assert.rejects(dispatch(), (e) => e.code === "failed-precondition" && e.message === "Email sending is paused for this account. The platform team has been alerted.");
  assert.strictEqual(count("failed"), 0);
  assert.strictEqual(count("pending"), 30);
  assert.strictEqual(service.sent.length, 0);
  assert.ok(!campaign().failed_count);
});

test("out of quota half way: paused with one message; Send again does only the rest, also for people added meanwhile", async () => {
  seed(30);
  service.onSend = async (m, n) => { if (n >= 10) throw sesError("Daily message quota exceeded.", "LimitExceededException"); };
  const res = await dispatch();
  assert.deepStrictEqual({ stopped: res.stopped, success: res.success }, { stopped: true, success: false });
  assert.match(res.message, /reached its sending limit/);
  assert.strictEqual(campaign().status, "paused");
  assert.strictEqual(campaign().paused_reason, "account");
  assert.match(campaign().last_error, /reached its sending limit/);
  assert.strictEqual(count("failed"), 0);
  const first = new Set(to());
  assert.strictEqual(first.size, campaign().sent_count);
  assert.strictEqual(store.has("CampaignDispatch/k1"), false, "nothing continues it on its own");

  store.set("Contact/new", { sub_account_id: "s1", first_name: "New", email: "new@x.com", tags: [] });
  store.set("Contact/c30", { ...store.get("Contact/c30"), dnd_settings: { email: true } }); // unsubscribed meanwhile
  service.onSend = null;
  const again = await dispatch();
  assert.strictEqual(again.success, true);
  assert.strictEqual(service.sent.length, new Set(to()).size, "nobody twice");
  assert.ok(to().includes("new@x.com"));
  assert.ok(!to().includes("c30@x.com") || first.has("c30@x.com"));
  assert.strictEqual(campaign().status, "completed");
  assert.strictEqual(campaign().last_error, null);
  assert.strictEqual(count("pending"), 0);
});

test("an unverified sender (or the SES sandbox) stops the run instead of failing every recipient", async () => {
  seed(20);
  service.onSend = async () => { throw sesError("Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: news@shop.com", "MessageRejected"); };
  await assert.rejects(dispatch(), /isn't verified, or the account is still in the SES sandbox/);
  assert.strictEqual(count("failed"), 0);
});

test("a problem with one address fails that one and the rest go out; an answer that got lost is not sent again", async () => {
  seed(4);
  service.onSend = async (m) => {
    if (m.to === "c2@x.com") throw sesError("Invalid domain name: domain name cannot be resolved", "BadRequestException");
    if (m.to === "c3@x.com") throw sesError("read ECONNRESET");
  };
  const res = await dispatch();
  assert.deepStrictEqual({ sent: res.sent, failed: res.failed }, { sent: 2, failed: 2 });
  const lost = rows().find((r) => r.email === "c3@x.com");
  assert.deepStrictEqual([lost.status, lost.interrupted], ["failed", true]);
  // SES did take it: its report corrects the record and the counters, once
  const report = { provider: "ses", event: "sent", sg_event_id: "ses_e1", sg_message_id: "0108019a-lost", recipient_id: lost.id, campaign_id: "k1", sub_account_id: "s1", timestamp: Date.now() / 1000 };
  assert.strictEqual(await events.applyEvent(report), "applied");
  assert.strictEqual(await events.applyEvent(report), "no_change");
  assert.deepStrictEqual([campaign().sent_count, campaign().failed_count], [3, 1]);
  assert.strictEqual(store.get(`CampaignRecipient/${lost.id}`).status, "sent");
  assert.strictEqual(store.get(`CampaignRecipient/${lost.id}`).provider_message_id, "0108019a-lost");
});

test("sending a campaign again retries who certainly did not get it, never who may have", async () => {
  seed(4);
  service.onSend = async (m, n) => {
    if (m.to === "c2@x.com") throw sesError("Invalid domain name", "BadRequestException");
    if (m.to === "c3@x.com") throw sesError("read ETIMEDOUT");
  };
  await dispatch();
  store.set("Campaign/k1", { ...campaign(), status: "paused" }); // as if it had stopped here
  service.onSend = null;
  await dispatch();
  assert.deepStrictEqual(to().sort(), ["c1@x.com", "c2@x.com", "c4@x.com"], "c3's email may be in their inbox");
  assert.deepStrictEqual([campaign().sent_count, campaign().failed_count], [3, 1]);
  // a workflow that adds c3 to the campaign does not send it either
  const c3 = rows().find((r) => r.email === "c3@x.com");
  assert.strictEqual(c3.id, marketing.recipientIdFor("k1", "c3"));
  const again = await marketing.sendRecipient({ ref: fakeDb.collection("CampaignRecipient").doc(c3.id), campaign: { id: "k1", ...campaign() }, contact: { id: "c3", ...store.get("Contact/c3") }, channel: "email", accountId: "s1", sender: owner });
  assert.deepStrictEqual(again, { ok: false, duplicate: true });
});

test("a worker that died: its rows are never sent again, the scheduler finishes the rest", async () => {
  seed(5);
  await dispatch({ budgetMs: -1 }); // claimed, recipients written, out of time before the first email
  assert.strictEqual(count("pending"), 5);
  const [a, b] = rows();
  store.set(`CampaignRecipient/${a.id}`, { ...store.get(`CampaignRecipient/${a.id}`), status: "sending" }); // nobody knows
  store.set(`CampaignRecipient/${b.id}`, { ...store.get(`CampaignRecipient/${b.id}`), status: "sending", accepted_at: minutesAgo(5) }); // SES said it took it
  store.set("Campaign/k1", { ...campaign(), lease_until: new Date(Date.now() + 60000).toISOString() });
  await marketing.handlers.campaignScheduler();
  assert.strictEqual(service.sent.length, 0, "its worker may still be running");
  store.set("Campaign/k1", { ...campaign(), lease_until: minutesAgo(1) });
  await marketing.handlers.campaignScheduler();
  assert.strictEqual(service.sent.length, 3);
  assert.ok(!to().includes(a.email) && !to().includes(b.email));
  assert.deepStrictEqual([store.get(`CampaignRecipient/${a.id}`).status, store.get(`CampaignRecipient/${b.id}`).status], ["failed", "sent"]);
  assert.deepStrictEqual([campaign().status, campaign().sent_count, campaign().failed_count], ["completed", 4, 1]);
  await marketing.handlers.campaignScheduler(); // nothing left
  assert.strictEqual(service.sent.length, 3);
});

test("two workers on one campaign cannot both send a recipient", async () => {
  seed(6);
  const claimed = await marketing.claimCampaign("k1", "s1");
  await assert.rejects(marketing.claimCampaign("k1", "s1"), /already being sent/);
  await assert.rejects(marketing.claimCampaign("k1", "s1", { resume: true }), /already being sent/);
  service.onSend = async (m) => {
    if (m.to !== "c1@x.com") return;
    service.onSend = null;
    for (const r of rows()) { // another worker sends somebody in the middle of it
      if (r.status === "pending") await marketing.sendRecipient({ ref: fakeDb.collection("CampaignRecipient").doc(r.id), from: "pending", campaign: { id: "k1", ...campaign() }, contact: { id: r.contact_id, ...store.get(`Contact/${r.contact_id}`) }, channel: "email", accountId: "s1", sender: owner });
    }
  };
  await marketing.runCampaign({ campaign: claimed, accountId: "s1", sender: owner });
  assert.strictEqual(service.sent.length, 6);
  assert.strictEqual(new Set(to()).size, 6);
});

test("the scheduler never sends for a status somebody wrote in the browser", async () => {
  seed(3);
  store.set("Campaign/k1", { ...campaign(), status: "sending", lease_until: null, dispatch_sender: { uid: "owner" }, audience_at: "2026-01-01T00:00:00.000Z" });
  await marketing.handlers.campaignScheduler();
  assert.strictEqual(service.sent.length, 0);
  assert.strictEqual(campaign().status, "failed");
  assert.match(campaign().last_error, /interrupted before it started/);
});

test("an empty wallet stops the campaign; billing that cannot answer is tried again", async () => {
  seed(12);
  state.billing = async () => { throw Object.assign(new Error("Wallet balance is too low, so sending is paused."), { code: "resource-exhausted" }); };
  await assert.rejects(dispatch(), /Wallet balance is too low/);
  assert.strictEqual(count("failed"), 0);
  seed(3);
  let busy = 2;
  state.billing = async () => { if (busy-- > 0) throw Object.assign(new Error("Billing is busy right now, so this was not sent."), { code: "unavailable" }); };
  const res = await dispatch();
  assert.deepStrictEqual({ sent: res.sent, failed: res.failed }, { sent: 3, failed: 0 });
});

test("A/B winner: held recipients survive a stop and a restart, each gets it once", async () => {
  seed(10);
  store.set("Campaign/k1", { ...campaign(), subject: "Subject A", ab_test: { enabled: true, subject_b: "Subject B", split_percent: 20, winner_after_hours: 2 } });
  const res = await dispatch();
  assert.deepStrictEqual({ sent: res.sent, held: res.held, ab: res.abTest }, { sent: 4, held: 6, ab: true });
  assert.strictEqual(campaign().ab_status, "testing");
  for (const r of rows().filter((x) => x.variant === "B")) store.set(`CampaignRecipient/${r.id}`, { ...store.get(`CampaignRecipient/${r.id}`), opened: true });
  service.onSend = async () => { throw PAUSED(); };
  const stopped = await marketing.sendAbWinner("k1", { force: true });
  assert.deepStrictEqual({ winner: stopped.winner, sent: stopped.sent, continuing: stopped.continuing }, { winner: "B", sent: 0, continuing: true });
  assert.strictEqual(count("held_for_winner"), 6);
  assert.match(campaign().last_error, /paused for this account/);
  assert.strictEqual(await marketing.sendAbWinner("k1", { force: true }), null, "it waits before it tries again");
  service.onSend = null;
  store.set("Campaign/k1", { ...campaign(), ab_lease_until: minutesAgo(1) });
  const [done] = await events.handlers.abWinnerSweep();
  assert.strictEqual(done.sent, 6);
  assert.ok(service.sent.slice(4).every((m) => m.subject === "Subject B"));
  assert.strictEqual(new Set(to()).size, 10);
  assert.strictEqual(campaign().ab_status, "done");
  assert.strictEqual(store.has("CampaignDispatch/k1"), false);
});

test("a campaign test goes out through the same account, untracked, and says plainly when it cannot", async () => {
  seed(1);
  const caller = { uid: "owner", profile: { email: "owner@x.com" } };
  const args = { accountId: "s1", caller, request: {}, subject: "[Test] Hi", html: "<p>Hi</p>", text: "Hi", fromName: "Shop", fromEmail: "news@shop.com" };
  assert.deepStrictEqual(await marketing.deliverTestEmail(args), { success: true, to: "owner@x.com" });
  assert.deepStrictEqual(service.asked[0].opts, { from: "news@shop.com", senderName: "Shop" });
  assert.deepStrictEqual([service.sent[0].to, service.sent[0].category, service.sent[0].disableTracking], ["owner@x.com", "campaign_test", true]);
  assert.strictEqual(state.recorded.length, 1);
  service.set({ ready: false, problem: "The domain shop.com is not verified yet." });
  await assert.rejects(marketing.deliverTestEmail(args), (e) => e.code === "failed-precondition" && e.message === "The domain shop.com is not verified yet.");
  service.set({ ready: true });
  service.onSend = async () => { throw PAUSED(); };
  await assert.rejects(marketing.deliverTestEmail(args), /Email sending is paused for this account/);
  assert.strictEqual(state.released.length, 1);
});

test("large accounts: contacts are read a page at a time and reading stops at the recipient limit", async () => {
  seed(0);
  for (let i = 0; i < 2600; i++) store.set(`Contact/x${i}`, { sub_account_id: "s1", first_name: "X", email: `x${i}@x.com`, tags: i % 2 ? ["VIP"] : [] });
  await assert.rejects(dispatch(), /exceeds the 2000 recipient dispatch limit/);
  assert.strictEqual(rows().length, 0);
  store.set("Campaign/k1", { ...campaign(), status: "draft", lease_until: null, target: { mode: "tagged", tag: "vip" } });
  const res = await dispatch({ budgetMs: -1 });
  assert.strictEqual(res.total, 1300);
  assert.strictEqual(count("pending"), 1300);
});

// ---- bulk email -----------------------------------------------------------------------------------------------

const caller = { uid: "owner", profile: { email: "owner@x.com", role: "agency_owner" } };
const ids = (n) => Array.from({ length: n }, (_, i) => `c${i + 1}`);
const startBulk = (n, over = {}) => bulk.createBulkAction({ accountId: "s1", caller, data: { action_name: "News", consent: true, channel: "email", subject: "Hi {{first_name}}", body: "<p>Hello</p>", contactIds: ids(n), delivery: { mode: "now" }, ...over }, tokenEmail: "owner@x.com" });
const action = (id) => store.get(`BulkAction/${id}`);

test("bulk email works for a workspace that set up nothing: tags, headers, counts, undelivered until reported", async () => {
  seed(3);
  const { actionId } = await startBulk(3);
  const out = await bulk.processBulkAction(actionId);
  assert.strictEqual(out.completed, true);
  assert.deepStrictEqual(to().sort(), ["c1@x.com", "c2@x.com", "c3@x.com"]);
  const row = rows(actionId).find((r) => r.email === "c1@x.com");
  const m = service.sent.find((x) => x.to === "c1@x.com");
  assert.deepStrictEqual(m.tags, { recipient_id: row.id, campaign_id: actionId, sub_account_id: "s1" });
  assert.strictEqual(m.category, "bulk");
  assert.match(m.headers["List-Unsubscribe"], new RegExp(row.unsub_token));
  assert.deepStrictEqual([action(actionId).stats.sent, action(actionId).stats.delivered], [3, 0]);
  assert.strictEqual(store.get(`EmailDailyStats/s1_${today()}`).sent, 3);
  // not set up: refused when it is started, in plain words
  service.set({ ready: false, problem: "Email isn't set up yet." });
  await assert.rejects(startBulk(3), (e) => e.code === "failed-precondition" && e.message === "Email isn't set up yet.");
});

test("bulk email: throttled rows wait and go out once; an account that cannot send pauses the job with one message", async () => {
  seed(14);
  const { actionId } = await startBulk(14);
  let refused = 0;
  service.onSend = async () => { if (refused < 6) { refused += 1; throw TOO_FAST(); } };
  const out = await bulk.processBulkAction(actionId);
  assert.deepStrictEqual([out.completed, out.sent, out.failed], [true, 14, 0]);
  assert.strictEqual(new Set(to()).size, 14);
  assert.strictEqual(service.sent.length, 14);

  seed(14);
  const second = (await startBulk(14)).actionId;
  service.onSend = async (m, n) => { if (n >= 5) throw PAUSED(); };
  const stopped = await bulk.processBulkAction(second);
  assert.strictEqual(stopped.stopped, "paused");
  const a = action(second);
  assert.deepStrictEqual([a.status, a.paused_reason, a.lease_until], ["paused", "account", null]);
  assert.match(a.last_error, /^Email sending is paused/);
  assert.deepStrictEqual([a.stats.sent, a.stats.failed, a.error_count], [5, 0, 0]);
  service.onSend = null;
  await bulk.applyControl(second, "s1", "resume");
  assert.strictEqual((await bulk.processBulkAction(second)).completed, true);
  assert.strictEqual(service.sent.length, 14);
  assert.strictEqual(new Set(to()).size, 14);
  assert.deepStrictEqual([action(second).stats.sent, action(second).stats.processed], [14, 14]);
});

test("bulk email: throttled all the way gives the job back to the scheduler; an empty wallet pauses it", async () => {
  seed(3);
  const { actionId } = await startBulk(3);
  service.onSend = async () => { throw TOO_FAST(); };
  const out = await bulk.processBulkAction(actionId);
  assert.strictEqual(out.completed, false);
  assert.ok(Date.parse(out.nextRunAt) > Date.now() + 30000);
  assert.strictEqual(count("pending", actionId), 3);
  service.onSend = null;
  state.billing = async () => { throw Object.assign(new Error("Wallet balance is too low, so sending is paused."), { code: "resource-exhausted" }); };
  store.set(`BulkAction/${actionId}`, { ...action(actionId), next_run_at: minutesAgo(1) });
  const wallet = await bulk.processBulkAction(actionId);
  assert.deepStrictEqual([wallet.wallet, action(actionId).paused_reason, count("pending", actionId)], [true, "wallet", 3]);
});

test("bulk email: a job whose account went away between runs pauses before it touches anybody", async () => {
  seed(2);
  const { actionId } = await startBulk(2);
  service.set({ ready: false, problem: "AWS SES refused the saved keys." });
  const out = await bulk.processBulkAction(actionId);
  assert.strictEqual(out.stopped, "paused");
  assert.strictEqual(action(actionId).last_error, "AWS SES refused the saved keys.");
  assert.strictEqual(count("pending", actionId), 2);
});

test("bulk email: the rows of a worker that died are settled by their own reports, never resent", async () => {
  seed(4);
  const { actionId } = await startBulk(4);
  const [a, b] = rows(actionId);
  store.set(`CampaignRecipient/${a.id}`, { ...store.get(`CampaignRecipient/${a.id}`), status: "sending", delivered: true });
  store.set(`CampaignRecipient/${b.id}`, { ...store.get(`CampaignRecipient/${b.id}`), status: "sending" });
  await bulk.processBulkAction(actionId);
  assert.strictEqual(service.sent.length, 2);
  assert.deepStrictEqual([store.get(`CampaignRecipient/${a.id}`).status, store.get(`CampaignRecipient/${b.id}`).status], ["sent", "failed"]);
  assert.deepStrictEqual([action(actionId).stats.sent, action(actionId).stats.failed, action(actionId).stats.processed], [3, 1, 4]);
});

// ---- the deliverability guard ---------------------------------------------------------------------------------

test("guard: the limits (complaints above 0.3%, hard bounces above 8%, at least 200 sends)", () => {
  const v = (sent, hardBounces, complaints) => guard.verdict({ sent, hardBounces, complaints }).blocked;
  assert.strictEqual(v(199, 100, 50), false, "too few sends to judge");
  assert.strictEqual(v(1000, 80, 0), false);
  assert.strictEqual(v(1000, 81, 0), true);
  assert.strictEqual(v(1000, 0, 3), false);
  assert.strictEqual(v(1000, 0, 4), true);
  assert.match(guard.verdict({ sent: 1000, hardBounces: 120, complaints: 0 }).reason, /12\.0% of its last 1,000 emails went to addresses that don't exist \(the limit is 8%\)/);
  assert.match(guard.verdict({ sent: 1000, hardBounces: 0, complaints: 5 }).reason, /0\.50% .* reported as spam \(the limit is 0\.3%\)/);
});

test("guard: campaigns and bulk email stop, admins and the agency are told once; mailboxes and own accounts go on", async () => {
  seed(3);
  store.set("Users/agency", { email: "agency@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Users/staff", { email: "st@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "staff" } } });
  day({ sent: 500, hard_bounces: 60 });
  await assert.rejects(dispatch(), (e) => e.code === "failed-precondition" && /Bulk email is stopped for this workspace: 12\.0%/.test(e.message));
  await assert.rejects(startBulk(3), /Bulk email is stopped for this workspace/);
  assert.strictEqual(service.sent.length, 0);
  const bells = [...store.entries()].filter(([k]) => k.startsWith("Notification/")).map(([, v]) => v);
  assert.deepStrictEqual(bells.map((b) => b.user_id).sort(), ["agency", "owner"]);
  assert.ok(bells.every((b) => b.type === "email_paused" && /12\.0%/.test(b.body) && b.title === "Bulk email is stopped for Sub One" && b.sub_account_id === "s1"));
  for (const k of [...store.keys()]) if (k.startsWith("Notification/")) store.delete(k);
  await assert.rejects(startBulk(3), /stopped/);
  assert.ok(![...store.keys()].some((k) => k.startsWith("Notification/")), "told once per block");
  // its own account answers to that provider
  service.set({ account: "customer" });
  assert.strictEqual(await guard.volumeBlock("s1", "customer"), null);
  assert.ok((await startBulk(3)).actionId);
  // other workspaces are not affected
  assert.strictEqual(await guard.volumeBlock("s2", "platform"), null);
  // a mailbox is the person's own
  store.set("Campaign/k1", { ...campaign(), status: "draft", lease_until: null });
  state.mailbox = { provider: "google" };
  assert.strictEqual((await dispatch()).sent, 3);
});

test("guard: a running bulk job stops when its own bounces come in, and old days drop out of the window", async () => {
  seed(120);
  const { actionId } = await startBulk(120);
  service.onSend = async (m, n) => { if (n === 60) store.set(`BulkAction/${actionId}`, { ...action(actionId), stats: { ...action(actionId).stats, hard_bounced: 5 } }); };
  const out = await bulk.processBulkAction(actionId);
  assert.strictEqual(out.stopped, "paused");
  assert.strictEqual(action(actionId).paused_reason, "deliverability");
  assert.match(action(actionId).last_error, /of these emails bounced \(the limit is 4%\)/);
  assert.ok(count("pending", actionId) > 0);

  seed(1);
  const old = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  store.set(`EmailDailyStats/s1_${old(6)}`, { sent: 500, hard_bounces: 100 });
  assert.match(await guard.volumeBlock("s1", "platform"), /20\.0%/);
  store.delete(`EmailDailyStats/s1_${old(6)}`);
  store.set(`EmailDailyStats/s1_${old(7)}`, { sent: 500, hard_bounces: 100 });
  assert.strictEqual(await guard.volumeBlock("s1", "platform"), null);
});

test("a campaign that starts to bounce pauses itself and keeps the rest (it used to end as completed)", async () => {
  seed(80);
  service.onSend = async (m, n) => { if (n === 50) store.set("Campaign/k1", { ...campaign(), hard_bounce_count: 4 }); };
  const res = await dispatch();
  assert.strictEqual(res.stopped, true);
  assert.deepStrictEqual([campaign().status, campaign().paused_reason], ["paused", "high_bounce_rate_protection"]);
  assert.ok(count("pending") > 0);
  // the list was cleaned: Send does the rest
  service.onSend = null;
  assert.strictEqual((await dispatch()).success, true);
  assert.strictEqual(new Set(to()).size, 80);
  assert.strictEqual(service.sent.length, 80);
});

// ---- review requests ------------------------------------------------------------------------------------------

const reviewSeed = (n = 2) => {
  seed(n);
  store.set("ReputationSettings/s1", { sub_account_id: "s1", google_review_url: "https://g.page/r/abc/review" });
};
const requestReview = (id) => reputation.sendReviewRequestToContact({ subAccountId: "s1", subAccount: { id: "s1", name: "Sub One", agency_id: "ag1" }, contact: { id, ...store.get(`Contact/${id}`) }, channel: "email", sentBy: { uid: "owner", name: "Olivia" } });

test("review request by email: the shared sender, unsubscribe headers, a row that bounces and unsubscribes can find", async () => {
  reviewSeed();
  const r = await requestReview("c1");
  assert.strictEqual(r.ok, true);
  const m = state.internal[0];
  const [rowKey, row] = [...store.entries()].find(([k, v]) => k.startsWith("CampaignRecipient/") && v.parent_collection === "ReviewRequest");
  assert.deepStrictEqual([m.to, m.subAccountId, m.category, m.disableTracking], ["c1@x.com", "s1", "review_request", true]);
  assert.deepStrictEqual(m.tags, { recipient_id: rowKey.split("/")[1] });
  assert.match(m.headers["List-Unsubscribe"], new RegExp(`unsubscribe/${row.unsub_token}`));
  assert.match(m.html, /g\.page/);
  assert.ok(!/trackClick|trackOpen/.test(m.html), "the review link itself is not rewritten");
  assert.deepStrictEqual([row.status, row.provider_message_id, row.email_account], ["sent", "int1", "platform"]);
  const act = [...store.values()].find((v) => v.review_request);
  assert.deepStrictEqual([act.email_provider, act.provider_message_id], ["ses", "int1"]);
  // too fast: the same email waits and goes out
  state.internalErrors = [TOO_FAST(), TOO_FAST()];
  assert.strictEqual((await requestReview("c2")).ok, true);
  assert.strictEqual(state.internal.length, 2);
});

test("review request: an account that cannot send says so and stops the list", async () => {
  reviewSeed();
  state.internalErrors = [PAUSED()];
  const r = await requestReview("c1");
  assert.deepStrictEqual([r.ok, r.stop], [false, true]);
  assert.match(r.reason, /^Email sending is paused/);
  service.set({ ready: false, problem: "Email isn't set up yet." });
  const off = await requestReview("c2");
  assert.deepStrictEqual([off.ok, off.stop, off.reason], [false, true, "Email isn't set up yet."]);
});

// ---- pacing and reasons ---------------------------------------------------------------------------------------

test("pacer: spaced below the account's rate, slower when refused, back up when accepted", async () => {
  const real = { now: volume.deps.now, sleep: volume.deps.sleep };
  let clock = 0;
  volume.deps.now = () => clock;
  volume.deps.sleep = async (ms) => { clock += ms; };
  try {
    const p = volume.createPacer(10);
    for (let i = 0; i < 11; i++) await p.take();
    assert.strictEqual(Math.round(clock), 1000, "10 a second");
    p.slowDown();
    assert.strictEqual(p.rate, 5);
    for (let i = 0; i < 20; i++) p.slowDown();
    assert.strictEqual(p.rate, volume.MIN_PER_SECOND);
    for (let i = 0; i < 2000; i++) p.ok();
    assert.strictEqual(p.rate, 10, "never above where it started");
  } finally {
    Object.assign(volume.deps, real);
  }
  assert.strictEqual(volume.perSecondOf({ settings: { ses: { max_send_rate: 1 } } }), 1, "SES sandbox");
  assert.ok(volume.perSecondOf({ settings: { ses: { max_send_rate: 14 } } }) < 14, "room for everything else");
  assert.strictEqual(volume.perSecondOf({}), volume.DEFAULT_PER_SECOND);
  assert.strictEqual(volume.pacerFor({ account: "platform" }, "s1"), volume.pacerFor({ account: "platform" }, "s2"), "one account, one pacer");
  assert.notStrictEqual(volume.pacerFor({ account: "customer" }, "s1"), volume.pacerFor({ account: "customer" }, "s2"));
});

test("what a failed send means, in words", () => {
  const kind = (message, extra) => emailSendProblem(Object.assign(new Error(message), extra)).kind;
  assert.strictEqual(kind("Maximum sending rate exceeded."), "throttle");
  assert.strictEqual(kind("x", { status: 429 }), "throttle");
  assert.strictEqual(kind("x", { name: "TooManyRequestsException" }), "throttle");
  assert.strictEqual(kind("Daily message quota exceeded.", { name: "ThrottlingException" }), "account");
  assert.strictEqual(kind("SendGrid: Maximum credits exceeded", { status: 401 }), "account");
  assert.strictEqual(kind("x", { name: "SendingPausedException" }), "account");
  assert.strictEqual(kind("x", { name: "AccountSuspendedException" }), "account");
  assert.strictEqual(kind("The security token included in the request is invalid."), "account");
  assert.strictEqual(kind("x", { providerUnavailable: true }), "account");
  // lib/emailSender.js says what it found out
  for (const code of ["sandbox", "from_not_verified", "account_paused", "quota", "credentials", "not_ready"]) assert.strictEqual(kind("AWS SES: x", { code }), "account", code);
  assert.strictEqual(kind("AWS SES: x", { code: "throttled" }), "throttle");
  assert.strictEqual(kind("AWS SES: x", { code: "bad_request" }), "recipient");
  assert.strictEqual(kind("Invalid domain name"), "recipient");
  assert.strictEqual(emailSendProblem(new Error("read ECONNRESET")).uncertain, true);
  assert.strictEqual(emailSendProblem(new Error("Invalid domain name")).uncertain, false);
  assert.strictEqual(emailFailureReason(new Error("AWS SES: The security token included in the request is invalid.")), "The email service refused the account's keys. Check them in Settings > Email Services.");
  assert.strictEqual(emailFailureReason(new Error("AWS SES: Invalid domain name")), "The email service refused this email: Invalid domain name");
  assert.strictEqual(emailBounceReason({ permanent: true, subType: "NoEmail" }), "The email address doesn't exist.");
  assert.strictEqual(emailBounceReason({ permanent: false, subType: "MailboxFull" }), "The recipient's mailbox is full.");
  assert.match(emailBounceReason({ permanent: true, subType: "OnAccountSuppressionList" }), /no longer delivers to it/);
  assert.strictEqual(emailBounceReason({ permanent: true, subType: "General", diagnostic: "smtp; 550 5.1.1 user unknown" }), "The email address can't receive email: 550 5.1.1 user unknown");
});

test("nothing in the volume senders decides the provider itself or mentions SendGrid to people", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  for (const f of ["marketing.js", "bulkMessaging.js", "growth/reputation.js", "automation/runner.js", "automation/actions/tasks.js", "automation/actions/commerce.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "../src", f), "utf8");
    assert.doesNotMatch(src, /@sendgrid\/mail|lib\/sendgrid"|resolveEmailProvider|determineProvider|hasSendGrid/, f);
    assert.doesNotMatch(src, /configure SendGrid|add SendGrid/i, f);
  }
});
