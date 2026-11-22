/**
 * Social Planner pure rules (functions/src/social/model.js): per-network validation, time zone maths (IST and a DST
 * zone), Recurring Post / Evergreen slot calculation, post status from per-account results, retry backoff, input
 * cleaning. The front-end mirror is checked against the same answers in tests/social-planner.test.js.
 */
const test = require("node:test");
const assert = require("node:assert");
const m = require("../src/social/model");

const img = (o = {}) => ({ url: "https://cdn.example.com/a.jpg", mime: "image/jpeg", name: "a.jpg", size: 100000, width: 1080, height: 1080, ...o });
const vid = (o = {}) => ({ url: "https://cdn.example.com/v.mp4", mime: "video/mp4", name: "v.mp4", size: 5000000, width: 1080, height: 1920, duration_s: 30, ...o });
const codes = (post, n) => m.validateForNetwork({ text: "", media: [], link: "", overrides: {}, ...post }, n).map((i) => `${i.level}:${i.code}`);

test("validation: caption limits per network (Bluesky counts graphemes)", () => {
  assert.deepStrictEqual(codes({ text: "x".repeat(500) }, "threads"), []);
  assert.deepStrictEqual(codes({ text: "x".repeat(501) }, "threads"), ["error:text_too_long"]);
  assert.deepStrictEqual(codes({ text: "👍🏽".repeat(300) }, "bluesky"), [], "300 emoji are 300 characters on Bluesky");
  assert.deepStrictEqual(codes({ text: "👍🏽".repeat(301) }, "bluesky"), ["error:text_too_long"]);
  assert.ok(codes({ text: "x".repeat(2201), media: [img()] }, "instagram").includes("error:text_too_long"));
  assert.deepStrictEqual(codes({ text: "x".repeat(3000) }, "linkedin"), []);
  assert.deepStrictEqual(codes({ text: "x".repeat(1501) }, "gbp"), ["error:text_too_long"]);
});

test("validation: media rules per network", () => {
  assert.deepStrictEqual(codes({ text: "hi" }, "instagram"), ["error:needs_media"]);
  assert.deepStrictEqual(codes({ media: [img({ mime: "image/png", name: "a.png" })] }, "instagram"), ["error:image_type"], "Instagram's API takes JPEG only");
  assert.deepStrictEqual(codes({ media: [img({ width: 1080, height: 1920 })] }, "instagram"), ["error:image_aspect"], "9:16 photos are refused for feed posts");
  assert.deepStrictEqual(codes({ media: [img({ width: 1080, height: 1350 })] }, "instagram"), [], "4:5 is fine");
  assert.deepStrictEqual(codes({ media: Array.from({ length: 11 }, () => img()) }, "instagram"), ["error:too_many_images", "error:too_many_items"]);
  assert.deepStrictEqual(codes({ media: [img(), vid()] }, "facebook"), ["error:mixed_media"]);
  assert.deepStrictEqual(codes({ media: [img(), vid()] }, "instagram"), [], "Instagram carousels can mix");
  assert.deepStrictEqual(codes({ media: [img(), img()] }, "gbp"), ["error:too_many_images"]);
  assert.deepStrictEqual(codes({ media: [vid()] }, "gbp"), ["error:no_video"]);
  assert.deepStrictEqual(codes({ media: [img({ size: 1500000 })] }, "bluesky"), ["error:image_too_big"]);
  assert.deepStrictEqual(codes({ media: [vid()] }, "bluesky"), ["error:no_video"]);
  assert.deepStrictEqual(codes({ text: "hi", media: [img()] }, "youtube"), ["error:needs_video", "error:no_images", "error:needs_title"]);
  assert.deepStrictEqual(codes({ media: [vid()], overrides: { youtube: { title: "T" } } }, "youtube"), []);
  assert.deepStrictEqual(codes({ media: [vid({ duration_s: 700 })], overrides: { tiktok: { privacy: "SELF_ONLY" } } }, "tiktok"), ["error:video_too_long"]);
  assert.deepStrictEqual(codes({ media: [vid()] }, "tiktok"), ["error:needs_privacy"]);
  assert.deepStrictEqual(codes({ media: [vid({ duration_s: null })], overrides: { tiktok: { privacy: "SELF_ONLY" } } }, "tiktok"), ["warning:video_unchecked"]);
  assert.deepStrictEqual(codes({ text: "x" }, "pinterest"), ["error:needs_media"]);
});

