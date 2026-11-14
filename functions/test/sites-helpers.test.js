/** Sites: pure helpers for forms (validation, conditional logic, contact mapping) and the page block tree. */
const test = require("node:test");
const assert = require("node:assert");
const F = require("../src/sites/forms");
const B = require("../src/sites/blocks");

const form = {
  name: "Quote request",
  sub_account_id: "s1",
  steps: [
    {
      id: "st1",
      title: "About you",
      fields: [
        { id: "name", type: "text", label: "Full name", required: true, map_to: "full_name" },
        { id: "email", type: "email", label: "Email", required: true, map_to: "email" },
        { id: "phone", type: "phone", label: "Phone", map_to: "phone" },
        { id: "kind", type: "radio", label: "Type", options: ["Home", "Business"], required: true },
        { id: "company", type: "text", label: "Company", required: true, map_to: "company", show_if: { field_id: "kind", equals: "Business" } },
        { id: "src", type: "hidden", label: "Source", param: "src", default_value: "web" },
      ],
    },
    {
      id: "st2",
      title: "Business details",
      show_if: { field_id: "kind", equals: "Business" },
      fields: [
        { id: "size", type: "number", label: "Team size", min: 1, max: 500, map_to: "cf:cfSize" },
        { id: "needs", type: "checkboxes", label: "Needs", options: ["CRM", "Sites", "Email"] },
      ],
    },
    { id: "st3", title: "Consent", fields: [{ id: "ok", type: "consent", label: "I agree", required: true }] },
  ],
};

test("validateSubmission: required fields, types and consent", () => {
  const r = F.validateSubmission(form, { name: "", email: "nope", kind: "Home" });
  assert.equal(r.ok, false);
  assert.match(r.errors.name, /required/);
  assert.match(r.errors.email, /valid email/);
  assert.match(r.errors.ok, /agree/);
  assert.equal(r.errors.company, undefined, "conditional field hidden for Home is not required");
});

test("validateSubmission: conditional step + field shown only when the rule matches", () => {
  const base = { name: "Ada Lovelace", email: "ADA@Example.com", kind: "Business", ok: true, size: "12", needs: ["CRM", "Hack"] };
  const r = F.validateSubmission(form, base);
  assert.equal(r.ok, false);
  assert.match(r.errors.company, /required/);
  assert.match(r.errors.needs, /listed options/);
  const r2 = F.validateSubmission(form, { ...base, company: "Analytical Engines", needs: ["CRM"] });
  assert.equal(r2.ok, true, JSON.stringify(r2.errors));
  assert.equal(r2.answers.email, "ada@example.com");
  assert.equal(r2.answers.size, 12);
  assert.equal(r2.answers.src, "web", "hidden field falls back to default value");
  // Answers to a hidden step are dropped
  const r3 = F.validateSubmission(form, { ...base, kind: "Home", company: "x", needs: ["CRM"] });
  assert.equal(r3.ok, true);
  assert.equal(r3.answers.size, undefined);
  assert.equal(r3.answers.company, undefined);
});

test("validateSubmission: number range, radio options, unknown keys dropped", () => {
  const r = F.validateSubmission(form, { name: "A", email: "a@b.co", kind: "Other", ok: true, evil: "x" });
  assert.match(r.errors.kind, /options/);
  assert.equal("evil" in r.answers, false);
  const r2 = F.validateSubmission(form, { name: "A", email: "a@b.co", kind: "Business", company: "C", ok: true, size: 900 });
  assert.match(r2.errors.size, /500 or less/);
});

test("contactPatch: full name split, custom fields only when they exist", () => {
  const { answers } = F.validateSubmission(form, { name: "Ada  King Lovelace", email: "a@b.co", phone: "+1 555 123 4567", kind: "Business", company: "AE", ok: true, size: 3 });
  const p = F.contactPatch(form, answers, new Set(["cfSize"]));
  assert.deepEqual(p.fields, { first_name: "Ada", last_name: "King Lovelace", email: "a@b.co", phone: "+1 555 123 4567", company: "AE" });
  assert.deepEqual(p.custom, { cfSize: 3 });
  assert.deepEqual(F.contactPatch(form, answers, new Set()).custom, {});
});

