/**
 * Social Planner publishing engine and the features that create posts (functions/src/social/publisher.js, posts.js,
 * features.js), on the in-memory Firestore with a fake network:
 *   - the lease: two runs at once publish once; a published account is never sent again
 *   - retries with backoff for retryable failures, then giving up; reconnect errors; timeouts are not retried blindly
 *   - an account left "publishing" by a crashed run is failed ("check before retrying"), not posted twice
 *   - async uploads are polled; a post's status from its accounts (published / partial / failed)
 *   - composer save rules (validation per network, IST scheduling, drafts, edits, delete, retry)
 *   - Bulk CSV import, Evergreen slots, Recurring Posts and RSS feeds: IST maths and no duplicates when a sweep repeats
 */
const test = require("node:test");
const assert = require("node:assert");
const h = require("./helpers/socialHarness").setup({ "SubAccount/S1": { name: "Chai Shop", agency_id: "A", timezone: "Asia/Kolkata" } });
const { seedAccount } = require("./helpers/socialHarness");

const model = require("../src/social/model");
const publisher = require("../src/social/publisher");
const posts = require("../src/social/posts");
const features = require("../src/social/features");
const config = require("../src/social/config");

features.deps.assertPublicUrl = async (url) => {
  if (/localhost|127\.0\.0\.1|169\.254/.test(url)) throw new Error("That address isn't public.");
};

const TZ = "Asia/Kolkata";
const who = { subAccountId: "S1", agencyId: "A", uid: "u1", name: "Asha" };
const ist = (date, time) => model.localToUtcMs(date, time, TZ);
const NOW = ist("2026-11-23", "10:00"); // a Monday, 10:00 IST
let bsky; // the connected Bluesky account

async function freshDb() {
  for (const k of [...h.db.store.keys()]) if (!k.startsWith("SubAccount/")) h.db.store.delete(k);
  h.reset();
  config.clearCache();
  bsky = await seedAccount(h, { network: "bluesky", externalId: "did:plc:abc", name: "Chai Shop", username: "chai.bsky.social", token: "AJ", refresh: "RJ", expiresMs: NOW + 3600 * 1000, extra: { pds: "https://pds.example.net", did: "did:plc:abc", identifier: "chai.bsky.social" }, secret: "abcd-efgh-ijkl-mnop" });
}

let rkey = 0;
function bskyOk() {
  h.route("POST", /createRecord/, () => ({ body: { uri: `at://did:plc:abc/app.bsky.feed.post/r${++rkey}`, cid: `cid${rkey}` } }));
}
const getPost = async (id) => (await h.db.collection("SocialPost").doc(id).get()).data();

async function scheduled(text = "Fresh chai at 10", whenMs = NOW, extra = {}) {
  const r = await posts.savePost(who, { mode: "schedule", scheduled_ms: whenMs, account_ids: [bsky.accountId], post: { text, ...extra } }, { tz: TZ, now: whenMs - 60 * 60 * 1000 });
  return r.id;
}

test.beforeEach(freshDb);

// ---- engine ------------------------------------------------------------------------------------

test("publishing: due post goes out once; a second run, or one racing it, does nothing", async () => {
  bskyOk();
  const id = await scheduled();
  const [a, b] = await Promise.all([publisher.processPost(id, { now: NOW }), publisher.processPost(id, { now: NOW })]);
  assert.deepStrictEqual([a.claimed, b.claimed].sort(), [false, true], "exactly one run holds the lease");
  assert.strictEqual(h.callsTo(/createRecord/).length, 1, "posted exactly once");
  const p = await getPost(id);
  assert.strictEqual(p.status, "published");
  assert.strictEqual(p.due_ms, null);
  assert.strictEqual(p.lease_until_ms, 0);
  const t = p.targets[bsky.accountId];
  assert.strictEqual(t.status, "published");
  assert.strictEqual(t.permalink, "https://bsky.app/profile/chai.bsky.social/post/r1");
  await publisher.publishDue({ now: NOW + 5 * 60 * 1000 });
  assert.strictEqual(h.callsTo(/createRecord/).length, 1, "a published post is never sent again");
});

test("publishing: a post that isn't due, or a draft, is left alone by the sweep", async () => {
  bskyOk();
  await scheduled("Later", NOW + 3600 * 1000);
  await posts.savePost(who, { mode: "draft", account_ids: [bsky.accountId], post: { text: "Just a draft" } }, { tz: TZ, now: NOW });
  const ran = await publisher.publishDue({ now: NOW });
  assert.strictEqual(ran.length, 0);
  assert.strictEqual(h.callsTo(/createRecord/).length, 0);
});