test("validation: hashtags, links, first comments", () => {
  const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ");
  assert.ok(codes({ text: tags, media: [img()] }, "instagram").includes("error:too_many_hashtags"));
  assert.deepStrictEqual(codes({ text: "#a #b" }, "threads"), ["warning:many_hashtags"]);
  assert.deepStrictEqual(codes({ text: "x", link: "ftp://x" }, "facebook"), ["error:bad_link"]);
  assert.deepStrictEqual(codes({ media: [img()], link: "https://x.example.com" }, "instagram"), ["warning:link_not_clickable"]);
  assert.deepStrictEqual(codes({ text: "x", overrides: { gbp: { first_comment: "hi" } } }, "gbp"), ["warning:first_comment_unsupported"]);
  assert.deepStrictEqual(codes({ text: "", link: "https://x.example.com" }, "facebook"), [], "a link alone is a valid Facebook post");
  assert.strictEqual(m.textFor({ text: "base", overrides: { linkedin: { text: "custom" } } }, "linkedin"), "custom");
  assert.strictEqual(m.textFor({ text: "base", overrides: { linkedin: { text: "  " } } }, "linkedin"), "base");
});

test("input cleaning keeps only what a browser may set", () => {
  const c = m.cleanPostInput({ text: "hi", media: [{ url: "http://insecure/a.jpg" }, { url: "https://ok.example.com/a.mp4", size: "12" }], overrides: { tiktok: { privacy: "PUBLIC_TO_EVERYONE", evil: 1 }, youtube: { privacy: "secret" }, nope: { text: "x" } }, status: "published", targets: { x: 1 } });
  assert.deepStrictEqual(Object.keys(c).sort(), ["link", "media", "overrides", "text"]);
  assert.strictEqual(c.media.length, 1);
  assert.strictEqual(c.media[0].type, "video");
  assert.strictEqual(c.media[0].size, 12);
  assert.deepStrictEqual(c.overrides, { tiktok: { privacy: "PUBLIC_TO_EVERYONE" } });
});

test("time zones: IST wall-clock <-> UTC, and a DST zone", () => {
  assert.strictEqual(new Date(m.localToUtcMs("2026-11-25", "09:30", "Asia/Kolkata")).toISOString(), "2026-11-25T04:00:00.000Z");
  assert.deepStrictEqual(m.utcToLocal(Date.parse("2026-11-25T18:45:00Z"), "Asia/Kolkata"), { date: "2026-11-26", time: "00:15" });
  assert.strictEqual(new Date(m.localToUtcMs("2026-07-01", "09:00", "America/New_York")).toISOString(), "2026-07-01T13:00:00.000Z");
  assert.strictEqual(new Date(m.localToUtcMs("2026-12-01", "09:00", "America/New_York")).toISOString(), "2026-12-01T14:00:00.000Z");
  assert.strictEqual(m.localToUtcMs("2026-02-30", "09:00", "Asia/Kolkata"), null);
  assert.strictEqual(m.resolveTimeZone("Asia/Calcutta"), "Asia/Kolkata");
  assert.strictEqual(m.resolveTimeZone("Not/AZone", ""), "Asia/Kolkata", "IST when nothing valid is set");
});

