/**
 * Sites: client-side form model + section library, and parity with the server rules
 * (functions/src/sites/*), so the builder never promises what the server then refuses.
 * Run: node --test tests/sites-model.test.js
 */
import test from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  FIELD_TYPES, STANDARD_MAP, defaultForm, newField, newStep, validateFields, visibleSteps, toCsv, submissionsToRows, embedSnippet, fieldsBefore,
} from "../src/components/sites/formModel.js";
import { FONTS, PADDINGS, SITE_TEMPLATES, WIDTHS, SECTION_LIBRARY, defaultSite, newSection, resolveLink, slugify, videoEmbedUrl, isExternalLink, sitePath } from "../src/components/sites/blockLibrary.js";

const require = createRequire(import.meta.url);
const serverForms = require("../functions/src/sites/forms.js");
const serverBlocks = require("../functions/src/sites/blocks.js");

test("defaultForm has name/email/phone mapped to the contact and passes server validation", () => {
  const f = defaultForm("Contact");
  const [name, email, phone] = f.steps[0].fields;
  assert.deepEqual([name.map_to, email.map_to, phone.map_to], ["full_name", "email", "phone"]);
  const answers = { [name.id]: "Ada Lovelace", [email.id]: "ada@example.com", [phone.id]: "+44 20 7946 0958" };
  assert.deepEqual(validateFields(f.steps[0].fields, answers), {});
  assert.equal(serverForms.validateSubmission(f, answers).ok, true);
});

test("client and server agree on invalid input", () => {
  const f = defaultForm("x");
  const [name, email, phone] = f.steps[0].fields;
  const bad = { [name.id]: "", [email.id]: "nope", [phone.id]: "12" };
  const client = validateFields(f.steps[0].fields, bad);
  const server = serverForms.validateSubmission(f, bad).errors;
  assert.deepEqual(Object.keys(client).sort(), Object.keys(server).sort());
});

test("conditional steps hide and show with answers", () => {
  const choice = { ...newField("radio"), options: ["A", "B"] };
  const f = { steps: [{ ...newStep("1"), fields: [choice] }, { ...newStep("2"), show_if: { field_id: choice.id, equals: "B" }, fields: [newField("text")] }] };
  assert.equal(visibleSteps(f, { [choice.id]: "A" }).length, 1);
  assert.equal(visibleSteps(f, { [choice.id]: "b" }).length, 2, "case-insensitive like the server");
  assert.deepEqual(fieldsBefore(f, f.steps[1].fields[0].id).map((x) => x.id), [choice.id]);
});

test("CSV export neutralises formulas and quotes cells", () => {
  const csv = toCsv([["a", "=HYPERLINK(1)"], ["x,y", 'say "hi"']]);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes("'=HYPERLINK(1)"));
  assert.ok(csv.includes('"x,y"'));
  assert.ok(csv.includes('"say ""hi"""'));
});

test("submissionsToRows keeps columns for fields that were later removed", () => {
  const f = defaultForm("x");
  const rows = submissionsToRows(f, [{ created_at: "2026-01-01", answers: { gone: "old answer" }, answers_labelled: [{ field_id: "gone", label: "Old question" }], utm: { utm_source: "google" } }]);
  assert.ok(rows[0].includes("Old question"));
  assert.ok(rows[1].includes("old answer"));
  assert.ok(rows[1].includes("google"));
});

test("embed snippet checks the message origin and only follows http(s) redirects", () => {
  const s = embedSnippet({ origin: "https://app.example.com", accountId: "acc1", formId: "form1" });
  assert.ok(s.includes('src="https://app.example.com/f/acc1/form1?embed=1"'));
  assert.ok(s.includes('e.origin!=="https://app.example.com"'));
  assert.ok(s.includes('indexOf("http")===0'));
});