test("publishing: retryable failures back off 1, 5, 15, 60 minutes, then the account fails with the reason", async () => {
  h.route("POST", /createRecord/, () => ({ status: 429, body: { error: "RateLimitExceeded" } }));
  await h.db.collection("SocialCredential").doc(bsky.credentialId).update({ expires_ms: NOW + 10 * 86400000 });
  const id = await scheduled();
  let now = NOW;
  const delays = [];
  for (let i = 0; i < 4; i++) {
    await publisher.processPost(id, { now });
    const p = await getPost(id);
    const t = p.targets[bsky.accountId];
    assert.strictEqual(t.status, "retrying");
    assert.strictEqual(p.status, "publishing");
    assert.strictEqual(p.due_ms, t.next_ms, "the post is due again when the retry is");
    delays.push((t.next_ms - now) / 60000);
    // Nothing happens before the retry is due
    await publisher.processPost(id, { now: t.next_ms - 1000 });
    now = t.next_ms;
  }
  assert.deepStrictEqual(delays, [1, 5, 15, 60]);
  await publisher.processPost(id, { now });
  const p = await getPost(id);
  assert.strictEqual(p.status, "failed");
  assert.match(p.targets[bsky.accountId].error, /limiting how fast posts can go out\. Gave up after 5 tries\./);
  assert.strictEqual(h.callsTo(/createRecord/).length, 5);
});

test("publishing: a retry that then succeeds publishes; the post is 'published'", async () => {
  let n = 0;
  h.route("POST", /createRecord/, () => (++n === 1 ? { status: 502, body: {} } : { body: { uri: "at://did:plc:abc/app.bsky.feed.post/ok", cid: "c" } }));
  const id = await scheduled();
  await publisher.processPost(id, { now: NOW });
  assert.strictEqual((await getPost(id)).targets[bsky.accountId].status, "retrying");
  await publisher.publishDue({ now: NOW + 61 * 1000 });
  const p = await getPost(id);
  assert.strictEqual(p.status, "published");
  assert.strictEqual(p.targets[bsky.accountId].attempts, 1);
});

test("publishing: a run that died mid-call leaves the account 'publishing'; the next run fails it instead of posting twice", async () => {
  bskyOk();
  const id = await scheduled();
  await h.db.collection("SocialPost").doc(id).update({ [`targets.${bsky.accountId}.status`]: "publishing", lease_until_ms: NOW - 1, status: "publishing" });
  await publisher.processPost(id, { now: NOW });
  const p = await getPost(id);
  assert.strictEqual(p.status, "failed");
  assert.match(p.targets[bsky.accountId].error, /may or may not have gone out/);
  assert.strictEqual(h.callsTo(/createRecord/).length, 0);
});

test("publishing: a timeout while publishing is not retried blindly", async () => {
  h.route("POST", /createRecord/, () => ({ throw: Object.assign(new Error("aborted"), { name: "AbortError" }) }));
  const id = await scheduled();
  await publisher.processPost(id, { now: NOW });
  const t = (await getPost(id)).targets[bsky.accountId];
  assert.strictEqual(t.status, "failed");
  assert.strictEqual(t.error_code, "uncertain");
});

test("publishing: whoever made the post hears that it did not go out (bell and email), a published post is not news", async () => {
  h.db.store.set("Users/u1", { email: "author@team.test", status: "active", assigned_subaccounts: ["S1"] });
  const about = (coll) => h.db.ids(coll).map((x) => h.db.store.get(`${coll}/${x}`)).filter((n) => n.type === "social_post_failed");
  h.route("POST", /createRecord/, () => ({ throw: Object.assign(new Error("aborted"), { name: "AbortError" }) }));
  const id = await scheduled();
  await publisher.processPost(id, { now: NOW });
  const [bell] = about("Notification");
  assert.deepStrictEqual([bell.user_id, bell.title, bell.link, bell.record_id], ["u1", "Your post did not go out: Bluesky", "/account/S1/marketing?tab=social", id]);
  assert.strictEqual(about("NotificationEmail").length, 1);
  bskyOk();
  const ok = await scheduled("Another one");
  await publisher.processPost(ok, { now: NOW });
  assert.strictEqual((await getPost(ok)).status, "published");
  assert.strictEqual(about("Notification").length, 1);
});

