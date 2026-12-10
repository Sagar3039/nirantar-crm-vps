/**
 * Contacts list parity with GoHighLevel (src/lib/contactFilterSql.js, migration 999zzy_contact_list_parity.sql) on a
 * real PostgreSQL: Age, Email status, social ids, Followers, Primary company, Wildcard name, WhatsApp status, the new
 * DND channels, Last appointment, Last email opened / clicked, Workflow (active / finished), Opportunity pipeline /
 * stage / status, Client portal offer / product, Tag "is / is not / is any of", the Attribution group (first / last
 * touch), how attribution is captured (lib/attribution.cjs, intake, public API body), and the index use.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { conditionSql, FIELDS, OPERATORS } from "../src/lib/contactFilterSql.js";
import { listContacts, loadFilterContext } from "../src/repo/contacts.js";
import { saveIntakeContact } from "../src/repo/intake.js";
import { validateContactBody } from "../src/routes/publicApi.js";
import attribution from "../src/lib/attribution.cjs";

const { buildAttribution, attributionPatch, ATTRIBUTION_KEYS } = attribution;
const NOW = "2026-06-15T12:00:00Z";
let db;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  const contact = (id, fields) => db.pool.query(
    `INSERT INTO contacts (id, sub_account_id, first_name, last_name, email, company_id, extra, dnd_settings, tags)
     VALUES ($1, 'S1', $2, $3, $4, $5, $6, $7, $8)`,
    [id, fields.first ?? null, fields.last ?? null, fields.email ?? null, fields.company ?? null, fields.extra ?? {}, fields.dnd ?? {}, fields.tags ?? []],
  );
  await db.pool.query("INSERT INTO companies (id, sub_account_id, name) VALUES ('co1', 'S1', 'Acme Franchises'), ('co2', 'S1', 'Beta Ltd')");
  await contact("p1", {
    first: "John", last: "Smith", email: "john@x.test", company: "co1", tags: ["VIP", "Hot"], dnd: { facebook: true, inbound: true },
    extra: {
      date_of_birth: "1990-06-20", email_verification: { status: "valid" }, facebook_id: "FB-123", instagram_id: "insta_john", google_id: "g-9", tiktok_lead_id: "tt-1",
      followers: ["u1", "U2"],
      attribution: { source: "Paid search", medium: "cpc", utm_source: "google", utm_campaign: "Spring", campaign_id: "111", gclid: "G1" },
      last_attribution: { source: "Social media", medium: "social", utm_source: "facebook", utm_campaign: "Summer", fbclid: "F9" },
    },
  });
  await contact("p2", { first: "Joanna", last: "Lee", email: "jo@y.test", company: "co2", tags: ["vip"], dnd: { gmb: true }, extra: { dob: "2001-01-01", email_verification: { status: "invalid" }, followers: ["u3"], attribution: { source: "Organic search", utm_source: "Google" } } });
  await contact("p3", { first: "Ann", last: "Smyth", tags: ["cold"], extra: {} });
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, extra, deleted_at) VALUES ('gone', 'S1', 'John', '{\"facebook_id\": \"FB-123\"}', now())");
  await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name, extra) VALUES ('other', 'S2', 'John', '{\"facebook_id\": \"FB-123\"}')");

  // p1: an open deal in pipeline pl1 / stage st1, appointments, an active workflow, an offer, opened + clicked email.
  await db.pool.query(`INSERT INTO deals (id, sub_account_id, pipeline_id, stage_id, title, status, contact_id) VALUES
    ('d1', 'S1', 'pl1', 'st1', 'Deal 1', 'open', 'p1'), ('d2', 'S1', 'pl2', 'st9', 'Deal 2', 'won', 'p3'), ('d3', 'S2', 'pl1', 'st1', 'X', 'open', 'other')`);
  // p2 is an extra contact on p3's won deal.
  await db.pool.query("INSERT INTO deal_contacts (id, sub_account_id, deal_id, contact_id) VALUES ('dc1', 'S1', 'd2', 'p2')");
  await db.pool.query(`INSERT INTO appointments (id, sub_account_id, title, status, start_time, contact_id) VALUES
    ('a1', 'S1', 'Call', 'confirmed', '2026-06-10T09:00:00Z', 'p1'), ('a2', 'S1', 'Later', 'cancelled', '2026-06-14T09:00:00Z', 'p1'),
    ('a3', 'S1', 'Old', 'completed', '2026-01-05T09:00:00Z', 'p2')`);
  await db.pool.query(`INSERT INTO automation_runs (id, sub_account_id, automation_id, contact_id, status, lock_record) VALUES
    ('r1', 'S1', 'wf1', 'p1', 'waiting', ''), ('r2', 'S1', 'wf2', 'p2', 'success', ''), ('r3', 'S1', 'wf1', 'p3', 'success', '')`);
  await db.pool.query("INSERT INTO members (id, sub_account_id, email, contact_id) VALUES ('m1', 'S1', 'john@x.test', 'p1'), ('m2', 'S1', 'jo@y.test', 'p2')");
  await db.pool.query(`INSERT INTO member_access (id, sub_account_id, member_id, offer_id, course_ids, status) VALUES
    ('ma1', 'S1', 'm1', 'of1', '{c1,c2}', 'active'), ('ma2', 'S1', 'm2', 'of2', '{c3}', 'revoked')`);
  await db.pool.query(`INSERT INTO campaign_recipients (id, campaign_id, sub_account_id, contact_id, channel, opened_at, last_opened_at, clicked_at) VALUES
    ('e1', 'cmp1', 'S1', 'p1', 'email', '2026-06-01T10:00:00Z', '2026-06-12T10:00:00Z', '2026-06-01T10:05:00Z'),
    ('e2', 'cmp1', 'S1', 'p2', 'email', '2026-03-01T10:00:00Z', NULL, NULL)`);
  await db.pool.query(`INSERT INTO campaign_recipients (id, campaign_id, parent_collection, sub_account_id, contact_id, channel, status, delivery_status, delivery_error_code) VALUES
    ('w1', 'job1', 'BulkAction', 'S1', 'p1', 'whatsapp', 'sent', 'delivered', NULL),
    ('w2', 'job1', 'BulkAction', 'S1', 'p2', 'whatsapp', 'sent', 'undelivered', '63003')`);
});
after(async () => {
  await db?.stop();
});

async function where(field, operator, value) {
  const ctx = await loadFilterContext(db.pool, "S1", { tz: "UTC", now: new Date(NOW) });
  const filters = { match: "all", groups: [{ match: "all", conditions: [{ field, operator, value }] }] };
  const r = await listContacts(db.pool, "S1", { filters: { conditions: filters, filterCtx: ctx }, sort: "first_name", direction: "asc", limit: 100 });
  return r.rows.map((x) => x.id).sort();
}

describe("new contact filters", () => {
  test("every new field builds SQL for each of its operators", () => {
    const keys = ["age", "email_status", "facebook_id", "google_id", "instagram_id", "tiktok_lead_id", "followers", "primary_company", "wildcard_name", "whatsapp_status",
      "dnd_facebook", "dnd_instagram", "dnd_gmb", "dnd_inbound", "last_appointment", "last_email_opened", "last_email_clicked", "workflow_active", "workflow_finished", "import_job",
      "opportunity_pipeline", "opportunity_stage", "opportunity_status", "portal_offer", "portal_product",
      ...ATTRIBUTION_KEYS.flatMap((k) => [`attr_first_${k}`, `attr_last_${k}`])];
    for (const key of keys) {
      const f = FIELDS[key];
      assert.ok(f, key);
      for (const op of OPERATORS[f.type]) {
        const values = [];
        const sample = f.type === "date" ? (op === "between" ? { from: "2026-01-01", to: "2026-02-01" } : ["within_last", "more_than_days_ago", "within_next"].includes(op) ? "3" : "2026-01-01")
          : f.type === "number" ? (op === "between" ? [1, 2] : "5") : "x'); DROP TABLE contacts; --";
        const sql = conditionSql({ field: key, operator: op, value: sample }, { add: (v) => { values.push(v); return `$${values.length}`; } }, { now: NOW });
        assert.ok(sql, `${key} ${op}`);
        assert.ok(!sql.includes("DROP"), `${key} ${op} keeps values as parameters`);
      }
    }
  });

  test("contact information: age, email status, social ids, followers, primary company, wildcard name", async () => {
    assert.deepEqual(await where("age", "gt", "30"), ["p1"]); // born 1990-06-20: 35 on 2026-06-15 (whole years)
    assert.deepEqual(await where("age", "between", [20, 30]), ["p2"]);
    assert.deepEqual(await where("age", "is_empty"), ["p3"]);
    assert.deepEqual(await where("email_status", "is", "Valid"), ["p1"]);
    assert.deepEqual(await where("email_status", "is_any_of", ["valid", "invalid"]), ["p1", "p2"]);
    assert.deepEqual(await where("email_status", "is_empty"), ["p3"]);
    assert.deepEqual(await where("facebook_id", "is", "fb-123"), ["p1"]); // not the deleted one, not another sub-account's
    assert.deepEqual(await where("instagram_id", "contains", "john"), ["p1"]);
    assert.deepEqual(await where("google_id", "is_not_empty"), ["p1"]);
    assert.deepEqual(await where("tiktok_lead_id", "is_any_of", "TT-1, tt-2"), ["p1"]);
    assert.deepEqual(await where("followers", "has_any", ["u2"]), ["p1"]);
    assert.deepEqual(await where("followers", "has_all", ["u1", "u2"]), ["p1"]);
    assert.deepEqual(await where("followers", "has_none", ["u1"]), ["p2", "p3"]);
    assert.deepEqual(await where("followers", "is_empty"), ["p3"]);
    assert.deepEqual(await where("primary_company", "is", "acme franchises"), ["p1"]);
    assert.deepEqual(await where("primary_company", "contains", "ltd"), ["p2"]);
    assert.deepEqual(await where("primary_company", "is_empty"), ["p3"]);
    assert.deepEqual(await where("wildcard_name", "is", "jo*"), ["p1", "p2"]);
    assert.deepEqual(await where("wildcard_name", "is", "sm?th"), ["p1", "p3"]);
    assert.deepEqual(await where("wildcard_name", "is", "john s*"), ["p1"]);
    assert.deepEqual(await where("wildcard_name", "is_not", "*smith*"), ["p2", "p3"]);
    assert.deepEqual(await where("wildcard_name", "is", "%"), [], "SQL wildcards are plain characters");
    assert.deepEqual(await where("whatsapp_status", "is", "valid"), ["p1"]);
    assert.deepEqual(await where("whatsapp_status", "is", "invalid"), ["p2"]);
    assert.deepEqual(await where("whatsapp_status", "is_empty"), ["p3"]);
  });

  test("DND: Facebook Messenger, GMB Messenger, Inbound; Tag is / is not / is any of", async () => {
    assert.deepEqual(await where("dnd_facebook", "is_true"), ["p1"]);
    assert.deepEqual(await where("dnd_gmb", "is_true"), ["p2"]);
    assert.deepEqual(await where("dnd_inbound", "is_true"), ["p1"]);
    assert.deepEqual(await where("dnd_inbound", "is_false"), ["p2", "p3"]);
    assert.deepEqual(await where("tags", "is", "VIP"), ["p1", "p2"]);
    assert.deepEqual(await where("tags", "is_not", "vip"), ["p3"]);
    assert.deepEqual(await where("tags", "is_any_of", ["hot", "cold"]), ["p1", "p3"]);
  });

  test("activity: last appointment (cancelled ones skipped), last email opened / clicked, workflows", async () => {
    assert.deepEqual(await where("last_appointment", "is", "2026-06-10"), ["p1"]);
    assert.deepEqual(await where("last_appointment", "within_last", "7"), ["p1"]);
    assert.deepEqual(await where("last_appointment", "before", "2026-02-01"), ["p2"]);
    assert.deepEqual(await where("last_appointment", "is_empty"), ["p3"]);
    assert.deepEqual(await where("last_email_opened", "after", "2026-06-11"), ["p1"]);
    assert.deepEqual(await where("last_email_opened", "between", { from: "2026-02-01", to: "2026-03-31" }), ["p2"]);
    assert.deepEqual(await where("last_email_clicked", "is_not_empty"), ["p1"]);
    assert.deepEqual(await where("last_email_clicked", "is_empty"), ["p2", "p3"]);
    assert.deepEqual(await where("workflow_active", "is", "wf1"), ["p1"]);
    assert.deepEqual(await where("workflow_active", "is_not_empty"), ["p1"]);
    assert.deepEqual(await where("workflow_finished", "is_any_of", ["wf1", "wf2"]), ["p2", "p3"]);
    assert.deepEqual(await where("workflow_finished", "is_not", "wf1"), ["p1", "p2"]);
  });

  test("opportunities (own or as an extra contact) and the client portal", async () => {
    assert.deepEqual(await where("opportunity_pipeline", "is", "pl1"), ["p1"]); // not S2's deal
    assert.deepEqual(await where("opportunity_pipeline", "is", "pl2"), ["p2", "p3"]);
    assert.deepEqual(await where("opportunity_stage", "is_any_of", ["st1", "st9"]), ["p1", "p2", "p3"]);
    assert.deepEqual(await where("opportunity_status", "is", "Won"), ["p2", "p3"]);
    assert.deepEqual(await where("opportunity_status", "is_none_of", ["won"]), ["p1"]);
    assert.deepEqual(await where("opportunity_status", "is_empty"), []);
    assert.deepEqual(await where("portal_offer", "is", "of1"), ["p1"]);
    assert.deepEqual(await where("portal_offer", "is", "of2"), [], "revoked access does not count");
    assert.deepEqual(await where("portal_product", "is_any_of", ["c2"]), ["p1"]);
    assert.deepEqual(await where("portal_product", "is_empty"), ["p2", "p3"]);
  });

  test("attribution: first touch, last touch (falls back to the first)", async () => {
    assert.deepEqual(await where("attr_first_utm_source", "is", "GOOGLE"), ["p1", "p2"]);
    assert.deepEqual(await where("attr_last_utm_source", "is", "facebook"), ["p1"]);
    assert.deepEqual(await where("attr_last_utm_source", "is", "google"), ["p2"], "no last touch: the first one");
    assert.deepEqual(await where("attr_first_utm_campaign", "is_any_of", ["spring", "x"]), ["p1"]);
    assert.deepEqual(await where("attr_last_utm_campaign", "contains", "umm"), ["p1"]);
    assert.deepEqual(await where("attr_first_campaign_id", "is", "111"), ["p1"]);
    assert.deepEqual(await where("attr_first_gclid", "is_not_empty"), ["p1"]);
    assert.deepEqual(await where("attr_last_fbclid", "is", "f9"), ["p1"]);
    assert.deepEqual(await where("attr_first_source", "is", "organic search"), ["p2"]);
    assert.deepEqual(await where("attr_last_medium", "is", "social"), ["p1"]);
    assert.deepEqual(await where("attr_first_utm_term", "is_empty"), ["p1", "p2", "p3"]);
  });

  test("exact filters on `extra` read contacts_extra_tokens", async () => {
    await db.pool.query("ANALYZE contacts");
    const client = await db.pool.connect();
    try {
      // A 5-row table: only seq scans and the token index can answer the condition, so turn seq scans off.
      await client.query("SET enable_seqscan = off");
      for (const [field, op, value] of [["facebook_id", "is", "fb-123"], ["attr_last_utm_source", "is", "facebook"], ["email_status", "is", "valid"], ["followers", "has_any", ["u1"]]]) {
        const values = [];
        const sql = conditionSql({ field, operator: op, value }, { add: (v) => { values.push(v); return `$${values.length}`; } }, { now: NOW });
        const plan = (await client.query(`EXPLAIN SELECT id FROM contacts c WHERE c.deleted_at IS NULL AND ${sql}`, values)).rows.map((r) => r["QUERY PLAN"]).join("\n");
        assert.match(plan, /contacts_extra_tokens/, `${field}: ${plan}`);
      }
    } finally {
      client.release();
    }
  });
});

describe("sort by any field", () => {
  test("columns, `extra` fields and custom fields page with a keyset cursor, exactly once", async () => {
    await db.pool.query("UPDATE contacts SET address = jsonb_build_object('city', CASE id WHEN 'p1' THEN 'Pune' WHEN 'p2' THEN 'agra' ELSE NULL END), custom_fields = jsonb_build_object('tier', CASE id WHEN 'p1' THEN 'b' WHEN 'p2' THEN 'A' ELSE 'c' END) WHERE sub_account_id = 'S1'");
    const walk = async (sort, direction) => {
      const ids = [];
      let cursor = null;
      do {
        const r = await listContacts(db.pool, "S1", { sort, direction, limit: 1, cursor });
        ids.push(...r.rows.map((x) => x.id));
        cursor = r.nextCursor;
      } while (cursor);
      return ids.filter((id) => id.startsWith("p"));
    };
    assert.deepEqual(await walk("city", "asc"), ["p3", "p2", "p1"]); // no city first ascending
    assert.deepEqual(await walk("custom.tier", "asc"), ["p2", "p1", "p3"]);
    assert.deepEqual(await walk("date_of_birth", "desc"), ["p2", "p1", "p3"]);
    assert.deepEqual(await walk("name", "asc"), ["p3", "p2", "p1"]);
    await assert.rejects(() => listContacts(db.pool, "S1", { sort: "custom.x'; DROP TABLE contacts; --" }), /cannot be sorted/);
    await assert.rejects(() => listContacts(db.pool, "S1", { sort: "password" }), /cannot be sorted/);
  });
});

describe("attribution capture", () => {
  test("a touch from UTMs, click ids, the landing page and its referrer", () => {
    const now = new Date(NOW);
    const paid = buildAttribution({ utm: { utm_source: "google", utm_medium: "cpc", utm_id: "42", keyword: "franchise", matchtype: "e", adgroupid: "7", adid: "9", gclid: "G" }, page: { url: "https://shop.test/land?x=1" }, channel: "form", now, extra: { form_id: "f1" } });
    assert.deepEqual(
      { source: paid.source, medium: paid.medium, campaign_id: paid.campaign_id, utm_keyword: paid.utm_keyword, utm_matchtype: paid.utm_matchtype, adgroup_id: paid.adgroup_id, ad_id: paid.ad_id, gclid: paid.gclid, form_id: paid.form_id, channel: paid.channel },
      { source: "Paid search", medium: "cpc", campaign_id: "42", utm_keyword: "franchise", utm_matchtype: "e", adgroup_id: "7", ad_id: "9", gclid: "G", form_id: "f1", channel: "form" },
    );
    // Parameters on the landing page URL count too (a chat started on an ad's landing page).
    const fb = buildAttribution({ page: { url: "https://shop.test/?utm_campaign=Summer&fbclid=F1", referrer: "https://l.facebook.com/" }, channel: "live_chat", now });
    assert.equal(fb.source, "Paid social");
    assert.equal(fb.utm_campaign, "Summer");
    assert.equal(buildAttribution({ page: { url: "https://shop.test/", referrer: "https://www.google.com/" }, now }).source, "Organic search");
    assert.equal(buildAttribution({ page: { url: "https://shop.test/", referrer: "https://www.instagram.com/" }, now }).source, "Social media");
    assert.equal(buildAttribution({ page: { url: "https://shop.test/", referrer: "https://blog.example/post" }, now }).medium, "referral");
    assert.equal(buildAttribution({ page: { url: "https://shop.test/a", referrer: "https://shop.test/b" }, now }).source, "Direct traffic");
    assert.equal(buildAttribution({ utm: {}, page: {} }), null);
    // First touch is kept, the last always moves.
    assert.deepEqual(Object.keys(attributionPatch({}, paid)).sort(), ["attribution", "last_attribution"]);
    assert.deepEqual(Object.keys(attributionPatch({ attribution: paid }, fb)), ["last_attribution"]);
    assert.deepEqual(attributionPatch({ attribution: paid }, null), {});
  });

  test("intake (forms, surveys): first touch once, every touch becomes the last", async () => {
    const t1 = buildAttribution({ utm: { utm_source: "google", utm_campaign: "One" }, channel: "form", now: new Date(NOW) });
    const t2 = buildAttribution({ utm: { utm_source: "facebook", utm_campaign: "Two" }, channel: "survey", now: new Date(NOW) });
    const a = await saveIntakeContact(db.pool, { accountId: "S1", email: "intake@x.test", fields: { first_name: "In" }, attribution: t1 });
    assert.equal(a.created, true);
    assert.equal(a.row.extra.attribution.utm_campaign, "One");
    assert.equal(a.row.extra.last_attribution.utm_campaign, "One");
    const b = await saveIntakeContact(db.pool, { accountId: "S1", email: "intake@x.test", attribution: t2 });
    assert.equal(b.row.extra.attribution.utm_campaign, "One");
    assert.equal(b.row.extra.last_attribution.utm_campaign, "Two");
    assert.deepEqual(await where("attr_last_utm_campaign", "is", "two"), [a.row.id]);
  });

  test("public API: an attribution object is checked and turned into a touch", () => {
    const f = validateContactBody({ email: "api@x.test", attribution: { utm_source: "newsletter", utm_medium: "email", page_url: "https://shop.test/p", referrer: "" } });
    assert.equal(f.attribution.utm_source, "newsletter");
    assert.equal(f.attribution.channel, "api");
    assert.equal(f.attribution.source, "newsletter");
    assert.throws(() => validateContactBody({ email: "a@x.test", attribution: "google" }), /attribution must be an object/);
    assert.throws(() => validateContactBody({ email: "a@x.test", nope: 1 }), /Unknown fields/);
  });
});