test("every library section survives server sanitising with its defaults", () => {
  for (const def of SECTION_LIBRARY) {
    const sec = newSection(def.type);
    const clean = serverBlocks.sanitizeSection(sec);
    assert.ok(clean, `${def.type} dropped by server`);
    assert.equal(clean.type, def.type);
    for (const k of Object.keys(def.props)) {
      if (["form_id", "calendar_slug", "target", "image_url", "avatar"].includes(k)) continue;
      assert.ok(k in clean.props, `${def.type}.${k} lost on publish`);
    }
  }
});

test("starter funnel publishes cleanly and links opt-in -> thank you", () => {
  const site = defaultSite("funnel", "Free Guide");
  assert.equal(site.slug, "free-guide");
  const { pages, errors } = serverBlocks.buildPublishedPages(site);
  assert.deepEqual(errors, []);
  assert.equal(pages[0].next_page_slug, pages[1].slug);
  assert.equal(pages[0].sections.find((s) => s.type === "form").props.after_submit, "next");
});

test("links, slugs and video URLs match the server", () => {
  for (const v of ["Café Über!", "  Hello   World ", "a/b/c", ""]) assert.equal(slugify(v), serverBlocks.slugify(v));
  for (const v of ["https://youtu.be/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://vimeo.com/123456789", "https://evil.com/x", "javascript:alert(1)"]) {
    assert.equal(videoEmbedUrl(v), serverBlocks.videoEmbedUrl(v), v);
  }
  assert.equal(resolveLink("next", { basePath: "/s/a/f", nextSlug: "thanks" }), "/s/a/f/thanks");
  assert.equal(resolveLink("step:pricing", { basePath: "/s/a/f" }), "/s/a/f/pricing");
  assert.equal(resolveLink("javascript:alert(1)"), null);
  assert.equal(resolveLink("next", { basePath: "/s/a/f", nextSlug: "" }), null);
  assert.equal(sitePath("a", "f"), "/s/a/f");
});

test("legacy bookmark Site docs are treated as external links", () => {
  assert.equal(isExternalLink({ name: "Old", url: "https://x.com" }), true);
  assert.equal(isExternalLink({ type: "link" }), true);
  assert.equal(isExternalLink({ type: "funnel" }), false);
});

test("every builder label of the section library, templates and form fields is in the sites dictionary", () => {
  // Outside the app i18next is not started, so each label reads as its key ("sites:blocks.sections.hero.label").
  const dict = (lng) => ({
    blocks: JSON.parse(readFileSync(new URL(`../src/i18n/resources/${lng}/sites/blocks.json`, import.meta.url), "utf8")),
    builder: JSON.parse(readFileSync(new URL(`../src/i18n/resources/${lng}/sites/builder.json`, import.meta.url), "utf8")),
  });
  const keys = [];
  for (const list of [PADDINGS, FONTS, WIDTHS, FIELD_TYPES, STANDARD_MAP]) for (const x of list) keys.push(x.label);
  for (const tmpl of SITE_TEMPLATES) keys.push(tmpl.name, tmpl.desc);
  for (const def of SECTION_LIBRARY) {
    keys.push(def.label, def.description);
    for (const f of def.fields) {
      keys.push(f.label);
      if (f.hint) keys.push(f.hint);
      if (f.itemLabel) keys.push(f.itemLabel);
      for (const o of f.options || []) if (String(o.label).startsWith("sites:")) keys.push(o.label);
      for (const i of f.itemFields || []) keys.push(i.label);
    }
  }
  for (const lng of ["en", "es"]) {
    const d = dict(lng);
    for (const key of keys) {
      assert.match(key, /^sites:(blocks|builder)\./, key);
      const [file, ...path] = key.slice("sites:".length).split(".");
      const text = path.reduce((o, p) => o?.[p], d[file]);
      assert.ok(typeof text === "string" && text, `${lng}: ${key}`);
    }
  }
  // starter content saved into pages and forms stays as written
  assert.equal(newSection("hero").props.button_text, "Get Started");
  assert.equal(defaultForm("x").steps[0].fields[0].label, "Full Name");
});