test("publishing: a revoked sign-in fails the post and marks the account 'needs reconnect'; later posts fail without calling the network", async () => {
  h.route("POST", /createRecord/, () => ({ status: 401, body: { error: "AuthenticationRequired" } }));
  const id = await scheduled();
  await publisher.processPost(id, { now: NOW });
  const t = (await getPost(id)).targets[bsky.accountId];
  assert.strictEqual(t.status, "failed");
  assert.strictEqual(t.reconnect, true);
  const acc = (await h.db.collection("SocialAccount").doc(bsky.accountId).get()).data();
  assert.strictEqual(acc.status, "needs_reconnect");
  // A post scheduled earlier for the same account
  await h.db.collection("SocialAccount").doc(bsky.accountId).update({ status: "connected" });
  const id2 = await scheduled("Second");
  await h.db.collection("SocialAccount").doc(bsky.accountId).update({ status: "needs_reconnect", last_error: "Reconnect Bluesky." });
  h.reset();
  await publisher.processPost(id2, { now: NOW });
  assert.strictEqual((await getPost(id2)).targets[bsky.accountId].error, "Reconnect Bluesky.");
  assert.strictEqual(h.calls.length, 0);
});

test("publishing: an account disconnected after scheduling fails with a clear reason", async () => {
  const id = await scheduled();
  await h.db.collection("SocialAccount").doc(bsky.accountId).delete();
  await publisher.processPost(id, { now: NOW });
  assert.match((await getPost(id)).targets[bsky.accountId].error, /disconnected before this post went out/);
});

test("publishing: the Bluesky session is refreshed before it expires, and on ExpiredToken once more", async () => {
  bskyOk();
  await h.db.collection("SocialCredential").doc(bsky.credentialId).update({ expires_ms: NOW + 60 * 1000 });
  const jwt = (s) => `x.${Buffer.from(JSON.stringify({ exp: s })).toString("base64url")}.y`;
  h.route("POST", /refreshSession/, () => ({ body: { did: "did:plc:abc", handle: "chai.bsky.social", accessJwt: jwt(Math.floor(NOW / 1000) + 7200), refreshJwt: jwt(Math.floor(NOW / 1000) + 86400 * 60) } }));
  const id = await scheduled();
  await publisher.processPost(id, { now: NOW });
  assert.strictEqual((await getPost(id)).status, "published");
  assert.strictEqual(h.callsTo(/refreshSession/).length, 1);
  assert.strictEqual(h.callsTo(/createRecord/)[0].headers.Authorization.startsWith("Bearer x."), true, "posted with the new session");
});

test("publishing: a refusal fails that account only; one published + one failed is 'partial'; per-network rules block scheduling", async () => {
  const second = await seedAccount(h, { network: "bluesky", externalId: "did:plc:two", name: "Two", token: "AJ2", expiresMs: NOW + 86400000, extra: { pds: "https://pds2.example.net" } });
  h.route("POST", /pds\.example\.net\/xrpc\/com\.atproto\.repo\.createRecord/, () => ({ body: { uri: "at://did:plc:abc/app.bsky.feed.post/ok", cid: "c" } }));
  h.route("POST", /pds2\.example\.net\/xrpc\/com\.atproto\.repo\.createRecord/, () => ({ status: 400, body: { error: "InvalidRequest", message: "Record too large" } }));
  const r = await posts.savePost(who, { mode: "schedule", scheduled_ms: NOW, account_ids: [bsky.accountId, second.accountId], post: { text: "Both" } }, { tz: TZ, now: NOW - 60000 });
  await publisher.processPost(r.id, { now: NOW });
  const p = await getPost(r.id);
  assert.strictEqual(p.status, "partial");
  assert.strictEqual(p.targets[bsky.accountId].status, "published");
  assert.strictEqual(p.targets[second.accountId].error, "Bluesky rejected the post: Record too large");
  assert.deepStrictEqual([p.published_count, p.failed_count], [1, 1]);
  // Retrying sends only the failed account again
  h.reset();
  h.route("POST", /createRecord/, () => ({ body: { uri: "at://did:plc:two/app.bsky.feed.post/ok2", cid: "c2" } }));
  await posts.retryPost(who, r.id, null, { now: NOW + 60000 });
  await publisher.processPost(r.id, { now: NOW + 60000 });
  assert.strictEqual(h.callsTo(/createRecord/).length, 1);
  assert.strictEqual((await getPost(r.id)).status, "published");
  // YouTube needs a video: refused when scheduling, with the network named
  const yt = await seedAccount(h, { network: "youtube", externalId: "UC1", name: "Chai TV", token: "G" });
  const err = await posts.savePost(who, { mode: "schedule", scheduled_ms: NOW, account_ids: [bsky.accountId, yt.accountId], post: { text: "Both", overrides: { youtube: { title: "x" } } } }, { tz: TZ, now: NOW - 60000 }).catch((e) => e);
  assert.ok(err instanceof posts.PostError);
  assert.match(err.message, /YouTube: YouTube needs exactly one video/);
  assert.ok(err.details.validation.youtube.some((i) => i.code === "needs_video"));
});

