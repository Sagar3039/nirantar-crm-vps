/** Shared merge-tag renderer: every tag family, unknown tags, HTML escaping and the Firestore context loader. */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });

const { renderTemplate, loadMergeContext, loadAccountMergeData, resolveAssignedUser, mergeNeeds } = require("../src/lib/templateRender");

const contact = {
  id: "c1", sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000",
  assigned_to: "u1", custom_fields: { cfColor: "Teal", "cf-size": 42 },
};
const ctx = {
  contact,
  user: { display_name: "Sam Agent", email: "sam@biz.com", phone_number: "+15559990000" },
  location: { id: "s1", name: "Roe Dental", email: "hi@roe.com", phone: "+15550001111", website: "https://roe.com", address: "1 Main St", city: "Austin", state: "TX", postal_code: "78701", country: "US" },
  customValues: { promo_code: "SPRING10" },
  customFieldKeys: { favorite_color: "cfColor" },
  triggerLinks: new Set(["book"]),
};

test("renders contact, custom fields, custom values, location, user and trigger links", () => {
  const out = renderTemplate(
    "{{contact.first_name}} {{last_name}} | {{contact.favorite_color}} {{custom_fields.cfColor}} {{contact.custom_fields.cf-size}} | " +
    "{{custom_values.promo_code}} | {{location.name}} {{location.phone}} {{location.email}} {{location.website}} {{location.address}} / {{location.full_address}} | " +
    "{{user.name}} {{user.first_name}} {{user.email}} {{user.phone}}",
    ctx,
  );
  assert.strictEqual(out,
    "Jane Roe | Teal Teal 42 | SPRING10 | Roe Dental +15550001111 hi@roe.com https://roe.com 1 Main St / 1 Main St, Austin, TX 78701, US | " +
    "Sam Agent Sam sam@biz.com +15559990000");
  const link = renderTemplate("{{trigger_link.book}}", ctx);
  assert.match(link, /\/trackLink\/book\?c=c1$/);
});

test("unknown tags render empty; passthrough tags are kept for the tracking step", () => {
  assert.strictEqual(renderTemplate("a{{nope}}b{{custom_values.missing}}c{{contact.nothing_here}}d{{user.unknown}}e", ctx), "abcde");
  assert.strictEqual(renderTemplate("{{trigger_link.deleted}}", ctx), "", "a link that does not exist in the sub-account renders empty");
  assert.strictEqual(renderTemplate("x {{ unsubscribe_link }} y", ctx), "x {{ unsubscribe_link }} y");
  assert.strictEqual(renderTemplate("{{user.name}}|{{location.name}}", { contact }), "|", "no user / location -> empty, not a placeholder");
  assert.strictEqual(renderTemplate("{{nope}}", ctx, { keepUnknown: true }), "{{nope}}");
});

test("escape option escapes every substituted value (HTML emails)", () => {
  const esc = (v) => String(v).replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const evil = { ...ctx, contact: { ...contact, first_name: "<b>x</b>" }, customValues: { promo_code: "<script>" } };
  assert.strictEqual(renderTemplate("<p>{{first_name}} {{custom_values.promo_code}}</p>", evil, { escape: esc }), "<p>&lt;b&gt;x&lt;/b&gt; &lt;script&gt;</p>");
});

test("a bare contact doc still works as the context", () => {
  assert.strictEqual(renderTemplate("Hi {{first_name}} {{custom_fields.cfColor}}", contact), "Hi Jane Teal");
});

test("mergeNeeds only asks for what the template references", () => {
  assert.deepStrictEqual(mergeNeeds(["Hi {{first_name}}"]), { location: false, customValues: false, customFields: false, triggerLinks: false, user: false });
  const n = mergeNeeds(["{{custom_values.a}} {{contact.fav}} {{trigger_link.k}} {{user.name}} {{location.name}}"]);
  assert.deepStrictEqual(n, { location: true, customValues: true, customFields: true, triggerLinks: true, user: true });
});

test("loadMergeContext loads sub-account data and the assigned user (by uid, email or name)", async () => {
  store.clear();
  store.set("SubAccount/s1", { name: "Roe Dental", agency_id: "ag1", phone: "+1555", timezone: "America/Chicago" });
  store.set("CustomValue/v1", { sub_account_id: "s1", name: "Promo Code", value: "SPRING10" });
  store.set("CustomValue/v2", { sub_account_id: "s2", name: "Promo Code", value: "OTHER" });
  store.set("CustomField/f1", { sub_account_id: "s1", field_name: "Favorite Color", unique_key: "{{contact.favorite_color}}", object_type: "Contact" });
  store.set("TriggerLink/l1", { sub_account_id: "s1", key: "book" });
  store.set("TriggerLink/l2", { sub_account_id: "s2", key: "foreign" });
  store.set("Users/u1", { display_name: "Sam Agent", email: "sam@biz.com", status: "active", assigned_subaccounts: ["s1"] });
  store.set("Users/u2", { full_name: "Lee Named", email: "lee@biz.com", status: "active", assigned_subaccounts: ["s1"] });

  const c = { ...contact, custom_fields: { f1: "Teal" } };
  const text = "{{custom_values.promo_code}} {{contact.favorite_color}} {{location.name}} {{user.name}} {{trigger_link.book}}{{trigger_link.foreign}}";
  const loaded = await loadMergeContext({ subAccountId: "s1", contact: c, texts: [text] });
  const out = renderTemplate(text, loaded);
  assert.match(out, /^SPRING10 Teal Roe Dental Sam Agent https?:\/\/.*\/trackLink\/book\?c=c1$/);

  // assigned by email / by display name; fallback user when unassigned
  assert.strictEqual((await resolveAssignedUser({ assigned_to: "LEE@biz.com" }, "s1")).full_name, "Lee Named");
  assert.strictEqual((await resolveAssignedUser({ assigned_to: "Lee Named" }, "s1")).email, "lee@biz.com");
  const unassigned = await loadMergeContext({ subAccountId: "s1", contact: { id: "c2" }, fallbackUser: { name: "Sender" }, texts: ["{{user.name}}"] });
  assert.strictEqual(renderTemplate("{{user.name}}", unassigned), "Sender");

  // the account cache is filled once and reused
  const cache = {};
  await loadAccountMergeData("s1", { texts: ["{{custom_values.promo_code}}"], cache });
  store.set("CustomValue/v1", { sub_account_id: "s1", name: "Promo Code", value: "CHANGED" });
  await loadAccountMergeData("s1", { texts: ["{{custom_values.promo_code}}"], cache });
  assert.strictEqual(cache.customValues.promo_code, "SPRING10");
});