test("recurring: daily / weekly / monthly occurrences in IST, end date and month-end clamping", () => {
  const tz = "Asia/Kolkata";
  const iso = (t) => new Date(t).toISOString();
  const series = (rule, from, n) => {
    const out = [];
    let t = from;
    for (let i = 0; i < n; i++) {
      t = m.nextOccurrence(rule, t, tz);
      if (t === null) break;
      out.push(iso(t));
    }
    return out;
  };
  const daily = m.normalizeRecurrence({ freq: "daily", interval: 2, time: "07:00", start_date: "2026-11-23", until: "2026-11-28" });
  assert.deepStrictEqual(series(daily, Date.parse("2026-11-22T00:00:00Z"), 5), ["2026-11-23T01:30:00.000Z", "2026-11-25T01:30:00.000Z", "2026-11-27T01:30:00.000Z"]);
  const biweekly = m.normalizeRecurrence({ freq: "weekly", interval: 2, weekdays: [1], time: "10:00", start_date: "2026-11-23" });
  assert.deepStrictEqual(series(biweekly, Date.parse("2026-11-22T00:00:00Z"), 3), ["2026-11-23T04:30:00.000Z", "2026-12-07T04:30:00.000Z", "2026-12-21T04:30:00.000Z"]);
  const monthly = m.normalizeRecurrence({ freq: "monthly", interval: 1, time: "12:00", start_date: "2027-01-31" });
  assert.deepStrictEqual(series(monthly, Date.parse("2027-01-01T00:00:00Z"), 3), ["2027-01-31T06:30:00.000Z", "2027-02-28T06:30:00.000Z", "2027-03-31T06:30:00.000Z"]);
  assert.match(m.describeRecurrence(biweekly), /Every 2 weeks on Mon at 10:00/);
  assert.throws(() => m.normalizeRecurrence({ freq: "weekly", time: "10:00", start_date: "2026-11-23" }), /weekday/);
  assert.throws(() => m.normalizeRecurrence({ freq: "daily", time: "25:00", start_date: "2026-11-23" }), /time of day/);
  assert.throws(() => m.normalizeRecurrence({ freq: "daily", time: "10:00", start_date: "2026-11-23", until: "2026-11-01" }), /before the start/);
});

test("evergreen: slots per weekday, next slot in IST, least recently used post first", () => {
  const slots = m.normalizeSlots([{ day: 5, time: "9:05" }, { day: 1, time: "18:00" }, { day: 1, time: "18:00" }, { day: 9, time: "10:00" }]);
  assert.deepStrictEqual(slots, [{ day: 1, time: "18:00" }, { day: 5, time: "09:05" }]);
  const monAfter6pm = m.localToUtcMs("2026-11-23", "18:01", "Asia/Kolkata");
  assert.strictEqual(new Date(m.nextSlotMs(slots, monAfter6pm, "Asia/Kolkata")).toISOString(), "2026-11-27T03:35:00.000Z", "Friday 09:05 IST");
  assert.strictEqual(m.nextSlotMs([], Date.now(), "Asia/Kolkata"), null);
  const pick = m.pickEvergreenPost([
    { id: "a", status: "queued", last_queued_ms: 50, created_at: "1" },
    { id: "b", status: "queued", last_queued_ms: 0, created_at: "3" },
    { id: "c", status: "queued", created_at: "2" },
    { id: "d", status: "draft" },
  ]);
  assert.strictEqual(pick.id, "c", "never-sent posts first, oldest first");
  assert.strictEqual(m.pickEvergreenPost([{ id: "x", status: "queued", publish_count: 1 }], { recycle: false }), null);
});

test("engine helpers: status from accounts, retry backoff", () => {
  assert.strictEqual(m.summarizeTargets({ a: { status: "published" }, b: { status: "published" } }).status, "published");
  assert.strictEqual(m.summarizeTargets({ a: { status: "published" }, b: { status: "failed" } }).status, "partial");
  assert.strictEqual(m.summarizeTargets({ a: { status: "failed" } }).status, "failed");
  const s = m.summarizeTargets({ a: { status: "published" }, b: { status: "retrying", next_ms: 500 }, c: { status: "processing", next_ms: 300 } });
  assert.deepStrictEqual([s.status, s.active, s.nextMs], ["publishing", 2, 300]);
  assert.deepStrictEqual([1, 2, 3, 4, 5].map(m.retryDelayMs), [60000, 300000, 900000, 3600000, null]);
});