test("publishing: a network not set up by the platform admin fails with that sentence", async () => {
  const fb = await seedAccount(h, { network: "facebook", externalId: "555", name: "Chai Page", token: "PT" });
  const id = await posts.savePost(who, { mode: "schedule", scheduled_ms: NOW, account_ids: [fb.accountId], post: { text: "Hello" } }, { tz: TZ, now: NOW - 60000 });
  await publisher.processPost(id.id, { now: NOW });
  assert.match((await getPost(id.id)).targets[fb.accountId].error, /isn't set up by the platform admin/);
});

test("publishing: an Instagram Reel is uploaded, polled while processing, then published", async () => {
  const ig = await seedAccount(h, { network: "instagram", externalId: "ig1", name: "chai.shop", token: "PT" });
  await h.db.collection("PlatformSecret").doc("meta").set({ app_id: "1234567", app_secret: "abcdefabcdefabcdef12", verify_token: "verifytoken1" });
  require("../src/conversations/meta/config").clearConfigCache();
  await config.writeSocialConfig({ meta: { enabled: true } });
  h.route("POST", /\/ig1\/media\?/, () => ({ body: { id: "cv" } }));
  h.route("GET", /\/cv\?/, () => ({ body: { status_code: "IN_PROGRESS" } }));
  const reel = { url: "https://cdn.example.com/r.mp4", type: "video", mime: "video/mp4", name: "r.mp4", size: 1000, duration_s: 15, width: 1080, height: 1920 };
  const { id } = await posts.savePost(who, { mode: "schedule", scheduled_ms: NOW, account_ids: [ig.accountId], post: { text: "Reel", media: [reel] } }, { tz: TZ, now: NOW - 60000 });
  await publisher.processPost(id, { now: NOW });
  let p = await getPost(id);
  assert.strictEqual(p.targets[ig.accountId].status, "processing");
  assert.strictEqual(p.status, "publishing");
  assert.strictEqual(p.due_ms, NOW + 30000);
  await publisher.publishDue({ now: NOW + 30000 });
  p = await getPost(id);
  assert.strictEqual(p.targets[ig.accountId].polls, 2);
  h.route("GET", /\/cv\?/, () => ({ body: { status_code: "FINISHED" } }));
  h.route("POST", /media_publish/, () => ({ body: { id: "m1" } }));
  h.route("GET", /\/m1\?/, () => ({ body: { permalink: "https://www.instagram.com/reel/x/" } }));
  await publisher.publishDue({ now: NOW + 60000 });
  p = await getPost(id);
  assert.strictEqual(p.status, "published");
  assert.strictEqual(p.targets[ig.accountId].permalink, "https://www.instagram.com/reel/x/");
  assert.strictEqual(h.callsTo(/media_publish/).length, 1);
});

// ---- composer saves ----------------------------------------------------------------------------

test("save: schedules at a wall-clock time in IST, refuses past times and invalid posts, keeps drafts loose", async () => {
  const r = await posts.savePost(who, { mode: "schedule", date: "2026-11-25", time: "18:30", account_ids: [bsky.accountId], post: { text: "Evening" } }, { tz: TZ, now: NOW });
  const p = await getPost(r.id);
  assert.strictEqual(p.scheduled_at, "2026-11-25T13:00:00.000Z", "18:30 IST is 13:00 UTC");
  assert.strictEqual(p.due_ms, p.scheduled_ms);
  assert.strictEqual(p.targets[bsky.accountId].status, "pending");
  await assert.rejects(posts.savePost(who, { mode: "schedule", date: "2026-11-22", time: "09:00", account_ids: [bsky.accountId], post: { text: "x" } }, { tz: TZ, now: NOW }), /already passed/);
  await assert.rejects(posts.savePost(who, { mode: "schedule", date: "2026-11-25", time: "09:00", account_ids: [bsky.accountId], post: { text: "x".repeat(301) } }, { tz: TZ, now: NOW }), /Bluesky allows 300 characters/);
  await assert.rejects(posts.savePost(who, { mode: "schedule", date: "2026-11-25", time: "09:00", account_ids: [], post: { text: "x" } }, { tz: TZ, now: NOW }), /at least one account/);
  const d = await posts.savePost(who, { mode: "draft", account_ids: [bsky.accountId], post: { text: "x".repeat(400) } }, { tz: TZ, now: NOW });
  assert.strictEqual((await getPost(d.id)).status, "draft", "a draft may be over the limit while being worked on");
  assert.strictEqual((await getPost(d.id)).due_ms, null);
});

test("save: accounts of another sub-account can't be used", async () => {
  const other = await seedAccount(h, { sub: "S2", network: "bluesky", externalId: "did:plc:zzz", name: "Other" });
  await assert.rejects(posts.savePost(who, { mode: "draft", account_ids: [other.accountId], post: { text: "x" } }, { tz: TZ, now: NOW }), /isn't connected to this sub-account/);
});

test("save: editing a scheduled post replaces its accounts; published posts can't be edited; delete and retry", async () => {
  const second = await seedAccount(h, { network: "bluesky", externalId: "did:plc:two", name: "Two" });
  const r = await posts.savePost(who, { mode: "schedule", scheduled_ms: NOW + 3600000, account_ids: [bsky.accountId, second.accountId], post: { text: "v1" } }, { tz: TZ, now: NOW });
  await posts.savePost(who, { id: r.id, mode: "schedule", scheduled_ms: NOW + 7200000, account_ids: [second.accountId], post: { text: "v2" } }, { tz: TZ, now: NOW });
  const p = await getPost(r.id);
  assert.deepStrictEqual(Object.keys(p.targets), [second.accountId]);
  assert.strictEqual(p.text, "v2");
  assert.strictEqual(p.created_by, "u1", "kept from the first save");
  h.route("POST", /createRecord/, () => ({ status: 400, body: { error: "InvalidRequest", message: "bad record" } }));
  await publisher.processPost(r.id, { now: NOW + 7200000 });
  assert.strictEqual((await getPost(r.id)).status, "failed");
  bskyOk();
  const rr = await posts.retryPost(who, r.id, null, { now: NOW + 7300000 });
  assert.strictEqual(rr.retried, 1);
  await publisher.processPost(r.id, { now: NOW + 7300000 });
  assert.strictEqual((await getPost(r.id)).status, "published");
  await assert.rejects(posts.savePost(who, { id: r.id, mode: "draft", account_ids: [], post: { text: "v3" } }, { tz: TZ, now: NOW }), /can't be edited/);
  const del = await posts.deletePost(who, r.id, { now: NOW + 7400000 });
  assert.strictEqual(del.published, true);
  assert.strictEqual(await getPost(r.id), undefined);
});

// ---- Bulk CSV ----------------------------------------------------------------------------------

test("CSV: rows are validated (date, time in IST, length per network, media URLs) and only valid ones are created", async () => {
  const table = model.parseCsv([
    "date,time,content,media_urls,link,first_comment,networks,title",
    "2026-11-24,09:30,Morning chai ☕,,https://chai.example.com,,,",
    "24/11/2026,6:00 PM,\"Evening, with snacks\",https://cdn.example.com/a.jpg,,Ask us,bluesky,",
    "2026-11-20,09:30,In the past,,,,,",
    "2026-11-24,25:00,Bad time,,,,,",
    `2026-11-24,10:00,${"x".repeat(301)},,,,,`,
    "2026-11-24,11:00,Bad media,http://insecure.example.com/a.jpg,,,,",
  ].join("\r\n"));
  const report = await posts.bulkImport(who, { table, accountIds: [bsky.accountId] }, { tz: TZ, now: NOW });
  assert.strictEqual(report.created, 0, "the first call only reports");
  assert.strictEqual(report.rows, 2);
  assert.deepStrictEqual(report.errors.map((e) => e.line), [4, 5, 6, 7]);
  assert.match(report.errors[0].message, /in the past/);
  assert.match(report.errors[1].message, /time must look like/);
  assert.match(report.errors[2].message, /Bluesky allows 300 characters/);
  assert.match(report.errors[3].message, /must start with https/);
  const done = await posts.bulkImport(who, { table, accountIds: [bsky.accountId], importValid: true }, { tz: TZ, now: NOW });
  assert.strictEqual(done.created, 2);
  const created = (await h.db.collection("SocialPost").where("source", "==", "csv").get()).docs.map((d) => d.data()).sort((a, b) => a.scheduled_ms - b.scheduled_ms);
  assert.deepStrictEqual(created.map((p) => p.scheduled_at), ["2026-11-24T04:00:00.000Z", "2026-11-24T12:30:00.000Z"]);
  assert.strictEqual(created[1].media[0].url, "https://cdn.example.com/a.jpg");
  assert.strictEqual(created[1].overrides.bluesky.first_comment, "Ask us");
  assert.ok(created.every((p) => p.status === "scheduled" && p.due_ms === p.scheduled_ms));
});

test("CSV: a missing header column, too many rows and no accounts are reported", async () => {
  const r1 = model.validateCsvRows(model.parseCsv("when,content\n2026-11-24,x"), { networks: ["bluesky"], now: NOW, tz: TZ });
  assert.match(r1.errors[0].message, /"date" column/);
  const many = ["date,time,content", ...Array.from({ length: 205 }, () => "2026-12-01,09:00,x")].join("\n");
  const r2 = model.validateCsvRows(model.parseCsv(many), { networks: ["bluesky"], now: NOW, tz: TZ });
  assert.ok(r2.errors.some((e) => /Only 200 rows/.test(e.message)));
  assert.strictEqual(r2.rows.length, 200);
  await assert.rejects(posts.bulkImport(who, { table: model.parseCsv("date,time,content\n2026-12-01,09:00,x"), accountIds: [] }, { tz: TZ, now: NOW }), /at least one account/);
});

// ---- Evergreen ---------------------------------------------------------------------------------

test("evergreen: each Monday / Wednesday slot (IST) posts the least recently used library post; a repeated sweep adds nothing", async () => {
  const cat = await features.saveCategory(who, { name: "Tips", account_ids: [bsky.accountId], slots: [{ day: 1, time: "11:00" }, { day: 3, time: "18:30" }] }, { tz: TZ, now: NOW });
  assert.strictEqual(new Date(cat.next_slot_ms).toISOString(), "2026-11-23T05:30:00.000Z", "Monday 11:00 IST");
  const lib = [];
  for (const [i, text] of ["Tip A", "Tip B"].entries()) {
    const r = await posts.savePost(who, { mode: "queue", category_id: cat.id, post: { text } }, { tz: TZ, now: NOW + i });
    lib.push(r.id);
  }
  assert.deepStrictEqual((await getPost(lib[0])).status, "queued");
  // Before the slot (more than the 2-minute look-ahead): nothing
  assert.deepStrictEqual(await features.runEvergreen({ now: cat.next_slot_ms - 10 * 60000 }), []);
  const first = await features.runEvergreen({ now: cat.next_slot_ms - 60000 });
  assert.deepStrictEqual(first, [`evg_${cat.id}_${cat.next_slot_ms}`]);
  assert.deepStrictEqual(await features.runEvergreen({ now: cat.next_slot_ms - 30000 }), [], "same slot twice: no second post");
  const child = await getPost(first[0]);
  assert.strictEqual(child.text, "Tip A");
  assert.strictEqual(child.status, "scheduled");
  assert.strictEqual(child.source, "evergreen");
  assert.strictEqual(child.scheduled_ms, cat.next_slot_ms);
  const catDoc = (await h.db.collection("SocialCategory").doc(cat.id).get()).data();
  assert.strictEqual(new Date(catDoc.next_slot_ms).toISOString(), "2026-11-25T13:00:00.000Z", "then Wednesday 18:30 IST");
  const second = await features.runEvergreen({ now: catDoc.next_slot_ms });
  assert.strictEqual((await getPost(second[0])).text, "Tip B");
  const third = await features.runEvergreen({ now: (await h.db.collection("SocialCategory").doc(cat.id).get()).data().next_slot_ms });
  assert.strictEqual((await getPost(third[0])).text, "Tip A", "recycled: back to the first");
  assert.strictEqual((await getPost(lib[0])).publish_count, 2);
});

test("evergreen: without recycling a post is used once; an empty queue says so and moves on", async () => {
  const cat = await features.saveCategory(who, { name: "Once", recycle: false, account_ids: [bsky.accountId], slots: [{ day: 1, time: "11:00" }] }, { tz: TZ, now: NOW });
  const { id } = await posts.savePost(who, { mode: "queue", category_id: cat.id, post: { text: "Only once" } }, { tz: TZ, now: NOW });
  await features.runEvergreen({ now: cat.next_slot_ms });
  assert.strictEqual((await getPost(id)).status, "used");
  const next = (await h.db.collection("SocialCategory").doc(cat.id).get()).data().next_slot_ms;
  assert.strictEqual(next - cat.next_slot_ms, 7 * 86400000, "a week later");
  assert.deepStrictEqual(await features.runEvergreen({ now: next }), []);
  const after = (await h.db.collection("SocialCategory").doc(cat.id).get()).data();
  assert.match(after.last_error, /queue is empty/);
  assert.strictEqual(after.next_slot_ms - next, 7 * 86400000);
  await features.deleteCategory(who, cat.id);
  assert.strictEqual((await getPost(id)).status, "draft", "deleting a category keeps its posts as drafts");
});

// ---- Recurring ---------------------------------------------------------------------------------

test("recurring: weekly Tue / Thu 09:00 IST creates one post per occurrence, stops after the count", async () => {
  const r = await posts.savePost(who, { mode: "recurring", account_ids: [bsky.accountId], post: { text: "Weekly offer" }, recurrence: { freq: "weekly", interval: 1, weekdays: [2, 4], time: "09:00", start_date: "2026-11-23", count: 3 } }, { tz: TZ, now: NOW });
  let s = await getPost(r.id);
  assert.strictEqual(s.status, "recurring");
  assert.strictEqual(new Date(s.recurrence_next_ms).toISOString(), "2026-11-24T03:30:00.000Z", "Tuesday 09:00 IST");
  const occurrences = [];
  for (let i = 0; i < 3; i++) {
    const at = (await getPost(r.id)).recurrence_next_ms;
    const made = await features.runRecurring({ now: at - 60000 });
    assert.strictEqual(made.length, 1);
    assert.deepStrictEqual(await features.runRecurring({ now: at - 30000 }), [], "no duplicate occurrence");
    occurrences.push(new Date((await getPost(made[0])).scheduled_ms).toISOString());
    assert.strictEqual((await getPost(made[0])).series_id, r.id);
  }
  assert.deepStrictEqual(occurrences, ["2026-11-24T03:30:00.000Z", "2026-11-26T03:30:00.000Z", "2026-12-01T03:30:00.000Z"]);
  s = await getPost(r.id);
  assert.strictEqual(s.status, "ended");
  assert.strictEqual(s.recurrence_next_ms, null);
  assert.strictEqual(s.occurrences_created, 3);
});

test("recurring: deleting the series removes its upcoming (unpublished) occurrence", async () => {
  const r = await posts.savePost(who, { mode: "recurring", account_ids: [bsky.accountId], post: { text: "Daily" }, recurrence: { freq: "daily", interval: 1, time: "10:30", start_date: "2026-11-23" } }, { tz: TZ, now: NOW });
  const made = await features.runRecurring({ now: (await getPost(r.id)).recurrence_next_ms - 60000 });
  assert.ok(await getPost(made[0]));
  await posts.deletePost(who, r.id, { now: NOW });
  assert.strictEqual(await getPost(made[0]), undefined);
});

// ---- RSS ---------------------------------------------------------------------------------------

const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>${items.map((i) => `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><guid>${i.guid}</guid><pubDate>${i.date}</pubDate>${i.img ? `<enclosure url="${i.img}" type="image/jpeg" length="1"/>` : ""}</item>`).join("")}</channel></rss>`;

test("RSS: first read posts only the newest item; new items later become posts once (dedupe by guid)", async () => {
  const feedItems = [
    { title: "Old post", link: "https://blog.example.com/old", guid: "g-old", date: "Mon, 16 Nov 2026 10:00:00 GMT" },
    { title: "Chai & cake", link: "https://blog.example.com/new", guid: "g-new", date: "Sun, 22 Nov 2026 10:00:00 GMT", img: "https://blog.example.com/cake.jpg" },
  ];
  h.route("GET", /blog\.example\.com\/feed/, () => ({ text: rss(feedItems), headers: { "content-type": "application/rss+xml" } }));
  const { id } = await features.saveFeed(who, { url: "https://blog.example.com/feed", account_ids: [bsky.accountId], mode: "schedule", delay_minutes: 15, template: "{{title}} {{link}}" }, { tz: TZ, now: NOW });
  const feed = async () => ({ id, ...(await h.db.collection("SocialRssFeed").doc(id).get()).data() });
  const r1 = await features.pollFeed(await feed(), { now: NOW });
  assert.strictEqual(r1.created.length, 1);
  const p1 = await getPost(r1.created[0]);
  assert.strictEqual(p1.text, "Chai & cake https://blog.example.com/new");
  assert.strictEqual(p1.status, "scheduled");
  assert.strictEqual(p1.scheduled_ms, NOW + 15 * 60000);
  assert.strictEqual(p1.media[0].url, "https://blog.example.com/cake.jpg");
  assert.deepStrictEqual(p1.source_ref.guid, "g-new");
  const r2 = await features.pollFeed(await feed(), { now: NOW + 3600000 });
  assert.strictEqual(r2.created.length, 0, "nothing new: nothing posted (the old item was only remembered)");
  feedItems.push({ title: "Brand new", link: "https://blog.example.com/brand", guid: "g-brand", date: "Mon, 23 Nov 2026 03:00:00 GMT" });
  const r3 = await features.pollFeed(await feed(), { now: NOW + 7200000 });
  assert.strictEqual(r3.created.length, 1);
  assert.strictEqual((await getPost(r3.created[0])).text, "Brand new https://blog.example.com/brand");
  assert.strictEqual((await features.pollFeed(await feed(), { now: NOW + 9000000 })).created.length, 0);
  assert.strictEqual((await feed()).items_created, 2);
});

test("RSS: an item a network can't take becomes a draft with the reason; feed errors are recorded; private addresses are refused", async () => {
  const ig = await seedAccount(h, { network: "instagram", externalId: "ig1", name: "chai.shop" });
  h.route("GET", /news\.example\.com\/rss/, () => ({ text: rss([{ title: "No picture", link: "https://news.example.com/a", guid: "a", date: "Sun, 22 Nov 2026 10:00:00 GMT" }]) }));
  const { id } = await features.saveFeed(who, { url: "https://news.example.com/rss", account_ids: [ig.accountId], mode: "schedule" }, { tz: TZ, now: NOW });
  const feed = { id, ...(await h.db.collection("SocialRssFeed").doc(id).get()).data() };
  const r = await features.pollFeed(feed, { now: NOW });
  const p = await getPost(r.created[0]);
  assert.strictEqual(p.status, "draft");
  assert.match(p.draft_note, /Instagram: Instagram needs at least one image or video/);
  h.route("GET", /news\.example\.com\/rss/, () => ({ status: 500, text: "oops" }));
  await features.pollFeed({ ...feed, seeded: true }, { now: NOW + 1 });
  const after = (await h.db.collection("SocialRssFeed").doc(id).get()).data();
  assert.match(after.last_error, /HTTP 500/);
  assert.strictEqual(after.next_poll_ms, NOW + 1 + 3600000);
  await assert.rejects(features.saveFeed(who, { url: "http://127.0.0.1/feed", account_ids: [ig.accountId] }, { tz: TZ, now: NOW }), /isn't public/);
});

test("RSS / Atom parsing: CDATA, entities, Atom links and media thumbnails", () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Tom &amp; Jerry</title><link rel="alternate" href="https://ex.com/tj"/><id>urn:1</id><updated>2026-11-20T10:00:00Z</updated><summary type="html">&lt;p&gt;Hello&lt;/p&gt;</summary><media:thumbnail url="https://ex.com/t.jpg"/></entry></feed>`;
  const [e] = model.parseFeed(atom);
  assert.deepStrictEqual([e.title, e.link, e.guid, e.image, e.description], ["Tom & Jerry", "https://ex.com/tj", "urn:1", "https://ex.com/t.jpg", "Hello"]);
  assert.strictEqual(e.published_ms, Date.parse("2026-11-20T10:00:00Z"));
});
