/**
 * Social Planner network adapters (functions/src/social/networks/*) against a fake HTTP transport: what each one
 * sends to publish, how network errors become plain words with the right retry / reconnect flags, async uploads
 * (Instagram containers, TikTok, LinkedIn video), first comments, token refresh (credentials.accessTokenFor) and
 * Bluesky's AT Protocol details (handle -> DID -> PDS, byte-offset facets, refresh then app-password login).
 */
const test = require("node:test");
const assert = require("node:assert");
const h = require("./helpers/socialHarness").setup();
const { seedAccount } = require("./helpers/socialHarness");

const { ADAPTERS } = require("../src/social/networks");
const { SocialError } = require("../src/social/errors");
const credentials = require("../src/social/credentials");
const { littleText } = require("../src/social/networks/linkedin");
const { chunkPlan } = require("../src/social/networks/tiktok");
const { facetsFor, jwtExpiryMs } = require("../src/social/networks/bluesky");

const META_APP = { client_id: "1234567", client_secret: "abcdefabcdefabcdef12", graph_version: "v21.0" };
const post = (o = {}) => ({ text: "", media: [], link: "", overrides: {}, ...o });
const img = (n = 1, extra = {}) => ({ url: `https://cdn.example.com/p${n}.jpg`, type: "image", mime: "image/jpeg", name: `p${n}.jpg`, size: 200000, width: 1080, height: 1080, ...extra });
const vid = (extra = {}) => ({ url: "https://cdn.example.com/v.mp4", type: "video", mime: "video/mp4", name: "v.mp4", size: 3000000, width: 1080, height: 1920, duration_s: 30, ...extra });
const graphErr = (code, extra = {}) => ({ status: 400, body: { error: { message: "graph says no", code, ...extra } } });
async function rejects(promise, check) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof SocialError, `expected SocialError, got ${err?.name}: ${err?.message}`);
    check(err);
    return;
  }
  assert.fail("expected the call to fail");
}

test.beforeEach(() => h.reset());

// ---- Facebook ----------------------------------------------------------------------------------

test("facebook: a text post with a link goes to /feed with the Page token, permalink looked up", async () => {
  h.route("POST", /\/v21\.0\/555\/feed/, () => ({ body: { id: "555_9" } }));
  h.route("GET", /\/v21\.0\/555_9\?/, () => ({ body: { permalink_url: "https://www.facebook.com/555/posts/9" } }));
  const r = await ADAPTERS.facebook.publish({ app: META_APP, account: { external_id: "555" }, token: "PAGE_TOKEN", post: post({ text: "Diwali sale", link: "https://shop.example.com" }) });
  assert.deepStrictEqual(r, { status: "published", external_id: "555_9", permalink: "https://www.facebook.com/555/posts/9" });
  const call = h.callsTo(/555\/feed/)[0];
  assert.strictEqual(call.headers.Authorization, "Bearer PAGE_TOKEN");
  assert.ok(call.url.searchParams.get("appsecret_proof"), "appsecret_proof is sent");
  assert.ok(!call.url.toString().includes("PAGE_TOKEN"), "the token never goes in the URL");
  assert.deepStrictEqual(call.body, { message: "Diwali sale", link: "https://shop.example.com" });
});

test("facebook: several images are uploaded unpublished, then attached to one feed post", async () => {
  let n = 0;
  h.route("POST", /\/555\/photos/, () => ({ body: { id: `ph${++n}` } }));
  h.route("POST", /\/555\/feed/, () => ({ body: { id: "555_2" } }));
  h.route("GET", /\/555_2\?/, () => ({ body: {} }));
  const r = await ADAPTERS.facebook.publish({ app: META_APP, account: { external_id: "555" }, token: "t", post: post({ text: "Two", media: [img(1), img(2)] }) });
  assert.strictEqual(r.external_id, "555_2");
  assert.strictEqual(r.permalink, "https://www.facebook.com/555_2");
  const photos = h.callsTo(/555\/photos/);
  assert.strictEqual(photos.length, 2);
  assert.ok(photos.every((c) => c.body.published === false));
  assert.deepStrictEqual(h.callsTo(/555\/feed/)[0].body.attached_media, [{ media_fbid: "ph1" }, { media_fbid: "ph2" }]);
});