test("publicFormView hides staff emails and tags; onSubmitAction only allows http(s) redirects", () => {
  const v = F.publicFormView({ ...form, settings: { notify_emails: ["boss@x.com"], tags: ["vip"], theme: { primary: "red" } } }, "f1");
  const json = JSON.stringify(v);
  assert.equal(json.includes("boss@x.com"), false);
  assert.equal(json.includes("vip"), false);
  assert.equal(v.settings.theme.primary, "#2563eb");
  assert.deepEqual(F.onSubmitAction({ settings: { on_submit: { type: "redirect", url: "javascript:alert(1)" } } }).type, "message");
  assert.deepEqual(F.onSubmitAction({ settings: { on_submit: { type: "redirect", url: "https://x.com/thanks" } } }), { type: "redirect", url: "https://x.com/thanks" });
});

test("sanitizeUtm / mergeTags / notifyEmails", () => {
  assert.deepEqual(F.sanitizeUtm({ utm_source: "google", utm_medium: "", other: "x" }), { utm_source: "google" });
  assert.deepEqual(F.mergeTags(["Lead"], ["lead", "Form"]), ["Lead", "Form"]);
  assert.deepEqual(F.notifyEmails({ settings: { notify_emails: ["A@x.com", "a@x.com", "bad"] } }), ["a@x.com"]);
});

test("blocks: links, images and videos are restricted to safe values", () => {
  assert.equal(B.safeLink("javascript:alert(1)"), "");
  assert.equal(B.safeLink("next"), "next");
  assert.equal(B.safeLink("step:thank-you"), "step:thank-you");
  assert.equal(B.safeLink("https://x.com"), "https://x.com");
  assert.equal(B.safeImage("data:image/png;base64,xx"), "");
  assert.equal(B.videoEmbedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(B.videoEmbedUrl("https://youtu.be/dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(B.videoEmbedUrl("https://vimeo.com/123456789"), "https://player.vimeo.com/video/123456789");
  assert.equal(B.videoEmbedUrl("https://evil.com/video"), "");
});

test("blocks: sanitizeSections drops unknown types and cleans nested props", () => {
  const out = B.sanitizeSections([
    { id: "a", type: "hero", props: { heading: "Hi", button_link: "javascript:x", image_url: "https://img.com/a.png" }, style: { padding: "huge", background: "#fff" } },
    { id: "b", type: "script", props: { code: "<script>" } },
    { id: "c", type: "testimonials", props: { items: [{ quote: "Great", avatar: "ftp://x" }] } },
    { id: "d", type: "video", props: { video_url: "https://youtu.be/dQw4w9WgXcQ" } },
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[0].props.button_link, "");
  assert.equal(out[0].props.image_url, "https://img.com/a.png");
  assert.equal(out[0].style.padding, "lg");
  assert.equal(out[0].style.background, "#fff");
  assert.equal(out[1].props.items[0].avatar, "");
  assert.match(out[2].props.embed_url, /youtube-nocookie/);
});

test("blocks: buildPublishedPages makes unique slugs and links funnel steps", () => {
  const { pages, errors } = B.buildPublishedPages({ name: "F", pages: [{ id: "p1", name: "Opt in" }, { id: "p2", name: "Opt in" }, { id: "p3", name: "Thank You", slug: "Thanks!" }] });
  assert.deepEqual(errors, []);
  assert.deepEqual(pages.map((p) => p.slug), ["opt-in", "opt-in-2", "thanks"]);
  assert.deepEqual(pages.map((p) => p.next_page_slug), ["opt-in-2", "thanks", ""]);
  assert.equal(B.buildPublishedPages({ pages: [] }).errors.length, 1);
});

test("normalizeDomain", () => {
  assert.equal(B.normalizeDomain("https://WWW.Example.com/path"), "www.example.com");
  assert.equal(B.normalizeDomain("localhost"), null);
  assert.equal(B.normalizeDomain("nirantarcrm.web.app"), null);
  assert.equal(B.normalizeDomain("bad domain.com"), null);
});