test("facebook: Graph errors map to plain words with retry / reconnect flags", async () => {
  const ctx = { app: META_APP, account: { external_id: "555" }, token: "t", post: post({ text: "x" }) };
  h.route("POST", /\/555\/feed/, () => graphErr(190));
  await rejects(ADAPTERS.facebook.publish(ctx), (e) => { assert.ok(e.reconnect); assert.ok(!e.retryable); assert.match(e.message, /Reconnect/); });
  h.route("POST", /\/555\/feed/, () => graphErr(4));
  await rejects(ADAPTERS.facebook.publish(ctx), (e) => { assert.ok(e.retryable); assert.match(e.message, /limiting/); });
  h.route("POST", /\/555\/feed/, () => graphErr(200));
  await rejects(ADAPTERS.facebook.publish(ctx), (e) => { assert.ok(!e.retryable && !e.reconnect); assert.match(e.message, /didn't allow this app to publish/); });
  h.route("POST", /\/555\/feed/, () => graphErr(506));
  await rejects(ADAPTERS.facebook.publish(ctx), (e) => assert.match(e.message, /duplicate/));
  h.route("POST", /\/555\/feed/, () => ({ status: 503, body: { error: { message: "down", code: 2 } } }));
  await rejects(ADAPTERS.facebook.publish(ctx), (e) => assert.ok(e.retryable));
  h.route("POST", /\/555\/feed/, () => ({ throw: Object.assign(new Error("aborted"), { name: "AbortError" }) }));
  await rejects(ADAPTERS.facebook.publish(ctx), (e) => { assert.strictEqual(e.code, "timeout"); assert.ok(e.retryable); });
});

test("facebook: first comment goes to the post's comments", async () => {
  h.route("POST", /\/555_9\/comments/, () => ({ body: { id: "c1" } }));
  const r = await ADAPTERS.facebook.comment({ app: META_APP, token: "t" }, "555_9", "Link in bio");
  assert.strictEqual(r.id, "c1");
  assert.deepStrictEqual(h.callsTo(/comments/)[0].body, { message: "Link in bio" });
});

test("facebook / instagram: connect lists Pages (with tasks) and linked Instagram accounts, refusing a login without the publish permission", async () => {
  h.route("GET", /\/me\/permissions/, () => ({ body: { data: [{ permission: "pages_manage_posts", status: "granted" }, { permission: "instagram_content_publish", status: "granted" }] } }));
  h.route("GET", /\/me\/accounts/, () => ({ body: { data: [
    { id: "1", name: "Shop", access_token: "pt1", tasks: ["CREATE_CONTENT"], instagram_business_account: { id: "ig1", username: "shop" } },
    { id: "2", name: "Read only", access_token: "pt2", tasks: ["ANALYZE"] },
  ] } }));
  const fb = await ADAPTERS.facebook.listTargets(META_APP, { access_token: "user" });
  assert.deepStrictEqual(fb.targets.map((t) => [t.external_id, t.token]), [["1", "pt1"]]);
  const ig = await ADAPTERS.instagram.listTargets(META_APP, { access_token: "user" });
  assert.deepStrictEqual(ig.targets.map((t) => [t.external_id, t.username, t.token, t.meta.page_id]), [["ig1", "shop", "pt1", "1"]]);
  h.route("GET", /\/me\/permissions/, () => ({ body: { data: [{ permission: "pages_show_list", status: "granted" }] } }));
  await rejects(ADAPTERS.facebook.listTargets(META_APP, { access_token: "user" }), (e) => assert.match(e.message, /permission to publish/));
});

// ---- Instagram ---------------------------------------------------------------------------------

test("instagram: a single image is a container, then media_publish, then the permalink", async () => {
  h.route("POST", /\/ig1\/media\?/, () => ({ body: { id: "cont1" } }));
  h.route("POST", /\/ig1\/media_publish/, () => ({ body: { id: "m1" } }));
  h.route("GET", /\/m1\?/, () => ({ body: { permalink: "https://www.instagram.com/p/abc/" } }));
  const r = await ADAPTERS.instagram.publish({ app: META_APP, account: { external_id: "ig1" }, token: "t", post: post({ text: "Hi #sale", media: [img()] }) });
  assert.deepStrictEqual(r, { status: "published", external_id: "m1", permalink: "https://www.instagram.com/p/abc/" });
  assert.deepStrictEqual(h.callsTo(/\/ig1\/media\?/)[0].body, { image_url: img().url, caption: "Hi #sale" });
  assert.deepStrictEqual(h.callsTo(/media_publish/)[0].body, { creation_id: "cont1" });
});

test("instagram: a video (Reel) waits for processing: IN_PROGRESS keeps polling, FINISHED publishes, ERROR fails", async () => {
  h.route("POST", /\/ig1\/media\?/, () => ({ body: { id: "cv" } }));
  const ctx = { app: META_APP, account: { external_id: "ig1" }, token: "t", post: post({ text: "Reel", media: [vid()] }) };
  const first = await ADAPTERS.instagram.publish(ctx);
  assert.strictEqual(first.status, "processing");
  assert.deepStrictEqual(first.state, { step: "container", container_id: "cv" });
  assert.strictEqual(h.callsTo(/\/ig1\/media\?/)[0].body.media_type, "REELS");
  h.route("GET", /\/cv\?/, () => ({ body: { status_code: "IN_PROGRESS" } }));
  assert.strictEqual((await ADAPTERS.instagram.poll({ ...ctx, state: first.state })).status, "processing");
  assert.strictEqual(h.callsTo(/media_publish/).length, 0, "nothing published while processing");
  h.route("GET", /\/cv\?/, () => ({ body: { status_code: "FINISHED" } }));
  h.route("POST", /media_publish/, () => ({ body: { id: "m9" } }));
  h.route("GET", /\/m9\?/, () => ({ body: { permalink: "https://www.instagram.com/reel/x/" } }));
  const done = await ADAPTERS.instagram.poll({ ...ctx, state: first.state });
  assert.strictEqual(done.status, "published");
  assert.strictEqual(done.permalink, "https://www.instagram.com/reel/x/");
  h.route("GET", /\/cv\?/, () => ({ body: { status_code: "ERROR", status: "Error: unsupported codec" } }));
  await rejects(ADAPTERS.instagram.poll({ ...ctx, state: first.state }), (e) => { assert.match(e.message, /couldn't process the media/); assert.ok(!e.retryable); });
});

test("instagram: a carousel creates child containers, then the CAROUSEL container", async () => {
  let n = 0;
  h.route("POST", /\/ig1\/media\?/, (c) => ({ body: { id: c.body.media_type === "CAROUSEL" ? "car" : `ch${++n}` } }));
  h.route("GET", /\/(ch1|ch2|car)\?/, () => ({ body: { status_code: "FINISHED" } }));
  h.route("POST", /media_publish/, () => ({ body: { id: "m2" } }));
  h.route("GET", /\/m2\?/, () => ({ body: {} }));
  const r = await ADAPTERS.instagram.publish({ app: META_APP, account: { external_id: "ig1" }, token: "t", post: post({ text: "Album", media: [img(1), img(2)] }) });
  assert.strictEqual(r.status, "published");
  const created = h.callsTo(/\/ig1\/media\?/).map((c) => c.body);
  assert.ok(created[0].is_carousel_item && created[1].is_carousel_item);
  assert.deepStrictEqual({ type: created[2].media_type, children: created[2].children }, { type: "CAROUSEL", children: "ch1,ch2" });
});

test("instagram: media errors become actionable sentences", async () => {
  const ctx = { app: META_APP, account: { external_id: "ig1" }, token: "t", post: post({ media: [img()] }) };
  h.route("POST", /\/ig1\/media\?/, () => graphErr(100, { error_subcode: 2207052 }));
  await rejects(ADAPTERS.instagram.publish(ctx), (e) => assert.match(e.message, /couldn't download the media/));
  h.route("POST", /\/ig1\/media\?/, () => graphErr(36003));
  await rejects(ADAPTERS.instagram.publish(ctx), (e) => assert.match(e.message, /aspect ratio/));
  await rejects(ADAPTERS.instagram.publish({ ...ctx, post: post({ text: "no media" }) }), (e) => assert.match(e.message, /needs at least one image/));
});

// ---- Threads -----------------------------------------------------------------------------------

test("threads: text posts publish the container; replies are first comments; long-lived token refresh", async () => {
  let n = 0;
  h.route("POST", /graph\.threads\.net\/v1\.0\/77\/threads$/, () => ({ body: { id: `tc${++n}` } }));
  h.route("POST", /\/77\/threads_publish/, (c) => ({ body: { id: c.body.creation_id === "tc1" ? "th1" : "th2" } }));
  h.route("GET", /\/v1\.0\/th1\?/, () => ({ body: { permalink: "https://www.threads.net/@me/post/1" } }));
  const ctx = { account: { external_id: "77" }, token: "t", post: post({ text: "Hello Threads", link: "https://ex.com/a" }) };
  const r = await ADAPTERS.threads.publish(ctx);
  assert.deepStrictEqual(r, { status: "published", external_id: "th1", permalink: "https://www.threads.net/@me/post/1" });
  assert.deepStrictEqual(h.callsTo(/77\/threads$/)[0].body, { media_type: "TEXT", text: "Hello Threads", link_attachment: "https://ex.com/a" });
  h.route("GET", /\/v1\.0\/th2\?/, () => ({ body: {} }));
  await ADAPTERS.threads.comment(ctx, "th1", "first!");
  assert.deepStrictEqual(h.callsTo(/77\/threads$/)[1].body, { media_type: "TEXT", text: "first!", reply_to_id: "th1" });
  h.route("GET", /refresh_access_token/, () => ({ body: { access_token: "new-long", expires_in: 5184000 } }));
  const g = await ADAPTERS.threads.oauth.refresh({}, { refresh_token: "old-long" });
  assert.strictEqual(g.access_token, "new-long");
  assert.strictEqual(h.callsTo(/refresh_access_token/)[0].url.searchParams.get("grant_type"), "th_refresh_token");
});

// ---- LinkedIn ----------------------------------------------------------------------------------

test("linkedin: little text escapes reserved characters and turns #tags into hashtag entities", () => {
  assert.strictEqual(littleText("Sale (50%) #Diwali @ store_x"), "Sale \\(50%\\) {hashtag|\\#|Diwali} \\@ store\\_x");
  assert.strictEqual(littleText("C# rocks"), "C\\# rocks");
});

test("linkedin: an image post uploads the image, then creates the post; the id comes from x-restli-id", async () => {
  h.route("POST", /\/rest\/images\?action=initializeUpload/, () => ({ body: { value: { uploadUrl: "https://upload.linkedin.example/up1", image: "urn:li:image:I1" } } }));
  h.route("GET", /cdn\.example\.com\/p1\.jpg/, () => ({ bytes: Buffer.from("jpegbytes"), headers: { "content-type": "image/jpeg" } }));
  h.route("PUT", /upload\.linkedin\.example\/up1/, () => ({ status: 201, body: {} }));
  h.route("POST", /\/rest\/posts/, () => ({ status: 201, headers: { "x-restli-id": "urn:li:share:99" }, text: "" }));
  const r = await ADAPTERS.linkedin.publish({ account: { external_id: "urn:li:person:abc", meta: { author_urn: "urn:li:person:abc" } }, token: "LI", post: post({ text: "New (launch) #today", media: [img(1)] }) });
  assert.deepStrictEqual(r, { status: "published", external_id: "urn:li:share:99", permalink: "https://www.linkedin.com/feed/update/urn:li:share:99/" });
  const body = h.callsTo(/\/rest\/posts/)[0].body;
  assert.strictEqual(body.author, "urn:li:person:abc");
  assert.strictEqual(body.commentary, "New \\(launch\\) {hashtag|\\#|today}");
  assert.deepStrictEqual(body.content, { media: { id: "urn:li:image:I1" } });
  const headers = h.callsTo(/\/rest\/posts/)[0].headers;
  assert.ok(/^\d{6}$/.test(headers["LinkedIn-Version"]));
  assert.strictEqual(headers["X-Restli-Protocol-Version"], "2.0.0");
});

test("linkedin: a link becomes an article; duplicates, revoked tokens and rate limits map correctly", async () => {
  h.route("POST", /\/rest\/posts/, () => ({ status: 201, headers: { "x-restli-id": "urn:li:share:5" }, text: "" }));
  await ADAPTERS.linkedin.publish({ account: { external_id: "urn:li:organization:42", meta: { author_urn: "urn:li:organization:42" } }, token: "LI", post: post({ text: "Read", link: "https://blog.example.com/x" }) });
  assert.deepStrictEqual(h.callsTo(/\/rest\/posts/)[0].body.content, { article: { source: "https://blog.example.com/x", title: "blog.example.com" } });
  const ctx = { account: { external_id: "urn:li:person:abc" }, token: "LI", post: post({ text: "x" }) };
  h.route("POST", /\/rest\/posts/, () => ({ status: 422, body: { message: "Content is a duplicate of urn:li:share:1", status: 422 } }));
  await rejects(ADAPTERS.linkedin.publish(ctx), (e) => assert.match(e.message, /duplicate/));
  h.route("POST", /\/rest\/posts/, () => ({ status: 401, body: { message: "Invalid access token", serviceErrorCode: 65600 } }));
  await rejects(ADAPTERS.linkedin.publish(ctx), (e) => assert.ok(e.reconnect));
  h.route("POST", /\/rest\/posts/, () => ({ status: 429, body: { message: "Throttled" } }));
  await rejects(ADAPTERS.linkedin.publish(ctx), (e) => assert.ok(e.retryable));
});

test("linkedin: video is uploaded in parts, finalized, polled until AVAILABLE, then posted", async () => {
  h.route("GET", /cdn\.example\.com\/v\.mp4/, () => ({ bytes: Buffer.alloc(10, 1), headers: { "content-type": "video/mp4" } }));
  h.route("POST", /\/rest\/videos\?action=initializeUpload/, () => ({ body: { value: { video: "urn:li:video:V1", uploadToken: "", uploadInstructions: [{ uploadUrl: "https://up.example/1", firstByte: 0, lastByte: 4 }, { uploadUrl: "https://up.example/2", firstByte: 5, lastByte: 9 }] } } }));
  h.route("PUT", /up\.example\/1/, () => ({ status: 200, headers: { etag: '"e1"' }, text: "" }));
  h.route("PUT", /up\.example\/2/, () => ({ status: 200, headers: { etag: '"e2"' }, text: "" }));
  h.route("POST", /\/rest\/videos\?action=finalizeUpload/, () => ({ status: 200, text: "" }));
  const ctx = { account: { external_id: "urn:li:person:abc" }, token: "LI", post: post({ text: "Video", media: [vid()] }) };
  const first = await ADAPTERS.linkedin.publish(ctx);
  assert.deepStrictEqual(first.state, { step: "video", video_urn: "urn:li:video:V1" });
  assert.deepStrictEqual(h.callsTo(/finalizeUpload/)[0].body.finalizeUploadRequest.uploadedPartIds, ["e1", "e2"]);
  assert.strictEqual(h.callsTo(/up\.example\/1/)[0].raw.length, 5);
  h.route("GET", /\/rest\/videos\/urn/, () => ({ body: { status: "PROCESSING" } }));
  assert.strictEqual((await ADAPTERS.linkedin.poll({ ...ctx, state: first.state })).status, "processing");
  h.route("GET", /\/rest\/videos\/urn/, () => ({ body: { status: "AVAILABLE" } }));
  h.route("POST", /\/rest\/posts/, () => ({ status: 201, headers: { "x-restli-id": "urn:li:ugcPost:7" }, text: "" }));
  const done = await ADAPTERS.linkedin.poll({ ...ctx, state: first.state });
  assert.strictEqual(done.external_id, "urn:li:ugcPost:7");
  assert.deepStrictEqual(h.callsTo(/\/rest\/posts/)[0].body.content.media.id, "urn:li:video:V1");
});

// ---- YouTube & Google Business Profile ---------------------------------------------------------

test("youtube: resumable upload with title / privacy; a forced-private upload is reported honestly", async () => {
  h.route("GET", /cdn\.example\.com\/v\.mp4/, () => ({ bytes: Buffer.alloc(64, 2), headers: { "content-type": "video/mp4" } }));
  h.route("POST", /upload\/youtube\/v3\/videos\?uploadType=resumable/, () => ({ status: 200, headers: { location: "https://upload.youtube.example/session1" }, text: "" }));
  h.route("PUT", /upload\.youtube\.example\/session1/, () => ({ body: { id: "yt123", status: { privacyStatus: "private" } } }));
  const r = await ADAPTERS.youtube.publish({ token: "G", post: post({ text: "Desc #shorts", media: [vid()], overrides: { youtube: { title: "My short", privacy: "public" } } }) });
  assert.strictEqual(r.external_id, "yt123");
  assert.strictEqual(r.permalink, "https://www.youtube.com/shorts/yt123", "vertical, under 3 minutes: a Short");
  assert.match(r.note, /kept this video private/);
  const init = h.callsTo(/uploadType=resumable/)[0];
  assert.deepStrictEqual(init.body.snippet.title, "My short");
  assert.deepStrictEqual(init.body.status.privacyStatus, "public");
  assert.deepStrictEqual(init.body.snippet.tags, ["shorts"]);
  assert.strictEqual(init.headers["X-Upload-Content-Length"], "64");
  await rejects(ADAPTERS.youtube.publish({ token: "G", post: post({ media: [vid()] }) }), (e) => assert.match(e.message, /title/));
  h.route("POST", /uploadType=resumable/, () => ({ status: 403, body: { error: { code: 403, message: "quota", errors: [{ reason: "quotaExceeded" }] } } }));
  await rejects(ADAPTERS.youtube.publish({ token: "G", post: post({ media: [vid()], overrides: { youtube: { title: "t" } } }) }), (e) => { assert.ok(e.retryable); assert.match(e.message, /quota/); });
  h.route("POST", /uploadType=resumable/, () => ({ status: 400, body: { error: { code: 400, message: "limit", errors: [{ reason: "uploadLimitExceeded" }] } } }));
  await rejects(ADAPTERS.youtube.publish({ token: "G", post: post({ media: [vid()], overrides: { youtube: { title: "t" } } }) }), (e) => { assert.ok(!e.retryable); assert.match(e.message, /daily upload limit/); });
});

test("gbp: a local post with the photo and a call-to-action button", async () => {
  h.route("POST", /mybusiness\.googleapis\.com\/v4\/accounts\/1\/locations\/2\/localPosts/, () => ({ body: { name: "accounts/1/locations/2/localPosts/9", searchUrl: "https://local.google.com/place?id=9" } }));
  const r = await ADAPTERS.gbp.publish({ account: { external_id: "accounts/1/locations/2" }, token: "G", post: post({ text: "Open Sunday", link: "https://shop.example.com", media: [img()], overrides: { gbp: { cta: "BOOK" } } }) });
  assert.strictEqual(r.permalink, "https://local.google.com/place?id=9");
  const body = h.callsTo(/localPosts/)[0].body;
  assert.deepStrictEqual(body.callToAction, { actionType: "BOOK", url: "https://shop.example.com" });
  assert.deepStrictEqual(body.media, [{ mediaFormat: "PHOTO", sourceUrl: img().url }]);
  assert.strictEqual(body.topicType, "STANDARD");
});

test("token refresh: Google tokens are refreshed before expiry; a revoked refresh token marks every account using it 'needs reconnect'", async () => {
  const google = { client_id: "x.apps.googleusercontent.com", client_secret: "secretsecret" };
  const now = Date.now();
  const { accountId, credentialId } = await seedAccount(h, { network: "youtube", externalId: "UC1", token: "old", refresh: "R1", expiresMs: now + 60 * 1000 });
  const acc = { id: accountId, ...(await h.db.collection("SocialAccount").doc(accountId).get()).data() };
  h.route("POST", /oauth2\.googleapis\.com\/token/, () => ({ body: { access_token: "NEWTOKEN123", expires_in: 3600 } }));
  const r = await credentials.accessTokenFor(acc, { app: google, adapter: ADAPTERS.youtube, now });
  assert.strictEqual(r.token, "NEWTOKEN123");
  assert.deepStrictEqual(h.callsTo(/oauth2/)[0].body.grant_type, "refresh_token");
  assert.deepStrictEqual(h.callsTo(/oauth2/)[0].body.refresh_token, "R1");
  const stored = (await h.db.collection("SocialCredential").doc(credentialId).get()).data();
  assert.ok(stored.expires_ms > now + 3000 * 1000);
  assert.ok(!JSON.stringify(stored).includes("NEWTOKEN123"), "tokens are stored encrypted");
  // Still fresh: no second refresh
  h.reset();
  const again = await credentials.accessTokenFor(acc, { app: google, adapter: ADAPTERS.youtube, now });
  assert.strictEqual(again.token, "NEWTOKEN123");
  assert.strictEqual(h.calls.length, 0);
  // Revoked
  await h.db.collection("SocialCredential").doc(credentialId).update({ expires_ms: now - 1 });
  h.route("POST", /oauth2\.googleapis\.com\/token/, () => ({ status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } }));
  await rejects(credentials.accessTokenFor(acc, { app: google, adapter: ADAPTERS.youtube, now }), (e) => assert.ok(e.reconnect));
  assert.strictEqual((await h.db.collection("SocialAccount").doc(accountId).get()).data().status, "needs_reconnect");
  assert.strictEqual((await h.db.collection("SocialCredential").doc(credentialId).get()).data().status, "needs_reconnect");
});

// ---- Pinterest ---------------------------------------------------------------------------------

test("pinterest: image pins, carousels, refresh with Basic auth, 401 means reconnect", async () => {
  h.route("POST", /api\.pinterest\.com\/v5\/pins/, () => ({ status: 201, body: { id: "pin1" } }));
  const acc = { external_id: "board9" };
  const r = await ADAPTERS.pinterest.publish({ account: acc, token: "P", post: post({ text: "Pin it", link: "https://ex.com", media: [img()], overrides: { pinterest: { title: "Title" } } }) });
  assert.deepStrictEqual(r, { status: "published", external_id: "pin1", permalink: "https://www.pinterest.com/pin/pin1/" });
  const b = h.callsTo(/v5\/pins/)[0].body;
  assert.deepStrictEqual([b.board_id, b.title, b.link, b.media_source.source_type], ["board9", "Title", "https://ex.com", "image_url"]);
  await ADAPTERS.pinterest.publish({ account: acc, token: "P", post: post({ media: [img(1), img(2)] }) });
  assert.strictEqual(h.callsTo(/v5\/pins/)[1].body.media_source.source_type, "multiple_image_urls");
  h.route("POST", /v5\/oauth\/token/, () => ({ body: { access_token: "a2", refresh_token: "r2", expires_in: 2592000 } }));
  const g = await ADAPTERS.pinterest.oauth.refresh({ client_id: "1234567", client_secret: "sec" }, { refresh_token: "r1" });
  assert.strictEqual(g.access_token, "a2");
  assert.strictEqual(h.callsTo(/oauth\/token/)[0].headers.Authorization, `Basic ${Buffer.from("1234567:sec").toString("base64")}`);
  h.route("POST", /v5\/pins/, () => ({ status: 401, body: { code: 2, message: "Authentication failed." } }));
  await rejects(ADAPTERS.pinterest.publish({ account: acc, token: "P", post: post({ media: [img()] }) }), (e) => assert.ok(e.reconnect));
});

// ---- TikTok ------------------------------------------------------------------------------------

test("tiktok: chunk plan follows TikTok's 5-64 MB rules", () => {
  assert.deepStrictEqual(chunkPlan(3000000), { chunk_size: 3000000, total_chunk_count: 1 });
  assert.deepStrictEqual(chunkPlan(64000000), { chunk_size: 64000000, total_chunk_count: 1 });
  assert.deepStrictEqual(chunkPlan(95000000), { chunk_size: 10000000, total_chunk_count: 9 });
});

test("tiktok: creator info -> init FILE_UPLOAD -> chunk PUT -> status poll until PUBLISH_COMPLETE", async () => {
  h.route("POST", /creator_info\/query/, () => ({ body: { data: { privacy_level_options: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"], max_video_post_duration_sec: 600 }, error: { code: "ok" } } }));
  h.route("GET", /cdn\.example\.com\/v\.mp4/, () => ({ bytes: Buffer.alloc(100, 3), headers: { "content-type": "video/mp4" } }));
  h.route("POST", /post\/publish\/video\/init/, () => ({ body: { data: { publish_id: "pub1", upload_url: "https://open-upload.tiktok.example/u1" }, error: { code: "ok" } } }));
  h.route("PUT", /open-upload\.tiktok\.example/, () => ({ status: 201, text: "" }));
  const ctx = { account: { external_id: "oid", username: "shopper" }, token: "TT", post: post({ text: "Caption #fyp", media: [vid()], overrides: { tiktok: { privacy: "SELF_ONLY" } } }) };
  const first = await ADAPTERS.tiktok.publish(ctx);
  assert.deepStrictEqual(first.state, { step: "status", publish_id: "pub1" });
  const init = h.callsTo(/video\/init/)[0].body;
  assert.deepStrictEqual(init.source_info, { source: "FILE_UPLOAD", video_size: 100, chunk_size: 100, total_chunk_count: 1 });
  assert.strictEqual(init.post_info.privacy_level, "SELF_ONLY");
  assert.strictEqual(h.callsTo(/open-upload/)[0].headers["Content-Range"], "bytes 0-99/100");
  h.route("POST", /status\/fetch/, () => ({ body: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } } }));
  assert.strictEqual((await ADAPTERS.tiktok.poll({ ...ctx, state: first.state })).status, "processing");
  h.route("POST", /status\/fetch/, () => ({ body: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [7311] }, error: { code: "ok" } } }));
  const done = await ADAPTERS.tiktok.poll({ ...ctx, state: first.state });
  assert.deepStrictEqual(done, { status: "published", external_id: "7311", permalink: "https://www.tiktok.com/@shopper/video/7311" });
});

test("tiktok: privacy must be chosen and offered; TikTok error codes become plain words", async () => {
  const base = { account: { external_id: "oid" }, token: "TT" };
  h.route("POST", /creator_info\/query/, () => ({ body: { data: { privacy_level_options: ["SELF_ONLY"] }, error: { code: "ok" } } }));
  await rejects(ADAPTERS.tiktok.publish({ ...base, post: post({ media: [vid()] }) }), (e) => assert.match(e.message, /Choose who can see/));
  await rejects(ADAPTERS.tiktok.publish({ ...base, post: post({ media: [vid()], overrides: { tiktok: { privacy: "PUBLIC_TO_EVERYONE" } } }) }), (e) => assert.match(e.message, /isn't available for this TikTok account/));
  h.route("POST", /creator_info\/query/, () => ({ status: 401, body: { error: { code: "access_token_invalid", message: "expired" } } }));
  await rejects(ADAPTERS.tiktok.publish({ ...base, post: post({ media: [vid()], overrides: { tiktok: { privacy: "SELF_ONLY" } } }) }), (e) => assert.ok(e.reconnect));
  h.route("POST", /status\/fetch/, () => ({ body: { data: { status: "FAILED", fail_reason: "unaudited_client_can_only_post_to_private_accounts" }, error: { code: "ok" } } }));
  await rejects(ADAPTERS.tiktok.poll({ ...base, state: { publish_id: "p" } }), (e) => assert.match(e.message, /audit/));
  h.route("POST", /status\/fetch/, () => ({ status: 429, body: { error: { code: "rate_limit_exceeded" } } }));
  await rejects(ADAPTERS.tiktok.poll({ ...base, state: { publish_id: "p" } }), (e) => assert.ok(e.retryable));
});

// ---- Bluesky -----------------------------------------------------------------------------------

const jwt = (expSec) => `x.${Buffer.from(JSON.stringify({ exp: expSec })).toString("base64url")}.y`;

test("bluesky: facets are UTF-8 byte ranges (emoji and Hindi before the link count as their bytes)", async () => {
  const text = "नमस्ते 🎉 see https://ex.com/a. #Diwali";
  const facets = await facetsFor(text);
  const bytes = Buffer.from(text, "utf8");
  const link = facets.find((f) => f.features[0].$type.endsWith("#link"));
  assert.strictEqual(bytes.subarray(link.index.byteStart, link.index.byteEnd).toString("utf8"), "https://ex.com/a");
  const tag = facets.find((f) => f.features[0].$type.endsWith("#tag"));
  assert.strictEqual(bytes.subarray(tag.index.byteStart, tag.index.byteEnd).toString("utf8"), "#Diwali");
  assert.strictEqual(tag.features[0].tag, "Diwali");
  assert.strictEqual(jwtExpiryMs(jwt(2000000000)), 2000000000000);
});

test("bluesky: connect resolves the handle to its PDS, refuses a main password, signs in with the app password", async () => {
  await rejects(ADAPTERS.bluesky.login("shop.bsky.social", "my-real-password"), (e) => assert.match(e.message, /app password/));
  h.route("GET", /public\.api\.bsky\.app\/xrpc\/com\.atproto\.identity\.resolveHandle/, () => ({ body: { did: "did:plc:abc" } }));
  h.route("GET", /plc\.directory\/did:plc:abc/, () => ({ body: { service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.example.net" }] } }));
  h.route("POST", /pds\.example\.net\/xrpc\/com\.atproto\.server\.createSession/, () => ({ body: { did: "did:plc:abc", handle: "shop.bsky.social", accessJwt: jwt(2000000000), refreshJwt: jwt(2100000000) } }));
  h.route("GET", /pds\.example\.net\/xrpc\/app\.bsky\.actor\.getProfile/, () => ({ body: { displayName: "The Shop", avatar: "https://cdn.bsky.app/a.jpg" } }));
  const r = await ADAPTERS.bluesky.login("@Shop.bsky.social", "abcd-efgh-ijkl-mnop");
  assert.strictEqual(r.grant.extra.pds, "https://pds.example.net");
  assert.strictEqual(r.grant.secret, "abcd-efgh-ijkl-mnop");
  assert.strictEqual(r.grant.expires_ms, 2000000000000);
  assert.deepStrictEqual([r.targets[0].external_id, r.targets[0].name, r.targets[0].username], ["did:plc:abc", "The Shop", "shop.bsky.social"]);
  assert.deepStrictEqual(h.callsTo(/createSession/)[0].body, { identifier: "shop.bsky.social", password: "abcd-efgh-ijkl-mnop" });
  h.route("POST", /createSession/, () => ({ status: 401, body: { error: "AuthenticationRequired", message: "Invalid identifier or password" } }));
  await rejects(ADAPTERS.bluesky.login("shop.bsky.social", "abcd-efgh-ijkl-mnop"), (e) => assert.match(e.message, /didn't accept that handle and app password/));
});

test("bluesky: posts with uploaded images, replies with the first comment, link cards without images", async () => {
  h.route("GET", /cdn\.example\.com\/p1\.jpg/, () => ({ bytes: Buffer.from("img"), headers: { "content-type": "image/jpeg" } }));
  h.route("POST", /uploadBlob/, () => ({ body: { blob: { $type: "blob", ref: { $link: "bafy" }, mimeType: "image/jpeg", size: 3 } } }));
  h.route("POST", /createRecord/, () => ({ body: { uri: "at://did:plc:abc/app.bsky.feed.post/3kx", cid: "cid1" } }));
  const ctx = { account: { external_id: "did:plc:abc", username: "shop.bsky.social" }, cred: { extra: { pds: "https://pds.example.net" } }, token: "AJ", post: post({ text: "Hi #sale", media: [img(1, { alt: "a cake" })] }), now: Date.parse("2026-11-22T10:00:00Z") };
  const r = await ADAPTERS.bluesky.publish(ctx);
  assert.deepStrictEqual([r.external_id, r.permalink], ["at://did:plc:abc/app.bsky.feed.post/3kx", "https://bsky.app/profile/shop.bsky.social/post/3kx"]);
  const rec = h.callsTo(/createRecord/)[0].body;
  assert.strictEqual(rec.repo, "did:plc:abc");
  assert.strictEqual(rec.record.embed.$type, "app.bsky.embed.images");
  assert.strictEqual(rec.record.embed.images[0].alt, "a cake");
  assert.deepStrictEqual(rec.record.embed.images[0].aspectRatio, { width: 1080, height: 1080 });
  assert.strictEqual(rec.record.createdAt, "2026-11-22T10:00:00.000Z");
  await ADAPTERS.bluesky.comment(ctx, r.external_id, "More info below", r);
  assert.deepStrictEqual(h.callsTo(/createRecord/)[1].body.record.reply, { root: { uri: r.external_id, cid: "cid1" }, parent: { uri: r.external_id, cid: "cid1" } });
  await ADAPTERS.bluesky.publish({ ...ctx, post: post({ text: "Read", link: "https://ex.com/a" }) });
  assert.deepStrictEqual(h.callsTo(/createRecord/)[2].body.record.embed.external.uri, "https://ex.com/a");
  h.route("POST", /createRecord/, () => ({ status: 429, body: { error: "RateLimitExceeded" } }));
  await rejects(ADAPTERS.bluesky.publish(ctx), (e) => assert.ok(e.retryable));
});

test("bluesky: refresh uses refreshJwt; when that has expired it signs in again with the stored app password", async () => {
  const cred = { refresh_token: "RJ", secret: "abcd-efgh-ijkl-mnop", extra: { pds: "https://pds.example.net", identifier: "shop.bsky.social", did: "did:plc:abc" } };
  h.route("POST", /refreshSession/, () => ({ body: { did: "did:plc:abc", handle: "shop.bsky.social", accessJwt: jwt(2000000100), refreshJwt: jwt(2100000100) } }));
  const g1 = await ADAPTERS.bluesky.oauth.refresh({}, cred);
  assert.strictEqual(g1.expires_ms, 2000000100000);
  assert.strictEqual(h.callsTo(/refreshSession/)[0].headers.Authorization, "Bearer RJ");
  h.route("POST", /refreshSession/, () => ({ status: 400, body: { error: "ExpiredToken" } }));
  h.route("POST", /createSession/, () => ({ body: { did: "did:plc:abc", handle: "shop.bsky.social", accessJwt: jwt(2000000200), refreshJwt: jwt(2100000200) } }));
  const g2 = await ADAPTERS.bluesky.oauth.refresh({}, cred);
  assert.strictEqual(g2.expires_ms, 2000000200000);
  h.route("POST", /createSession/, () => ({ status: 401, body: { error: "AuthenticationRequired" } }));
  await rejects(ADAPTERS.bluesky.oauth.refresh({}, cred), (e) => assert.ok(e.reconnect));
});
